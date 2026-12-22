import type { Socket } from "socket.io-client";
import type RemoteService from "../../entity/remote_service";
import { getInstanceNameSafely } from "../instance_name_service";
import { logger } from "../log";
import { operationLogger } from "../operation_logger";
import userSystem from "../user_service";

// Daemon -> panel SFTP session summaries (design D9), written to the operation log.

const SESSION_SUMMARY_EVENT = "sftp/session_summary";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface SftpSessionSummary {
  userUuid: string;
  userName: string;
  instanceUuid: string;
  address: string;
  startedAt: number;
  endedAt: number;
  uploads: number;
  uploadBytes: number;
  downloads: number;
  downloadBytes: number;
  deletions: number;
  renames: number;
}

const COUNTERS = [
  "startedAt",
  "endedAt",
  "uploads",
  "uploadBytes",
  "downloads",
  "downloadBytes",
  "deletions",
  "renames"
] as const;

/** Validate a summary packet's data; undefined when malformed. */
export function parseSessionSummary(data: any): SftpSessionSummary | undefined {
  if (!data || typeof data !== "object") return undefined;
  if (typeof data.userUuid !== "string" || !ID_PATTERN.test(data.userUuid)) return undefined;
  if (typeof data.instanceUuid !== "string" || !ID_PATTERN.test(data.instanceUuid))
    return undefined;
  if (typeof data.address !== "string" || data.address.length > 64) return undefined;
  if (typeof data.userName !== "string" || data.userName.length > 128) return undefined;
  for (const field of COUNTERS) {
    const value = data[field];
    if (!Number.isSafeInteger(value) || value < 0) return undefined;
  }
  return {
    userUuid: data.userUuid,
    userName: data.userName,
    instanceUuid: data.instanceUuid,
    address: data.address,
    startedAt: data.startedAt,
    endedAt: data.endedAt,
    uploads: data.uploads,
    uploadBytes: data.uploadBytes,
    downloads: data.downloads,
    downloadBytes: data.downloadBytes,
    deletions: data.deletions,
    renames: data.renames
  };
}

export async function logSessionSummary(daemonId: string, packet: any) {
  const summary = parseSessionSummary(packet?.data);
  if (!summary) {
    logger.warn(`Ignored a malformed SFTP session summary from node ${daemonId}`);
    return;
  }
  // Prefer the panel's current user name over the one the daemon was synced with.
  const userName = userSystem.getInstance(summary.userUuid)?.userName ?? summary.userName;
  operationLogger.log("instance_file_sftp_session", {
    operator_ip: summary.address,
    operator_name: userName,
    instance_id: summary.instanceUuid,
    daemon_id: daemonId,
    instance_name: await getInstanceNameSafely(daemonId, summary.instanceUuid),
    sftp_user_name: userName,
    source_address: summary.address,
    started_at: summary.startedAt,
    ended_at: summary.endedAt,
    uploads: summary.uploads,
    upload_bytes: summary.uploadBytes,
    downloads: summary.downloads,
    download_bytes: summary.downloadBytes,
    deletions: summary.deletions,
    renames: summary.renames
  });
}

export function listenSessionSummaries(service: RemoteService, socket: Socket) {
  socket.on(SESSION_SUMMARY_EVENT, (packet: any) => {
    logSessionSummary(service.uuid, packet).catch((error) =>
      logger.warn("Failed to log an SFTP session summary:", error)
    );
  });
}
