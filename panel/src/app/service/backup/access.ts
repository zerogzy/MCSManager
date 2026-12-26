import SystemConfig from "../../entity/setting";
import { ROLE } from "../../entity/user";

// Who may do what with backups (spec "Backup Access Control"). Whether the
// instance belongs to the user is checked separately by the router.

type User = { permission: number } | null | undefined;
type Switches =
  Partial<Pick<SystemConfig, "allowUserBackup" | "canFileManager">> | null | undefined;

/** Administrators always, regular users only while `allowUserBackup` is on. */
export function canUseBackups(user: User, config: Switches): boolean {
  if (!user) return false;
  if (user.permission >= ROLE.ADMIN) return true;
  return user.permission >= ROLE.USER && config?.allowUserBackup === true;
}

/** Browsing, restoring selected files and choosing the scope show file names. */
export function canPickBackupFiles(user: User, config: Switches): boolean {
  if (!canUseBackups(user, config)) return false;
  return user!.permission >= ROLE.ADMIN || config?.canFileManager !== false;
}
