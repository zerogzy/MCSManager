import { createHash } from "crypto";
import fs from "fs-extra";
import path from "path";
import { setTimeout } from "timers/promises";

export const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
// Connections to GitHub fail at random in some countries.
const DOWNLOAD_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5000;

export type ComponentState = "ok" | "downloading" | "missing";

export interface ComponentLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface VerifiedComponentOptions {
  /** Where the binary belongs, e.g. lib/restic_linux_x64. */
  file: string;
  log: ComponentLogger;
  platform?: string;
  baseUrl?: string;
  retryDelayMs?: number;
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Throws unless the file has the expected hash. */
export async function verifyFile(file: string, expected: string) {
  const got = await sha256File(file);
  if (got !== expected) {
    throw new Error(`${path.basename(file)} has sha256 ${got}, expected ${expected}`);
  }
}

/**
 * A binary in lib/ that the daemon runs. It is trusted only after its hash
 * matched the one in the daemon code; anything else is replaced by a verified
 * download. Nothing here may stop or delay the daemon start.
 */
export abstract class VerifiedComponent<
  Options extends VerifiedComponentOptions = VerifiedComponentOptions
> {
  private current: ComponentState = "missing";
  private running?: Promise<void>;

  constructor(protected readonly options: Options) {}

  /** For the log, e.g. "Backup component". */
  protected abstract readonly label: string;
  /** What a platform without this component goes without. */
  protected abstract readonly consequence: string;
  /** Name and version, e.g. "restic v0.20.0". */
  protected abstract readonly release: string;
  /** Hash of the binary, undefined when there is none for this platform. */
  protected abstract readonly expectedSha256: string | undefined;
  /** Downloads and verifies into the empty folder and returns the path of the binary. */
  protected abstract fetch(staging: string): Promise<string>;

  get state() {
    // Deleted while the daemon runs, for example by an antivirus: fetch it again.
    if (this.current === "ok" && !fs.existsSync(this.options.file)) {
      this.current = "downloading";
      void this.start();
    }
    return this.current;
  }

  get file() {
    return this.options.file;
  }

  protected get platform() {
    return this.options.platform ?? `${process.platform}_${process.arch}`;
  }

  /** Checks the installed binary and downloads it when needed. Never rejects. */
  start(): Promise<void> {
    this.running ??= this.checkOrDownload().finally(() => (this.running = undefined));
    return this.running;
  }

  /** Resolves when no check or download is running any more. */
  async settled() {
    await this.running;
  }

  private async checkOrDownload() {
    const { log, file } = this.options;
    try {
      if (!this.expectedSha256) {
        log.warn(`${this.label}: not available for this platform, ${this.consequence}`);
        return;
      }
      if (await this.isInstalled()) {
        this.current = "ok";
        return;
      }
      this.current = "downloading";
      log.info(`${this.label}: downloading ${this.release}...`);
      await this.downloadWithRetries();
      this.current = "ok";
      log.info(`${this.label}: ${this.release} installed`);
    } catch (error: any) {
      this.current = "missing";
      log.warn(`${this.label}: cannot install ${path.basename(file)}: ${error?.message}`);
    }
  }

  /** Whether the installed file is the expected one. */
  protected async isInstalled() {
    const { file } = this.options;
    if (!this.expectedSha256 || !(await fs.pathExists(file))) return false;
    if ((await sha256File(file)) !== this.expectedSha256) return false;
    await fs.chmod(file, 0o755);
    return true;
  }

  private async downloadWithRetries() {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.download();
      } catch (error) {
        if (attempt === DOWNLOAD_ATTEMPTS) throw error;
        await setTimeout(this.options.retryDelayMs ?? RETRY_DELAY_MS);
      }
    }
  }

  private async download() {
    const { file } = this.options;
    // Next to the target, so the final move is a rename within one file system.
    const staging = path.join(path.dirname(file), `.${path.basename(file)}-download`);
    try {
      await fs.emptyDir(staging);
      const binary = await this.fetch(staging);
      await fs.chmod(binary, 0o755);
      await fs.move(binary, file, { overwrite: true });
    } finally {
      await fs.remove(staging).catch(() => {});
    }
  }
}
