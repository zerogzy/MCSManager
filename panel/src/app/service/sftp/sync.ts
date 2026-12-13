import RemoteService from "../../entity/remote_service";
import { systemConfig } from "../../setting";
import { logger } from "../log";
import RemoteRequest from "../remote_command";
import RemoteServiceSubsystem from "../remote_service";
import userSystem from "../user_service";
import { computeSftpSync, type SftpSyncPayload } from "./entitlements";
import { listenSessionSummaries } from "./session_summary";

// Entitlement sync (design D2): the panel pushes the complete SFTP entitlement
// set of each node to its daemon. Full replacement is idempotent, so a missed
// update is healed by the next one.

export const SFTP_SYNC_DEBOUNCE_MS = 300;
const SYNC_TIMEOUT_MS = 6000;

export interface SftpDaemonInfo {
  fingerprint: string;
  port: number;
  listening: boolean;
  error: string;
}

function buildSftpSyncPayload(daemonId: string): SftpSyncPayload {
  const service = RemoteServiceSubsystem.getInstance(daemonId);
  return computeSftpSync(daemonId, service?.config.sftpAddress, userSystem.objects.values(), {
    canSftp: systemConfig?.canSftp === true,
    canFileManager: systemConfig?.canFileManager !== false
  });
}

/** Result of pushing the entitlements to one node (harden-sftp-server design D7). */
export interface SftpSyncOutcome {
  daemonId: string;
  ok: boolean;
  info?: SftpDaemonInfo;
}

async function syncOne(service: RemoteService): Promise<SftpSyncOutcome> {
  const daemonId = service.uuid;
  if (!service.available) return { daemonId, ok: false };
  try {
    const info = await new RemoteRequest(service).request<SftpDaemonInfo>(
      "sftp/sync",
      buildSftpSyncPayload(daemonId),
      SYNC_TIMEOUT_MS
    );
    return { daemonId, ok: true, info };
  } catch (error: any) {
    // Older daemons do not know sftp/*; they simply offer no SFTP.
    logger.warn(`SFTP sync to node ${daemonId} failed: ${error?.message ?? error}`);
    return { daemonId, ok: false };
  }
}

/** Sync now and wait; one node when daemonId is given, otherwise every node. */
export async function syncSftpNow(daemonId?: string): Promise<SftpSyncOutcome[]> {
  const services = daemonId
    ? [RemoteServiceSubsystem.getInstance(daemonId)].filter((s): s is RemoteService => !!s)
    : Array.from(RemoteServiceSubsystem.services.values());
  return Promise.all(services.map((service) => syncOne(service)));
}

/** Name of a node as the panel shows it: its remarks, else its address. */
export function sftpNodeName(service: RemoteService) {
  return (
    String(service.config.remarks || "").trim() || `${service.config.ip}:${service.config.port}`
  );
}

let timer: NodeJS.Timeout | undefined;

/** Debounced sync to every node; coalesces bursts of changes (bulk edits). */
export function scheduleSftpSync() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    syncSftpNow().catch((error) => logger.warn("SFTP sync failed:", error));
  }, SFTP_SYNC_DEBOUNCE_MS);
}

let installed = false;

/** Hook the sync into daemon authentication and user changes (called once at startup). */
export function installSftpSync() {
  if (installed) return;
  installed = true;
  RemoteService.events.on("authenticated", (service: RemoteService) => {
    syncSftpNow(service.uuid).catch(() => {});
  });
  RemoteService.events.on("socket", listenSessionSummaries);
  userSystem.onChange(() => scheduleSftpSync());
}
