import fs from "fs-extra";
import path from "path";
import { utils, type Attributes, type FileEntry, type SFTPWrapper } from "ssh2";
import type Instance from "../../entity/instance/instance";
import type FileManager from "../system_file";
import type { SftpIdentity } from "./credential_store";
import { SFTP_LIMITS, SftpRateLimiter } from "./limits";
import type { SftpSessionStats } from "./session_stats";

// SFTP request handler on top of the workspace sandbox (design D6).
// Every path goes through FileManager.toAbsolutePath / checkPath / check, which
// resolve physical paths (symlinks, junctions) and refuse anything outside the
// instance workspace, before any fs call is made.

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
const MAX_READ_LENGTH = 256 * 1024;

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
  entries?: fs.Dirent[];
  offset: number;
}

type Handle = FileHandle | DirHandle;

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
}

/** Normalize a client path to a virtual absolute path rooted at the workspace ("/"). */
export function toVirtualPath(input: string) {
  if (typeof input !== "string" || input.includes("\0")) throw denied();
  // Clients send "/"; treat backslashes as separators too so Windows hosts cannot be tricked.
  const unified = input.replace(/\\/g, "/");
  const normalized = path.posix.normalize("/" + unified);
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
    default:
      return { code: STATUS_CODE.FAILURE, message: "Failure" };
  }
}

export function attachSftpHandler(sftp: SFTPWrapper, ctx: SftpHandlerContext) {
  const { fileManager, instance, stats } = ctx;
  const maxHandles = ctx.maxHandles ?? SFTP_LIMITS.maxHandles;
  const handles = new Map<number, Handle>();
  let nextHandleId = 1;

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

  function assertQuota() {
    const usage = Number(instance.info?.storageUsage ?? 0);
    const limit = Number(instance.info?.storageLimit ?? 0);
    if (limit > 0 && usage >= limit) throw failure("Disk quota exceeded");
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

  // ---- request wrapper ------------------------------------------------------

  function on(event: string, fn: (id: number, ...args: any[]) => Promise<void> | void) {
    sftp.on(event as any, (id: number, ...args: any[]) => {
      if (!ctx.onRequest()) return;
      Promise.resolve()
        .then(() => fn(id, ...args))
        .catch((error) => {
          const { code, message } = toStatus(error);
          if (code === STATUS_CODE.FAILURE && !(error instanceof SftpError)) {
            ctx.log("error", `${event} failed: ${error?.message ?? error}`);
          }
          try {
            sftp.status(id, code, message);
          } catch {
            // channel already closed
          }
        });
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
    sftp.attrs(id, toAttrs(await fs.stat(absPath)));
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
    if (!(await fs.stat(absPath)).isDirectory()) throw failure("Not a directory");
    if (handles.size >= maxHandles) throw failure("Too many open handles");
    sftp.handle(id, newHandle({ kind: "dir", absPath, virtualPath, offset: 0 }));
  });

  on("READDIR", async (id, buf: Buffer) => {
    const handle = getHandle(buf);
    if (!handle || handle.kind !== "dir") throw failure("Invalid handle");
    if (!handle.entries) handle.entries = await fs.readdir(handle.absPath, { withFileTypes: true });
    if (handle.offset >= handle.entries.length) {
      sftp.status(id, STATUS_CODE.EOF);
      return;
    }
    const batch = handle.entries.slice(handle.offset, handle.offset + READDIR_BATCH);
    handle.offset += batch.length;
    const names: FileEntry[] = [];
    for (const entry of batch) {
      const childVirtual = path.posix.join(handle.virtualPath, entry.name);
      const childAbs = path.join(handle.absPath, entry.name);
      let stat: fs.Stats;
      try {
        if (entry.isSymbolicLink()) {
          // Follow links only when they stay inside the workspace; never stat outside targets.
          try {
            resolveExisting(childVirtual);
            stat = await fs.stat(childAbs);
          } catch {
            stat = await fs.lstat(childAbs);
          }
        } else {
          stat = await fs.stat(childAbs);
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
    if (names.length === 0) {
      sftp.status(id, STATUS_CODE.EOF);
      return;
    }
    sftp.name(id, names);
  });

  // ---- file transfer --------------------------------------------------------

  on("OPEN", async (id, requested: string, flags: number, attrs: Attributes) => {
    const virtualPath = toVirtualPath(requested);
    const nodeFlags = toNodeOpenFlags(flags);
    if (nodeFlags == null) throw failure("Unsupported open flags");
    const writable =
      (flags & (OPEN_MODE.WRITE | OPEN_MODE.APPEND | OPEN_MODE.CREAT | OPEN_MODE.TRUNC)) !== 0;
    if (virtualPath === "/") throw failure("Is a directory");
    if (handles.size >= maxHandles) throw failure("Too many open handles");
    let absPath: string;
    if (writable) {
      assertQuota();
      absPath = resolvePath(virtualPath);
    } else {
      absPath = resolveExisting(virtualPath);
    }
    const mode = typeof attrs?.mode === "number" ? attrs.mode & 0o777 : 0o644;
    const fd = await fs.open(absPath, nodeFlags, mode);
    const stat = await fs.fstat(fd).catch(() => undefined);
    if (stat?.isDirectory()) {
      await fs.close(fd).catch(() => {});
      throw failure("Is a directory");
    }
    sftp.handle(
      id,
      newHandle({
        kind: "file",
        fd,
        absPath,
        virtualPath,
        writable,
        wrote: false,
        read: false,
        chain: Promise.resolve()
      })
    );
  });

  // Queue work on the handle. Must be called before the first await of a request
  // handler, so the queue order is the arrival order.
  function serial<T>(handle: FileHandle, work: () => Promise<T>): Promise<T> {
    const run = handle.chain.then(work, work);
    handle.chain = run.catch(() => undefined);
    return run;
  }

  on("READ", (id, buf: Buffer, offset: number, length: number) => {
    const handle = fileHandle(buf);
    return serial(handle, async () => {
      const size = Math.min(Math.max(0, length), MAX_READ_LENGTH);
      await ctx.downloadLimiter.consume(size);
      const data = Buffer.alloc(size);
      const { bytesRead } = await fs.read(handle.fd, data, 0, size, offset);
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
      assertQuota();
      await ctx.uploadLimiter.consume(data.length);
      await fs.write(handle.fd, data, 0, data.length, offset);
      handle.wrote = true;
      stats.addUploadBytes(data.length);
      sftp.status(id, STATUS_CODE.OK);
    });
  });

  on("CLOSE", async (id, buf: Buffer) => {
    const handle = getHandle(buf);
    if (!handle) throw failure("Invalid handle");
    handles.delete(buf.readUInt32BE(0));
    if (handle.kind === "file") {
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
    assertQuota();
    const virtualPath = toVirtualPath(requested);
    const absPath = resolvePath(virtualPath);
    if (fs.existsSync(absPath)) throw failure("File already exists");
    fileManager.mkdir(relativeName(virtualPath));
    await syncOwnership(absPath);
    ctx.log("mkdir", virtualPath);
    sftp.status(id, STATUS_CODE.OK);
  });

  on("REMOVE", async (id, requested: string) => {
    assertMutable("delete files");
    const virtualPath = toVirtualPath(requested);
    const absPath = resolveExisting(virtualPath);
    if ((await fs.lstat(absPath)).isDirectory()) throw failure("Is a directory");
    await fileManager.delete(relativeName(virtualPath));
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
    await fs.rmdir(absPath);
    stats.deleted();
    ctx.log("rmdir", virtualPath);
    sftp.status(id, STATUS_CODE.OK);
  });

  on("RENAME", async (id, fromRequested: string, toRequested: string) => {
    assertMutable("rename files");
    const from = toVirtualPath(fromRequested);
    const to = toVirtualPath(toRequested);
    if (from === "/" || to === "/") throw denied();
    resolveExisting(from);
    const target = resolvePath(to);
    if (fs.existsSync(target)) throw failure("File already exists");
    // FileManager.move re-checks both paths and never overwrites.
    await fileManager.move(relativeName(from), relativeName(to));
    stats.renamed();
    ctx.log("rename", `${from} -> ${to}`);
    sftp.status(id, STATUS_CODE.OK);
  });

  async function applyAttrs(target: { path?: string; fd?: number }, attrs: Attributes) {
    if (typeof attrs.size === "number") {
      if (attrs.size < 0) throw failure("Invalid size");
      const current = target.fd != null ? await fs.fstat(target.fd) : await fs.stat(target.path!);
      if (attrs.size > current.size) assertQuota();
      if (target.fd != null) await fs.ftruncate(target.fd, attrs.size);
      else await fs.truncate(target.path!, attrs.size);
    }
    if (typeof attrs.mode === "number") {
      // Permission bits only: setuid/setgid/sticky are never applied over SFTP.
      const mode = attrs.mode & 0o777;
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
    const absPath = resolveExisting(virtualPath);
    await applyAttrs({ path: absPath }, attrs ?? ({} as Attributes));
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

  async function syncOwnership(absPath: string) {
    try {
      await ctx.syncOwnership(absPath);
    } catch (error: any) {
      ctx.log("error", `ownership sync failed for ${absPath}: ${error?.message ?? error}`);
    }
  }

  /** Close every open file descriptor (session end). */
  async function closeAll() {
    const open = Array.from(handles.values());
    handles.clear();
    for (const handle of open) {
      if (handle.kind !== "file") continue;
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

  return { closeAll, handleCount: () => handles.size };
}
