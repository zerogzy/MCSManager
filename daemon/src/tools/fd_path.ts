import fs from "fs";
import path from "path";

// Where an open file descriptor really points, read from the kernel
// (/proc/self/fd/<n> on Linux). Used to verify that a descriptor opened through
// a path that could have been swapped for a link still lies inside a workspace.

/**
 * Linux O_PATH: a descriptor that names an inode without opening it (no device
 * open method runs, no FIFO blocks, no terminal is assigned); 0 elsewhere. Node
 * does not export it; libuv passes the flags to open(2) unchanged. Such a
 * descriptor is used through its /proc/self/fd/<n> magic link.
 */
export const O_PATH = process.platform === "linux" ? 0o10000000 : 0;

let probe: boolean | undefined;

/** Whether /proc/self/fd can be used to read a descriptor's path (probed once). */
export function procFdAvailable(): boolean {
  if (probe === undefined) {
    probe = false;
    if (process.platform === "linux") {
      try {
        const fd = fs.openSync(process.cwd(), fs.constants.O_RDONLY);
        try {
          probe = path.isAbsolute(fs.readlinkSync(`/proc/self/fd/${fd}`));
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        probe = false;
      }
    }
  }
  return probe;
}

// What the kernel appends to the path of a removed entry.
const DELETED = " (deleted)";

/** Kernel path of an open descriptor (requires procFdAvailable()). */
export async function descriptorPath(fd: number): Promise<string> {
  const link = await fs.promises.readlink(`/proc/self/fd/${fd}`);
  if (!link.endsWith(DELETED)) return link;
  // A file may really be called "x (deleted)": then that name is the descriptor's.
  const [named, opened] = await Promise.all([
    fs.promises.lstat(link).catch(() => undefined),
    fs.promises.stat(`/proc/self/fd/${fd}`).catch(() => undefined)
  ]);
  if (named && opened && named.dev === opened.dev && named.ino === opened.ino) return link;
  return link.slice(0, -DELETED.length);
}

/** Whether `target` is `root` or inside it (both absolute, already resolved). */
export function isInsideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
  );
}
