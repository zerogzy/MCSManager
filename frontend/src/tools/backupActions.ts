import { t } from "@/lang/i18n";
import { refusalText, storageProblem } from "@/tools/backupReasons";
import { INSTANCE_STATUS_CODE } from "@/types/const";

export type BackupAction = "backup" | "browse" | "restore" | "delete" | "clear";

export const GB = 1024 ** 3;

function taskReason({ kind, queued }: IBackupTask): string {
  switch (kind) {
    case "backup":
      return queued ? t("TXT_CODE_backupPage.backupQueued") : t("TXT_CODE_backupPage.backupActive");
    case "restore":
      return queued
        ? t("TXT_CODE_backupPage.restoreQueued")
        : t("TXT_CODE_backupPage.restoreActive");
    default:
      return t("TXT_CODE_backupPage.deleteActive");
  }
}

/**
 * Why an action of the backup page is unavailable, or empty. The node checks all
 * of this again; the page only avoids offering what cannot work.
 */
export function backupActionReason(
  action: BackupAction,
  status: IBackupStatus,
  instanceStatus?: INSTANCE_STATUS_CODE
): string {
  // Removing everything works without the component, the node uses S3 for it.
  if (status.component !== "ok" && action !== "clear") return refusalText("componentMissing");
  const { task } = status;
  if (task && action !== "browse") return taskReason(task);
  const problem = storageProblem(status.storage);
  if (problem) return problem;
  if (action === "browse") return "";

  if (action === "restore" && instanceStatus !== INSTANCE_STATUS_CODE.STOPPED) {
    return instanceStatus === INSTANCE_STATUS_CODE.BUSY
      ? refusalText("instanceBusy")
      : refusalText("instanceRunning");
  }
  if (instanceStatus === INSTANCE_STATUS_CODE.BUSY) return refusalText("instanceBusy");
  if (action === "backup") {
    if (status.unfinished) return refusalText("restoreUnfinished");
    // The node first frees what failed backups left, and refuses if that is not enough.
    // While it reads the storage the space may be outdated, and the backup counts it again.
    const mayHaveSpace = status.leftover || status.reading;
    if (status.usedBytes >= status.settings.limitGb * GB && !mayHaveSpace) {
      return refusalText("limitReached");
    }
  }
  if (action === "clear" && !status.backups.length && !status.usedBytes) {
    return t("TXT_CODE_backupPage.empty");
  }
  return "";
}
