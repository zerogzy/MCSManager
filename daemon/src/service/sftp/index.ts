import type { Socket } from "socket.io";
import { globalConfiguration } from "../../entity/config";
import { syncInstancePathOwnership } from "../../tools/file_ownership";
import { getFileManager } from "../file_router_service";
import logger from "../log";
import { Packet } from "../protocol";
import InstanceSubsystem from "../system_instance";
import { SftpCredentialStore } from "./credential_store";
import { ConfinementDiagnostics } from "./diagnostics";
import { getSftpHostKey } from "./host_key";
import { SftpPanelPresence } from "./panel_presence";
import { SftpServer } from "./sftp_server";
import type { SftpSessionSummary } from "./session_stats";

// Wiring of the daemon SFTP feature: credential store, server and the panel
// sockets that receive session summaries (design D9).

const SESSION_SUMMARY_EVENT = "sftp/session_summary";

class SftpService {
  public readonly store: SftpCredentialStore;
  public readonly server: SftpServer;
  // Authenticated panel sockets that have sent a sync; summaries go to these, and
  // SFTP stops when all of them have been gone for the grace period (design D6).
  private readonly panels = new SftpPanelPresence<Socket>(() => this.stopWithoutPanel());
  private readonly diagnostics = new ConfinementDiagnostics();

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

  async reconcile() {
    await this.server.reconcile();
    // Once, when SFTP first listens: conditions that weaken confinement (design D14).
    if (this.server.isListening()) this.diagnostics.report((message) => logger.warn(message));
  }

  info() {
    return this.server.info();
  }

  rememberPanelSocket(socket: Socket) {
    this.panels.synced(socket);
  }

  private stopWithoutPanel() {
    if (!this.store.isEnabled()) return;
    logger.warn(
      "SFTP stopped: no panel has been connected for 3 minutes; it resumes when a panel syncs again"
    );
    this.store.applySync({ enabled: false, entitlements: [] });
    this.reconcile().catch(() => {});
  }

  private emitSummary(summary: SftpSessionSummary) {
    for (const socket of this.panels.connected()) {
      socket.emit(SESSION_SUMMARY_EVENT, new Packet(null, 200, SESSION_SUMMARY_EVENT, summary));
    }
  }

  async shutdown() {
    this.panels.stop();
    this.store.clear();
    await this.server.shutdown();
  }
}

export const sftpService = new SftpService();
