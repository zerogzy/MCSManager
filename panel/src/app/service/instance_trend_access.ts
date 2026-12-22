import SystemConfig from "../entity/setting";
import { ROLE } from "../entity/user";

/**
 * The single access rule for instance resource history (design.md §6).
 * Ownership of the instance is checked separately by the router middleware;
 * this decides whether the owner may see the history at all: administrators
 * always, regular users only while `allowUserInstanceTrend` is on.
 */
export function canViewInstanceTrend(
  user: { permission: number } | null | undefined,
  config: Pick<SystemConfig, "allowUserInstanceTrend"> | null | undefined
): boolean {
  if (!user) return false;
  if (user.permission >= ROLE.ADMIN) return true;
  return user.permission >= ROLE.USER && config?.allowUserInstanceTrend === true;
}
