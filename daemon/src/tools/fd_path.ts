import fs from "fs";
import path from "path";

// Where an open file descriptor really points, read from the kernel
// (/proc/self/fd/<n> on Linux). Used to verify that a descriptor opened through
// a path that could have been swapped for a link still lies inside a workspace.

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

/** Kernel path of an open descriptor (requires procFdAvailable()). */
export async function descriptorPath(fd: number): Promise<string> {
  const link = await fs.promises.readlink(`/proc/self/fd/${fd}`);
  return link.endsWith(" (deleted)") ? link.slice(0, -" (deleted)".length) : link;
}

/** Whether `target` is `root` or inside it (both absolute, already resolved). */
export function isInsideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
  );
}
