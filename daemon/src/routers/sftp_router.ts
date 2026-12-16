import { $t } from "../i18n";
import logger from "../service/log";
import * as protocol from "../service/protocol";
import { routerApp } from "../service/router_app";
import type { SftpSyncPayload } from "../service/sftp/credential_store";
import { sftpService } from "../service/sftp";

// Panel -> daemon SFTP control routes (design D2, D8, D9).
// Only authenticated top-level panel sockets reach these (auth_router middleware).

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const MAX_ENTITLEMENTS = 100000;
const MAX_INSTANCES_PER_USER = 100000;

function invalid(field: string): never {
  throw new Error($t("TXT_CODE_sftp.invalidPayload", { field }));
}

function readId(value: any, field: string) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) invalid(field);
  return value;
}

/** One entitlement, or undefined when any field is invalid. */
function parseEntitlement(item: any): SftpSyncPayload["entitlements"][number] | undefined {
  try {
    if (!item || typeof item !== "object") invalid("entitlements");
    const userUuid = readId(item.userUuid, "userUuid");
    if (typeof item.userName !== "string" || item.userName.length > 128) invalid("userName");
    if (typeof item.allInstances !== "boolean") invalid("allInstances");
    if (!Array.isArray(item.instanceUuids) || item.instanceUuids.length > MAX_INSTANCES_PER_USER) {
      invalid("instanceUuids");
    }
    const instanceUuids = item.instanceUuids.map((v: any) => readId(v, "instanceUuids"));
    let passwordHash: string | undefined;
    if (item.passwordHash != null && item.passwordHash !== "") {
      if (typeof item.passwordHash !== "string" || !HASH_PATTERN.test(item.passwordHash)) {
        invalid("passwordHash");
      }
      passwordHash = item.passwordHash;
    }
    return {
      userUuid,
      userName: item.userName,
      passwordHash,
      allInstances: item.allInstances,
      instanceUuids
    };
  } catch {
    return undefined;
  }
}

/**
 * Validate a sync (harden-sftp-server design D7, second review). A payload whose
 * structure is invalid throws; an invalid entry grants nothing (it is dropped,
 * and so are all entries of a user listed twice) while the valid ones apply.
 */
function parseSyncPayload(data: any): { payload: SftpSyncPayload; rejected: number } {
  if (!data || typeof data !== "object") invalid("data");
  if (typeof data.enabled !== "boolean") invalid("enabled");
  if (!Array.isArray(data.entitlements) || data.entitlements.length > MAX_ENTITLEMENTS) {
    invalid("entitlements");
  }
  const parsed = data.entitlements.map(parseEntitlement);
  const count = new Map<string, number>();
  for (const entry of parsed) {
    if (entry) count.set(entry.userUuid, (count.get(entry.userUuid) ?? 0) + 1);
  }
  const entitlements = parsed.filter(
    (entry: ReturnType<typeof parseEntitlement>): entry is NonNullable<typeof entry> =>
      !!entry && count.get(entry.userUuid) === 1
  );
  return {
    payload: { enabled: data.enabled, entitlements },
    rejected: data.entitlements.length - entitlements.length
  };
}

routerApp.on("sftp/sync", async (ctx, data) => {
  try {
    let parsed: ReturnType<typeof parseSyncPayload>;
    try {
      parsed = parseSyncPayload(data);
    } catch (error) {
      // Fail closed: a sync the daemon cannot read must not leave the previous
      // entitlements in force. SFTP stays off until a valid sync arrives.
      sftpService.store.applySync({ enabled: false, entitlements: [] });
      await sftpService.reconcile().catch(() => {});
      logger.warn("SFTP disabled: the panel sent an invalid sync");
      throw error;
    }
    const { payload, rejected } = parsed;
    if (rejected > 0) logger.warn(`SFTP sync: ${rejected} invalid entitlement(s) granted nothing`);
    sftpService.rememberPanelSocket(ctx.socket);
    sftpService.store.applySync(payload);
    try {
      // Awaited so a password generation returns only once the port listens (design D8).
      await sftpService.reconcile();
    } catch (error: any) {
      // The sync itself is applied; the bind failure is kept and reported by sftp/info.
      logger.warn("SFTP listener reconcile after sync failed:", error?.message ?? error);
    }
    protocol.response(ctx, { ...sftpService.info(), rejected });
  } catch (error: any) {
    protocol.responseError(ctx, error);
  }
});

routerApp.on("sftp/info", (ctx) => {
  try {
    protocol.response(ctx, sftpService.info());
  } catch (error: any) {
    protocol.responseError(ctx, error);
  }
});
