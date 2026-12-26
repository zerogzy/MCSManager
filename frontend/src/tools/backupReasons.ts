import { t } from "@/lang/i18n";

// Texts for the reason codes of the node (daemon/src/service/backup/reasons.ts)
// and the panel. Functions, because the language is known only at run time.

const REFUSALS: Record<string, (detail: string) => string> = {
  unsupportedInstance: () => t("TXT_CODE_backup.unsupportedInstance"),
  notConfigured: () => t("TXT_CODE_backupReason.notConfigured"),
  componentMissing: () => t("TXT_CODE_backupReason.componentMissing"),
  storageUnreachable: () => t("TXT_CODE_backupReason.storageUnreachable"),
  storageDenied: () => t("TXT_CODE_backupReason.storageDenied"),
  taskActive: () => t("TXT_CODE_backupReason.taskActive"),
  instanceBusy: () => t("TXT_CODE_backupReason.instanceBusy"),
  instanceRunning: () => t("TXT_CODE_backupReason.instanceRunning"),
  containerRunning: () => t("TXT_CODE_backupReason.containerRunning"),
  restoreUnfinished: () => t("TXT_CODE_backupReason.restoreUnfinished"),
  limitReached: () => t("TXT_CODE_backupReason.limitReached"),
  backupNotFound: () => t("TXT_CODE_backupReason.backupNotFound"),
  invalidPath: (item) => t("TXT_CODE_backupReason.invalidPath", { item }),
  pathThroughLink: (item) => t("TXT_CODE_backupReason.pathThroughLink", { item }),
  invalidSettings: () => t("TXT_CODE_backupReason.invalidSettings"),
  noItems: () => t("TXT_CODE_backupReason.noItems"),
  tooManyItems: () => t("TXT_CODE_backupReason.tooManyItems"),
  nestedInstance: (name) => t("TXT_CODE_backupReason.nestedInstance", { name }),
  cannotCancel: () => t("TXT_CODE_backupReason.cannotCancel"),
  shuttingDown: () => t("TXT_CODE_backupReason.shuttingDown"),
  nodeOffline: () => t("TXT_CODE_instanceTrend.nodeOffline"),
  nodeOutdated: () => t("TXT_CODE_backup.nodeOutdated")
};

const FAILURES: Record<string, (file: string) => string> = {
  limitReached: () => t("TXT_CODE_backupReason.limitReachedShort"),
  storageUnreachable: REFUSALS.storageUnreachable,
  storageDenied: REFUSALS.storageDenied,
  stalled: () => t("TXT_CODE_backupReason.stalled"),
  nodeRestarted: () => t("TXT_CODE_backupReason.nodeRestarted"),
  fileUnreadable: (file) => t("TXT_CODE_backupReason.fileUnreadable", { file }),
  noSelectedFiles: () => t("TXT_CODE_backupReason.noSelectedFiles"),
  queueTimeout: () => t("TXT_CODE_backupReason.queueTimeout"),
  componentMissing: REFUSALS.componentMissing,
  pathThroughLink: REFUSALS.pathThroughLink,
  nestedInstance: REFUSALS.nestedInstance,
  backupNotFound: REFUSALS.backupNotFound,
  unknown: () => t("TXT_CODE_backupReason.unknown")
};

/** Why a request was refused. */
export function refusalText(code: string, detail = ""): string {
  return (REFUSALS[code] ?? FAILURES.unknown)(detail);
}

/** Why a task failed. */
export function failureText(reason: string, file = ""): string {
  return (FAILURES[reason] ?? FAILURES.unknown)(file);
}

/** What is wrong with the storage, or empty. */
export function storageProblem(storage: IBackupStatus["storage"]): string {
  switch (storage) {
    case "ok":
      return "";
    case "notConfigured":
      return refusalText("notConfigured");
    case "unreachable":
      return refusalText("storageUnreachable");
    case "denied":
      return refusalText("storageDenied");
    case "noBucket":
      return t("TXT_CODE_backupReason.noBucket");
  }
}
