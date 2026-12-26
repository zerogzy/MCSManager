import type { BackupStorageSettings, BackupStorageTestResult } from "mcsmanager-common";
import RemoteService from "../../entity/remote_service";
import { logger } from "../log";
import RemoteRequest from "../remote_command";
import RemoteServiceSubsystem from "../remote_service";
import { getBackupStorage } from "./storage_settings";

// Sends the storage settings to the nodes (design D12). Every push replaces the
// settings of the node as a whole, so a missed one is healed by the next.

const REQUEST_TIMEOUT_MS = 6000;
export const RETRY_FIRST_MS = 5000;
export const RETRY_MAX_MS = 60000;

const retries = new Map<string, { timer?: NodeJS.Timeout; delay: number }>();

function clearRetry(daemonId: string) {
  clearTimeout(retries.get(daemonId)?.timer);
  retries.delete(daemonId);
}

/** Drops every pending retry (tests). */
export function cancelBackupRetries() {
  for (const daemonId of [...retries.keys()]) clearRetry(daemonId);
}

function scheduleRetry(daemonId: string) {
  const previous = retries.get(daemonId);
  clearTimeout(previous?.timer);
  const delay = previous ? Math.min(previous.delay * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
  const timer = setTimeout(() => {
    const service = RemoteServiceSubsystem.getInstance(daemonId);
    // A node that disconnected gets the settings when it reconnects.
    if (service?.available) void pushBackupStorage(service);
    else retries.delete(daemonId);
  }, delay);
  timer.unref?.();
  retries.set(daemonId, { timer, delay });
}

/** Sends the current settings to one node; repeats it later when that fails. */
export async function pushBackupStorage(service: RemoteService): Promise<boolean> {
  const daemonId = service.uuid;
  if (!service.available) return false;
  clearTimeout(retries.get(daemonId)?.timer);
  try {
    await new RemoteRequest(service).request(
      "backup/storage",
      getBackupStorage(),
      REQUEST_TIMEOUT_MS
    );
    clearRetry(daemonId);
    return true;
  } catch (error: any) {
    // Logged once per run of failures. Older nodes do not know the event.
    if (!retries.has(daemonId)) {
      logger.warn(`Cannot send the backup storage settings to node ${daemonId}: ${error?.message}`);
    }
    scheduleRetry(daemonId);
    return false;
  }
}

export interface BackupNodeResult {
  daemonId: string;
  name: string;
  result: BackupStorageTestResult | "offline" | "outdated" | "failed";
}

async function testNode(
  service: RemoteService,
  settings?: BackupStorageSettings
): Promise<BackupNodeResult["result"]> {
  if (!service.available) return "offline";
  if (!service.supportsBackup) return "outdated";
  try {
    // Without settings the node tests what it has stored, so it must have it first.
    if (!settings && !(await pushBackupStorage(service))) return "failed";
    const { result } = await new RemoteRequest(service).request(
      "backup/storage_test",
      { settings },
      REQUEST_TIMEOUT_MS
    );
    return result;
  } catch {
    return "failed";
  }
}

/** Tests the given settings on every node, or sends and tests the saved ones. */
export async function testBackupStorage(
  settings?: BackupStorageSettings
): Promise<BackupNodeResult[]> {
  return Promise.all(
    [...RemoteServiceSubsystem.services.values()].map(async (service) => ({
      daemonId: service.uuid,
      name: service.config.remarks || `${service.config.ip}:${service.config.port}`,
      result: await testNode(service, settings)
    }))
  );
}

export async function pushBackupStorageToAll() {
  await Promise.all([...RemoteServiceSubsystem.services.values()].map(pushBackupStorage));
}

let installed = false;

/** Called once at startup, before the nodes connect. */
export function installBackupSync() {
  if (installed) return;
  installed = true;
  RemoteService.events.on("authenticated", (service: RemoteService) => {
    void pushBackupStorage(service);
  });
}
