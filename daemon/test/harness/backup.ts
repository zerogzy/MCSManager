import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import type { ResticResult, ResticRunOptions } from "../../src/service/backup/restic_runner";
import type { BackupService, BackupServiceOptions } from "../../src/service/backup/service";
import type { RestoreMode } from "../../src/service/backup/state_store";

// Runs the backup service with the real restic on a repository in a temporary
// directory. The data path is derived from the working directory when
// system_storage is loaded, so this module changes it before the first import.

// Every task starts restic several times, which is slow on a loaded machine.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const RESTIC_NAME = `restic_${process.platform}_${process.arch}${
  process.platform === "win32" ? ".exe" : ""
}`;
const RESTIC = path.resolve("lib", RESTIC_NAME);

const isWindows = process.platform === "win32";
const isPossible = (name: string) => !isWindows || !/[\\*?"\n]|[ .]$/.test(name);

/** The names of the measurement that patterns without escaping got wrong or could get wrong. */
export const DIFFICULT_NAMES = [
  "[1.20.1] jei.jar",
  "a*b.txt",
  "q?.txt",
  "back\\slash.txt",
  " lead.txt",
  "trail ",
  "中文 文件.txt",
  "-dash.txt",
  "--delete",
  "{x,y}.txt",
  "!neg.txt",
  "#hash.txt",
  "$HOME.txt",
  "new\nline.txt",
  "a]b.txt",
  "**",
  "~tilde",
  "quote'\".txt",
  "percent%20.txt"
].filter(isPossible);
/** What a wrongly read pattern would match instead. */
export const SIMILAR_NAMES = [
  "1 jei.jar",
  "2 jei.jar",
  "aXXb.txt",
  "qZ.txt",
  "backslash.txt",
  "lead.txt",
  "trail",
  "x.txt",
  "neg.txt",
  "other.txt"
];

type Intercept = (
  options: ResticRunOptions,
  run: () => Promise<ResticResult>
) => Promise<ResticResult>;

function folderSize(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((v) => v.isFile())
    .reduce((sum, v) => sum + fs.statSync(path.join(v.parentPath, v.name)).size, 0);
}

async function createBackupLab() {
  const originalCwd = process.cwd();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-backup-")));
  process.chdir(dir);
  const { BackupService } = await import("../../src/service/backup/service");
  const { ResticRunner } = await import("../../src/service/backup/restic_runner");
  if (!fs.existsSync(RESTIC)) throw new Error(`${RESTIC} is missing, see DEVELOPMENT.md`);
  fs.chmodSync(RESTIC, 0o755);

  const makeStorage = (name: string) => {
    const folder = (uuid: string) => path.join(dir, "storage", name, uuid);
    return {
      location: name,
      address: `server/${name}`,
      secrets: ["TOPSECRET"],
      result: "ok" as "ok" | "unreachable" | "denied" | "noBucket",
      deleteError: undefined as Error | undefined,
      folder,
      async test() {
        return this.result;
      },
      repository: (uuid: string) => ({ url: folder(uuid), env: {} }),
      hasRepository: async (uuid: string) => fs.existsSync(path.join(folder(uuid), "config")),
      usedBytes: async (uuid: string) => folderSize(folder(uuid)),
      async deleteAll(uuid: string) {
        if (this.deleteError) throw this.deleteError;
        fs.removeSync(folder(uuid));
      }
    };
  };

  const real = new ResticRunner({ command: [RESTIC], cacheDir: path.join(dir, "cache") });
  const instances: any[] = [];
  const lab = {
    dir,
    storage: makeStorage("one") as ReturnType<typeof makeStorage> | undefined,
    makeStorage,
    /** Commands restic was started with, without the global options. */
    commands: [] as string[][],
    intercept: undefined as Intercept | undefined,
    component: "ok" as "ok" | "missing",
    containerRunning: false,
    log: [] as string[],
    instances,

    addInstance(uuid: string, cwd = path.join(dir, "work", uuid)) {
      if (!fs.existsSync(cwd)) fs.mkdirsSync(cwd);
      let status = 0;
      const instance: any = {
        instanceUuid: uuid,
        config: { nickname: `name-${uuid}`, processType: "general", docker: { maxSpace: 0 } },
        asynchronousTask: undefined,
        absoluteCwdPath: () => cwd,
        isGlobalInstance: () => uuid === "global0001",
        status: (v?: number) => (v === undefined ? status : (status = v))
      };
      instances.push(instance);
      return instance;
    },

    createService(options: Partial<BackupServiceOptions> = {}) {
      const push = (message: string) => void lab.log.push(message);
      const service = new BackupService({
        component: {
          get state() {
            return lab.component;
          },
          file: RESTIC,
          start: async () => {},
          settled: async () => {}
        },
        settings: {
          get current() {
            return lab.storage;
          }
        },
        runner: {
          run(runOptions) {
            lab.commands.push(runOptions.args.slice(4));
            const run = () => real.run(runOptions);
            // The local backend does not know the option for S3.
            return lab.intercept ? lab.intercept(runOptions, run) : run();
          }
        },
        log: { info: push, warn: push, error: push },
        isContainerRunning: async () => lab.containerRunning,
        ...options
      });
      service.bind({
        getInstance: (uuid) => instances.find((v) => v.instanceUuid === uuid),
        getInstances: () => instances
      });
      return service;
    },

    async cleanup() {
      process.chdir(originalCwd);
      // A process that has just ended can still hold its directory on Windows.
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    }
  };
  return lab;
}

export async function until(condition: () => unknown, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("until(): timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Writes files given as { "folder/name": content }. */
export function writeFiles(root: string, files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    fs.outputFileSync(path.join(root, name), content);
  }
}

/** All files below a folder as { "folder/name": content }. */
export function readFiles(root: string) {
  const files: Record<string, string> = {};
  for (const entry of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(root, file).split(path.sep).join("/")] = fs.readFileSync(file, "utf-8");
  }
  return files;
}

/** One temporary directory per test file; a new instance, bucket and service per test. */
export function useBackupLab() {
  let counter = 0;
  const t = {
    lab: undefined as unknown as Awaited<ReturnType<typeof createBackupLab>>,
    service: undefined as unknown as BackupService,
    instance: undefined as any,
    uuid: "",
    /** The workspace of the instance. */
    ws: ""
  };

  const helpers = {
    /** Waits until the instance has no task any more. */
    async idle(instance = t.instance) {
      await until(async () => {
        const status = await t.service.status(instance);
        return !status.task && !t.service.isActive(instance.instanceUuid);
      });
    },
    async backup(scope?: IBackupScope) {
      if (scope) await t.service.changeSettings(t.instance, { scope });
      // restic refuses to make an empty backup.
      if (!fs.readdirSync(t.ws).length) writeFiles(t.ws, { default: "x" });
      await t.service.startBackup(t.instance);
      await helpers.idle();
      return t.service.status(t.instance);
    },
    async restore(backupId: string, items: string[] = [], mode: RestoreMode = "exact") {
      await t.service.startRestore(t.instance, { backupId, mode, items });
      await helpers.idle();
      return t.service.status(t.instance);
    },
    /** The names in a folder of a backup. */
    async names(backupId: string, folder = "") {
      const { items } = await t.service.listFiles(t.instance, backupId, folder, 1);
      return items.map((v) => v.name);
    },
    /** How often a restic command was started. */
    ran: (name: string) => t.lab.commands.filter((v) => v[0] === name).length,

    /** Lets restic make its snapshot, but reports a file that could not be read. */
    failReading(times: number, item: string) {
      let left = times;
      t.lab.intercept = async (options, run) => {
        const result = await run();
        if (options.args[4] !== "backup" || left-- <= 0) return result;
        const line = (error: string, name: string) =>
          JSON.stringify({ message_type: "error", error: { message: error }, item: name });
        const stderr = [
          line("open x: permission denied", path.join(t.ws, item)),
          line("lstat x: no such file or directory", path.join(t.ws, "gone.tmp"))
        ].join("\n");
        return { ...result, code: 3, stderr };
      };
    },
    /** Lets restic restore and reports a failure all the same. */
    failRestore() {
      t.lab.intercept = async (options, run) => {
        const result = await run();
        return options.args[4] === "restore" ? { ...result, code: 1 } : result;
      };
    }
  };

  beforeAll(async () => {
    t.lab = await createBackupLab();
  });
  afterAll(() => t.lab.cleanup());
  beforeEach(() => {
    const { lab } = t;
    t.uuid = `inst${++counter}`;
    lab.instances.length = 0;
    lab.commands.length = 0;
    lab.log.length = 0;
    lab.storage = lab.makeStorage(`bucket${counter}`);
    lab.intercept = undefined;
    lab.component = "ok";
    lab.containerRunning = false;
    t.instance = lab.addInstance(t.uuid);
    t.ws = t.instance.absoluteCwdPath();
    t.service = lab.createService();
  });
  return Object.assign(t, helpers);
}
