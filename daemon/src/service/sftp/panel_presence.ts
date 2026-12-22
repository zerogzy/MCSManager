// Panel sockets that keep the daemon's SFTP entitlements current
// (harden-sftp-server design D6).
//
// Entitlements come only from panel syncs and live in memory. When every panel
// socket that synced has been gone for the grace period, a revocation made in the
// panel meanwhile could not reach this daemon, so SFTP is stopped until a panel
// syncs again. The grace period covers panel restarts and reconnects.

export const SFTP_PANEL_GRACE_MS = 3 * 60 * 1000;

export interface PanelSocketLike {
  connected: boolean;
  once(event: "disconnect", listener: () => void): unknown;
}

export class SftpPanelPresence<T extends PanelSocketLike = PanelSocketLike> {
  private readonly sockets = new Set<T>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly onLost: () => void,
    private readonly graceMs: number = SFTP_PANEL_GRACE_MS
  ) {}

  /** A panel socket has just synced: it counts as present until it disconnects. */
  synced(socket: T) {
    this.cancel();
    if (this.sockets.has(socket)) return;
    this.sockets.add(socket);
    socket.once("disconnect", () => {
      this.sockets.delete(socket);
      if (this.sockets.size === 0) this.start();
    });
  }

  /** Connected panel sockets that have synced (session summaries go to these). */
  connected(): T[] {
    for (const socket of this.sockets) if (!socket.connected) this.sockets.delete(socket);
    return Array.from(this.sockets);
  }

  /** Whether the grace timer is running (tests, info). */
  waiting() {
    return this.timer != null;
  }

  stop() {
    this.cancel();
    this.sockets.clear();
  }

  private start() {
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.sockets.size === 0) this.onLost();
    }, this.graceMs);
    this.timer.unref?.();
  }

  private cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
