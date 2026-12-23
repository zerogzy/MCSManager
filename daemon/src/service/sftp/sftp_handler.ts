import fs from "fs-extra";
import path from "path";
import { utils, type Attributes, type FileEntry, type SFTPWrapper } from "ssh2";
import type Instance from "../../entity/instance/instance";
import type FileManager from "../system_file";
import type { SftpIdentity } from "./credential_store";
import { SFTP_LIMITS, SftpRateLimiter } from "./limits";
import type { SftpSessionStats } from "./session_stats";
import { type OpenedDir, WorkspaceFs, writeFully } from "./workspace_fs";

// Window re-extension for the request flow control (harden-sftp-server design D3).
// ssh2 does not re-export it from its entry point.
const { windowAdjust } = require("ssh2/lib/Channel.js") as {
  windowAdjust: (channel: unknown) => void;
};

// SFTP request handler on top of the workspace sandbox (add-sftp-access design D6,
// harden-sftp-server design D1-D4, D10).
// Every path first goes through FileManager.toAbsolutePath / checkPath / check,
// which resolve physical paths and refuse anything outside the instance
// workspace. Every filesystem effect is then applied through WorkspaceFs, which
// verifies the opened descriptor or parent directory, so a path component
// swapped for a link after that check cannot lead outside.

const { STATUS_CODE, OPEN_MODE } = utils.sftp;

/**
 * SFTP pflags -> numeric fs.open flags. Covers every combination clients send
 * (ssh2's flagsToString only knows a fixed list and rejects e.g. WRITE alone or
 * WRITE|APPEND, which WinSCP uses to resume uploads). Undefined when invalid.
 */
export function toNodeOpenFlags(pflags: number): number | undefined {
  const { O_RDONLY, O_WRONLY, O_RDWR, O_APPEND, O_CREAT, O_TRUNC, O_EXCL } = fs.constants;
  const read = (pflags & OPEN_MODE.READ) !== 0;
  const write = (pflags & (OPEN_MODE.WRITE | OPEN_MODE.APPEND)) !== 0;
  if (!read && !write) return undefined;
  let flags = read && write ? O_RDWR : write ? O_WRONLY : O_RDONLY;
  if (pflags & OPEN_MODE.APPEND) flags |= O_APPEND;
  if (pflags & OPEN_MODE.CREAT) flags |= O_CREAT;
  if (pflags & OPEN_MODE.TRUNC) {
    if (!write) return undefined;
    flags |= O_TRUNC;
  }
  if (pflags & OPEN_MODE.EXCL) {
    if (!(pflags & OPEN_MODE.CREAT)) return undefined;
    flags |= O_EXCL;
  }
  return flags;
}

// Instance.STATUS_BUSY / STATUS_STARTING (same gate as file_router.ts).
const STATUS_BUSY = -1;
const STATUS_STARTING = 2;
const READDIR_BATCH = 128;
// Permission bits applied over SFTP: no world-write, no setuid/setgid/sticky.
const MODE_MASK = 0o775;

// Longest client path (Linux PATH_MAX) and deepest one. Resolving a path costs
// synchronous lookups per component (design D3, third review).
const MAX_PATH_BYTES = 4096;
const MAX_PATH_DEPTH = 256;

/** Per-session request flow limits (harden-sftp-server design D3). */
const SFTP_FLOW_LIMITS = {
  // Requests executing at once; the rest wait in arrival order.
  maxActive: 64,
  // A client that queues more than this ignores replies: the session is closed.
  maxQueued: 2048,
  // WRITE payload of running and queued requests above which the window stops.
  maxWriteBytes: 4 * 1024 * 1024,
  // Replies waiting for the client's window above which the window stops and no
  // further request starts.
  maxUnsentBytes: 1024 * 1024,
  // Largest READ reply; clients split larger reads.
  maxReadLength: 64 * 1024,
  // Re-check interval while ssh2 holds unsent replies (the client's window is
  // exhausted), doubled up to maxRetryMs while nothing changes.
  retryMs: 20,
  maxRetryMs: 1000,
  // Synchronous time (path checks) spent on starting requests per event loop turn.
  maxTurnMs: 10
};

class SftpError extends Error {
  constructor(
    public readonly code: number,
    message: string
  ) {
    super(message);
  }
}

const denied = () => new SftpError(STATUS_CODE.PERMISSION_DENIED, "Permission denied");
const notFound = () => new SftpError(STATUS_CODE.NO_SUCH_FILE, "No such file");
const failure = (message: string) => new SftpError(STATUS_CODE.FAILURE, message);

interface FileHandle {
  kind: "file";
  fd: number;
  absPath: string;
  virtualPath: string;
  writable: boolean;
  wrote: boolean;
  read: boolean;
  // Requests on one handle run strictly in arrival order, so replies go out in
  // order too. Clients pipeline (WinSCP sends dozens of WRITEs and then CLOSE
  // without waiting) and WinSCP aborts uploads when WRITE replies arrive out of
  // order; a CLOSE must also never overtake the WRITEs before it.
  chain: Promise<unknown>;
}

interface DirHandle {
  kind: "dir";
  absPath: string;
  virtualPath: string;
  // The verified directory, kept open for the handle's lifetime: entries are
  // addressed through it, and `reader` reads it in batches (design D3, second
  // review: listings are never held whole).
  dir: OpenedDir;
  reader: fs.Dir;
  // READDIR requests on one handle run in arrival order.
  chain: Promise<unknown>;
}

type Handle = FileHandle | DirHandle;

/** Flow-control counters of one SFTP session, for tests and diagnostics. */
export interface SftpFlowState {
  queued: number;
  active: number;
  writeBytes: number;
  unsent: number;
  socket: number;
  window: number | undefined;
  opening: number;
}

export interface SftpHandlerContext {
  identity: SftpIdentity;
  instance: Instance;
  fileManager: FileManager;
  stats: SftpSessionStats;
  downloadLimiter: SftpRateLimiter;
  uploadLimiter: SftpRateLimiter;
  // Called at the start of every request (idle timeout reset, instance liveness check).
  onRequest: () => boolean;
  log: (action: string, detail: string) => void;
  syncOwnership: (absPath: string) => Promise<void>;
  maxHandles?: number;
  // Close the whole session (abusive request queue).
  closeSession?: (reason: string) => void;
  flowLimits?: Partial<typeof SFTP_FLOW_LIMITS>;
  // Injected in tests; defaults to the instance workspace.
  workspaceFs?: WorkspaceFs;
}

/** Normalize a client path to a virtual absolute path rooted at the workspace ("/"). */
export function toVirtualPath(input: string) {
  if (typeof input !== "string" || input.includes("\0")) throw denied();
  // Clients send "/"; treat backslashes as separators too so Windows hosts cannot be tricked.
  if (Buffer.byteLength(input) > MAX_PATH_BYTES) throw failure("Path too long");
  const unified = input.replace(/\\/g, "/");
  const normalized = path.posix.normalize("/" + unified);
  if (normalized.split("/").length - 1 > MAX_PATH_DEPTH) throw failure("Path too deep");
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function relativeName(virtualPath: string) {
  return virtualPath === "/" ? "." : virtualPath.slice(1);
}

function toAttrs(stat: fs.Stats): Attributes {
  return {
    mode: stat.mode,
    uid: 0,
    gid: 0,
    size: stat.size,
    atime: Math.floor(stat.atimeMs / 1000),
    mtime: Math.floor(stat.mtimeMs / 1000)
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function modeString(mode: number) {
  const type = (mode & 0o170000) === 0o040000 ? "d" : (mode & 0o170000) === 0o120000 ? "l" : "-";
  const bits = "rwxrwxrwx";
  let out = type;
  for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? bits[i] : "-";
  return out;
}

function longName(name: string, stat: fs.Stats) {
  const date = new Date(stat.mtimeMs);
  const day = String(date.getDate()).padStart(2, " ");
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const size = String(stat.size).padStart(10, " ");
  return `${modeString(stat.mode)} 1 owner group ${size} ${MONTHS[date.getMonth()]} ${day} ${time} ${name}`;
}

function toStatus(error: any): { code: number; message: string } {
  if (error instanceof SftpError) return { code: error.code, message: error.message };
  switch (error?.code) {
    case "ENOENT":
      return { code: STATUS_CODE.NO_SUCH_FILE, message: "No such file" };
    case "EACCES":
    case "EPERM":
      return { code: STATUS_CODE.PERMISSION_DENIED, message: "Permission denied" };
    case "EEXIST":
      return { code: STATUS_CODE.FAILURE, message: "File already exists" };
    case "ENOTEMPTY":
      return { code: STATUS_CODE.FAILURE, message: "Directory not empty" };
    case "ENOTDIR":
      return { code: STATUS_CODE.FAILURE, message: "Not a directory" };
    case "EISDIR":
      return { code: STATUS_CODE.FAILURE, message: "Is a directory" };
    case "ENOSPC":
      return { code: STATUS_CODE.FAILURE, message: "No space left on device" };
    case "ENOTREG":
    case "ENXIO":
      return { code: STATUS_CODE.FAILURE, message: "Not a regular file" };
    case "EXDEV":
      return { code: STATUS_CODE.FAILURE, message: "Cannot rename across file systems" };
    case "ELOOP":
      return { code: STATUS_CODE.PERMISSION_DENIED, message: "Permission denied" };
    // Limits of a move across file systems (design D12): the message says which.
    case "EMOVELIMIT":
    case "EMOVEINTO":
    case "EMOVECHANGED":
    case "ECANCELED":
      return { code: STATUS_CODE.FAILURE, message: String(error.message) };
    default:
      return { code: STATUS_CODE.FAILURE, message: "Failure" };
  }
}

export function attachSftpHandler(sftp: SFTPWrapper, ctx: SftpHandlerContext) {
  const { fileManager, instance, stats } = ctx;
  const maxHandles = ctx.maxHandles ?? SFTP_LIMITS.maxHandles;
  const flow = { ...SFTP_FLOW_LIMITS, ...ctx.flowLimits };
  // beforeEffect: a request that was waiting when the session ended changes
  // nothing (design D2, third review).
  const workspace =
    ctx.workspaceFs ??
    new WorkspaceFs(fileManager.topPath, undefined, { beforeEffect: () => assertOpen() });
  const handles = new Map<number, Handle>();
  let nextHandleId = 1;
  // Opens in progress hold a handle slot (design D2).
  let opening = 0;
  // Set by closeAll(): no request starts and late opens close their descriptor.
  let closed = false;
  // Aborted when the session ends: cancels running moves across file systems.
  const sessionEnded = new AbortController();

  // ---- sandbox helpers ------------------------------------------------------

  // Resolve a path that may not exist yet (write / mkdir / rename target).
  function resolvePath(virtualPath: string) {
    const name = relativeName(virtualPath);
    try {
      if (!fileManager.checkPath(name)) throw denied();
      return fileManager.toAbsolutePath(name);
    } catch (error) {
      if (error instanceof SftpError) throw error;
      throw denied();
    }
  }

  // Resolve a path that must exist.
  function resolveExisting(virtualPath: string) {
    const name = relativeName(virtualPath);
    let exists: boolean;
    try {
      exists = fileManager.check(name);
    } catch {
      throw denied();
    }
    if (!exists) throw notFound();
    return resolvePath(virtualPath);
  }

  function assertMutable(action: string) {
    const status = instance.status();
    if (status === STATUS_BUSY || status === STATUS_STARTING) {
      throw new SftpError(
        STATUS_CODE.PERMISSION_DENIED,
        `Cannot ${action} while the instance is busy or starting`
      );
    }
  }

  /** Throw once the session has ended; called right before every effect. */
  function assertOpen() {
    if (closed) throw failure("The session has ended");
  }

  function reserveHandle() {
    if (handles.size + opening >= maxHandles) throw failure("Too many open handles");
    opening++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      opening--;
    };
  }

  function newHandle(handle: Handle) {
    const id = nextHandleId++;
    handles.set(id, handle);
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(id >>> 0, 0);
    return buf;
  }

  function getHandle(buf: Buffer) {
    if (!Buffer.isBuffer(buf) || buf.length !== 4) return undefined;
    return handles.get(buf.readUInt32BE(0));
  }

  function fileHandle(buf: Buffer) {
    const handle = getHandle(buf);
    if (!handle || handle.kind !== "file") throw failure("Invalid handle");
    return handle;
  }

  // ---- request scheduler (design D3) ----------------------------------------
  //
  // ssh2 parses a whole channel data chunk at once and emits one event per
  // request. Requests are queued and started in arrival order, at most
  // flow.maxActive at a time. The channel's push() is wrapped so ssh2 stops
  // extending the client's window while requests wait, write data piles up,
  // replies cannot be sent, or keys are being re-exchanged; windowAdjust()
  // resumes it. A client that sends more than its window is
  // disconnected, because ssh2 only drops data when the window is exactly 0
  // (second review).

  interface Task {
    start: () => Promise<void>;
    writeBytes: number;
  }
  const queue: Task[] = [];
  let active = 0;
  let writeBytes = 0;
  let retryTimer: NodeJS.Timeout | undefined;
  let retryDelay = 0;
  let lastSsh2Bytes = 0;
  let turnMs = 0;
  let nextTurn: NodeJS.Immediate | undefined;
  const channel = sftp as any;
  // The connection's socket: ssh2 writes replies into it without looking at
  // write()'s result, so a client that stops reading grows its buffer.
  const socket: (NodeJS.EventEmitter & { writableLength?: number }) | undefined =
    channel._client?._sock;

  /** Replies ssh2 holds because the client's window is exhausted (counting stops at `cap`). */
  function bufferedInSsh2(cap = Infinity) {
    const buffered = channel._buffer;
    if (!Array.isArray(buffered)) return 0;
    let total = 0;
    for (const chunk of buffered) {
      total += chunk?.length ?? 0;
      if (total >= cap) break;
    }
    return total;
  }

  function bufferedInSocket() {
    return Number(socket?.writableLength ?? 0);
  }

  function unsentBytes(cap = Infinity) {
    return bufferedInSocket() + bufferedInSsh2(cap);
  }

  /**
   * Keys are being re-exchanged: ssh2 holds every reply in a queue of its own
   * until the client finishes, so nothing new may start (third review).
   */
  function exchangingKeys() {
    return channel._client?._protocol?._kexinit !== undefined;
  }

  function blocked() {
    return (
      queue.length > 0 ||
      writeBytes > flow.maxWriteBytes ||
      unsentBytes(flow.maxUnsentBytes) >= flow.maxUnsentBytes ||
      exchangingKeys()
    );
  }

  const originalPush = channel.push.bind(channel);
  channel.push = (data: Buffer | null) => {
    if (data !== null) {
      if (closed) return false;
      // ssh2 subtracts the data from the window before push(): a negative window
      // means the client sent more than it was granted (RFC 4254 section 5.2).
      if (typeof channel.incoming?.window === "number" && channel.incoming.window < 0) {
        ctx.log("error", "closing session: the client sent more data than its window allows");
        ctx.closeSession?.("window exceeded");
        stopAll();
        return false;
      }
    }
    const result = originalPush(data);
    if (data !== null && !closed && blocked()) return false;
    return result;
  };

  function resumeWindow() {
    if (closed || !channel._waitChanDrain || blocked()) return;
    channel._waitChanDrain = false;
    windowAdjust(channel);
  }

  // A session blocked on its socket buffer resumes when the socket drains, one
  // blocked by a key re-exchange when that has completed.
  const wake = () => pump();
  socket?.on("drain", wake);
  channel._client?.on?.("handshake", wake);

  // ssh2 emits nothing when its own buffer drains (the client extended its
  // window), so that case is re-checked, backing off while nothing changes.
  function scheduleRetry() {
    if (retryTimer || closed) return;
    const pending = bufferedInSsh2();
    const progressed = pending < lastSsh2Bytes;
    lastSsh2Bytes = pending;
    retryDelay =
      retryDelay === 0 || progressed ? flow.retryMs : Math.min(retryDelay * 2, flow.maxRetryMs);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      pump();
    }, retryDelay);
  }

  // The checks of 64 requests in a row would stop everything else in the daemon.
  function countTurn(ms: number) {
    turnMs += ms;
    nextTurn ??= setImmediate(() => {
      nextTurn = undefined;
      turnMs = 0;
      pump();
    });
  }

  function pump() {
    while (!closed && queue.length > 0 && active < flow.maxActive && turnMs < flow.maxTurnMs) {
      if (unsentBytes(flow.maxUnsentBytes) >= flow.maxUnsentBytes || exchangingKeys()) break;
      const task = queue.shift()!;
      active++;
      const started = performance.now();
      const running = task.start();
      countTurn(performance.now() - started);
      running.finally(() => {
        active--;
        writeBytes -= task.writeBytes;
        pump();
      });
    }
    if (!closed && (queue.length > 0 || channel._waitChanDrain) && bufferedInSsh2(1) > 0) {
      scheduleRetry();
    } else {
      retryDelay = 0;
      lastSsh2Bytes = 0;
    }
    resumeWindow();
  }

  function on(event: string, fn: (id: number, ...args: any[]) => Promise<void> | void) {
    sftp.on(event as any, (id: number, ...args: any[]) => {
      if (closed) return;
      if (!ctx.onRequest()) return;
      if (queue.length >= flow.maxQueued) {
        ctx.log("error", `closing session: more than ${flow.maxQueued} queued requests`);
        ctx.closeSession?.("too many queued requests");
        stopAll();
        return;
      }
      const payload = event === "WRITE" && Buffer.isBuffer(args[2]) ? args[2].length : 0;
      writeBytes += payload;
      queue.push({
        writeBytes: payload,
        start: () =>
          // The synchronous part runs right here, so pump() can measure it.
          new Promise<void>((resolve) => resolve(fn(id, ...args))).catch((error) => {
            const { code, message } = toStatus(error);
            if (code === STATUS_CODE.FAILURE && !(error instanceof SftpError)) {
              ctx.log("error", `${event} failed: ${error?.message ?? error}`);
            }
            if (closed) return;
            try {
              sftp.status(id, code, message);
            } catch {
              // channel already closed
            }
          })
      });
      pump();
    });
  }

  // ---- read-only operations -------------------------------------------------

  on("REALPATH", (id, requested: string) => {
    const virtualPath = toVirtualPath(requested);
    resolvePath(virtualPath);
    sftp.name(id, [{ filename: virtualPath, longname: virtualPath, attrs: {} as Attributes }]);
  });

  const statPath = async (id: number, requested: string) => {
    const absPath = resolveExisting(toVirtualPath(requested));
    sftp.attrs(id, toAttrs(await workspace.stat(absPath)));
  };
  on("STAT", statPath);
  // Links are resolved by the sandbox anyway, so LSTAT reports the target like STAT.
  on("LSTAT", statPath);

  on("FSTAT", async (id, buf: Buffer) => {
    const handle = fileHandle(buf);
    const stat = await serial(handle, () => fs.fstat(handle.fd));
    sftp.attrs(id, toAttrs(stat));
  });

  on("OPENDIR", async (id, requested: string) => {
    const virtualPath = toVirtualPath(requested);
    const absPath = resolveExisting(virtualPath);
    const release = reserveHandle();
    try {
      const dir = await workspace.openDir(absPath);
      let reader: fs.Dir;
      try {
        // Opened through the verified directory (its /proc/self/fd link on Linux).
        reader = await fs.opendir(dir.dir, { bufferSize: READDIR_BATCH });
      } catch (error) {
        await dir.close();
        throw error;
      }
      if (closed) {
        // The session ended while the open was in progress (design D2).
        await closeDirHandle({ dir, reader });
        return;
      }
      sftp.handle(
        id,
        newHandle({ kind: "dir", absPath, virtualPath, dir, reader, chain: Promise.resolve() })
      );
    } finally {
      release();
    }
  });

  // One READDIR reply: the next batch of at most READDIR_BATCH entries.
  async function listBatch(id: number, handle: DirHandle): Promise<void> {
    const batch: fs.Dirent[] = [];
    while (batch.length < READDIR_BATCH) {
      const entry = await handle.reader.read();
      if (!entry) break;
      batch.push(entry);
    }
    if (closed) return;
    if (batch.length === 0) {
      sftp.status(id, STATUS_CODE.EOF);
      return;
    }
    const names: FileEntry[] = [];
    for (const entry of batch) {
      const child = path.join(handle.dir.dir, entry.name);
      let stat: fs.Stats;
      try {
        stat = await fs.lstat(child);
        if (stat.isSymbolicLink()) {
          // Follow links only when they stay inside the workspace, through the
          // verified lookup (never stat() of a path that could be swapped).
          const linkStat = stat;
          stat = await workspace.stat(path.join(handle.absPath, entry.name)).catch(() => linkStat);
        }
      } catch {
        continue; // vanished or unreadable entry
      }
      names.push({
        filename: entry.name,
        longname: longName(entry.name, stat),
        attrs: toAttrs(stat)
      });
    }
    if (closed) return;
    // Every entry of this batch vanished: the listing is not over yet.
    if (names.length === 0) return listBatch(id, handle);
    sftp.name(id, names);
  }

  on("READDIR", (id, buf: Buffer) => {
    const handle = getHandle(buf);
    if (!handle || handle.kind !== "dir") throw failure("Invalid handle");
    return serial(handle, () => listBatch(id, handle));
  });

  // ---- file transfer --------------------------------------------------------

  on("OPEN", async (id, requested: string, flags: number, attrs: Attributes) => {
    const virtualPath = toVirtualPath(requested);
    const nodeFlags = toNodeOpenFlags(flags);
    if (nodeFlags == null) throw failure("Unsupported open flags");
    const writable =
      (flags & (OPEN_MODE.WRITE | OPEN_MODE.APPEND | OPEN_MODE.CREAT | OPEN_MODE.TRUNC)) !== 0;
    if (virtualPath === "/") throw failure("Is a directory");
    const release = reserveHandle();
    try {
      const absPath = writable ? resolvePath(virtualPath) : resolveExisting(virtualPath);
      const mode = typeof attrs?.mode === "number" ? attrs.mode & MODE_MASK : 0o644;
      const opened = await workspace.openFile(absPath, nodeFlags, mode);
      if (closed) {
        // The session ended while the open was in progress (design D2).
        await fs.close(opened.fd).catch(() => {});
        return;
      }
      sftp.handle(
        id,
        newHandle({
          kind: "file",
          fd: opened.fd,
          absPath: opened.realPath,
          virtualPath,
          writable,
          wrote: false,
          read: false,
          chain: Promise.resolve()
        })
      );
    } finally {
      release();
    }
  });

  // Queue work on the handle. Must be called before the first await of a request
  // handler, so the queue order is the arrival order.
  function serial<T>(handle: Handle, work: () => Promise<T>): Promise<T> {
    const run = handle.chain.then(work, work);
    handle.chain = run.catch(() => undefined);
    return run;
  }

  on("READ", (id, buf: Buffer, offset: number, length: number) => {
    const handle = fileHandle(buf);
    return serial(handle, async () => {
      const size = Math.min(Math.max(0, length), flow.maxReadLength);
      await ctx.downloadLimiter.consume(size, sessionEnded.signal);
      if (closed) return;
      const data = Buffer.alloc(size);
      const { bytesRead } = await fs.read(handle.fd, data, 0, size, offset);
      if (closed) return;
      if (bytesRead === 0) {
        sftp.status(id, STATUS_CODE.EOF);
        return;
      }
      handle.read = true;
      stats.addDownloadBytes(bytesRead);
      sftp.data(id, data.subarray(0, bytesRead));
    });
  });

  on("WRITE", (id, buf: Buffer, offset: number, data: Buffer) => {
    const handle = fileHandle(buf);
    return serial(handle, async () => {
      if (!handle.writable) throw denied();
      await ctx.uploadLimiter.consume(data.length, sessionEnded.signal);
      assertOpen();
      await writeFully(handle.fd, data, data.length, offset);
      handle.wrote = true;
      stats.addUploadBytes(data.length);
      if (closed) return;
      sftp.status(id, STATUS_CODE.OK);
    });
  });

  on("CLOSE", async (id, buf: Buffer) => {
    const handle = getHandle(buf);
    if (!handle) throw failure("Invalid handle");
    handles.delete(buf.readUInt32BE(0));
    if (handle.kind === "dir") {
      await serial(handle, async () => undefined);
      await closeDirHandle(handle);
    } else {
      await serial(handle, async () => undefined);
      await fs.close(handle.fd);
      if (handle.writable) {
        await syncOwnership(handle.absPath);
        if (handle.wrote) {
          stats.fileUploaded();
          ctx.log("write", handle.virtualPath);
        }
      } else if (handle.read) {
        stats.fileDownloaded();
      }
    }
    sftp.status(id, STATUS_CODE.OK);
  });

  // ---- mutations (refused while busy / starting) ----------------------------

  on("MKDIR", async (id, requested: string) => {
    assertMutable("create directories");
    const virtualPath = toVirtualPath(requested);
    if (virtualPath === "/") throw failure("File already exists");
    const absPath = resolvePath(virtualPath);
    // Not recursive: the parent must exist (design D10).
    await workspace.mkdir(absPath, 0o755);
    await syncOwnership(absPath);
    ctx.log("mkdir", virtualPath);
    sftp.status(id, STATUS_CODE.OK);
  });

  on("REMOVE", async (id, requested: string) => {
    assertMutable("delete files");
    const virtualPath = toVirtualPath(requested);
    if (virtualPath === "/") throw denied();
    const absPath = resolveExisting(virtualPath);
    // Files and links only, never recursive.
    await workspace.unlink(absPath);
    stats.deleted();
    ctx.log("delete", virtualPath);
    sftp.status(id, STATUS_CODE.OK);
  });

  on("RMDIR", async (id, requested: string) => {
    assertMutable("delete directories");
    const virtualPath = toVirtualPath(requested);
    if (virtualPath === "/") throw denied();
    const absPath = resolveExisting(virtualPath);
    // Non-recursive: only empty directories (clients delete the contents first).
    await workspace.rmdir(absPath);
    stats.deleted();
    ctx.log("rmdir", virtualPath);
    sftp.status(id, STATUS_CODE.OK);
  });

  on("RENAME", async (id, fromRequested: string, toRequested: string) => {
    assertMutable("rename files");
    const from = toVirtualPath(fromRequested);
    const to = toVirtualPath(toRequested);
    if (from === "/" || to === "/") throw denied();
    const fromAbs = resolveExisting(from);
    const toAbs = resolvePath(to);
    // A move across file systems copies, and is cancelled with the session
    // (design D12). Never overwrites an existing target.
    await workspace.rename(fromAbs, toAbs, { signal: sessionEnded.signal });
    stats.renamed();
    ctx.log("rename", `${from} -> ${to}`);
    sftp.status(id, STATUS_CODE.OK);
  });

  async function applyAttrs(target: { path?: string; fd?: number }, attrs: Attributes) {
    assertOpen();
    if (typeof attrs.size === "number") {
      if (attrs.size < 0) throw failure("Invalid size");
      if (target.fd != null) await fs.ftruncate(target.fd, attrs.size);
      else await fs.truncate(target.path!, attrs.size);
    }
    if (typeof attrs.mode === "number") {
      // Permission bits without world-write; setuid/setgid/sticky are never applied.
      const mode = attrs.mode & MODE_MASK;
      if (target.fd != null) await fs.fchmod(target.fd, mode);
      else await fs.chmod(target.path!, mode);
    }
    if (typeof attrs.atime === "number" && typeof attrs.mtime === "number") {
      if (target.fd != null) await fs.futimes(target.fd, attrs.atime, attrs.mtime);
      else await fs.utimes(target.path!, attrs.atime, attrs.mtime);
    }
    // uid / gid are ignored on purpose: ownership follows the instance run-as user.
  }

  on("SETSTAT", async (id, requested: string, attrs: Attributes) => {
    assertMutable("change file attributes");
    const virtualPath = toVirtualPath(requested);
    // The workspace root's own attributes never change over SFTP (design D10).
    if (virtualPath === "/") throw denied();
    const absPath = resolveExisting(virtualPath);
    const values = attrs ?? ({} as Attributes);
    await workspace.withTarget(absPath, typeof values.size === "number", (target) =>
      applyAttrs(target, values)
    );
    ctx.log("setstat", virtualPath);
    sftp.status(id, STATUS_CODE.OK);
  });

  on("FSETSTAT", async (id, buf: Buffer, attrs: Attributes) => {
    assertMutable("change file attributes");
    const handle = fileHandle(buf);
    await serial(handle, () => applyAttrs({ fd: handle.fd }, attrs ?? ({} as Attributes)));
    ctx.log("setstat", handle.virtualPath);
    sftp.status(id, STATUS_CODE.OK);
  });

  // ---- unsupported ----------------------------------------------------------

  const unsupported = (id: number) => {
    sftp.status(id, STATUS_CODE.OP_UNSUPPORTED, "Operation unsupported");
  };
  on("SYMLINK", unsupported);
  on("READLINK", unsupported);
  // Without a handler ssh2 answers these itself, past the queue (third review).
  on("EXTENDED", unsupported);

  async function syncOwnership(absPath: string) {
    try {
      await ctx.syncOwnership(absPath);
    } catch (error: any) {
      ctx.log("error", `ownership sync failed for ${absPath}: ${error?.message ?? error}`);
    }
  }

  /** Stop scheduling: queued requests are dropped, running ones finish silently. */
  function stopAll() {
    if (!closed) {
      socket?.off("drain", wake);
      channel._client?.off?.("handshake", wake);
    }
    closed = true;
    sessionEnded.abort();
    queue.length = 0;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    if (nextTurn) clearImmediate(nextTurn);
    nextTurn = undefined;
  }

  /** Close a directory handle's reader and verified directory. */
  async function closeDirHandle(handle: { dir: OpenedDir; reader: fs.Dir }) {
    await handle.reader.close().catch(() => {});
    await handle.dir.close();
  }

  /** Close every open file and directory descriptor (session end). */
  async function closeAll() {
    stopAll();
    const open = Array.from(handles.values());
    handles.clear();
    for (const handle of open) {
      if (handle.kind === "dir") {
        await handle.chain;
        await closeDirHandle(handle);
        continue;
      }
      await handle.chain;
      await fs.close(handle.fd).catch(() => {});
      if (handle.writable) {
        await syncOwnership(handle.absPath);
        if (handle.wrote) stats.fileUploaded();
      } else if (handle.read) {
        stats.fileDownloaded();
      }
    }
  }

  return {
    closeAll,
    handleCount: () => handles.size,
    // Introspection for tests and logs.
    flowState: (): SftpFlowState => ({
      queued: queue.length,
      active,
      writeBytes,
      unsent: unsentBytes(),
      socket: bufferedInSocket(),
      window: channel.incoming?.window as number | undefined,
      opening
    })
  };
}
