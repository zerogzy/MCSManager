import * as nodeFs from "fs";
import fs from "fs-extra";
import path from "path";
import { descriptorPath, isInsideRoot, O_PATH, procFdAvailable } from "../../tools/fd_path";

// Race-free filesystem access inside one instance workspace (harden-sftp-server
// design D1).
//
// The workspace sandbox (FileManager) checks a path and returns it as text; a
// later fs call resolves that text again, so a directory swapped for a link in
// between would be followed outside the workspace. Every effect here is applied
// to something that was opened first and then verified to lie inside the
// workspace, and nothing is opened before its type is known (an existing entry
// is located first, with O_PATH on Linux and lstat elsewhere; see locate()):
//   - files: a descriptor whose location is checked before any read, write or
//     truncation (truncation is deferred until after the check);
//   - directory entries (create, remove, rename, lstat): the parent directory is
//     opened and verified, and the entry is addressed as /proc/self/fd/<n>/<name>,
//     which the kernel resolves through the opened directory, not the path text.
// On Linux the location of a descriptor is read from /proc/self/fd/<n>. Where
// /proc is not available (Windows, macOS, containers without /proc) the check
// falls back to realpath + device/inode comparison, which narrows but does not
// close the window for directory-entry operations.

const C = fs.constants as typeof fs.constants & {
  O_DIRECTORY?: number;
  O_NOFOLLOW?: number;
  O_NOCTTY?: number;
};
const O_NONBLOCK = C.O_NONBLOCK ?? 0;
const O_NOFOLLOW = C.O_NOFOLLOW ?? 0;
const O_DIRECTORY = C.O_DIRECTORY ?? 0;
// Never make an opened terminal the daemon's controlling terminal.
const O_NOCTTY = C.O_NOCTTY ?? 0;
// Creating a file whose name appeared after the lookup restarts the lookup.
const CREATE_RETRIES = 2;

function errorWithCode(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

const outsideError = () =>
  Object.assign(errorWithCode("EACCES", "Path outside the workspace"), { outsideWorkspace: true });
const notRegularError = () => errorWithCode("ENOTREG", "Not a regular file");
const changedError = () => errorWithCode("EAGAIN", "The entry changed during the operation");

export interface OpenedFile {
  fd: number;
  stat: fs.Stats;
  // Real path of the opened file (link resolved), for ownership sync and logs.
  realPath: string;
}

/** A verified directory: `dir` addresses it race-free until `close()`. */
export interface OpenedDir {
  dir: string;
  // Descriptor of the directory when /proc is used (metadata changes).
  fd?: number;
  close: () => Promise<void>;
}

/** An existing entry that has been located but not opened. Never a link once returned by locate(). */
interface Located {
  stat: fs.Stats;
  // Verified real path of the entry.
  realPath: string;
  // Open exactly this inode (with O_NOCTTY | O_NONBLOCK added).
  open: (flags: number) => Promise<number>;
  close: () => Promise<void>;
}

export interface WorkspaceFsHooks {
  // Replace rename(2) and link(2), e.g. to force EXDEV in tests of the
  // cross-file-system move.
  rename?: (from: string, to: string) => Promise<void>;
  link?: (from: string, to: string) => Promise<void>;
  // Called before every chunk a copy writes (tests act during a copy).
  beforeChunk?: () => void;
  // Called right before a change is made; throws to prevent it (the session has
  // ended, design D2 third review).
  beforeEffect?: () => void;
  // Smaller copy limits for tests.
  copyLimits?: Partial<typeof COPY_LIMITS>;
}

/** Limits of a move across file systems (design D12, second review). */
const COPY_LIMITS = {
  maxDepth: 64,
  maxEntries: 100_000,
  // Copies running at once in the daemon; further moves wait in arrival order.
  concurrency: 2
};

export interface RenameOptions {
  // Cancels a copy across file systems (the session ended); it is rolled back.
  signal?: AbortSignal;
}

interface CopyState {
  limits: typeof COPY_LIMITS;
  options: RenameOptions;
  entries: number;
  // Source entries copied completely, by device:inode, as they were before their
  // contents were read.
  copied: Map<string, fs.Stats>;
}

/** A target entry created by a copy, so a rollback removes nothing else. */
interface CreatedEntry {
  id: string;
  children?: { name: string; entry: CreatedEntry }[];
}

const COPY_CHUNK = 1024 * 1024;

/**
 * Write all `length` bytes: write(2) may write less, e.g. on a disk that fills
 * up, and reports the error only on the next call (design D10, third review).
 */
export async function writeFully(fd: number, data: Buffer, length: number, position: number) {
  let written = 0;
  while (written < length) {
    const { bytesWritten } = await fs.write(
      fd,
      data,
      written,
      length - written,
      position + written
    );
    if (bytesWritten <= 0) throw errorWithCode("ENOSPC", "No space left on device");
    written += bytesWritten;
  }
}

export class WorkspaceFs {
  /** Real path of the workspace root, fixed for the lifetime of this object. */
  readonly root: string;
  /** The workspace root as configured (may contain links), for recognizing it. */
  private readonly top: string;
  private readonly useProc: boolean;
  private readonly hooks: WorkspaceFsHooks;

  // Plain fields instead of parameter properties: the module stays loadable by
  // Node's type stripping, which tests use to run it in a separate process.
  constructor(workspaceRoot: string, useProc = procFdAvailable(), hooks: WorkspaceFsHooks = {}) {
    this.root = fs.realpathSync(workspaceRoot);
    this.top = path.resolve(workspaceRoot);
    this.useProc = useProc;
    this.hooks = hooks;
  }

  // ---- verification ---------------------------------------------------------

  /**
   * Verify that `fd` refers to an object inside the workspace. `hint` is the
   * path that was opened (used by the fallback). Throws EACCES otherwise.
   */
  async verifyFd(fd: number, hint: string): Promise<string> {
    if (this.useProc) {
      const real = await descriptorPath(fd);
      if (!isInsideRoot(this.root, real)) throw outsideError();
      return real;
    }
    const real = await fs.realpath(hint);
    if (!isInsideRoot(this.root, real)) throw outsideError();
    const [opened, named] = await Promise.all([
      new Promise<nodeFs.BigIntStats>((resolve, reject) =>
        nodeFs.fstat(fd, { bigint: true }, (error, stats) =>
          error ? reject(error) : resolve(stats)
        )
      ),
      nodeFs.promises.stat(real, { bigint: true })
    ]);
    if (opened.dev !== named.dev || opened.ino !== named.ino) throw outsideError();
    return real;
  }

  private async closeQuietly(fd: number) {
    await fs.close(fd).catch(() => {});
  }

  // ---- directories ----------------------------------------------------------

  /** Open and verify a directory inside the workspace. */
  async openDir(absPath: string): Promise<OpenedDir> {
    if (this.useProc) {
      const fd = await fs.open(absPath, C.O_RDONLY | O_DIRECTORY | O_NONBLOCK);
      try {
        await this.verifyFd(fd, absPath);
      } catch (error) {
        await this.closeQuietly(fd);
        throw error;
      }
      return { dir: `/proc/self/fd/${fd}`, fd, close: () => this.closeQuietly(fd) };
    }
    const real = await fs.realpath(absPath);
    if (!isInsideRoot(this.root, real)) throw outsideError();
    if (!(await fs.stat(real)).isDirectory()) throw errorWithCode("ENOTDIR", "Not a directory");
    return { dir: real, close: async () => undefined };
  }

  /**
   * Open a directory entry addressed through a verified parent, without following
   * a link at the entry itself, and verify it. `expected` (from lstat) must match.
   */
  private async openDirEntry(entry: string, expected?: fs.Stats): Promise<OpenedDir> {
    if (this.useProc) {
      const fd = await fs.open(entry, C.O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_NONBLOCK);
      try {
        await this.verifyFd(fd, entry);
        if (expected) {
          const opened = await fs.fstat(fd);
          if (opened.dev !== expected.dev || opened.ino !== expected.ino) throw changedError();
        }
      } catch (error) {
        await this.closeQuietly(fd);
        throw error;
      }
      return { dir: `/proc/self/fd/${fd}`, fd, close: () => this.closeQuietly(fd) };
    }
    const info = await fs.lstat(entry);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw errorWithCode("ENOTDIR", "Not a directory");
    }
    if (expected && (info.dev !== expected.dev || info.ino !== expected.ino)) throw changedError();
    const real = await fs.realpath(entry);
    if (!isInsideRoot(this.root, real)) throw outsideError();
    return { dir: real, close: async () => undefined };
  }

  /**
   * Run `fn` with the verified parent directory of `absPath` and the entry name.
   * The entry itself is never followed by this helper.
   */
  async withParent<T>(absPath: string, fn: (entry: string) => Promise<T>): Promise<T> {
    const name = path.basename(absPath);
    if (!name || name === "." || name === "..") throw outsideError();
    const parent = await this.openDir(path.dirname(absPath));
    try {
      return await fn(path.join(parent.dir, name));
    } finally {
      await parent.close();
    }
  }

  // ---- locating entries without opening them (design D1, second review) ------
  //
  // Opening is itself an effect: a terminal becomes the controlling terminal of
  // a session leader opening it without O_NOCTTY, some devices act on open, and
  // a FIFO's other end sees the open. So an entry is first located without being
  // opened (O_PATH on Linux, lstat elsewhere), its type is checked, and only a
  // regular file or a directory is then opened, exactly that inode.

  private isRoot(absPath: string) {
    const resolved = path.resolve(absPath);
    return resolved === this.root || resolved === this.top;
  }

  /**
   * Locate an existing entry. A link at the entry is followed once when its real
   * path is inside the workspace (dangling links and links leading out are
   * refused); the result is never a link.
   */
  private async locate(absPath: string, hops = 1): Promise<Located> {
    if (this.isRoot(absPath)) return this.locateRoot();
    const name = path.basename(absPath);
    if (!name || name === "." || name === "..") throw outsideError();
    const parent = await this.openDir(path.dirname(absPath));
    let located: Located;
    try {
      located = await this.locateEntry(path.join(parent.dir, name));
    } finally {
      // The O_PATH descriptor keeps naming the inode; the fallback uses real paths.
      await parent.close();
    }
    if (!located.stat.isSymbolicLink()) return located;
    await located.close();
    if (hops <= 0) throw changedError();
    const real = await fs.realpath(absPath).catch(() => undefined);
    if (!real || !isInsideRoot(this.root, real)) throw outsideError();
    return this.locate(real, hops - 1);
  }

  /** Locate an entry addressed through a verified parent, without following it. */
  private async locateEntry(entry: string): Promise<Located> {
    if (this.useProc && O_PATH) {
      const pathFd = await fs.open(entry, O_PATH | O_NOFOLLOW);
      try {
        const stat = await fs.fstat(pathFd);
        const realPath = stat.isSymbolicLink() ? entry : await descriptorPath(pathFd);
        if (!stat.isSymbolicLink() && !isInsideRoot(this.root, realPath)) throw outsideError();
        return {
          stat,
          realPath,
          open: (flags) => this.reopen(`/proc/self/fd/${pathFd}`, flags, stat),
          close: () => this.closeQuietly(pathFd)
        };
      } catch (error) {
        await this.closeQuietly(pathFd);
        throw error;
      }
    }
    const stat = await fs.lstat(entry);
    if (!stat.isSymbolicLink() && !isInsideRoot(this.root, entry)) throw outsideError();
    return {
      stat,
      realPath: entry,
      open: async (flags) => {
        const fd = await this.reopen(entry, flags | O_NOFOLLOW, stat);
        try {
          await this.verifyFd(fd, entry);
          return fd;
        } catch (error) {
          await this.closeQuietly(fd);
          throw error;
        }
      },
      close: async () => undefined
    };
  }

  private async locateRoot(): Promise<Located> {
    if (this.useProc && O_PATH) {
      const pathFd = await fs.open(this.root, O_PATH | O_DIRECTORY);
      try {
        const stat = await fs.fstat(pathFd);
        if ((await descriptorPath(pathFd)) !== this.root) throw outsideError();
        return {
          stat,
          realPath: this.root,
          open: (flags) => this.reopen(`/proc/self/fd/${pathFd}`, flags, stat),
          close: () => this.closeQuietly(pathFd)
        };
      } catch (error) {
        await this.closeQuietly(pathFd);
        throw error;
      }
    }
    const stat = await fs.stat(this.root);
    return {
      stat,
      realPath: this.root,
      open: (flags) => this.reopen(this.root, flags, stat),
      close: async () => undefined
    };
  }

  /** Open `target` and require it to be the inode that was located. */
  private async reopen(target: string, flags: number, expected: fs.Stats) {
    const fd = await fs.open(target, flags | O_NOCTTY | O_NONBLOCK);
    try {
      const opened = await fs.fstat(fd);
      if (opened.dev !== expected.dev || opened.ino !== expected.ino) throw changedError();
      return fd;
    } catch (error) {
      await this.closeQuietly(fd);
      throw error;
    }
  }

  // ---- files ----------------------------------------------------------------

  /**
   * Open a regular file. An existing entry is located and type-checked before it
   * is opened, so a directory, FIFO, socket or device is refused without being
   * opened; a link must resolve inside the workspace. A new file is created with
   * O_EXCL through the verified parent, so an entry that appears meanwhile is
   * never opened by name. `O_TRUNC` is applied only after the checks.
   */
  async openFile(absPath: string, flags: number, mode: number): Promise<OpenedFile> {
    const truncate = (flags & C.O_TRUNC) !== 0;
    const create = (flags & C.O_CREAT) !== 0;
    const exclusive = create && (flags & C.O_EXCL) !== 0;
    const openFlags = flags & ~(C.O_TRUNC | C.O_CREAT | C.O_EXCL);
    for (let attempt = 0; ; attempt++) {
      if (!exclusive) {
        let located: Located | undefined;
        try {
          located = await this.locate(absPath);
        } catch (error: any) {
          if (!create || error?.code !== "ENOENT") throw error;
        }
        if (located) {
          try {
            return await this.openLocated(located, openFlags, truncate);
          } finally {
            await located.close();
          }
        }
      }
      try {
        return await this.createFile(absPath, openFlags, mode);
      } catch (error: any) {
        // The entry appeared after it was looked up: locate it again.
        if (exclusive || error?.code !== "EEXIST" || attempt >= CREATE_RETRIES) throw error;
      }
    }
  }

  private async openLocated(located: Located, flags: number, truncate: boolean) {
    if (located.stat.isDirectory()) throw errorWithCode("EISDIR", "Is a directory");
    if (!located.stat.isFile()) throw notRegularError();
    const fd = await located.open(flags);
    try {
      if (truncate) {
        this.hooks.beforeEffect?.();
        await fs.ftruncate(fd, 0);
      }
      const stat = await fs.fstat(fd);
      return { fd, stat, realPath: located.realPath };
    } catch (error) {
      await this.closeQuietly(fd);
      throw error;
    }
  }

  private async createFile(absPath: string, flags: number, mode: number): Promise<OpenedFile> {
    if (this.isRoot(absPath)) throw errorWithCode("EISDIR", "Is a directory");
    return this.withParent(absPath, async (entry) => {
      this.hooks.beforeEffect?.();
      const fd = await fs.open(
        entry,
        flags | C.O_CREAT | C.O_EXCL | O_NOFOLLOW | O_NOCTTY | O_NONBLOCK,
        mode
      );
      try {
        const realPath = await this.verifyFd(fd, entry);
        const stat = await fs.fstat(fd);
        if (!stat.isFile()) throw notRegularError();
        return { fd, stat, realPath };
      } catch (error) {
        await this.closeQuietly(fd);
        throw error;
      }
    });
  }

  /**
   * Run `fn` with a descriptor of an existing regular file or directory (for
   * fstat / fchmod / futimes / ftruncate). Other file types are refused without
   * being opened, and so is the workspace root itself, also through a link
   * (design D10). Directories cannot be opened on Windows; there `fn` receives
   * the verified real path instead.
   */
  async withTarget<T>(
    absPath: string,
    needWrite: boolean,
    fn: (target: { fd?: number; path?: string }) => Promise<T>
  ): Promise<T> {
    const located = await this.locate(absPath);
    try {
      if (located.realPath === this.root) {
        throw errorWithCode("EACCES", "The workspace root cannot be changed");
      }
      const { stat } = located;
      if (stat.isDirectory()) {
        if (needWrite) throw errorWithCode("EISDIR", "Is a directory");
        if (process.platform === "win32") return await fn({ path: located.realPath });
        const fd = await located.open(C.O_RDONLY | O_DIRECTORY);
        try {
          return await fn({ fd });
        } finally {
          await this.closeQuietly(fd);
        }
      }
      if (!stat.isFile()) throw notRegularError();
      const fd = await located.open(needWrite ? C.O_WRONLY : C.O_RDONLY);
      try {
        return await fn({ fd });
      } finally {
        await this.closeQuietly(fd);
      }
    } finally {
      await located.close();
    }
  }

  /**
   * stat() of an existing path, following a link that stays inside the
   * workspace. The metadata is read without opening the object, so it works for
   * every file type.
   */
  async stat(absPath: string): Promise<fs.Stats> {
    const located = await this.locate(absPath);
    try {
      return located.stat;
    } finally {
      await located.close();
    }
  }

  // ---- directory entries ----------------------------------------------------

  async mkdir(absPath: string, mode: number) {
    await this.withParent(absPath, async (entry) => {
      this.hooks.beforeEffect?.();
      await fs.mkdir(entry, { mode });
    });
  }

  /** Remove a file or link (never a directory, never recursive). */
  async unlink(absPath: string) {
    await this.withParent(absPath, async (entry) => {
      if ((await fs.lstat(entry)).isDirectory()) throw errorWithCode("EISDIR", "Is a directory");
      this.hooks.beforeEffect?.();
      await fs.unlink(entry);
    });
  }

  /** Remove an empty directory. */
  async rmdir(absPath: string) {
    await this.withParent(absPath, async (entry) => {
      this.hooks.beforeEffect?.();
      await fs.rmdir(entry);
    });
  }

  /**
   * Rename without overwriting an existing target. Across file systems inside the
   * workspace (EXDEV) the entry is copied and then removed, through verified
   * descriptors, and the copy is rolled back on failure (design D12), within the
   * limits of COPY_LIMITS: at most COPY_LIMITS.concurrency copies per daemon,
   * cancelled by `options.signal`.
   */
  async rename(fromAbs: string, toAbs: string, options: RenameOptions = {}) {
    await this.withParent(fromAbs, (from) =>
      this.withParent(toAbs, async (to) => {
        if (await exists(to)) throw errorWithCode("EEXIST", "File already exists");
        const source = await fs.lstat(from);
        if (source.isDirectory()) await this.refuseMoveIntoItself(from, to);
        this.hooks.beforeEffect?.();
        try {
          if (await this.linkInstead(from, to, source)) return;
          // Directories (and files where hard links are not supported): a
          // directory rename can replace only an empty directory, so a target
          // created since the check loses nothing (design D13).
          await (this.hooks.rename ?? fs.rename)(from, to);
        } catch (error: any) {
          if (error?.code !== "EXDEV") throw error;
          // `from` and `to` stay valid: both parents are held open by withParent.
          await this.moveAcross(from, to, source, options);
        }
      })
    );
  }

  /**
   * Rename a regular file (or, on Linux, a link) by link(2) + unlink(2), like
   * OpenSSH's sftp-server: link fails with EEXIST if a target appeared after the
   * check, where rename(2) would silently replace it (design D13). Returns false
   * when the entry type or the file system does not allow it.
   */
  private async linkInstead(from: string, to: string, source: fs.Stats) {
    // Linux link(2) does not follow a link; elsewhere it may.
    const linkable = source.isFile() || (source.isSymbolicLink() && process.platform === "linux");
    if (!linkable) return false;
    try {
      await (this.hooks.link ?? fs.link)(from, to);
    } catch (error: any) {
      if (LINK_UNSUPPORTED.has(error?.code)) return false;
      // What libuv reports for FAT and exFAT drives on Windows.
      if (error?.code === "EISDIR" && process.platform === "win32") return false;
      throw error;
    }
    try {
      await fs.unlink(from);
    } catch (error) {
      // Keep one name only: give up the new one.
      await fs.unlink(to).catch(() => {});
      throw error;
    }
    return true;
  }

  /** A directory cannot be moved into itself or below itself. */
  private async refuseMoveIntoItself(from: string, to: string) {
    const real = async (entry: string) =>
      path.join(await fs.realpath(path.dirname(entry)), path.basename(entry));
    const [source, target] = await Promise.all([real(from), real(to)]);
    if (isInsideRoot(source, target)) {
      throw errorWithCode("EMOVEINTO", "Cannot move a directory into itself");
    }
  }

  // ---- cross-file-system move (design D12) ----------------------------------

  private async moveAcross(from: string, to: string, source: fs.Stats, options: RenameOptions) {
    const limits = { ...COPY_LIMITS, ...this.hooks.copyLimits };
    const releaseSlot = await copySlots.acquire(limits.concurrency, options.signal);
    const copy: CopyState = {
      limits,
      options,
      entries: 0,
      copied: new Map()
    };
    try {
      const created = await this.copyEntry(from, to, source, copy, 0);
      // Looked at again before anything is removed: a program may have saved a new
      // version meanwhile (third review). Inside a tree, removeCopied() decides
      // for each entry.
      const current = await fs.lstat(from).catch(() => undefined);
      if (options.signal?.aborted || !current || !unchanged(current, copy.copied)) {
        await this.removeCreated(to, created);
        this.checkCopy(copy);
        throw errorWithCode("EMOVECHANGED", "The file changed while it was being moved");
      }
      // The copy is complete: remove what was copied (entries created or changed
      // in the source meanwhile stay, with the directories that hold them). Still
      // inside the slot, so the descriptors of the removal count against it.
      await this.removeCopied(from, current, copy.copied);
    } finally {
      releaseSlot();
    }
  }

  private checkCopy(copy: CopyState) {
    if (copy.options.signal?.aborted) {
      throw errorWithCode("ECANCELED", "The move was cancelled");
    }
  }

  /**
   * Copy one entry. On failure everything this call created is removed before
   * the error propagates, while the descriptors that address it are still open.
   */
  private async copyEntry(
    src: string,
    dst: string,
    source: fs.Stats,
    copy: CopyState,
    depth: number
  ): Promise<CreatedEntry> {
    this.checkCopy(copy);
    if (++copy.entries > copy.limits.maxEntries) {
      throw errorWithCode(
        "EMOVELIMIT",
        `Cannot move more than ${copy.limits.maxEntries} entries across file systems`
      );
    }
    if (source.isSymbolicLink()) {
      // Recreated as is, never followed (like rename would keep it).
      await fs.symlink(await fs.readlink(src), dst);
      copy.copied.set(identity(source), source);
      return { id: identity(await fs.lstat(dst)) };
    }
    if (source.isFile()) return this.copyFile(src, dst, source, copy);
    if (!source.isDirectory()) {
      throw errorWithCode("ENOTREG", "Cannot move special files across file systems");
    }
    if (depth >= copy.limits.maxDepth) {
      throw errorWithCode(
        "EMOVELIMIT",
        `Cannot move directory trees deeper than ${copy.limits.maxDepth} levels across file systems`
      );
    }
    await fs.mkdir(dst, { mode: 0o700 });
    const children: NonNullable<CreatedEntry["children"]> = [];
    let id: string;
    try {
      const made = await fs.lstat(dst);
      id = identity(made);
      const from = await this.openDirEntry(src, source);
      try {
        const to = await this.openDirEntry(dst, made);
        try {
          try {
            for (const name of await fs.readdir(from.dir)) {
              const child = await fs.lstat(path.join(from.dir, name));
              const entry = await this.copyEntry(
                path.join(from.dir, name),
                path.join(to.dir, name),
                child,
                copy,
                depth + 1
              );
              children.push({ name, entry });
            }
          } catch (error) {
            await this.removeChildren(to.dir, children);
            throw error;
          }
          await this.copyMetadata(to, source);
        } finally {
          await to.close();
        }
      } finally {
        await from.close();
      }
    } catch (error) {
      await fs.rmdir(dst).catch(() => {});
      throw error;
    }
    copy.copied.set(identity(source), source);
    return { id, children };
  }

  private async copyFile(
    src: string,
    dst: string,
    source: fs.Stats,
    copy: CopyState
  ): Promise<CreatedEntry> {
    // Located first: an entry swapped for a device or FIFO is never opened.
    const located = await this.locateEntry(src);
    let input: number;
    try {
      const found = located.stat;
      if (!found.isFile() || found.dev !== source.dev || found.ino !== source.ino) {
        throw changedError();
      }
      input = await located.open(C.O_RDONLY);
    } finally {
      await located.close();
    }
    try {
      // Before the first byte is read: a later change shows in size or mtime.
      const opened = await fs.fstat(input);
      const output = await fs.open(
        dst,
        C.O_WRONLY | C.O_CREAT | C.O_EXCL | O_NOFOLLOW | O_NOCTTY,
        0o600
      );
      let created: CreatedEntry | undefined;
      let done = false;
      try {
        created = { id: identity(await fs.fstat(output)) };
        await this.verifyFd(output, dst);
        const buffer = Buffer.allocUnsafe(COPY_CHUNK);
        let position = 0;
        for (;;) {
          this.checkCopy(copy);
          const { bytesRead } = await fs.read(input, buffer, 0, COPY_CHUNK, position);
          if (bytesRead === 0) break;
          this.hooks.beforeChunk?.();
          await writeFully(output, buffer, bytesRead, position);
          position += bytesRead;
        }
        await this.copyMetadata({ dir: dst, fd: output, close: async () => undefined }, opened);
        done = true;
      } finally {
        await this.closeQuietly(output);
        if (!done && created) await this.removeCreated(dst, created).catch(() => {});
      }
      // Hard links share an inode: the state before the first read counts.
      if (!copy.copied.has(identity(opened))) copy.copied.set(identity(opened), opened);
      return created;
    } finally {
      await this.closeQuietly(input);
    }
  }

  /** Permission bits, times and (when permitted) owner of the source. */
  private async copyMetadata(target: OpenedDir, source: fs.Stats) {
    const mode = source.mode & 0o777;
    if (target.fd != null) {
      await fs.fchmod(target.fd, mode);
      await fs.futimes(target.fd, source.atime, source.mtime);
      await fs.fchown(target.fd, source.uid, source.gid).catch(() => {});
    } else {
      await fs.chmod(target.dir, mode);
      await fs.utimes(target.dir, source.atime, source.mtime);
    }
  }

  /**
   * Remove the source of a completed copy: only entries that were copied and have
   * not changed since, through verified directories. A directory that still holds
   * other entries (created or changed during the copy) is kept.
   */
  private async removeCopied(entry: string, info: fs.Stats, copied: Map<string, fs.Stats>) {
    if (!unchanged(info, copied)) return;
    if (!info.isDirectory()) {
      await fs.unlink(entry);
      return;
    }
    const dir = await this.openDirEntry(entry, info);
    try {
      for (const name of await fs.readdir(dir.dir)) {
        const child = path.join(dir.dir, name);
        const childInfo = await fs.lstat(child).catch(() => undefined);
        if (childInfo) await this.removeCopied(child, childInfo, copied);
      }
    } finally {
      await dir.close();
    }
    await this.rmdirIfEmpty(entry);
  }

  private async rmdirIfEmpty(entry: string) {
    await fs.rmdir(entry).catch((error) => {
      if (error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST") throw error;
    });
  }

  private async removeChildren(dir: string, children: NonNullable<CreatedEntry["children"]>) {
    for (const { name, entry } of children) {
      await this.removeCreated(path.join(dir, name), entry);
    }
  }

  /**
   * Remove a target entry a copy created (rollback). Anything another program put
   * there, or replaced, stays, with the directories that hold it (third review).
   */
  private async removeCreated(target: string, created: CreatedEntry) {
    const info = await fs.lstat(target).catch(() => undefined);
    if (!info || identity(info) !== created.id) return;
    if (!created.children) {
      await fs.unlink(target);
      return;
    }
    const dir = await this.openDirEntry(target, info);
    try {
      await this.removeChildren(dir.dir, created.children);
    } finally {
      await dir.close();
    }
    await this.rmdirIfEmpty(target);
  }
}

// link(2) errors meaning "no hard links here" (FAT, some network or FUSE file
// systems, link count limit): the rename falls back to rename(2).
const LINK_UNSUPPORTED = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"]);

/** Device and inode of an entry, to recognize it after the copy. */
function identity(info: fs.Stats) {
  return `${info.dev}:${info.ino}`;
}

/** Whether a source entry is one that was copied and has not changed since. */
function unchanged(info: fs.Stats, copied: Map<string, fs.Stats>) {
  const before = copied.get(identity(info));
  if (!before) return false;
  // A directory changes while its entries are removed; those are checked one by one.
  if (info.isDirectory()) return true;
  return info.size === before.size && info.mtimeMs === before.mtimeMs;
}

/** At most `limit` copies across file systems at a time, daemon-wide; FIFO. */
class CopySlots {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  async acquire(limit: number, signal?: AbortSignal): Promise<() => void> {
    if (this.running >= limit) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = this.waiting.indexOf(start);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(errorWithCode("ECANCELED", "The move was cancelled"));
        };
        const start = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiting.push(start);
      });
    } else {
      this.running++;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next)
        next(); // the slot passes on
      else this.running--;
    };
  }
}

const copySlots = new CopySlots();

async function exists(entry: string) {
  return fs.lstat(entry).then(
    () => true,
    () => false
  );
}
