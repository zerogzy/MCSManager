import StorageSubsystem from "../../common/system_storage";
import type { RestoreArea } from "./paths";

const CATEGORY = "InstanceBackup";

export const DEFAULT_KEEP = 8;
export const MAX_KEEP = 100;
/** Default storage limit per instance. Deliberately not a panel setting. */
export const DEFAULT_LIMIT_GB = 50;
export const GB = 1024 * 1024 * 1024;

export type BackupScopeMode = "all" | "exclude" | "include";
export type BackupTrigger = "manual" | "schedule";
/** "exact" makes the area identical to the backup, "keep" leaves extra files. */
export type RestoreMode = "exact" | "keep";
export type BackupTaskKind = "backup" | "restore" | "delete" | "clear" | "purge";

export interface BackupScope {
  mode: BackupScopeMode;
  items: string[];
}

export interface BackupEntry {
  /** restic snapshot ID */
  id: string;
  time: number;
  trigger: BackupTrigger;
  /** Size and number of the files, not the space they need in the storage. */
  size: number;
  files: number;
  scope: BackupScope;
}

export interface UnfinishedRestore {
  time: number;
  /** What to offer for "restore again". */
  backupId: string;
  backupTime: number;
  mode: RestoreMode;
  /** Empty for a whole restore. */
  items: string[];
  /** Everything that has to be restored before the mark is removed. */
  areas: RestoreArea[];
}

/** Backup state of one instance (design D8). No field may default to null. */
export class InstanceBackupState {
  scopeMode: BackupScopeMode = "all";
  scopeItems: string[] = [];
  keep = DEFAULT_KEEP;
  /** 0 means the default in code. */
  limitGb = 0;

  /** Bucket and folder that `backups` and `usedBytes` belong to. */
  location = "";
  /** The same with the server, to notice another one with the same names. */
  address = "";
  backups: BackupEntry[] = [];
  usedBytes = 0;
  /** Failed or cancelled backups left data that the next task reclaims. */
  leftover = false;
  /** The previous task on the repository ended abnormally and may have left a lock. */
  needsUnlock = false;
  /** Operations whose snapshots must not appear as backups. */
  failedOperations: string[] = [];
  /** Locations that hold data of this instance; "*" when that is not known. */
  dataLocations: string[] = [];

  lastFailure = { time: 0, reason: "", file: "" };
  /** At most one element; an empty list means nothing is unfinished. */
  unfinished: UnfinishedRestore[] = [];
  /** The operation that is writing, to recover after a crash. Kind "" for none. */
  operation = { kind: "" as BackupTaskKind | "", id: "", pid: 0 };
}

export interface EffectiveSettings {
  scope: BackupScope;
  keep: number;
  limitGb: number;
  limitBytes: number;
}

function isIntegerBetween(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/** The settings of an instance with every default filled in. */
export function effectiveSettings(state: InstanceBackupState): EffectiveSettings {
  const limitGb = state.limitGb > 0 ? state.limitGb : DEFAULT_LIMIT_GB;
  return {
    scope: { mode: state.scopeMode, items: state.scopeMode === "all" ? [] : state.scopeItems },
    keep: isIntegerBetween(state.keep, 1, MAX_KEEP) ? state.keep : DEFAULT_KEEP,
    limitGb,
    limitBytes: limitGb * GB
  };
}

export class InstanceBackupStore {
  private readonly cache = new Map<string, InstanceBackupState>();

  get(instanceUuid: string): Readonly<InstanceBackupState> {
    let state = this.cache.get(instanceUuid);
    if (!state) {
      state = this.load(instanceUuid);
      this.cache.set(instanceUuid, state);
    }
    return state;
  }

  private load(instanceUuid: string) {
    if (!StorageSubsystem.fileExists(`${CATEGORY}/${instanceUuid}.json`)) {
      return new InstanceBackupState();
    }
    const damaged = () => {
      // Settings and list are lost, but the storage may still hold backups.
      const state = new InstanceBackupState();
      state.dataLocations = ["*"];
      return state;
    };
    try {
      const state: InstanceBackupState | null = StorageSubsystem.load(
        CATEGORY,
        InstanceBackupState,
        instanceUuid
      );
      if (!state) return damaged();
      const lists = [
        state.scopeItems,
        state.backups,
        state.failedOperations,
        state.dataLocations,
        state.unfinished
      ];
      return lists.every(Array.isArray) ? state : damaged();
    } catch {
      return damaged();
    }
  }

  /** Changes the state and writes it to disk before returning. */
  update(instanceUuid: string, change: (state: InstanceBackupState) => void) {
    const next = structuredClone(this.get(instanceUuid)) as InstanceBackupState;
    change(next);
    StorageSubsystem.store(CATEGORY, instanceUuid, next);
    this.cache.set(instanceUuid, next);
    return next;
  }

  remove(instanceUuid: string) {
    this.cache.delete(instanceUuid);
    StorageSubsystem.delete(CATEGORY, instanceUuid);
  }

  list() {
    return StorageSubsystem.list(CATEGORY);
  }
}
