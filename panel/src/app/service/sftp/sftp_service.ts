import crypto from "crypto";
import { ROLE, type User } from "../../entity/user";
import { $t } from "../../i18n";
import { systemConfig } from "../../setting";
import RemoteRequest, { RemoteRequestTimeoutError } from "../remote_command";
import RemoteServiceSubsystem from "../remote_service";
import userSystem from "../user_service";
import {
  GLOBAL_INSTANCE_UUID,
  isEntitled,
  regularUsersMayUseSftp,
  userMayUseSftp
} from "./entitlements";
import { sftpNodeName, syncSftpNow, type SftpDaemonInfo, type SftpSyncOutcome } from "./sync";

// Panel-side SFTP operations (design D3, D10): connection details for one
// (user, instance), and the user's one SFTP password (generate / reset / disable).

const SFTP_ACCOUNT_LENGTH = 8;
const SFTP_PASSWORD_LENGTH = 24;
// 56 unambiguous symbols (no 0/O/o, 1/I/l): 24 chars ~ 139 bits.
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
// Stable prefix the frontend maps to the "no SFTP address" warning toast.
export const SFTP_ADDRESS_NOT_SET = "SFTP_ADDRESS_NOT_SET";

export class SftpForbiddenError extends Error {}

export function generateSftpPassword() {
  let out = "";
  for (let i = 0; i < SFTP_PASSWORD_LENGTH; i++) {
    out += PASSWORD_ALPHABET[crypto.randomInt(PASSWORD_ALPHABET.length)];
  }
  return out;
}

export function hashSftpPassword(password: string) {
  return crypto.createHash("sha256").update(password, "utf-8").digest("hex");
}

function switches() {
  return {
    canSftp: systemConfig?.canSftp === true,
    canFileManager: systemConfig?.canFileManager !== false
  };
}

/**
 * Gate of the connection-details route (on top of the file-manager router's
 * file-manager switch and ownership check). Returns the node.
 */
export function assertSftpAccess(user: User | undefined, daemonId: string, instanceUuid: string) {
  if (!user) throw new SftpForbiddenError($t("TXT_CODE_permission.forbiddenInstance"));
  if (instanceUuid === GLOBAL_INSTANCE_UUID) {
    throw new SftpForbiddenError($t("TXT_CODE_sftp.globalInstance"));
  }
  if (user.permission < ROLE.ADMIN && !regularUsersMayUseSftp(switches())) {
    throw new SftpForbiddenError($t("TXT_CODE_sftp.off"));
  }
  if (!isEntitled(user, daemonId, instanceUuid, switches())) {
    throw new SftpForbiddenError($t("TXT_CODE_permission.forbiddenInstance"));
  }
  const service = RemoteServiceSubsystem.getInstance(daemonId);
  if (!service) throw new Error($t("TXT_CODE_dd559000") + ` Daemon ID: ${daemonId}`);
  if (!service.config.sftpAddress) {
    throw new Error(`${SFTP_ADDRESS_NOT_SET}: ${$t("TXT_CODE_sftp.addressNotSet")}`);
  }
  return service;
}

async function daemonRequest<T>(daemonId: string, event: string, data?: any): Promise<T> {
  const service = RemoteServiceSubsystem.getInstance(daemonId);
  try {
    return await new RemoteRequest(service).request<T>(event, data);
  } catch (error: any) {
    // Old daemons never answer sftp/* (request timeout).
    if (error instanceof RemoteRequestTimeoutError) {
      throw new Error($t("TXT_CODE_sftp.nodeUnsupported"), { cause: error });
    }
    throw error;
  }
}

/** The caller's SFTP password state; never the hash (spec: SFTP Password Exposure). */
function sftpPasswordState(user: User) {
  return {
    active: !!user.sftpPasswordHash,
    createdAt: user.sftpPasswordHash ? user.sftpPasswordCreatedAt || 0 : 0
  };
}

export async function getSftpDetails(user: User, daemonId: string, instanceUuid: string) {
  const service = assertSftpAccess(user, daemonId, instanceUuid);
  const info = await daemonRequest<SftpDaemonInfo>(daemonId, "sftp/info");
  return {
    host: service.config.sftpAddress,
    port: info.port,
    account: instanceUuid.slice(0, SFTP_ACCOUNT_LENGTH),
    fingerprint: info.fingerprint,
    // Bind failure of the node's SFTP listener (e.g. port in use), shown by the dialog.
    listenError: info.error || "",
    password: sftpPasswordState(user)
  };
}

/**
 * Nodes where this user's SFTP password matters (an SFTP address and, for regular
 * users, an assigned instance) that the last push did not reach
 * (harden-sftp-server design D7). The change takes effect there once the node
 * reconnects to the panel and is synced.
 */
export function unsyncedNodesFor(user: User, outcomes: SftpSyncOutcome[]): string[] {
  const assigned = new Set((user.instances || []).map((item) => item.daemonId));
  const names: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.ok) continue;
    const service = RemoteServiceSubsystem.getInstance(outcome.daemonId);
    if (!service || !String(service.config.sftpAddress || "").trim()) continue;
    if (user.permission < ROLE.ADMIN && !assigned.has(outcome.daemonId)) continue;
    names.push(sftpNodeName(service));
  }
  return names;
}

/**
 * Generate the user's SFTP password, or reset it when one exists. The password
 * is returned once; only its hash is stored. Resolves after every available node
 * has the new hash (and listens), so the password works as soon as it is shown.
 */
export async function generateSftpPasswordFor(user: User) {
  if (!userMayUseSftp(user, switches())) throw new SftpForbiddenError($t("TXT_CODE_sftp.off"));
  const action: "generate" | "reset" = user.sftpPasswordHash ? "reset" : "generate";
  const password = generateSftpPassword();
  const createdAt = Date.now();
  await userSystem.setSftpPassword(user.uuid, { hash: hashSftpPassword(password), createdAt });
  // Sessions opened with the old password are closed by the daemons once this lands.
  const unsyncedNodes = unsyncedNodesFor(user, await syncSftpNow());
  return { action, password, createdAt, unsyncedNodes };
}

/** Disable the user's SFTP password (same SFTP access gate as generation). */
export async function disableSftpPassword(user: User) {
  if (!userMayUseSftp(user, switches())) throw new SftpForbiddenError($t("TXT_CODE_sftp.off"));
  const existed = !!user.sftpPasswordHash;
  await userSystem.setSftpPassword(user.uuid, null);
  const unsyncedNodes = unsyncedNodesFor(user, await syncSftpNow());
  return { existed, unsyncedNodes };
}
