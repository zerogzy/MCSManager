import { ROLE, type User } from "../../entity/user";

// SFTP entitlement rules (spec: Entitlement Rules), computed per node.
// A user is entitled on an instance when the node has an SFTP address, the
// instance is not the global instance, the user is not banned, and either the
// user is an administrator or the instance is assigned to the user while both
// the SFTP switch and the file-manager switch are enabled.

export const GLOBAL_INSTANCE_UUID = "global0001";

interface SftpEntitlement {
  userUuid: string;
  userName: string;
  // sha256 hex of the user's SFTP password (design D3); absent when the user has none.
  passwordHash?: string;
  allInstances: boolean;
  instanceUuids: string[];
}

export interface SftpSyncPayload {
  enabled: boolean;
  entitlements: SftpEntitlement[];
}

export interface SftpSwitches {
  canSftp: boolean;
  canFileManager: boolean;
}

export function regularUsersMayUseSftp(switches: SftpSwitches) {
  return switches.canSftp === true && switches.canFileManager !== false;
}

/** Whether this user may use SFTP at all (instance ownership is checked separately). */
export function userMayUseSftp(user: Pick<User, "permission">, switches: SftpSwitches) {
  if (user.permission >= ROLE.ADMIN) return true;
  return user.permission >= ROLE.USER && regularUsersMayUseSftp(switches);
}

/**
 * What an administrative edit can change about a user's SFTP access: the
 * permission level and the assigned instances. Empty for a user without an SFTP
 * password, who has no session that a change could close (harden-sftp-server
 * design D7). An admin edit waits for the sync only when this value changes.
 */
export function sftpAccessKey(
  user: Pick<User, "permission" | "instances" | "sftpPasswordHash"> | null | undefined
) {
  if (!user || !user.sftpPasswordHash) return "";
  const instances = (user.instances ?? [])
    .map((app) => `${app.daemonId}/${app.instanceUuid}`)
    .sort();
  return JSON.stringify([user.permission, instances]);
}

export function computeSftpSync(
  daemonId: string,
  sftpAddress: string | undefined,
  users: Iterable<User>,
  switches: SftpSwitches
): SftpSyncPayload {
  if (!sftpAddress) return { enabled: false, entitlements: [] };
  const entitlements: SftpEntitlement[] = [];
  for (const user of users) {
    if (!userMayUseSftp(user, switches)) continue;
    const isAdmin = user.permission >= ROLE.ADMIN;
    const instanceUuids = isAdmin
      ? []
      : Array.from(
          new Set(
            (user.instances ?? [])
              .filter(
                (app) => app.daemonId === daemonId && app.instanceUuid !== GLOBAL_INSTANCE_UUID
              )
              .map((app) => app.instanceUuid)
          )
        );
    if (!isAdmin && instanceUuids.length === 0) continue;
    entitlements.push({
      userUuid: user.uuid,
      userName: user.userName,
      passwordHash: user.sftpPasswordHash || undefined,
      allInstances: isAdmin,
      instanceUuids
    });
  }
  return { enabled: true, entitlements };
}

/** Whether the user may use SFTP on this exact instance (panel-side route gate). */
export function isEntitled(
  user: Pick<User, "permission" | "instances">,
  daemonId: string,
  instanceUuid: string,
  switches: SftpSwitches
) {
  if (instanceUuid === GLOBAL_INSTANCE_UUID) return false;
  if (!userMayUseSftp(user, switches)) return false;
  if (user.permission >= ROLE.ADMIN) return true;
  return (user.instances ?? []).some(
    (app) => app.daemonId === daemonId && app.instanceUuid === instanceUuid
  );
}
