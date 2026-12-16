import { execFileSync, spawn } from "child_process";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({ $t: (key: string) => key }));

import { procFdAvailable } from "../fd_path";
import { syncPathOwnershipWithinRoot } from "../file_ownership";

// The ownership sync checks the real path, then lstat, then names the entry with
// an O_PATH descriptor (never opening it) and compares device/inode. A parent
// directory swapped for a link after the real path check makes lstat and the
// descriptor agree on a file outside the workspace; the descriptor's kernel path
// (/proc/self/fd) must catch it. An entry swapped for a FIFO or device after the
// lstat must not be opened at all (harden-sftp-server D1, second review).

const linux = process.platform === "linux" && procFdAvailable();
const isRoot = process.getuid?.() === 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reports whether anybody opens the FIFO (a blocked writer's open returns). */
function watchFifoOpen(fifo: string) {
  const child = spawn(
    process.execPath,
    ["-e", "require('fs').openSync(process.argv[1], 'w'); process.stdout.write('opened')", fifo],
    { stdio: ["ignore", "pipe", "ignore"] }
  );
  let opened = false;
  child.stdout!.on("data", () => (opened = true));
  return { opened: () => opened, kill: () => child.kill("SIGKILL") };
}

let root: string;
let ws: string;
let outside: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-own-"));
  ws = path.join(root, "ws");
  outside = path.join(root, "outside");
  fs.mkdirsSync(path.join(ws, "a"));
  fs.mkdirsSync(outside);
  fs.writeFileSync(path.join(ws, "a", "file.txt"), "inside");
  fs.writeFileSync(path.join(outside, "file.txt"), "outside");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.removeSync(root);
});

describe.skipIf(!linux)("syncPathOwnershipWithinRoot (Linux)", () => {
  const own = () => ({ uid: process.getuid!(), gid: process.getgid!() });

  it("chowns a file inside the workspace through its descriptor", async () => {
    const chown = vi.spyOn(fs, "chown");
    await syncPathOwnershipWithinRoot(ws, path.join(ws, "a", "file.txt"), own());
    expect(chown).toHaveBeenCalledTimes(1);
    expect(String(chown.mock.calls[0][0])).toMatch(/^\/proc\/self\/fd\/\d+$/);
  });

  it.skipIf(!isRoot)("changes the owner of the file and the directory themselves", async () => {
    await syncPathOwnershipWithinRoot(ws, path.join(ws, "a", "file.txt"), {
      uid: 65534,
      gid: 65534
    });
    await syncPathOwnershipWithinRoot(ws, path.join(ws, "a"), { uid: 65534, gid: 65534 });
    expect(fs.lstatSync(path.join(ws, "a", "file.txt")).uid).toBe(65534);
    expect(fs.lstatSync(path.join(ws, "a")).gid).toBe(65534);
    expect(fs.lstatSync(path.join(outside, "file.txt")).uid).toBe(0);
  });

  it("never opens an entry swapped for a FIFO after the lstat", async () => {
    const pipe = path.join(ws, "a", "pipe");
    execFileSync("mkfifo", [pipe]);
    const writer = watchFifoOpen(pipe);
    try {
      await sleep(300); // the writer is blocked until somebody opens the FIFO
      // The lstat still sees the regular file that was there before the swap.
      const stale = fs.lstatSync(path.join(ws, "a", "file.txt"));
      const lstat = fs.lstat.bind(fs) as (p: string) => Promise<fs.Stats>;
      vi.spyOn(fs, "lstat").mockImplementation((async (p: string) =>
        p === pipe ? stale : lstat(p)) as any);
      const chown = vi.spyOn(fs, "chown");
      await expect(syncPathOwnershipWithinRoot(ws, pipe, own())).rejects.toThrow(
        "TXT_CODE_file_ownership.targetChanged"
      );
      await sleep(300);
      expect(writer.opened()).toBe(false);
      expect(chown).not.toHaveBeenCalled();
    } finally {
      writer.kill();
    }
  });

  it.skipIf(!isRoot)("leaves a device node alone", async () => {
    const node = path.join(ws, "a", "null");
    execFileSync("mknod", [node, "c", "1", "3"]);
    const chown = vi.spyOn(fs, "chown");
    const open = vi.spyOn(fs, "open");
    await syncPathOwnershipWithinRoot(ws, node, { uid: 65534, gid: 65534 });
    expect(open).not.toHaveBeenCalled();
    expect(chown).not.toHaveBeenCalled();
    expect(fs.lstatSync(node).uid).toBe(0);
  });

  it("refuses when the parent was swapped for a link after the real-path check", async () => {
    // The workspace's "a" now leads outside, but the real-path check still saw the
    // old directory (simulated by answering with the stale, inside path).
    fs.removeSync(path.join(ws, "a"));
    fs.symlinkSync(outside, path.join(ws, "a"), "dir");
    const realpath = fs.realpath.bind(fs) as (p: string) => Promise<string>;
    vi.spyOn(fs, "realpath").mockImplementation((async (p: string) =>
      p === path.join(ws, "a", "file.txt") ? p : realpath(p)) as any);
    const chown = vi.spyOn(fs, "chown");
    await expect(
      syncPathOwnershipWithinRoot(ws, path.join(ws, "a", "file.txt"), own())
    ).rejects.toThrow("TXT_CODE_file_ownership.outsideWorkspace");
    expect(chown).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(outside, "file.txt"), "utf8")).toBe("outside");
  });
});
