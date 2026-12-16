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
// A push that failed for a connected node is retried after these delays, the
// last one repeating, until a push succeeds or the node disconnects (a
// reconnect syncs anyway). harden-sftp-server design D7, second review.
export const SFTP_RETRY_FIRST_MS = 5000;
export const SFTP_RETRY_MAX_MS = 60000;

export interface SftpDaemonInfo {
  fingerprint: string;
  port: number;
  listening: boolean;
  error: string;
  // Entitlement entries the daemon rejected as invalid (they grant nothing).
  rejected?: number;
}

interface RetryState {
  timer?: NodeJS.Timeout;
  delay: number;
}

const retries = new Map<string, RetryState>();

function clearRetry(daemonId: string) {
  const state = retries.get(daemonId);
  if (state?.timer) clearTimeout(state.timer);
  retries.delete(daemonId);
}

/** Drop every pending retry (tests). */
export function cancelSftpRetries() {
  for (const daemonId of Array.from(retries.keys())) clearRetry(daemonId);
}

/** Retry the push to a connected node, with a growing delay. */
function scheduleRetry(daemonId: string) {
  const previous = retries.get(daemonId);
  const delay = previous ? Math.min(previous.delay * 2, SFTP_RETRY_MAX_MS) : SFTP_RETRY_FIRST_MS;
  if (previous?.timer) clearTimeout(previous.timer);
  const state: RetryState = { delay };
  state.timer = setTimeout(() => {
    state.timer = undefined;
    const service = RemoteServiceSubsystem.getInstance(daemonId);
    if (!service?.available) {
      retries.delete(daemonId); // disconnected: the reconnect syncs
      return;
    }
    syncOne(service).catch(() => {});
  }, delay);
  state.timer.unref?.();
  retries.set(daemonId, state);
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
  // This push supersedes a pending retry; the backoff continues if it fails.
  const pending = retries.get(daemonId);
  if (pending?.timer) clearTimeout(pending.timer);
  try {
    const info = await new RemoteRequest(service).request<SftpDaemonInfo>(
      "sftp/sync",
      buildSftpSyncPayload(daemonId),
      SYNC_TIMEOUT_MS
    );
    if (retries.has(daemonId)) logger.info(`SFTP sync to node ${daemonId} succeeded again`);
    clearRetry(daemonId);
    if (Number(info?.rejected) > 0) {
      logger.warn(
        `SFTP sync to node ${daemonId}: ${info.rejected} invalid entitlement(s) were rejected`
      );
    }
    return { daemonId, ok: true, info };
  } catch (error: any) {
    // Older daemons do not know sftp/*; they simply offer no SFTP. Logged once
    // per run of failures; the retries stay quiet.
    if (!retries.has(daemonId)) {
      logger.warn(
        `SFTP sync to node ${sftpNodeName(service)} (${daemonId}) failed: ${error?.message ?? error}`
      );
    }
    scheduleRetry(daemonId);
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
