// Reasons travel as codes to the panel and the browser; the frontend holds the
// texts (design D13). The raw error text goes to the node log only.

/** Why a request was refused. Nothing has been changed when one is returned. */
export type BackupRefusal =
  | "unsupportedInstance"
  | "notConfigured"
  | "componentMissing"
  | "storageUnreachable"
  | "storageDenied"
  | "taskActive"
  | "instanceBusy"
  | "instanceRunning"
  | "containerRunning"
  | "restoreUnfinished"
  | "limitReached"
  | "backupNotFound"
  | "invalidPath"
  | "pathThroughLink"
  | "invalidSettings"
  | "noItems"
  | "tooManyItems"
  | "nestedInstance"
  | "cannotCancel"
  | "shuttingDown";

/** Why a task that had been accepted failed. */
export type BackupFailure =
  | "limitReached"
  | "storageUnreachable"
  | "storageDenied"
  | "stalled"
  | "nodeRestarted"
  | "fileUnreadable"
  | "noSelectedFiles"
  | "queueTimeout"
  | "componentMissing"
  // Restore only: found by the checks right before writing.
  | "pathThroughLink"
  | "nestedInstance"
  | "backupNotFound"
  | "unknown";

export class BackupRefusedError extends Error {
  constructor(
    public readonly code: BackupRefusal,
    public readonly detail = ""
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

export class BackupTaskError extends Error {
  constructor(
    public readonly code: BackupFailure,
    public readonly file = "",
    cause?: unknown
  ) {
    super(file ? `${code}: ${file}` : code, { cause });
  }
}
