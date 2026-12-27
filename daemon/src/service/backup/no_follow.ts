import { execFile } from "child_process";
import fs from "fs-extra";
import os from "os";
import path from "path";

// A program in a running instance can replace a folder of the workspace with a
// symbolic link while restic walks through it. restic opens files by their path,
// so it would then read outside of the workspace, as the user of the daemon. No
// check before or after the backup can exclude that.
//
// Therefore restic sees the workspace through a private mount on which the kernel
// follows no links. Links are still stored as links. The mount belongs to the
// process and disappears with it. This needs root (in a container also the
// capability SYS_ADMIN), Linux 5.10 and a recent mount command.

const SCRIPT = [
  'mount -n --rbind "$1" "$1"',
  'mount -n -o remount,bind,nosymfollow "$1"',
  // The working directory still belongs to the mount below.
  'cd "$1"',
  "shift",
  'exec "$@"'
].join(" && ");
const PROBE_TIMEOUT_MS = 10 * 1000;

/** Runs a command in `root` so that no link below `root` is followed. Keeps the process ID. */
export function withoutLinks(root: string, command: string[]) {
  return [
    ...["unshare", "--mount", "--propagation", "private", "--"],
    ...["/bin/sh", "-c", SCRIPT, "sh", root, ...command]
  ];
}

function runs(root: string, command: string[]) {
  const [file, ...args] = withoutLinks(root, command);
  return new Promise<boolean>((resolve) => {
    execFile(file, args, { timeout: PROBE_TIMEOUT_MS }, (error) => resolve(!error));
  });
}

/** Tries it out: an old kernel or mount command ignores the option without an error. */
export async function canAvoidLinks() {
  if (process.platform !== "linux" || process.getuid?.() !== 0) return false;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcsm-links-"));
  try {
    const root = path.join(dir, "root");
    await fs.outputFile(path.join(dir, "outside/file"), "");
    await fs.outputFile(path.join(root, "file"), "");
    await fs.symlink(path.join(dir, "outside"), path.join(root, "link"));
    return (await runs(root, ["cat", "file"])) && !(await runs(root, ["cat", "link/file"]));
  } finally {
    await fs.remove(dir);
  }
}
