import type { BackupEntry, BackupScope, BackupTrigger } from "./state_store";

// What the daemon needs to know about a backup travels with it as one restic tag,
// so the list can be rebuilt from the storage alone. The snapshot's own `paths`
// and `excludes` are absolute and useless after the workspace moved.
// base64url, because restic splits tags at commas.

const PREFIX = "mcsm:";

/** Longer scopes are refused: one process argument is limited to 128 KiB on Linux. */
export const MAX_TAG_LENGTH = 100 * 1024;

export interface BackupTag {
  operation: string;
  trigger: BackupTrigger;
  scope: BackupScope;
}

export function encodeTag({ operation, trigger, scope }: BackupTag) {
  const json = JSON.stringify({ o: operation, t: trigger, m: scope.mode, i: scope.items });
  return PREFIX + Buffer.from(json).toString("base64url");
}

function decodeTag(tags: unknown): BackupTag | undefined {
  if (!Array.isArray(tags)) return undefined;
  const tag = tags.find((v) => typeof v === "string" && v.startsWith(PREFIX));
  if (!tag) return undefined;
  try {
    const json = JSON.parse(Buffer.from(tag.slice(PREFIX.length), "base64url").toString("utf-8"));
    if (!["all", "exclude", "include"].includes(json.m) || !Array.isArray(json.i)) return undefined;
    return {
      operation: String(json.o),
      trigger: json.t === "schedule" ? "schedule" : "manual",
      scope: { mode: json.m, items: json.i.map(String) }
    };
  } catch {
    return undefined;
  }
}

/** The backup restic has just made, from the last message of `restic backup --json`. */
export function readSummary(
  summary: any,
  { trigger, scope }: Pick<BackupTag, "trigger" | "scope">
): BackupEntry | undefined {
  if (typeof summary?.snapshot_id !== "string" || !summary.snapshot_id) return undefined;
  return {
    id: summary.snapshot_id,
    time: Date.parse(summary.backup_start) || Date.now(),
    trigger,
    size: Number(summary.total_bytes_processed) || 0,
    files: Number(summary.total_files_processed) || 0,
    scope
  };
}

/**
 * Turns `restic snapshots --json` into the list of backups, newest first.
 * `stale` holds the snapshots of failed operations, which must be removed.
 * Snapshots without our tag were not made by a daemon and are ignored.
 */
export function readSnapshots(snapshots: any[], failedOperations: string[]) {
  const entries: BackupEntry[] = [];
  const stale: string[] = [];
  for (const snapshot of snapshots) {
    const tag = decodeTag(snapshot?.tags);
    if (!tag || typeof snapshot.id !== "string") continue;
    if (failedOperations.includes(tag.operation)) {
      stale.push(snapshot.id);
      continue;
    }
    entries.push({
      id: snapshot.id,
      time: Date.parse(snapshot.time) || 0,
      trigger: tag.trigger,
      size: Number(snapshot.summary?.total_bytes_processed) || 0,
      files: Number(snapshot.summary?.total_files_processed) || 0,
      scope: tag.scope
    });
  }
  entries.sort((a, b) => b.time - a.time);
  return { entries, stale };
}
