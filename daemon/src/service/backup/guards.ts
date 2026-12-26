import { $t } from "../../i18n";
import { backupService } from ".";

// Rules that other instance operations follow (spec instance-management).

/** Refuses to start from files that a restore left incomplete. */
export function assertRestoreFinished(instanceUuid: string) {
  if (backupService.isRestoreUnfinished(instanceUuid)) {
    throw new Error($t("TXT_CODE_backup.restoreUnfinished"));
  }
}

/** Refuses to replace the files or the directory that a backup or restore works on. */
export function assertWorkspaceFree(instanceUuid: string) {
  if (backupService.isActive(instanceUuid)) throw new Error($t("TXT_CODE_backup.taskActive"));
  assertRestoreFinished(instanceUuid);
}
