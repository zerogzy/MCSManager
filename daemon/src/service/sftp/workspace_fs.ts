import * as nodeFs from "fs";
import fs from "fs-extra";
import path from "path";
import { descriptorPath, isInsideRoot, procFdAvailable } from "../../tools/fd_path";

// Race-free filesystem access inside one instance workspace (harden-sftp-server
// design D1).
//
// The workspace sandbox (FileManager) checks a path and returns it as text; a
// later fs call resolves that text again, so a directory swapped for a link in
// between would be followed outside the workspace. Every effect here is applied
// to something that was opened first and then verified to lie inside the
// workspace:
//   - files: a descriptor whose location is checked before any read, write or
//     truncation (truncation is deferred until after the check);
//   - directory entries (create, remove, rename, lstat): the parent directory is
//     opened and verified, and the entry is addressed as /proc/self/fd/<n>/<name>,
//     which the kernel resolves through the opened directory, not the path text.
// On Linux the location of a descriptor is read from /proc/self/fd/<n>. Where
// /proc is not available (Windows, macOS, containers without /proc) the check
// falls back to realpath + device/inode comparison, which narrows but does not
// close the window for directory-entry operations.

const C = fs.constants as typeof fs.constants & { O_DIRECTORY?: number; O_NOFOLLOW?: number };
const O_NONBLOCK = C.O_NONBLOCK ?? 0;
const O_NOFOLLOW = C.O_NOFOLLOW ?? 0;
const O_DIRECTORY = C.O_DIRECTORY ?? 0;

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

export interface WorkspaceFsHooks {
  // Replaces rename(2), e.g. to force EXDEV in tests of the cross-file-system move.
  rename?: (from: string, to: string) => Promise<void>;
}

const COPY_CHUNK = 1024 * 1024;

export class WorkspaceFs {
  /** Real path of the workspace root, fixed for the lifetime of this object. */
  readonly root: string;

  constructor(
    workspaceRoot: string,
    private readonly useProc: boolean = procFdAvailable(),
    private readonly hooks: WorkspaceFsHooks = {}
  ) {
    this.root = fs.realpathSync(workspaceRoot);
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

  // ---- files ----------------------------------------------------------------

  /**
   * Open a regular file. `O_TRUNC` is applied only after the descriptor has been
   * verified. Opens that may create or modify go through the verified parent with
   * O_NOFOLLOW; an existing link at the final component must resolve inside the
   * workspace and is opened at its real path. Non-regular files (FIFO, socket,
   * device, directory) are refused without blocking.
   */
  async openFile(absPath: string, flags: number, mode: number): Promise<OpenedFile> {
    const truncate = (flags & C.O_TRUNC) !== 0;
    const openFlags = (flags & ~C.O_TRUNC) | O_NONBLOCK;
    const writes = (flags & (C.O_WRONLY | C.O_RDWR | C.O_CREAT | C.O_APPEND)) !== 0;

    let target = absPath;
    let fd: number;
    if (writes) {
      const existing = await fs.lstat(absPath).catch(() => undefined);
      if (existing?.isSymbolicLink()) {
        // A link inside the workspace that points inside stays usable; dangling
        // links and links leading out are refused (O_CREAT must not follow them).
        const real = await fs.realpath(absPath).catch(() => undefined);
        if (!real || !isInsideRoot(this.root, real)) throw outsideError();
        target = real;
      }
      fd = await this.withParent(target, (entry) => fs.open(entry, openFlags | O_NOFOLLOW, mode));
    } else {
      fd = await fs.open(absPath, openFlags);
    }

    try {
      const realPath = await this.verifyFd(fd, target);
      let stat = await fs.fstat(fd);
      if (stat.isDirectory()) throw errorWithCode("EISDIR", "Is a directory");
      if (!stat.isFile()) throw notRegularError();
      if (truncate) {
        await fs.ftruncate(fd, 0);
        stat = await fs.fstat(fd);
      }
      return { fd, stat, realPath };
    } catch (error) {
      await this.closeQuietly(fd);
      throw error;
    }
  }

  /**
   * Run `fn` with a verified descriptor of an existing file or directory (for
   * fstat / fchmod / futimes / ftruncate). Directories cannot be opened on
   * Windows; there `fn` receives the verified real path instead.
   */
  async withTarget<T>(
    absPath: string,
    needWrite: boolean,
    fn: (target: { fd?: number; path?: string }) => Promise<T>
  ): Promise<T> {
    let fd: number;
    try {
      fd = await fs.open(absPath, (needWrite ? C.O_WRONLY : C.O_RDONLY) | O_NONBLOCK);
    } catch (error: any) {
      if (process.platform === "win32" && !needWrite && ["EISDIR", "EPERM"].includes(error?.code)) {
        const real = await fs.realpath(absPath);
        if (!isInsideRoot(this.root, real)) throw outsideError();
        return fn({ path: real });
      }
      throw error;
    }
    try {
      await this.verifyFd(fd, absPath);
      const stat = await fs.fstat(fd);
      if (!stat.isFile() && !stat.isDirectory()) throw notRegularError();
      return await fn({ fd });
    } finally {
      await this.closeQuietly(fd);
    }
  }

  /** stat() of an existing path, following links that stay inside the workspace. */
  async stat(absPath: string): Promise<fs.Stats> {
    try {
      return await this.withTarget(absPath, false, async (t) =>
        t.fd != null ? fs.fstat(t.fd) : fs.stat(t.path!)
      );
    } catch (error: any) {
      // Unreadable (EACCES with a non-root daemon) or special files: report the
      // metadata of the verified real path instead of failing the listing.
      if (error?.outsideWorkspace) throw error;
      if (error?.code !== "EACCES" && error?.code !== "ENOTREG") throw error;
      const real = await fs.realpath(absPath);
      if (!isInsideRoot(this.root, real)) throw outsideError();
      return fs.stat(real);
    }
  }

  // ---- directory entries ----------------------------------------------------

  async mkdir(absPath: string, mode: number) {
    await this.withParent(absPath, (entry) => fs.mkdir(entry, { mode }));
  }

  /** Remove a file or link (never a directory, never recursive). */
  async unlink(absPath: string) {
    await this.withParent(absPath, async (entry) => {
      if ((await fs.lstat(entry)).isDirectory()) throw errorWithCode("EISDIR", "Is a directory");
      await fs.unlink(entry);
    });
  }

  /** Remove an empty directory. */
  async rmdir(absPath: string) {
    await this.withParent(absPath, (entry) => fs.rmdir(entry));
  }

  /**
   * Rename without overwriting an existing target. Across file systems inside the
   * workspace (EXDEV) the entry is copied and then removed, through verified
   * descriptors, and the copy is rolled back on failure (design D12).
   */
  async rename(fromAbs: string, toAbs: string) {
    await this.withParent(fromAbs, (from) =>
      this.withParent(toAbs, async (to) => {
        if (await exists(to)) throw errorWithCode("EEXIST", "File already exists");
        const source = await fs.lstat(from);
        try {
          await (this.hooks.rename ?? fs.rename)(from, to);
        } catch (error: any) {
          if (error?.code !== "EXDEV") throw error;
          // `from` and `to` stay valid: both parents are held open by withParent.
          await this.copyEntry(from, to, source);
          await this.removeEntry(from, source);
        }
      })
    );
  }

  // ---- cross-file-system move (design D12) ----------------------------------

  /**
   * Copy one entry. On failure everything this call created is removed before
   * the error propagates, while the descriptors that address it are still open.
   */
  private async copyEntry(src: string, dst: string, source: fs.Stats): Promise<void> {
    if (source.isSymbolicLink()) {
      // Recreated as is, never followed (like rename would keep it).
      await fs.symlink(await fs.readlink(src), dst);
      return;
    }
    if (source.isFile()) {
      await this.copyFile(src, dst, source);
      return;
    }
    if (!source.isDirectory()) {
      throw errorWithCode("ENOTREG", "Cannot move special files across file systems");
    }
    await fs.mkdir(dst, { mode: 0o700 });
    try {
      const from = await this.openDirEntry(src, source);
      try {
        const to = await this.openDirEntry(dst);
        try {
          try {
            for (const name of await fs.readdir(from.dir)) {
              const child = await fs.lstat(path.join(from.dir, name));
              await this.copyEntry(path.join(from.dir, name), path.join(to.dir, name), child);
            }
          } catch (error) {
            await this.removeChildren(to.dir);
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
  }

  private async copyFile(src: string, dst: string, source: fs.Stats) {
    const input = await fs.open(src, C.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      await this.verifyFd(input, src);
      const opened = await fs.fstat(input);
      if (!opened.isFile() || opened.dev !== source.dev || opened.ino !== source.ino) {
        throw changedError();
      }
      const output = await fs.open(dst, C.O_WRONLY | C.O_CREAT | C.O_EXCL | O_NOFOLLOW, 0o600);
      let done = false;
      try {
        await this.verifyFd(output, dst);
        const buffer = Buffer.allocUnsafe(COPY_CHUNK);
        let position = 0;
        for (;;) {
          const { bytesRead } = await fs.read(input, buffer, 0, COPY_CHUNK, position);
          if (bytesRead === 0) break;
          let written = 0;
          while (written < bytesRead) {
            const { bytesWritten } = await fs.write(
              output,
              buffer,
              written,
              bytesRead - written,
              position + written
            );
            written += bytesWritten;
          }
          position += bytesRead;
        }
        await this.copyMetadata({ dir: dst, fd: output, close: async () => undefined }, opened);
        done = true;
      } finally {
        await this.closeQuietly(output);
        if (!done) await fs.unlink(dst).catch(() => {});
      }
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

  /** Remove an entry (file, link or directory tree) addressed through a verified parent. */
  private async removeEntry(entry: string, info: fs.Stats) {
    if (!info.isDirectory()) {
      await fs.unlink(entry);
      return;
    }
    const dir = await this.openDirEntry(entry, info);
    try {
      await this.removeChildren(dir.dir);
    } finally {
      await dir.close();
    }
    await fs.rmdir(entry);
  }

  private async removeChildren(dir: string) {
    for (const name of await fs.readdir(dir)) {
      const child = path.join(dir, name);
      await this.removeEntry(child, await fs.lstat(child));
    }
  }
}

async function exists(entry: string) {
  return fs.lstat(entry).then(
    () => true,
    () => false
  );
}
