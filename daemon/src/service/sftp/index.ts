import type { Socket } from "socket.io";
import { globalConfiguration } from "../../entity/config";
import { syncInstancePathOwnership } from "../../tools/file_ownership";
import { getFileManager } from "../file_router_service";
import logger from "../log";
import { Packet } from "../protocol";
import InstanceSubsystem from "../system_instance";
import { SftpCredentialStore } from "./credential_store";
import { getSftpHostKey } from "./host_key";
import { SftpServer } from "./sftp_server";
import type { SftpSessionSummary } from "./session_stats";

// Wiring of the daemon SFTP feature: credential store, server and the panel
// sockets that receive session summaries (design D9).

const SESSION_SUMMARY_EVENT = "sftp/session_summary";

class SftpService {
  public readonly store: SftpCredentialStore;
  public readonly server: SftpServer;
  // Authenticated panel sockets that have sent a sync; summaries go to these.
  private readonly panelSockets = new Set<Socket>();

  constructor() {
    this.store = new SftpCredentialStore(() =>
      InstanceSubsystem.getInstances().map((instance) => instance.instanceUuid)
    );
    this.server = new SftpServer({
      store: this.store,
      hostKey: getSftpHostKey,
      listenAddress: () => ({
        ip: globalConfiguration.config.ip,
        port: globalConfiguration.config.sftpPort
      }),
      rates: () => ({
        upload: globalConfiguration.config.uploadSpeedRate,
        download: globalConfiguration.config.downloadSpeedRate
      }),
      getInstance: (instanceUuid) => InstanceSubsystem.getInstance(instanceUuid),
      getFileManager,
      syncOwnership: (instance, absPath) => syncInstancePathOwnership(instance, absPath),
      log: {
        info: (msg) => logger.info(msg),
        warn: (msg) => logger.warn(msg)
      },
      onSessionEnd: (summary) => this.emitSummary(summary)
    });
  }

  reconcile() {
    return this.server.reconcile();
  }

  info() {
    return this.server.info();
  }

  rememberPanelSocket(socket: Socket) {
    if (this.panelSockets.has(socket)) return;
    this.panelSockets.add(socket);
    socket.once("disconnect", () => this.panelSockets.delete(socket));
  }

  private emitSummary(summary: SftpSessionSummary) {
    for (const socket of this.panelSockets) {
      if (!socket.connected) {
        this.panelSockets.delete(socket);
        continue;
      }
      socket.emit(SESSION_SUMMARY_EVENT, new Packet(null, 200, SESSION_SUMMARY_EVENT, summary));
    }
  }

  async shutdown() {
    this.store.clear();
    await this.server.shutdown();
  }
}

export const sftpService = new SftpService();
