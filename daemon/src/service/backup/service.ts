import { randomBytes } from "crypto";
import fs from "fs-extra";
import type { BackupStorageTestResult } from "mcsmanager-common";
import path from "path";
import type Instance from "../../entity/instance/instance";
import { sleep } from "../../utils/sleep";
import type { BackupComponent } from "./component";
import {
  areaContains,
  assertRelativePath,
  checkItemOnDisk,
  covers,
  escapePattern,
  isWithin,
  normalizeItems,
  type RestoreArea
} from "./paths";
import { BackupQueue, Limiter, TaskCancelledError } from "./queue";
import {
  BackupRefusedError,
  BackupTaskError,
  type BackupFailure,
  type BackupRefusal
} from "./reasons";
import {
  maskSecrets,
  parseItemErrors,
  type ResticProgress,
  type ResticResult,
  type ResticRunner,
  type ResticRunOptions
} from "./restic_runner";
import { encodeTag, MAX_TAG_LENGTH, readSnapshots, readSummary } from "./snapshots";
import {
  effectiveSettings,
  InstanceBackupStore,
  MAX_KEEP,
  type BackupEntry,
  type BackupScope,
  type BackupTaskKind,
  type BackupTrigger,
  type InstanceBackupState,
  type RestoreMode
} from "./state_store";
import type { BackupStorage } from "./storage";

// The states of instance.ts. Its class is not imported here, because the
// instance commands ask this service whether they may run.
const STATUS_BUSY = -1;
const STATUS_STOP = 0;
const STATUS_STOPPING = 1;
const STATUS_STARTING = 2;

const PROBE_CACHE_MS = 5000;
/** Refreshes that follow each other faster share one connection test and one listing. */
const REFRESH_INTERVAL_MS = 3000;
/** The page asks every 3 seconds; a list that cannot be read is not read that often. */
const FAILED_READ_PAUSE_MS = 30 * 1000;
const SCHEDULE_MAX_WAIT_MS = 60 * 60 * 1000;
const STOPPING_MAX_WAIT_MS = 10 * 60 * 1000;
/** For commands that only read or write a few small objects. */
const QUICK_COMMAND_MS = 60 * 1000;
const SHUTDOWN_WAIT_MS = 11 * 1000;
/** The panel waits 6 seconds for the summary, 3 of them can be the connection test. */
const SUMMARY_WAIT_MS = 2000;
/** The panel asks every 3 seconds and gives up after about 5 minutes without an answer. */
const PURGED_HOLD_MS = 10 * 60 * 1000;
/** Exit code of restic when the repository is locked. */
const EXIT_LOCKED = 11;
const MAX_PARALLEL_LISTINGS = 2;
const LISTING_CACHE_SIZE = 8;
const LISTING_PAGE_SIZE = 100;
const MAX_LIMIT_GB = 1024 * 1024;
const MAX_RESTORE_ARGUMENT_BYTES = process.platform === "win32" ? 30 * 1000 : 1024 * 1024;

export interface BackupHost {
  getInstance(instanceUuid: string): Instance | undefined;
  /** All instances except the global one. */
  getInstances(): Instance[];
}

interface BackupLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface BackupServiceOptions {
  component: Pick<BackupComponent, "state" | "file" | "start" | "settled">;
  settings: { readonly current: BackupStorage | undefined };
  runner: Pick<ResticRunner, "run">;
  log: BackupLogger;
  isContainerRunning(instanceUuid: string): Promise<boolean>;
  store?: InstanceBackupStore;
  scheduleMaxWaitMs?: number;
  purgedHoldMs?: number;
}

interface ActiveTask {
  kind: BackupTaskKind;
  trigger: BackupTrigger;
  phase: "preparing" | "running" | "cleanup";
  progress: ResticProgress;
  cancellable: boolean;
  /** The backup that is being deleted, when the task deletes only one. */
  backupId?: string;
  /** The backup that this task has made. It is not shown before the task has ended. */
  madeId?: string;
}

interface TaskContext {
  instance: Instance;
  uuid: string;
  storage: BackupStorage;
  signal?: AbortSignal;
  task: ActiveTask;
}

export interface RestoreRequest {
  backupId: string;
  mode: RestoreMode;
  /** Empty for a whole restore. */
  items: string[];
}

export interface BackupFile {
  name: string;
  type: "dir" | "file" | "symlink" | "other";
  size: number;
  time: number;
}

const TEST_REASON = {
  unreachable: "storageUnreachable",
  denied: "storageDenied",
  noBucket: "storageDenied"
} as const;

const DENIED_TEXT =
  /AccessDenied|Access Denied|SignatureDoesNotMatch|InvalidAccessKeyId|403 Forbidden/i;
const UNREACHABLE_TEXT =
  /connection refused|connection reset|no such host|i\/o timeout|network is unreachable|no route to host/i;
const EMPTY_TEXT = /snapshot is empty/i;
const DISAPPEARED_TEXT = /no such file or directory|cannot find the (file|path)/i;

function physicalRoot(instance: Instance) {
  return fs.realpath(instance.absoluteCwdPath());
}

/**
 * Limits a selection to the scope. The backup also lists the parent folders of
 * its items, but holds only a part of their content: "exact" would delete the rest.
 */
function withinScope(items: string[], scope: string[]) {
  return items.flatMap((item) =>
    scope.some((folder) => isWithin(folder, item))
      ? [item]
      : scope.filter((folder) => isWithin(item, folder))
  );
}

/** The part of an instance a restore writes (design D5). */
function restoreArea(entry: BackupEntry, items: string[]): RestoreArea {
  const holes = entry.scope.mode === "exclude" ? entry.scope.items : [];
  if (!items.length) {
    return { include: entry.scope.mode === "include" ? entry.scope.items : [""], exclude: holes };
  }
  return {
    include: entry.scope.mode === "include" ? withinScope(items, entry.scope.items) : items,
    exclude: holes.filter((hole) => items.some((item) => isWithin(item, hole)))
  };
}

function restoreFilters({ include, exclude }: RestoreArea) {
  const pattern = (item: string) => `/${escapePattern(item)}`;
  if (include.includes("")) return exclude.flatMap((item) => ["--exclude", pattern(item)]);
  // restic does not accept --include together with --exclude; "!" has the same effect.
  return [
    ...include.flatMap((item) => ["--include", pattern(item)]),
    ...exclude.flatMap((item) => ["--include", `!${pattern(item)}`])
  ];
}

function withoutCurrent(locations: string[], { location, address }: BackupStorage) {
  return locations.filter((v) => ![location, address, "*"].includes(v));
}

/** Occupies the task slot of an instance without letting kill or stop end the task. */
function occupy(instance: Instance) {
  const slot = { exec: async () => {}, stop: async () => {} };
  instance.status(STATUS_BUSY);
  instance.asynchronousTask = slot;
  return () => {
    if (instance.asynchronousTask !== slot) return;
    instance.asynchronousTask = undefined;
    instance.status(STATUS_STOP);
  };
}

type BackupSettings = IBackupStatus["settings"];

/** All backup operations of this node. Every rule that protects data is enforced here. */
export class BackupService {
  private host?: BackupHost;
  private readonly store: InstanceBackupStore;
  private readonly queue = new BackupQueue();
  private readonly listings = new Limiter(MAX_PARALLEL_LISTINGS);
  private readonly listingCache = new Map<string, BackupFile[]>();
  private readonly tasks = new Map<string, ActiveTask>();
  /** Failures of everything but backups. Shown until the next task, not stored. */
  private readonly taskErrors = new Map<string, IBackupFailureInfo & { kind: BackupTaskKind }>();
  private readonly purges = new Map<string, IBackupPurgeStatus>();
  /** Instances without their backups, held until the panel removes them. */
  private readonly purged = new Map<string, () => void>();
  private readonly synced = new Set<string>();
  /** Listings that wait or run in the background, at most one per instance. */
  private readonly syncing = new Map<string, Promise<void>>();
  /** When the last background listing failed, and on which storage. */
  private readonly failedReads = new Map<string, { storage: BackupStorage; time: number }>();
  /** When a refresh last made this node ask the storage, for the test and per instance. */
  private testRefreshed = 0;
  private readonly listRefreshed = new Map<string, number>();
  /** Counts the tasks of an instance, to drop a listing that a task overtook. */
  private readonly revisions = new Map<string, number>();
  private readonly shutdownSignal = new AbortController();
  private probe?: {
    storage: BackupStorage;
    time: number;
    result: Promise<BackupStorageTestResult>;
  };

  constructor(private readonly options: BackupServiceOptions) {
    this.store = options.store ?? new InstanceBackupStore();
  }

  /** Set by the instance subsystem, which itself depends on this service. */
  bind(host: BackupHost) {
    this.host = host;
  }

  private get log() {
    return this.options.log;
  }

  // ---------------------------------------------------------------- questions

  /** A backup, restore or deletion of this instance is queued or running. */
  isActive(instanceUuid: string) {
    return this.queue.isActive(instanceUuid);
  }

  isRestoreUnfinished(instanceUuid: string) {
    return this.store.get(instanceUuid).unfinished.length > 0;
  }

  /** The marks shown wherever an instance appears. */
  flags(instanceUuid: string): IInstanceBackupFlags {
    const kind = this.tasks.get(instanceUuid)?.kind;
    return {
      restoring: kind === "restore",
      restoreUnfinished: this.isRestoreUnfinished(instanceUuid),
      deleting: kind === "purge" || this.isPurged(instanceUuid)
    };
  }

  /** The backups are gone and the instance is held for its removal. */
  isPurged(instanceUuid: string) {
    return this.purged.has(instanceUuid);
  }

  private assertSupported(instance: Instance) {
    const cwd = path.resolve(instance.absoluteCwdPath());
    let physical = cwd;
    try {
      physical = fs.realpathSync(cwd);
    } catch {
      // Missing directory: only its name can be checked.
    }
    if (instance.isGlobalInstance() || [cwd, physical].some((v) => path.parse(v).root === v)) {
      throw new BackupRefusedError("unsupportedInstance");
    }
  }

  private testStorage(storage: BackupStorage, fresh = false) {
    const cached = this.probe;
    if (!fresh && cached?.storage === storage && Date.now() - cached.time < PROBE_CACHE_MS) {
      return cached.result;
    }
    const result = storage.test();
    this.probe = { storage, time: Date.now(), result };
    return result;
  }

  private async requireStorage(needsComponent = true) {
    if (this.shutdownSignal.signal.aborted) throw new BackupRefusedError("shuttingDown");
    const storage = this.options.settings.current;
    if (!storage) throw new BackupRefusedError("notConfigured");
    if (needsComponent && this.options.component.state !== "ok") {
      throw new BackupRefusedError("componentMissing");
    }
    const result = await this.testStorage(storage);
    if (result !== "ok") throw new BackupRefusedError(TEST_REASON[result]);
    return storage;
  }

  private assertIdle(instance: Instance) {
    if (this.queue.isActive(instance.instanceUuid)) throw new BackupRefusedError("taskActive");
    if (instance.status() === STATUS_BUSY) throw new BackupRefusedError("instanceBusy");
  }

  private entry(uuid: string, backupId: unknown) {
    const entry = this.store.get(uuid).backups.find((v) => v.id === backupId);
    const visible = this.store.get(uuid).location === this.options.settings.current?.location;
    if (!entry || !visible) throw new BackupRefusedError("backupNotFound");
    return entry;
  }

  // ------------------------------------------------------------------- status

  async status(instance: Instance, refresh = false): Promise<IBackupStatus> {
    this.assertSupported(instance);
    const uuid = instance.instanceUuid;
    const storage = this.options.settings.current;
    const now = Date.now();
    const isDue = (last = 0) => refresh && now - last >= REFRESH_INTERVAL_MS;
    const retest = isDue(this.testRefreshed);
    if (retest) this.testRefreshed = now;
    if (isDue(this.listRefreshed.get(uuid))) {
      this.listRefreshed.set(uuid, now);
      this.synced.delete(uuid);
      this.failedReads.delete(uuid);
    }
    const storageState = storage ? await this.testStorage(storage, retest) : "notConfigured";
    if (storage && storageState === "ok" && !this.hasJustFailed(uuid, storage)) {
      void this.syncInBackground(instance, storage);
    }

    const state = this.store.get(uuid);
    const visible = !!storage && state.location === storage.location;
    const task = this.tasks.get(uuid);
    const ahead = this.queue.position(uuid) ?? 0;
    return {
      storage: storageState,
      component: this.options.component.state,
      // The row of the task stands for the backup it has made, until both change at once.
      backups: visible ? state.backups.filter((v) => v.id !== task?.madeId) : [],
      usedBytes: visible ? state.usedBytes : 0,
      settings: this.settings(uuid),
      leftover: visible && state.leftover,
      // A task reads the list itself and drops what is read in the background.
      reading: storageState === "ok" && !task && this.syncing.has(uuid),
      task: task && {
        kind: task.kind,
        trigger: task.trigger,
        queued: !this.queue.isRunning(uuid),
        ahead,
        phase: task.phase,
        cancellable: this.isCancellable(uuid, task),
        backupId: task.backupId,
        ...task.progress
      },
      lastFailure: state.lastFailure.time ? state.lastFailure : undefined,
      taskError: this.taskErrors.get(uuid),
      unfinished: state.unfinished[0] && {
        time: state.unfinished[0].time,
        backupId: state.unfinished[0].backupId,
        backupTime: state.unfinished[0].backupTime,
        mode: state.unfinished[0].mode,
        items: state.unfinished[0].items
      },
      diskLimitBytes: Math.max(0, Number(instance.config.docker?.maxSpace) || 0) * 1024 ** 3
    };
  }

  private hasJustFailed(uuid: string, storage: BackupStorage) {
    const failed = this.failedReads.get(uuid);
    return failed?.storage === storage && Date.now() - failed.time < FAILED_READ_PAUSE_MS;
  }

  /** Compares the list with the storage once per start, location and refresh. */
  private syncInBackground(instance: Instance, storage: BackupStorage) {
    const uuid = instance.instanceUuid;
    let work = this.syncing.get(uuid);
    if (work) return work;
    if (this.options.component.state !== "ok" || this.queue.isActive(uuid)) return;
    if (this.synced.has(uuid) && !this.isOtherStorage(uuid, storage)) return;
    const revision = this.revisions.get(uuid);
    work = this.listings
      .run(async () => {
        // A task can have started while this waited for its turn. It reads the list itself.
        if (this.queue.isActive(uuid)) return;
        await this.sync({ instance, uuid, storage, task: this.newTask("backup", "manual") });
      })
      .catch((error) => {
        this.logFailure(uuid, "list", error, storage);
        // A task that came in between changed the storage, so this says nothing about it now.
        if (this.revisions.get(uuid) !== revision || this.isRemoved(uuid)) return;
        this.failedReads.set(uuid, { storage, time: Date.now() });
      })
      .finally(() => this.syncing.delete(uuid));
    this.syncing.set(uuid, work);
    return work;
  }

  /** Reads the list and the space after a task that did not wait for them. */
  private async syncAfterTask(instance: Instance) {
    // A reading that the task overtook is dropped, and only one can run at a time.
    await this.syncing.get(instance.instanceUuid);
    const storage = this.options.settings.current;
    if (!storage || this.isShutdown() || this.isRemoved(instance.instanceUuid)) return;
    await this.syncInBackground(instance, storage);
  }

  // ----------------------------------------------------------------- settings

  /** Checks and stores the given fields; the others keep their value. */
  async changeSettings(
    instance: Instance,
    change: { scope?: BackupScope; keep?: number; limitGb?: number }
  ): Promise<{ before: BackupSettings; after: BackupSettings }> {
    this.assertSupported(instance);
    const invalid = () => new BackupRefusedError("invalidSettings");
    const { keep, limitGb } = change;
    if (keep !== undefined && !(Number.isInteger(keep) && keep >= 1 && keep <= MAX_KEEP)) {
      throw invalid();
    }
    if (
      limitGb !== undefined &&
      !(Number.isInteger(limitGb) && limitGb >= 1 && limitGb <= MAX_LIMIT_GB)
    ) {
      throw invalid();
    }
    let scope: BackupScope | undefined;
    if (change.scope !== undefined) {
      const mode = change.scope?.mode;
      if (!["all", "exclude", "include"].includes(mode)) throw invalid();
      scope = { mode, items: mode === "all" ? [] : normalizeItems(change.scope.items) };
      if (mode !== "all" && !scope.items.length) throw new BackupRefusedError("noItems");
      if (encodeTag({ operation: "", trigger: "schedule", scope }).length > MAX_TAG_LENGTH) {
        throw new BackupRefusedError("tooManyItems");
      }
      if (scope.items.length && (await fs.pathExists(instance.absoluteCwdPath()))) {
        const root = await physicalRoot(instance);
        for (const item of scope.items) await checkItemOnDisk(root, item);
      }
    }
    const before = this.settings(instance.instanceUuid);
    this.store.update(instance.instanceUuid, (state) => {
      if (scope) {
        state.scopeMode = scope.mode;
        state.scopeItems = scope.items;
      }
      if (keep !== undefined) state.keep = keep;
      if (limitGb !== undefined) state.limitGb = limitGb;
    });
    return { before, after: this.settings(instance.instanceUuid) };
  }

  private settings(uuid: string): BackupSettings {
    const { scope, keep, limitGb } = effectiveSettings(this.store.get(uuid));
    return { scope, keep, limitGb };
  }

  // -------------------------------------------------------------- running tasks

  private newTask(kind: BackupTaskKind, trigger: BackupTrigger): ActiveTask {
    return {
      kind,
      trigger,
      phase: "preparing",
      progress: {},
      cancellable: kind === "backup" || kind === "restore"
    };
  }

  /** Queues a task and settles when it ended. All failures are recorded here. */
  private enqueue(
    instance: Instance,
    kind: BackupTaskKind,
    run: (ctx: TaskContext) => Promise<void>,
    options: { trigger?: BackupTrigger; maxWaitMs?: number; backupId?: string } = {}
  ): Promise<boolean> {
    const uuid = instance.instanceUuid;
    const task = this.newTask(kind, options.trigger ?? "manual");
    task.backupId = options.backupId;
    this.tasks.set(uuid, task);
    this.taskErrors.delete(uuid);
    this.failedReads.delete(uuid);
    this.revisions.set(uuid, (this.revisions.get(uuid) ?? 0) + 1);
    const work = async (signal: AbortSignal) => {
      const storage = this.options.settings.current;
      // The storage settings can be cleared while the task waits.
      if (!storage) throw new BackupTaskError("storageUnreachable");
      const ctx = { instance, uuid, storage, signal, task };
      try {
        if (kind !== "clear" && kind !== "purge") {
          await this.options.component.settled();
          if (this.options.component.state !== "ok") throw new BackupTaskError("componentMissing");
        }
        const result = await this.testStorage(storage, true);
        if (result !== "ok") throw new BackupTaskError(TEST_REASON[result]);
        await run(ctx);
      } catch (cause: any) {
        // A request to the storage that was cancelled rejects with an error of its own.
        const error = signal.aborted ? new TaskCancelledError() : cause;
        this.logFailure(uuid, kind, error, storage);
        await this.settleFailedTask(ctx, error);
        throw error;
      }
    };
    return this.queue
      .add(uuid, work, { maxWaitMs: options.maxWaitMs })
      .then(() => true)
      .catch((error) => {
        this.recordFailure(uuid, kind, error);
        return false;
      })
      .finally(() => {
        if (this.tasks.get(uuid) === task) this.tasks.delete(uuid);
      });
  }

  /** The daemon is exiting: tasks end early, and nothing may be started any more. */
  isShutdown() {
    return this.shutdownSignal.signal.aborted;
  }

  private logFailure(uuid: string, what: string, error: any, storage?: BackupStorage) {
    if (error instanceof TaskCancelledError) return;
    const cause = error?.cause ? `\n${error.cause}` : "";
    const text = `Backup: ${what} of instance ${uuid} failed: ${error?.message}${cause}`;
    this.log.warn(maskSecrets(text, storage?.secrets ?? []));
  }

  private recordFailure(uuid: string, kind: BackupTaskKind, error: unknown) {
    if (error instanceof TaskCancelledError || this.isShutdown()) return;
    const info = {
      time: Date.now(),
      reason: error instanceof BackupTaskError ? error.code : ("unknown" as BackupFailure),
      file: error instanceof BackupTaskError ? error.file : ""
    };
    if (kind === "backup") this.store.update(uuid, (state) => void (state.lastFailure = info));
    else this.taskErrors.set(uuid, { ...info, kind });
  }

  /** After a failure: note what is left behind and show the list as it really is. */
  private async settleFailedTask(ctx: TaskContext, error: unknown) {
    // After a shutdown the operation stays recorded, and the next start handles it.
    if (this.isShutdown()) return;
    const { uuid } = ctx;
    // Until the list was really read again, below or by the next look at the page.
    this.synced.delete(uuid);
    const operation = this.store.get(uuid).operation;
    if (!operation.kind) return;
    this.store.update(uuid, (state) => {
      if (operation.kind === "backup") state.failedOperations.push(operation.id);
      state.operation = { kind: "", id: "", pid: 0 };
      if (operation.kind !== "restore") state.leftover = true;
    });
    if (error instanceof BackupTaskError && error.code !== "fileUnreadable") {
      if ((await this.testStorage(ctx.storage, true)) !== "ok") return;
    }
    if (this.options.component.state !== "ok") return;
    await this.trySync({ ...ctx, signal: undefined });
  }

  /** Runs one restic command for a task. Rejects unless the exit code is accepted. */
  private async restic(
    ctx: TaskContext,
    args: string[],
    options: Pick<ResticRunOptions, "cwd" | "noLinks" | "stdin" | "onMessage"> & {
      quick?: boolean;
      accept?: number[];
    } = {}
  ): Promise<ResticResult> {
    const { quick, accept = [0], ...rest } = options;
    const signals = [this.shutdownSignal.signal];
    if (ctx.signal) signals.push(ctx.signal);
    const stop = AbortSignal.any(signals);
    const run = () =>
      this.options.runner.run({
        ...rest,
        repository: ctx.storage.repository(ctx.uuid),
        args: ["-o", "s3.bucket-lookup=path", "--pack-size", "4", ...args],
        signal: quick ? AbortSignal.any([stop, AbortSignal.timeout(QUICK_COMMAND_MS)]) : stop,
        onProgress: (progress) => {
          if (!quick) ctx.task.progress = progress;
        },
        onSpawn: (pid) => {
          // Browsing is possible during a task and must not hide the process of the task.
          if (args.includes("--no-lock") || !this.store.get(ctx.uuid).operation.kind) return;
          this.store.update(ctx.uuid, (state) => void (state.operation.pid = pid));
        }
      });
    let result = await run();
    if (result.code === EXIT_LOCKED && args[0] !== "unlock") {
      await this.unlock(ctx);
      result = await run();
    }
    if (!result.cancelled && !result.stalled && accept.includes(result.code!)) return result;

    if (!args.includes("--no-lock")) {
      this.store.update(ctx.uuid, (state) => void (state.needsUnlock = true));
    }
    if (stop.aborted) throw new TaskCancelledError();
    if (result.cancelled) throw new BackupTaskError("storageUnreachable", "", result.stderr);
    if (result.stalled) throw new BackupTaskError("stalled", "", result.stderr);
    throw new BackupTaskError(await this.classify(ctx.storage, result.stderr), "", result.stderr);
  }

  /** Safe: this node is the only user of the repository and runs one task at a time. */
  private async unlock(ctx: TaskContext) {
    await this.restic(ctx, ["unlock", "--remove-all"], { quick: true });
    this.store.update(ctx.uuid, (state) => void (state.needsUnlock = false));
  }

  private async classify(storage: BackupStorage, stderr: string): Promise<BackupFailure> {
    // Nothing to back up: an empty workspace, or one with every file excluded.
    if (EMPTY_TEXT.test(stderr)) return "noSelectedFiles";
    const test = await this.testStorage(storage, true);
    if (test !== "ok") return TEST_REASON[test];
    if (DENIED_TEXT.test(stderr)) return "storageDenied";
    if (UNREACHABLE_TEXT.test(stderr)) return "storageUnreachable";
    return "unknown";
  }

  private begin(ctx: TaskContext, kind: BackupTaskKind, id: string) {
    this.store.update(ctx.uuid, (state) => {
      state.operation = { kind, id, pid: 0 };
      if (kind === "restore") return;
      state.leftover = true;
      this.addDataLocation(state.dataLocations, ctx.storage.location);
    });
    ctx.task.phase = "running";
    ctx.task.progress = {};
  }

  private addDataLocation(locations: string[], location: string) {
    if (!locations.includes(location)) locations.push(location);
  }

  /** Brings the repository into a usable state. Returns whether it exists. */
  private async prepareRepository(ctx: TaskContext) {
    const exists = await ctx.storage.hasRepository(ctx.uuid, ctx.signal).catch((error) => {
      throw new BackupTaskError("storageUnreachable", "", error);
    });
    if (exists && this.store.get(ctx.uuid).needsUnlock) {
      await this.unlock(ctx);
    }
    if (this.isOtherStorage(ctx.uuid, ctx.storage)) await this.sync(ctx);
    return exists;
  }

  private async readRepository(ctx: TaskContext) {
    const { uuid, storage } = ctx;
    let snapshots: any[] | undefined;
    if (await storage.hasRepository(uuid, ctx.signal)) {
      await this.restic(ctx, ["snapshots", "--json", "--no-lock"], {
        quick: true,
        onMessage: (message) => {
          if (Array.isArray(message)) snapshots = message;
        }
      });
      // "No backups" would let the caller remove the whole repository.
      if (!snapshots) throw new BackupTaskError("unknown", "", "restic returned no list of backups");
    }
    return readSnapshots(snapshots ?? [], this.store.get(uuid).failedOperations);
  }

  /**
   * Makes the stored list and the occupied space match the storage (design D8).
   * Returns the snapshots of failed operations that are still there. When only the
   * space cannot be counted, the list is stored all the same; the error is then
   * thrown afterwards, or logged for a caller that does not need the space.
   */
  private async sync(ctx: TaskContext, needsSpace = true) {
    const { uuid, storage } = ctx;
    const revision = this.revisions.get(uuid);
    const { entries, stale } = await this.readRepository(ctx);
    const space = await storage.usedBytes(uuid, ctx.signal).then(
      (bytes) => ({ bytes, error: undefined }),
      (error: unknown) => ({ bytes: undefined, error })
    );
    if (this.revisions.get(uuid) === revision && !this.isRemoved(uuid)) {
      if (space.bytes !== undefined) {
        this.storeList(ctx, entries, stale, space.bytes);
        this.synced.add(uuid);
      } else {
        this.synced.delete(uuid);
        // Nothing at all is known about another storage without backups.
        if (entries.length || !this.isOtherStorage(uuid, storage)) {
          this.storeList(ctx, entries, stale);
        }
      }
    }
    if (space.bytes === undefined) {
      if (needsSpace) throw space.error;
      this.logFailure(uuid, "counting the space", space.error, storage);
    }
    return stale;
  }

  /** For a task that does not depend on the answer. What is missing is read again later. */
  private async trySync(ctx: TaskContext) {
    await this.sync(ctx, false).catch((error) => {
      this.synced.delete(ctx.uuid);
      this.logFailure(ctx.uuid, "list", error, ctx.storage);
    });
  }

  /** Without `usedBytes` the occupied space is not known, and the last value is kept. */
  private storeList(ctx: TaskContext, entries: BackupEntry[], stale: string[], usedBytes?: number) {
    const { uuid, storage } = ctx;
    const hasData = usedBytes === undefined ? entries.length > 0 : usedBytes > 0;
    this.store.update(uuid, (state) => {
      const isOther = this.followStorage(state, storage, (known) =>
        known.length ? entries.some((v) => known.includes(v.id)) : hasData
      );
      if (isOther) state.leftover = hasData;
      state.backups = entries;
      if (stale.length) state.leftover = true;
      if (usedBytes !== undefined) {
        state.usedBytes = usedBytes;
        state.dataLocations = withoutCurrent(state.dataLocations, storage);
      } else if (isOther) {
        state.usedBytes = 0;
        // Makes the next task count again before it relies on the space.
        state.address = "";
      }
      if (hasData) this.addDataLocation(state.dataLocations, storage.location);
    });
  }

  /** The instance can be deleted while the storage answers. */
  private isRemoved(uuid: string) {
    return !!this.host && !this.host.getInstance(uuid);
  }

  /** The stored list belongs to another storage, or its occupied space was never counted. */
  private isOtherStorage(uuid: string, storage: BackupStorage) {
    const { location, address } = this.store.get(uuid);
    return location !== storage.location || address !== storage.address;
  }

  /**
   * Makes the state belong to the given storage. The same bucket and folder at
   * another address can be another server; the known backups tell whether it is.
   * What stayed on the old one is noted. Returns whether it is another storage.
   */
  private followStorage(
    state: InstanceBackupState,
    storage: BackupStorage,
    isThere: (knownIds: string[]) => boolean
  ) {
    const { location, address, usedBytes } = state;
    state.location = storage.location;
    state.address = storage.address;
    if (location !== storage.location) return true;
    if (!address || address === storage.address || !usedBytes) return false;
    if (isThere(state.backups.map((v) => v.id))) return false;
    this.addDataLocation(state.dataLocations, address);
    return true;
  }

  /** Removes backups and everything no remaining backup needs, in one step. */
  private async forget(ctx: TaskContext, ids: string[]) {
    const reclaim = ["--max-unused", "0"];
    if (ids.length) await this.restic(ctx, ["forget", ...ids, "--prune", ...reclaim]);
    else await this.restic(ctx, ["prune", ...reclaim]);
    this.store.update(ctx.uuid, (state) => {
      state.backups = state.backups.filter((v) => !ids.includes(v.id));
      state.leftover = false;
      state.failedOperations = [];
    });
  }

  private finish(ctx: TaskContext) {
    this.store.update(ctx.uuid, (state) => {
      state.operation = { kind: "", id: "", pid: 0 };
    });
  }

  // ------------------------------------------------------------------- backup

  /** Starts a manual backup. Rejects with a refusal, resolves when it is queued. */
  async startBackup(instance: Instance) {
    this.assertSupported(instance);
    await this.requireStorage();
    this.assertIdle(instance);
    const state = this.store.get(instance.instanceUuid);
    if (state.unfinished.length) throw new BackupRefusedError("restoreUnfinished");
    // With leftovers the task first frees them and then decides. It also counts again
    // when the space is not confirmed, for example right after a deletion.
    const isConfirmed = this.synced.has(instance.instanceUuid);
    if (this.limitReached(instance.instanceUuid) && isConfirmed && !state.leftover) {
      throw new BackupRefusedError("limitReached");
    }
    void this.enqueue(instance, "backup", (ctx) => this.runBackup(ctx));
  }

  /**
   * The backup action of a schedule: waits for the end and never rejects. It is
   * skipped, without a failure, where a backup makes no sense (spec instance-schedules).
   */
  async runScheduledBackup(instanceUuid: string) {
    try {
      const instance = this.host?.getInstance(instanceUuid);
      if (!instance) return;
      // "stop, backup, start": the stop action does not wait for the process.
      const deadline = Date.now() + STOPPING_MAX_WAIT_MS;
      const changing = () => [STATUS_STOPPING, STATUS_STARTING].includes(instance.status());
      while (changing() && Date.now() < deadline) await sleep(500);
      if (changing()) throw new BackupRefusedError("instanceBusy");

      this.assertSupported(instance);
      if (!this.options.settings.current || this.isShutdown()) return;
      this.assertIdle(instance);
      if (this.isRestoreUnfinished(instanceUuid)) return;
      await this.enqueue(instance, "backup", (ctx) => this.runBackup(ctx), {
        trigger: "schedule",
        maxWaitMs: this.options.scheduleMaxWaitMs ?? SCHEDULE_MAX_WAIT_MS
      });
    } catch (error: any) {
      if (error instanceof BackupRefusedError) {
        this.log.info(`Backup: scheduled backup of ${instanceUuid} skipped: ${error.message}`);
      } else {
        this.logFailure(instanceUuid, "scheduled backup", error, this.options.settings.current);
      }
    }
  }

  private limitReached(uuid: string) {
    const state = this.store.get(uuid);
    if (state.location !== this.options.settings.current?.location) return false;
    return state.usedBytes >= effectiveSettings(state).limitBytes;
  }

  /** The files to back up as restic arguments, checked against the disk. */
  private async backupSource(instance: Instance, scope: BackupScope) {
    const missing = () => new BackupTaskError("noSelectedFiles");
    const root = await physicalRoot(instance).catch(() => {
      throw missing();
    });
    const existing: string[] = [];
    for (const item of scope.items) {
      try {
        assertRelativePath(item);
        if (await checkItemOnDisk(root, item)) existing.push(item);
      } catch (error) {
        throw new BackupTaskError("fileUnreadable", item, error);
      }
    }
    if (scope.mode === "include") {
      if (!existing.length) throw missing();
      return {
        root,
        // Only what is really in the backup: a restore must not delete an item
        // that did not exist yet.
        scope: { mode: scope.mode, items: existing },
        args: ["--files-from-raw", "-"],
        stdin: Buffer.from(existing.map((item) => `${item}\0`).join(""))
      };
    }
    const excludes = scope.items.flatMap((item) => [
      "--exclude",
      escapePattern(path.join(root, item))
    ]);
    return { root, scope, args: [...excludes, "."], stdin: undefined };
  }

  /** Frees what failed backups left behind. Returns whether the repository still exists. */
  private async reclaimLeftovers(ctx: TaskContext) {
    const { entries, stale } = await this.readRepository(ctx);
    // Part of a backup: when the daemon dies here, that backup has failed.
    this.begin(ctx, "backup", "reclaim");
    ctx.task.phase = "preparing";
    if (entries.length) await this.forget(ctx, stale);
    else await this.deleteEverything(ctx);
    await this.sync(ctx);
    this.finish(ctx);
    return entries.length > 0;
  }

  private async runBackup(ctx: TaskContext) {
    const { uuid, instance, storage, task } = ctx;
    let exists = await this.prepareRepository(ctx);
    // The space may not have been counted since backups were deleted.
    if (this.limitReached(uuid) && !this.synced.has(uuid)) await this.trySync(ctx);
    if (this.limitReached(uuid) && this.store.get(uuid).leftover) {
      exists = await this.reclaimLeftovers(ctx);
    }
    if (this.limitReached(uuid)) throw new BackupTaskError("limitReached");
    const { scope, keep } = effectiveSettings(this.store.get(uuid));
    const source = await this.backupSource(instance, scope);
    const hadLeftover = this.store.get(uuid).leftover;
    if (!exists) {
      this.begin(ctx, "backup", "init");
      await this.restic(ctx, ["init"], { quick: true });
    }

    let entry: BackupEntry | undefined;
    let addedBytes = 0;
    let partial = false;
    for (let attempt = 1; !entry; attempt++) {
      const operation = randomBytes(8).toString("hex");
      this.begin(ctx, "backup", operation);
      const tag = encodeTag({ operation, trigger: task.trigger, scope: source.scope });
      let summary: any;
      const result = await this.restic(
        ctx,
        // The fixed host lets a recreated container find the previous backup.
        ["backup", "--json", "--host", "mcsmanager", "--group-by", "host", "--tag", tag].concat(
          source.args
        ),
        {
          cwd: source.root,
          noLinks: true,
          stdin: source.stdin,
          accept: [0, 3],
          onMessage: (message) => {
            if (message.message_type === "summary") summary = message;
          }
        }
      );
      if (result.code === 0) {
        entry = readSummary(summary, { trigger: task.trigger, scope: source.scope });
        if (!entry) throw new BackupTaskError("unknown", "", result.stderr);
        addedBytes = Number(summary.data_added_packed) || 0;
        break;
      }
      // Exit code 3: a file could not be read, and restic made a snapshot anyway.
      partial = true;
      if (attempt < 2) {
        this.store.update(uuid, (state) => void state.failedOperations.push(operation));
        continue;
      }
      const file = this.unreadableFile(source.root, result.stderr);
      throw new BackupTaskError("fileUnreadable", file, result.stderr);
    }

    // From here on the backup is safe. Whatever happens now must not lose it, so it is
    // in the list before the storage is read again. The space is close to the real one.
    const made = entry;
    task.madeId = made.id;
    task.phase = "cleanup";
    task.cancellable = false;
    task.progress = {};
    this.store.update(uuid, (state) => {
      state.operation = { kind: "delete", id: "", pid: 0 };
      state.lastFailure = { time: 0, reason: "", file: "" };
      state.leftover = hadLeftover || partial;
      state.backups = [made, ...state.backups];
      state.usedBytes += addedBytes;
    });
    /** Data that should not be there any more, as far as it is known. */
    const isToClean = (surplus: number) => surplus > 0 || this.store.get(uuid).leftover;
    let unclean = isToClean(this.store.get(uuid).backups.length - keep);
    try {
      const stale = await this.sync(ctx, false);
      const { backups } = this.store.get(uuid);
      const surplus = [...backups.slice(keep).map((v) => v.id), ...stale];
      unclean = isToClean(surplus.length);
      if (unclean) {
        await this.forget(ctx, surplus);
        unclean = false;
        await this.sync(ctx, false);
      }
    } catch (error: any) {
      if (this.isShutdown()) throw error;
      this.log.warn(
        maskSecrets(
          `Backup: cleaning up old backups of ${uuid} failed: ${error?.message}\n${error?.cause ?? ""}`,
          storage.secrets
        )
      );
      // Only a list that could not be read is no reason to clean up next time.
      if (unclean) this.store.update(uuid, (state) => void (state.leftover = true));
      // The list and the space are not confirmed by the storage yet.
      this.synced.delete(uuid);
    }
    this.finish(ctx);
  }

  /** The file that made restic report exit code 3, relative to the workspace. */
  private unreadableFile(root: string, stderr: string) {
    const errors = parseItemErrors(stderr);
    // Files that were deleted meanwhile are reported too but are not the reason.
    const relevant = errors.filter((v) => !DISAPPEARED_TEXT.test(v.message));
    const { item = "" } = (relevant.length ? relevant : errors).at(-1) ?? {};
    return path.isAbsolute(item) ? path.relative(root, item).split(path.sep).join("/") : item;
  }

  // ------------------------------------------------------------------ restore

  async startRestore(instance: Instance, request: RestoreRequest) {
    this.assertSupported(instance);
    if (!["exact", "keep"].includes(request.mode)) throw new BackupRefusedError("invalidSettings");
    const items = normalizeItems(request.items);
    await this.requireStorage();
    this.assertIdle(instance);
    if (instance.status() !== STATUS_STOP) throw new BackupRefusedError("instanceRunning");
    if (instance.asynchronousTask) throw new BackupRefusedError("instanceBusy");
    const entry = this.entry(instance.instanceUuid, request.backupId);
    const area = restoreArea(entry, items);
    // Nothing of the selection was backed up. Without a filter restic restores everything.
    if (!area.include.length) throw new BackupRefusedError("noItems");
    if (Buffer.byteLength(restoreFilters(area).join("\0")) > MAX_RESTORE_ARGUMENT_BYTES) {
      throw new BackupRefusedError("tooManyItems");
    }

    // Busy from here on, so nothing can start while the last checks run.
    const release = occupy(instance);
    try {
      if (instance.config.processType === "docker") {
        if (await this.options.isContainerRunning(instance.instanceUuid)) {
          throw new BackupRefusedError("containerRunning");
        }
      }
      await this.checkRestoreTarget(instance, area, request.mode);
      this.assertNotActive(instance);
    } catch (error) {
      release();
      throw error;
    }
    void this.enqueue(instance, "restore", (ctx) =>
      this.runRestore(ctx, entry, area, { ...request, items })
    ).finally(release);
    return { backupTime: entry.time };
  }

  private assertNotActive(instance: Instance) {
    if (this.queue.isActive(instance.instanceUuid)) throw new BackupRefusedError("taskActive");
  }

  /** Refuses a restore that could reach outside the workspace or into another instance. */
  private async checkRestoreTarget(instance: Instance, area: RestoreArea, mode: RestoreMode) {
    await fs.mkdirs(instance.absoluteCwdPath());
    const root = await physicalRoot(instance);
    for (const item of area.include) {
      if (item) await checkItemOnDisk(root, item);
    }
    if (mode !== "exact") return root;
    for (const other of this.host?.getInstances() ?? []) {
      if (other.instanceUuid === instance.instanceUuid) continue;
      const target = await physicalRoot(other).catch(() => undefined);
      if (target && areaContains(root, area, target)) {
        throw new BackupRefusedError("nestedInstance", other.config.nickname);
      }
    }
    return root;
  }

  /** Selected items must be in the backup, or "exact" would delete them. */
  private async assertItemsInBackup(ctx: TaskContext, backupId: string, items: string[]) {
    if (!items.length) return;
    const wanted = new Set(items);
    const folders = new Set(items.map((item) => `/${path.posix.dirname(`/${item}`).slice(1)}`));
    await this.restic(ctx, ["ls", "--json", "--no-lock", backupId, ...folders], {
      onMessage: (message) => {
        if (typeof message.path === "string") wanted.delete(message.path.slice(1));
      }
    });
    if (wanted.size) throw new BackupTaskError("noSelectedFiles", [...wanted][0]);
  }

  private async runRestore(
    ctx: TaskContext,
    entry: BackupEntry,
    area: RestoreArea,
    request: RestoreRequest
  ) {
    const { uuid, instance } = ctx;
    if (!(await this.prepareRepository(ctx))) throw new BackupTaskError("backupNotFound");
    await this.assertItemsInBackup(ctx, entry.id, request.items);
    const root = await this.checkRestoreTarget(instance, area, request.mode).catch((error) => {
      if (!(error instanceof BackupRefusedError)) throw error;
      // The workspace changed while the restore was waiting.
      throw new BackupTaskError(error.code as BackupFailure, error.detail);
    });
    if (ctx.signal?.aborted) throw new TaskCancelledError();

    // Written to disk before restic starts, so not even a crash loses the mark (design D9).
    const previous = this.store.get(uuid).unfinished[0];
    const open = previous?.areas.filter((other) => !covers(area, other)) ?? [];
    this.begin(ctx, "restore", entry.id);
    this.store.update(uuid, (state) => {
      const mark = {
        backupId: entry.id,
        backupTime: entry.time,
        mode: request.mode,
        items: request.items
      };
      // What the user should repeat is the restore that is still open, if there is one.
      state.unfinished = [
        { ...(open.length ? previous : mark), time: Date.now(), areas: [...open, area] }
      ];
    });
    await this.restic(ctx, [
      "restore",
      entry.id,
      "--json",
      "--target",
      root,
      ...(request.mode === "exact" ? ["--delete"] : []),
      ...restoreFilters(area)
    ]);
    this.store.update(uuid, (state) => {
      state.unfinished = open.length ? [{ ...previous, areas: open }] : [];
      state.operation = { kind: "", id: "", pid: 0 };
    });
  }

  dismissUnfinished(instance: Instance) {
    this.assertSupported(instance);
    this.assertNotActive(instance);
    this.store.update(instance.instanceUuid, (state) => void (state.unfinished = []));
  }

  // ----------------------------------------------------------------- deletion

  async startDelete(instance: Instance, backupId: string) {
    this.assertSupported(instance);
    await this.requireStorage();
    this.assertIdle(instance);
    const entry = this.entry(instance.instanceUuid, backupId);
    void this.enqueue(instance, "delete", (ctx) => this.runDelete(ctx, entry.id), {
      backupId: entry.id
    }).then((done) => (done ? this.syncAfterTask(instance) : undefined));
    return { backupTime: entry.time };
  }

  private async runDelete(ctx: TaskContext, backupId: string) {
    const { uuid } = ctx;
    if (await this.prepareRepository(ctx)) {
      const { entries, stale } = await this.readRepository(ctx);
      this.begin(ctx, "delete", backupId);
      if (entries.every((v) => v.id === backupId)) {
        // The last one: remove the whole repository, which restic itself cannot do.
        await this.deleteEverything(ctx);
      } else {
        const found = entries.some((v) => v.id === backupId);
        await this.forget(ctx, [...(found ? [backupId] : []), ...stale]);
      }
    }
    // From here on the backup is gone, and the task ends at once. The list and the space
    // are read afterwards, which can take long, see syncAfterTask().
    this.synced.delete(uuid);
    this.store.update(uuid, (state) => {
      state.backups = state.backups.filter((v) => v.id !== backupId);
    });
    this.finish(ctx);
    this.forgetListings(uuid);
  }

  private async deleteEverything(ctx: TaskContext) {
    const { uuid, storage, signal } = ctx;
    let isThere = true;
    try {
      // Nothing to delete at a new address: the known backups are on the old server.
      if (this.isMoved(uuid, storage)) isThere = (await storage.usedBytes(uuid, signal)) > 0;
      await storage.deleteAll(uuid, signal);
    } catch (error) {
      if (signal?.aborted) throw new TaskCancelledError();
      const reason = await this.classify(storage, String(error));
      throw new BackupTaskError(reason, "", error);
    }
    this.store.update(uuid, (state) => {
      this.followStorage(state, storage, () => isThere);
      state.backups = [];
      state.usedBytes = 0;
      state.leftover = false;
      state.needsUnlock = false;
      state.failedOperations = [];
      state.dataLocations = withoutCurrent(state.dataLocations, storage);
    });
  }

  private async runDeleteAll(ctx: TaskContext) {
    this.begin(ctx, ctx.task.kind, "");
    await this.deleteEverything(ctx);
    this.finish(ctx);
    this.forgetListings(ctx.uuid);
  }

  /** Deletes all backups of an instance that itself is kept. */
  async startClear(instance: Instance) {
    this.assertSupported(instance);
    await this.requireStorage(false);
    this.assertIdle(instance);
    void this.enqueue(instance, "clear", (ctx) => this.runDeleteAll(ctx));
  }

  /** What the confirmation of an instance deletion has to say. */
  async summary(instances: Instance[]): Promise<IBackupSummary> {
    const storage = this.options.settings.current;
    const result = storage ? await this.testStorage(storage, true) : "notConfigured";
    if (storage && result === "ok") await this.followAddress(instances, storage);
    return {
      storage: result,
      instances: instances.map(({ instanceUuid }) => {
        const { location, backups, dataLocations } = this.store.get(instanceUuid);
        const inStorage = this.hasData(instanceUuid);
        return {
          instanceUuid,
          backups: inStorage && location === storage?.location ? backups.length : 0,
          inStorage,
          elsewhere:
            dataLocations.some((v) => v !== "*" && v !== storage?.location) ||
            // Not known yet: say it rather than promise that nothing remains.
            (!!storage && inStorage && this.isMoved(instanceUuid, storage))
        };
      })
    };
  }

  /** Finds out whether the data of the instances is still there after the address changed. */
  private async followAddress(instances: Instance[], storage: BackupStorage) {
    const moved = instances.filter((v) => this.isMoved(v.instanceUuid, storage));
    const syncs = moved.map((instance) => this.syncInBackground(instance, storage));
    await Promise.race([Promise.all(syncs), sleep(SUMMARY_WAIT_MS)]);
  }

  /** The storage has the same names at another address, and nobody looked there yet. */
  private isMoved(uuid: string, storage: BackupStorage) {
    const { location, address } = this.store.get(uuid);
    return location === storage.location && !!address && address !== storage.address;
  }

  private hasData(uuid: string) {
    const storage = this.options.settings.current;
    if (!storage) return false;
    const { dataLocations } = this.store.get(uuid);
    return dataLocations.includes(storage.location) || dataLocations.includes("*");
  }

  /**
   * First step of deleting an instance (design D11): whether it can be removed
   * now, has to wait for its backups to be deleted, or must be kept.
   */
  async prepareInstanceDeletion(
    instance: Instance
  ): Promise<{ action: "remove" | "purge" } | { action: "refuse"; reason: BackupRefusal }> {
    const uuid = instance.instanceUuid;
    if (this.queue.isActive(uuid)) return { action: "refuse", reason: "taskActive" };
    this.purged.get(uuid)?.();
    if (!this.hasData(uuid)) return { action: "remove" };
    try {
      await this.requireStorage(false);
      this.assertIdle(instance);
      if (instance.status() !== STATUS_STOP) throw new BackupRefusedError("instanceRunning");
    } catch (error) {
      if (!(error instanceof BackupRefusedError)) throw error;
      return { action: "refuse", reason: error.code };
    }
    const release = occupy(instance);
    this.purges.set(uuid, { state: "running" });
    void this.enqueue(instance, "purge", (ctx) => this.runDeleteAll(ctx))
      .then((done) => {
        if (done && !this.isShutdown()) return this.holdPurged(uuid, release);
        const reason = this.taskErrors.get(uuid)?.reason ?? "unknown";
        this.purges.set(uuid, { state: "failed", reason });
        release();
      });
    return { action: "purge" };
  }

  /**
   * Keeps an instance busy between the two steps of its deletion. Otherwise it
   * could be started, and the second step would remove it at some later stop.
   */
  private holdPurged(uuid: string, release: () => void) {
    this.purges.set(uuid, { state: "done" });
    const end = () => {
      clearTimeout(timer);
      this.purged.delete(uuid);
      this.purges.delete(uuid);
      release();
    };
    const timer = setTimeout(() => {
      this.log.warn(`Backup: instance ${uuid} was kept, the panel did not finish its deletion`);
      end();
    }, this.options.purgedHoldMs ?? PURGED_HOLD_MS);
    timer.unref();
    this.purged.set(uuid, end);
  }

  purgeStatus(instanceUuid: string): IBackupPurgeStatus {
    return this.purges.get(instanceUuid) ?? { state: "none" };
  }

  /** Forgets everything about an instance that has been removed. */
  instanceRemoved(instanceUuid: string) {
    this.store.remove(instanceUuid);
    this.purges.delete(instanceUuid);
    this.taskErrors.delete(instanceUuid);
    this.synced.delete(instanceUuid);
    this.failedReads.delete(instanceUuid);
    this.listRefreshed.delete(instanceUuid);
    this.revisions.delete(instanceUuid);
    this.forgetListings(instanceUuid);
  }

  /** Ends the task of an instance on request of a user. */
  cancel(instance: Instance) {
    const uuid = instance.instanceUuid;
    const task = this.tasks.get(uuid);
    if (!task) return;
    if (!this.isCancellable(uuid, task)) throw new BackupRefusedError("cannotCancel");
    this.queue.cancel(uuid);
  }

  /** Every waiting task, except the first step of deleting an instance. */
  private isCancellable(uuid: string, task: ActiveTask) {
    return task.cancellable || (task.kind !== "purge" && !this.queue.isRunning(uuid));
  }

  // ----------------------------------------------------------------- browsing

  private forgetListings(uuid: string) {
    for (const key of this.listingCache.keys()) {
      if (key.startsWith(`${uuid}\0`)) this.listingCache.delete(key);
    }
  }

  /** One page of a folder in a backup, folders first. */
  async listFiles(instance: Instance, backupId: string, folder: string, page: number) {
    this.assertSupported(instance);
    if (folder !== "") assertRelativePath(folder);
    const storage = await this.requireStorage();
    const uuid = instance.instanceUuid;
    const entry = this.entry(uuid, backupId);
    // A backup never changes, so a folder is read once for all of its pages.
    const key = [uuid, entry.id, folder].join("\0");
    let files = this.listingCache.get(key);
    if (!files) {
      const ctx = { instance, uuid, storage, task: this.newTask("backup", "manual") };
      files = await this.listings.run(() => this.readFolder(ctx, entry.id, folder));
      this.listingCache.set(key, files);
      if (this.listingCache.size > LISTING_CACHE_SIZE) {
        this.listingCache.delete(this.listingCache.keys().next().value!);
      }
    }
    const start = (Math.max(1, Math.floor(page) || 1) - 1) * LISTING_PAGE_SIZE;
    return {
      total: files.length,
      pageSize: LISTING_PAGE_SIZE,
      items: files.slice(start, start + LISTING_PAGE_SIZE)
    };
  }

  private async readFolder(ctx: TaskContext, backupId: string, folder: string) {
    const files: BackupFile[] = [];
    const prefix = folder ? `/${folder}/` : "/";
    await this.restic(ctx, ["ls", "--json", "--no-lock", backupId, `/${folder}`], {
      quick: true,
      onMessage: (node) => {
        const file = node.message_type === "node" ? String(node.path) : "";
        if (!file.startsWith(prefix) || file.length === prefix.length) return;
        const name = file.slice(prefix.length);
        if (name.includes("/")) return;
        files.push({
          name,
          type: ["dir", "file", "symlink"].includes(node.type) ? node.type : "other",
          size: Number(node.size) || 0,
          time: Date.parse(node.mtime) || 0
        });
      }
    });
    const rank = (file: BackupFile) => (file.type === "dir" ? 0 : 1);
    return files.sort(
      (a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    );
  }

  // --------------------------------------------------------- start and shutdown

  retryComponentDownload() {
    void this.options.component.start();
  }

  /** Handles what the previous run left behind (design D16). Call before instances start. */
  recover() {
    for (const uuid of this.store.list()) {
      try {
        this.recoverInstance(uuid);
      } catch (error: any) {
        // For example a full disk. That must not keep the daemon from starting.
        this.log.error(`Backup: cannot recover the state of ${uuid}: ${error?.message}`);
      }
    }
  }

  private recoverInstance(uuid: string) {
    const { operation } = this.store.get(uuid);
    if (!operation.kind) return;
    this.log.warn(`Backup: ${operation.kind} of instance ${uuid} was interrupted`);
    this.endLeftoverProcess(operation.pid);
    this.store.update(uuid, (state) => {
      state.needsUnlock = true;
      if (operation.kind !== "restore") state.leftover = true;
      if (operation.kind === "backup") {
        state.failedOperations.push(operation.id);
        const reason: BackupFailure = "nodeRestarted";
        state.lastFailure = { time: Date.now(), reason, file: "" };
      }
      state.operation = { kind: "", id: "", pid: 0 };
    });
  }

  private endLeftoverProcess(pid: number) {
    if (!(pid > 0) || process.platform !== "linux") return;
    try {
      // The number may belong to another process by now.
      const command = fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0");
      if (command.includes(this.options.component.file)) process.kill(pid, "SIGKILL");
    } catch {
      // It already ended.
    }
  }

  /** Ends all tasks before the daemon exits. Safe to call more than once. */
  async shutdown() {
    this.shutdownSignal.abort();
    this.queue.close();
    const deadline = Date.now() + SHUTDOWN_WAIT_MS;
    while (this.tasks.size && Date.now() < deadline) await sleep(50);
    // The shutdown of the instances waits for busy ones.
    for (const release of [...this.purged.values()]) release();
  }
}
