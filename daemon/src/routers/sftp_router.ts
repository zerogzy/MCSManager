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

function parseSyncPayload(data: any): SftpSyncPayload {
  if (!data || typeof data !== "object") invalid("data");
  if (typeof data.enabled !== "boolean") invalid("enabled");
  if (!Array.isArray(data.entitlements) || data.entitlements.length > MAX_ENTITLEMENTS) {
    invalid("entitlements");
  }
  const seen = new Set<string>();
  const entitlements = data.entitlements.map((item: any) => {
    if (!item || typeof item !== "object") invalid("entitlements");
    const userUuid = readId(item.userUuid, "userUuid");
    if (seen.has(userUuid)) invalid("userUuid");
    seen.add(userUuid);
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
  });
  return { enabled: data.enabled, entitlements };
}

routerApp.on("sftp/sync", async (ctx, data) => {
  try {
    const payload = parseSyncPayload(data);
    sftpService.rememberPanelSocket(ctx.socket);
    sftpService.store.applySync(payload);
    try {
      // Awaited so a password generation returns only once the port listens (design D8).
      await sftpService.reconcile();
    } catch (error: any) {
      // The sync itself is applied; the bind failure is kept and reported by sftp/info.
      logger.warn("SFTP listener reconcile after sync failed:", error?.message ?? error);
    }
    protocol.response(ctx, sftpService.info());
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
