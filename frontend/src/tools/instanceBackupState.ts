import { t } from "@/lang/i18n";
import { INSTANCE_STATUS_CODE } from "@/types/const";

// What the backup marks of an instance mean outside the backup page.

type Marks = Partial<IInstanceBackupFlags> | null | undefined;

/** Why the instance cannot be started, updated or reinstalled, or empty. */
export function startBlockReason(marks: Marks): string {
  if (marks?.restoring) return t("TXT_CODE_backupState.restoringReason");
  if (marks?.deleting) return t("TXT_CODE_backupState.deletingReason");
  if (marks?.restoreUnfinished) return t("TXT_CODE_backup.restoreUnfinished");
  return "";
}

/** Why the instance cannot be killed, or empty: only the backup page ends a restore. */
export function killBlockReason(marks: Marks): string {
  if (marks?.restoring) return t("TXT_CODE_backupState.killReason");
  if (marks?.deleting) return t("TXT_CODE_backupState.deletingReason");
  return "";
}

/** Why the instance cannot be deleted, or empty. */
export function deleteBlockReason(marks: Marks): string {
  return marks?.restoring || marks?.deleting ? startBlockReason(marks) : "";
}

/**
 * The start button is hidden for a busy instance. While a restore or the removal
 * of its backups is the cause, it is shown disabled, with the reason.
 */
export function showStartButton(
  instance: ({ status?: INSTANCE_STATUS_CODE } & Partial<IInstanceBackupFlags>) | undefined
): boolean {
  if (!instance) return false;
  if (instance.status === INSTANCE_STATUS_CODE.STOPPED) return true;
  return (
    instance.status === INSTANCE_STATUS_CODE.BUSY && !!(instance.restoring || instance.deleting)
  );
}

/** An instance in the root directory has no backups. */
export function isRootPath(path = ""): boolean {
  return /^([a-z]:)?[\\/]+$/i.test(path);
}
