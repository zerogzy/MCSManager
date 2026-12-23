import net from "net";
import {
  Server,
  type AuthContext,
  type Connection,
  type ServerConfig,
  type SFTPWrapper
} from "ssh2";
import type Instance from "../../entity/instance/instance";
import type FileManager from "../system_file";
import type { SftpCredentialStore, SftpIdentity } from "./credential_store";
import { SFTP_LIMITS, SftpConnectionLimiter, SftpRateLimiter } from "./limits";
import { attachSftpHandler, type SftpFlowState } from "./sftp_handler";
import { SftpSessionStats, type SftpSessionSummary } from "./session_stats";

// Embedded SFTP-only server (design D1, D7, D8).
//
// TCP connections are accepted by our own net.Server so the unauthenticated
// connection caps and the handshake timeout act on the raw socket (destroyed
// directly, even before the SSH handshake). Accepted sockets are then handed to
// the ssh2 server with injectSocket().

// Password only: the panel issues no SSH keys (design D4).
const AUTH_METHODS: AuthContext["method"][] = ["password"];
// No compression: it is negotiable before login, and a 30 KB packet inflates to
// 30 MB. Only key exchanges that are cheap for the daemon: the large
// Diffie-Hellman groups cost ~9 ms of CPU each (design D3, third review).
const ALGORITHMS: ServerConfig["algorithms"] = {
  compress: ["none"],
  kex: [
    "curve25519-sha256",
    "curve25519-sha256@libssh.org",
    "ecdh-sha2-nistp256",
    "ecdh-sha2-nistp384",
    "ecdh-sha2-nistp521"
  ]
};
const REFUSED_SESSION_REQUESTS = [
  "pty",
  "window-change",
  "x11",
  "env",
  "signal",
  "auth-agent",
  "shell",
  "exec",
  "subsystem"
];

export interface SftpServerOptions {
  store: SftpCredentialStore;
  hostKey: () => { privateKey: string; fingerprint: string };
  // Listen address and port, read on every reconcile so setting changes apply.
  listenAddress: () => { ip: string; port: number };
  rates: () => { upload: number; download: number };
  getInstance: (instanceUuid: string) => Instance | undefined;
  getFileManager: (instanceUuid: string) => FileManager;
  syncOwnership: (instance: Instance, absPath: string) => Promise<void>;
  log: { info: (msg: string) => void; warn: (msg: string) => void };
  onSessionEnd?: (summary: SftpSessionSummary) => void;
  limits?: Partial<typeof SFTP_LIMITS>;
  // Early-drop random source (tests).
  random?: () => number;
}

// Grace for the client to close the connection after the SFTP channel was closed
// at its end of input (harden-sftp-server design D5).
const END_OF_INPUT_GRACE_MS = 10 * 1000;

// One accepted TCP connection.
interface RawConnection {
  socket: net.Socket;
  port: number;
  authenticated: boolean;
  handshaked: boolean;
  release?: () => void;
  timer?: NodeJS.Timeout;
  handshakeTimer?: NodeJS.Timeout;
  client?: Connection;
}

export class SftpServer {
  private listener?: net.Server;
  private ssh?: Server;
  private boundPort?: number;
  private boundIp?: string;
  private lastError?: string;
  private queue: Promise<void> = Promise.resolve();
  // Keyed by "remoteAddress:remotePort" so the ssh2 connection can find its socket.
  private readonly connections = new Map<string, RawConnection>();
  private readonly limiter: SftpConnectionLimiter;
  private readonly limits: typeof SFTP_LIMITS;
  // Live SFTP sessions, for flowStates().
  private readonly flows = new Set<{ userUuid: string; state: () => SftpFlowState }>();

  constructor(private readonly options: SftpServerOptions) {
    this.limits = { ...SFTP_LIMITS, ...options.limits };
    this.limiter = new SftpConnectionLimiter(this.limits, options.random);
  }

  isListening() {
    return this.listener != null;
  }

  /** Actual bound port (differs from the configured one only when configured as 0, in tests). */
  boundAddressPort(): number | undefined {
    const address = this.listener?.address();
    return address && typeof address === "object" ? address.port : undefined;
  }

  info() {
    const { port } = this.options.listenAddress();
    let fingerprint = "";
    try {
      fingerprint = this.options.hostKey().fingerprint;
    } catch (error: any) {
      this.options.log.warn(`SFTP host key unavailable: ${error?.message ?? error}`);
    }
    return {
      fingerprint,
      port,
      listening: this.isListening(),
      error: this.lastError ?? ""
    };
  }

  /**
   * Listen iff the node is enabled and an entitled user has a password; rebind on
   * port / address change. Calls are serialized. Rejects with the bind error
   * (e.g. EADDRINUSE), which is also kept for info() so the panel can show it.
   */
  reconcile(): Promise<void> {
    const run = this.queue.then(() => this.doReconcile());
    this.queue = run.catch(() => {});
    return run;
  }

  /** Stop listening and close every connection (daemon shutdown). */
  async shutdown() {
    await this.queue.catch(() => {});
    this.closeListener();
    for (const conn of Array.from(this.connections.values())) this.endConnection(conn);
  }

  private async doReconcile() {
    const want = this.options.store.isEnabled() && this.options.store.hasUsableCredential();
    const { ip, port } = this.options.listenAddress();
    if (!want) {
      this.lastError = undefined;
      this.closeListener();
      return;
    }
    if (this.listener && this.boundPort === port && this.boundIp === ip) return;
    if (this.listener) {
      // Port or address changed: stop the old listener and its sessions.
      const oldPort = this.boundPort;
      this.closeListener();
      for (const conn of Array.from(this.connections.values())) {
        if (conn.port === oldPort) this.endConnection(conn);
      }
    }
    try {
      await this.listen(ip, port);
      this.lastError = undefined;
    } catch (error: any) {
      const reason =
        error?.code === "EADDRINUSE" ? `SFTP port ${port} is already in use` : error?.message;
      this.lastError = `${reason ?? error}`;
      this.options.log.warn(`SFTP listener failed to bind ${ip || "*"}:${port}: ${this.lastError}`);
      throw new Error(this.lastError, { cause: error });
    }
  }

  private listen(ip: string, port: number) {
    const hostKey = this.options.hostKey();
    const ssh = new Server(
      { hostKeys: [hostKey.privateKey], algorithms: ALGORITHMS },
      (client, info) => this.onSshConnection(client, `${info.ip}:${info.port}`, info.ip)
    );
    const listener = net.createServer((socket) => this.onSocket(socket, ssh, port));
    return new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        listener.removeListener("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        listener.removeListener("error", onError);
        listener.on("error", (error: Error) =>
          this.options.log.warn(`SFTP server error: ${error.message}`)
        );
        this.listener = listener;
        this.ssh = ssh;
        this.boundPort = port;
        this.boundIp = ip;
        this.options.log.info(`SFTP server listening on ${ip || "*"}:${port}`);
        resolve();
      };
      listener.once("error", onError);
      listener.once("listening", onListening);
      if (ip) listener.listen(port, ip);
      else listener.listen(port);
    });
  }

  private closeListener() {
    const listener = this.listener;
    if (!listener) return;
    this.listener = undefined;
    this.ssh = undefined;
    const port = this.boundPort;
    this.boundPort = undefined;
    this.boundIp = undefined;
    // Closing the listener keeps established sessions (spec: SFTP Listener Lifecycle).
    // net.Server.close() stops accepting at once; its callback only fires after
    // every session ends, so it is not awaited.
    listener.close();
    this.options.log.info(`SFTP server stopped listening on port ${port}`);
  }

  private endConnection(conn: RawConnection) {
    try {
      conn.client?.end();
    } catch {
      // fall through to destroy
    }
    // Make sure the socket goes away even before the SSH handshake completed.
    setImmediate(() => conn.socket.destroy());
  }

  private onSocket(socket: net.Socket, ssh: Server, port: number) {
    const address = socket.remoteAddress ?? "";
    const release = this.limiter.acquireUnauthenticated(address);
    if (!release) {
      this.options.log.warn(
        `SFTP connection from ${address} refused: too many unauthenticated connections`
      );
      socket.destroy();
      return;
    }
    const key = `${address}:${socket.remotePort}`;
    const conn: RawConnection = {
      socket,
      port,
      authenticated: false,
      handshaked: false,
      release
    };
    conn.timer = setTimeout(() => {
      if (conn.authenticated) return;
      this.options.log.warn(`SFTP connection from ${address} closed: authentication timeout`);
      socket.destroy();
    }, this.limits.handshakeTimeoutMs);
    // A connection that does not even finish the SSH handshake frees its slot early.
    conn.handshakeTimer = setTimeout(() => {
      if (conn.handshaked) return;
      socket.destroy();
    }, this.limits.sshHandshakeTimeoutMs);
    this.connections.set(key, conn);
    socket.once("close", () => {
      clearTimeout(conn.timer);
      clearTimeout(conn.handshakeTimer);
      conn.release?.();
      conn.release = undefined;
      if (this.connections.get(key) === conn) this.connections.delete(key);
    });
    socket.on("error", () => {});
    // SFTP is request/response: with Nagle on, every small reply waits for the
    // peer's delayed ACK (~40 ms), capping throughput at a few hundred KiB/s.
    socket.setNoDelay(true);
    ssh.injectSocket(socket);
    this.gateInput(conn);
  }

  /**
   * Gate the connection's input below SSH, so it covers every message, also those
   * ssh2 answers itself (login, global and channel requests) (design D3, third
   * review):
   *  - a client that does not read what the daemon sent is paused until it does
   *    (ssh2 writes replies into the socket without looking at write()'s result);
   *  - one chunk (64 KiB) is handled per event loop turn. libuv otherwise reads up
   *    to 2 MiB in a row, tens of thousands of small requests, while nothing else
   *    in the daemon runs.
   */
  private gateInput(conn: RawConnection) {
    const { socket } = conn;
    let received = 0;
    let unread = false;
    const resume = () => {
      if (!unread && socket.isPaused()) socket.resume();
    };
    // ssh2 has paused the socket until it attaches its own listener, so this one
    // does not start the flow.
    socket.on("data", (chunk: Buffer) => {
      if (socket.writableNeedDrain) {
        received += chunk.length;
        const limit = conn.authenticated
          ? this.limits.unreadInputBytes
          : this.limits.unreadInputBytesBeforeLogin;
        if (received >= limit) unread = true;
      } else {
        received = 0;
      }
      socket.pause();
      setImmediate(resume);
    });
    socket.on("drain", () => {
      received = 0;
      unread = false;
      resume();
    });
  }

  /**
   * Limit key exchanges after the first one: none before login, at most
   * maxKeyExchangesPerMinute after it, each finished within keyExchangeTimeoutMs
   * (design D3, third review). Called when the first one has completed, so this
   * listener runs after ssh2 has parsed the data.
   */
  private limitKeyExchanges(client: Connection, conn: RawConnection, address: string) {
    let timer: NodeJS.Timeout | undefined;
    let recent: number[] = [];
    const close = (reason: string) => {
      this.options.log.warn(`SFTP connection from ${address} closed: ${reason}`);
      this.endConnection(conn);
    };
    conn.socket.on("data", () => {
      if (timer || (client as any)._protocol?._kexinit === undefined) return;
      if (!conn.authenticated) return close("another key exchange before login");
      timer = setTimeout(
        () => close("key exchange not finished"),
        this.limits.keyExchangeTimeoutMs
      );
    });
    client.on("rekey", () => {
      clearTimeout(timer);
      timer = undefined;
      if (!conn.authenticated) return close("another key exchange before login");
      const now = Date.now();
      recent = recent.filter((at) => now - at < 60 * 1000);
      recent.push(now);
      if (recent.length > this.limits.maxKeyExchangesPerMinute) close("too many key exchanges");
    });
    conn.socket.once("close", () => clearTimeout(timer));
  }

  private onSshConnection(client: Connection, key: string, address: string) {
    const conn = this.connections.get(key);
    client.on("error", () => {});
    if (!conn) {
      client.end();
      return;
    }
    conn.client = client;
    client.once("handshake", () => {
      conn.handshaked = true;
      clearTimeout(conn.handshakeTimer);
      this.limitKeyExchanges(client, conn, address);
    });
    const { store, log } = this.options;
    let identity: SftpIdentity | undefined;
    let releaseSession: (() => void) | undefined;
    let unregister: (() => void) | undefined;
    let stats: SftpSessionStats | undefined;
    let idleTimer: NodeJS.Timeout | undefined;
    let closeHandles: (() => Promise<void>) | undefined;
    let ended = false;
    let attempts = 0;
    let authRequests = 0;

    const end = () => this.endConnection(conn);
    const describe = () =>
      identity
        ? `user=${identity.userName}(${identity.userUuid}) instance=${identity.instanceUuid} from ${address}`
        : `from ${address}`;
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        log.info(`SFTP session ${describe()} closed after being idle`);
        end();
      }, this.limits.idleTimeoutMs);
    };

    client.on("authentication", (ctx: AuthContext) => {
      if (++authRequests > this.limits.maxAuthRequests) {
        ctx.reject(AUTH_METHODS);
        end();
        return;
      }
      // Other methods (none, publickey, keyboard-interactive) are rejected without
      // counting as a password attempt; clients try them before falling back to it.
      if (ctx.method !== "password") return ctx.reject(AUTH_METHODS);
      if (++attempts > this.limits.maxAuthAttempts) {
        ctx.reject(AUTH_METHODS);
        end();
        return;
      }
      const matched = store.verifyPassword(ctx.username, ctx.password);
      if (!matched) return ctx.reject(AUTH_METHODS);
      const release = this.limiter.acquireSession(matched.userUuid);
      if (!release) {
        log.warn(`SFTP login refused: too many sessions for ${matched.userName} on this node`);
        return ctx.reject(AUTH_METHODS);
      }
      identity = matched;
      releaseSession = release;
      ctx.accept();
    });

    client.on("ready", () => {
      if (!identity) return end();
      const instance = this.options.getInstance(identity.instanceUuid);
      if (!instance) return end();
      conn.authenticated = true;
      clearTimeout(conn.timer);
      conn.release?.();
      conn.release = undefined;
      stats = new SftpSessionStats(identity, address);
      unregister = store.registerSession({
        identity,
        close: (reason) => {
          log.info(`SFTP session ${describe()} closed: ${reason}`);
          end();
        }
      });
      log.info(`SFTP login ${describe()}`);
      resetIdle();

      // At most a few open session channels per connection (design D8, second
      // review): SFTP clients use one; some clients keep a channel open after a
      // refused shell or exec request. Only one runs the SFTP subsystem, and data
      // on the others is dropped by ssh2. A closed channel frees its slot.
      let openSessionChannels = 0;
      client.on("session", (accept, reject) => {
        if (openSessionChannels >= this.limits.maxSessionChannels) {
          reject();
          return;
        }
        openSessionChannels++;
        const session = accept();
        session.once("close", () => openSessionChannels--);
        for (const event of REFUSED_SESSION_REQUESTS) {
          session.on(event as any, (_accept: any, reject?: () => void) => reject?.());
        }
        session.on("sftp", (acceptSftp, rejectSftp) => {
          const packetSize = Number((session as any)._chanInfo?.outgoing?.packetSize);
          // One SFTP subsystem per connection, with a usable packet size.
          if (closeHandles || !(packetSize >= this.limits.minChannelPacketSize)) {
            rejectSftp?.();
            return;
          }
          const sftp: SFTPWrapper = acceptSftp();
          closeHandles = this.serveSftp(sftp, identity!, instance, stats!, resetIdle, end);
        });
      });
      client.on("tcpip", (_accept: any, reject: () => void) => reject());
      client.on("openssh.streamlocal", (_accept: any, reject: () => void) => reject());
      client.on("request", (_accept: any, reject: () => void) => reject?.());
    });

    client.on("close", () => {
      if (ended) return;
      ended = true;
      if (idleTimer) clearTimeout(idleTimer);
      releaseSession?.();
      unregister?.();
      const finish = async () => {
        if (closeHandles) await closeHandles();
        if (identity && stats) {
          const summary = stats.summary();
          log.info(
            `SFTP logout ${describe()}: uploads=${summary.uploads} (${summary.uploadBytes} B), ` +
              `downloads=${summary.downloads} (${summary.downloadBytes} B), ` +
              `deletions=${summary.deletions}, renames=${summary.renames}`
          );
          this.options.onSessionEnd?.(summary);
        }
      };
      finish().catch((error) =>
        log.warn(`SFTP session cleanup failed: ${error?.message ?? error}`)
      );
    });
  }

  private serveSftp(
    sftp: SFTPWrapper,
    identity: SftpIdentity,
    instance: Instance,
    stats: SftpSessionStats,
    resetIdle: () => void,
    end: () => void
  ) {
    const { log } = this.options;
    const prefix = `SFTP user=${identity.userName}(${identity.userUuid}) instance=${identity.instanceUuid}`;
    const fileManager = this.options.getFileManager(identity.instanceUuid);
    const handler = attachSftpHandler(sftp, {
      identity,
      instance,
      fileManager,
      stats,
      downloadLimiter: new SftpRateLimiter(() => this.options.rates().download),
      uploadLimiter: new SftpRateLimiter(() => this.options.rates().upload),
      onRequest: () => {
        // The instance may have been deleted locally while the session was open.
        if (this.options.getInstance(identity.instanceUuid) !== instance) {
          end();
          return false;
        }
        resetIdle();
        return true;
      },
      log: (action, detail) =>
        action === "error"
          ? log.warn(`${prefix} ${detail}`)
          : log.info(`${prefix} ${action} ${detail}`),
      syncOwnership: (absPath) => this.options.syncOwnership(instance, absPath),
      maxHandles: this.limits.maxHandles,
      closeSession: (reason) => {
        log.warn(`${prefix} session closed: ${reason}`);
        end();
      }
    });
    sftp.on("error", () => end());
    // End of input (the client sent EOF, e.g. OpenSSH sftp at the end of a batch):
    // close the channel so the client can exit, and the connection if the client
    // does not (design D5).
    sftp.once("end", () => {
      try {
        sftp.end();
      } catch {
        // already closed
      }
      // Ending an already closed connection is harmless.
      setTimeout(end, END_OF_INPUT_GRACE_MS).unref?.();
    });
    const flow = { userUuid: identity.userUuid, state: handler.flowState };
    this.flows.add(flow);
    return async () => {
      this.flows.delete(flow);
      await handler.closeAll();
    };
  }

  /** Flow-control state of every live SFTP session (tests and diagnostics). */
  flowStates() {
    return Array.from(this.flows, (flow) => ({ userUuid: flow.userUuid, ...flow.state() }));
  }
}
