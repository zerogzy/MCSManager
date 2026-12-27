import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import { canAvoidLinks, withoutLinks } from "./no_follow";
import type { ResticRepository } from "./storage";

const STALL_MS = 5 * 60 * 1000;
const KILL_GRACE_MS = 10 * 1000;
const STDERR_LIMIT = 64 * 1024;
// A `snapshots --json` answer is one line that holds every backup with its scope.
const LINE_LIMIT = 32 * 1024 * 1024;
const PRIORITY = 10;
/** "[0:03] " or "[1:02:03] ", see the text output below. */
const ELAPSED_TIME = /^\s*\[[\d:]+\]\s*/;

export interface ResticProgress {
  /** 0 to 1, or undefined while restic does not know the total yet. */
  percent?: number;
  bytesDone?: number;
  totalBytes?: number;
  filesDone?: number;
  totalFiles?: number;
}

export interface ResticRunOptions {
  repository: ResticRepository;
  args: string[];
  cwd?: string;
  /** Reads files below `cwd` that a running program can change: follow no links there. */
  noLinks?: boolean;
  stdin?: Buffer;
  signal?: AbortSignal;
  onProgress?(progress: ResticProgress): void;
  /** Every JSON message on stdout except the progress status. */
  onMessage?(message: any): void;
  onSpawn?(pid: number): void;
}

export interface ResticResult {
  /** Exit code, or null when the process was killed or did not start. */
  code: number | null;
  stderr: string;
  cancelled: boolean;
  stalled: boolean;
}

export interface ResticRunnerOptions {
  /** The binary, with leading arguments in tests. */
  command: string[];
  cacheDir: string;
  stallMs?: number;
  killGraceMs?: number;
  /** Called once when this system cannot keep restic from following links. */
  onLinksUnavoidable?(): void;
}

/** Splits a stream into lines without ever holding more than the limit. */
function lineReader(onLine: (line: string) => void) {
  const decoder = new TextDecoder();
  let rest = "";
  let dropping = false;
  return (chunk: Buffer) => {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = parts.pop() ?? "";
    for (const line of parts) {
      if (!dropping && line.trim()) onLine(line);
      dropping = false;
    }
    if (rest.length > LINE_LIMIT) {
      rest = "";
      dropping = true;
    }
  };
}

function parseJson(line: string) {
  if (!line.startsWith("{") && !line.startsWith("[")) return undefined;
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Replaces every secret in a text that is going to be logged. */
export function maskSecrets(text: string, secrets: string[]) {
  let masked = text;
  for (const secret of secrets) {
    if (!secret) continue;
    for (const form of [secret, encodeURIComponent(secret)])
      masked = masked.replaceAll(form, "***");
  }
  return masked;
}

/** The files restic could not process, from its JSON error lines, oldest first. */
export function parseItemErrors(stderr: string): { item: string; message: string }[] {
  const errors = [];
  for (const line of stderr.split("\n")) {
    const json = parseJson(line.trim());
    if (json?.message_type !== "error") continue;
    errors.push({ item: String(json.item ?? ""), message: String(json.error?.message ?? "") });
  }
  return errors;
}

// Only what restic needs: neither foreign RESTIC_* or AWS_* variables nor
// anything else of the daemon's environment reaches it (design D7).
const INHERITED = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "SystemRoot", "USERPROFILE"];

function lowPriorityPrefix() {
  // nice runs before restic starts its threads, so all of them inherit the priority.
  const nice = ["/usr/bin/nice", "/bin/nice"].find((file) => fs.existsSync(file));
  return nice ? [nice, "-n", String(PRIORITY)] : [];
}

/** The only place that starts restic. */
export class ResticRunner {
  private linksAvoidable?: Promise<boolean>;

  constructor(private readonly options: ResticRunnerOptions) {}

  private canAvoidLinks() {
    this.linksAvoidable ??= canAvoidLinks()
      .catch(() => false)
      .then((result) => {
        if (!result) this.options.onLinksUnavoidable?.();
        return result;
      });
    return this.linksAvoidable;
  }

  private environment(repository: ResticRepository): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const name of INHERITED) {
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
    return {
      ...env,
      ...repository.env,
      RESTIC_REPOSITORY: repository.url,
      RESTIC_CACHE_DIR: this.options.cacheDir,
      RESTIC_PROGRESS_FPS: "1"
    };
  }

  async run(options: ResticRunOptions): Promise<ResticResult> {
    const { stallMs = STALL_MS, killGraceMs = KILL_GRACE_MS } = this.options;
    const { signal } = options;
    const result: ResticResult = { code: null, stderr: "", cancelled: false, stalled: false };
    const noLinksIn = options.noLinks && (await this.canAvoidLinks()) ? options.cwd : undefined;
    if (signal?.aborted) return { ...result, cancelled: true };

    return new Promise((resolve) => {
      const prefix = lowPriorityPrefix();
      const command = [
        ...this.options.command,
        // Every repository has its own cache folder. This removes those that were
        // not used for 30 days, for example of deleted instances.
        "--cleanup-cache",
        "--insecure-no-password",
        ...options.args
      ];
      const [file, ...args] = [...prefix, ...(noLinksIn ? withoutLinks(noLinksIn, command) : command)];
      const child = spawn(file, args, {
        cwd: options.cwd,
        env: this.environment(options.repository),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true
      });

      let killTimer: NodeJS.Timeout | undefined;
      const interrupt = () => {
        if (killTimer) return;
        child.kill("SIGINT");
        killTimer = setTimeout(() => child.kill("SIGKILL"), killGraceMs);
      };
      const onAbort = () => {
        result.cancelled = true;
        interrupt();
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      let stallTimer: NodeJS.Timeout | undefined;
      let lastCounters = "";
      const progressed = (counters: string) => {
        if (counters === lastCounters) return;
        lastCounters = counters;
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          result.stalled = true;
          interrupt();
        }, stallMs);
      };
      progressed("start");

      child.on("spawn", () => {
        if (!child.pid) return;
        options.onSpawn?.(child.pid);
        if (prefix.length) return;
        try {
          os.setPriority(child.pid, PRIORITY);
        } catch {
          // The process already ended, or the system does not allow it.
        }
      });

      child.stdout.on(
        "data",
        lineReader((line) => {
          const json = parseJson(line);
          if (json?.message_type === "status") {
            // restic leaves out every counter that is 0.
            const filesDone = json.files_done ?? json.files_restored ?? 0;
            const bytesDone = json.bytes_done ?? json.bytes_restored ?? 0;
            const { total_files: totalFiles, total_bytes: totalBytes } = json;
            progressed(
              [totalFiles, filesDone, bytesDone, json.bytes_skipped, json.files_deleted].join()
            );
            const percent = totalBytes ? json.percent_done : undefined;
            options.onProgress?.({ percent, bytesDone, totalBytes, filesDone, totalFiles });
            return;
          }
          // The text lines of prune start with the elapsed time, which is no progress.
          progressed(line.slice(0, 1024).replace(ELAPSED_TIME, ""));
          if (json !== undefined) return options.onMessage?.(json);
          // Text output of prune, e.g. "[0:03] 45.00%  9 / 20 packs repacked".
          const packs = /(\d+) \/ (\d+) \S+/.exec(line);
          if (packs && Number(packs[2]) > 0) {
            options.onProgress?.({ percent: Number(packs[1]) / Number(packs[2]) });
          }
        })
      );
      child.stderr.on("data", (chunk: Buffer) => {
        result.stderr = (result.stderr + chunk.toString("utf-8")).slice(-STDERR_LIMIT);
      });

      const finish = (code: number | null) => {
        clearTimeout(killTimer);
        clearTimeout(stallTimer);
        signal?.removeEventListener("abort", onAbort);
        resolve({ ...result, code });
      };
      child.on("error", (error) => {
        result.stderr += `\n${error.message}`;
        if (!child.pid) finish(null);
      });
      child.on("close", finish);

      // restic may end before it read everything, for example without a repository.
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin);
    });
  }
}
