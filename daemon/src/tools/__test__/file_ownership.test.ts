import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({ $t: (key: string) => key }));

import { procFdAvailable } from "../fd_path";
import { syncPathOwnershipWithinRoot } from "../file_ownership";

// The ownership sync checks the real path, then lstat + open(O_NOFOLLOW) and
// compares device/inode. A parent directory swapped for a link after the real
// path check makes lstat and open agree on a file outside the workspace; the
// descriptor's kernel path (/proc/self/fd) must catch it (harden-sftp-server D1).

const linux = process.platform === "linux" && procFdAvailable();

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

  it("chowns a file inside the workspace", async () => {
    const fchown = vi.spyOn(fs, "fchown");
    await syncPathOwnershipWithinRoot(ws, path.join(ws, "a", "file.txt"), own());
    expect(fchown).toHaveBeenCalledTimes(1);
  });

  it("refuses when the parent was swapped for a link after the real-path check", async () => {
    // The workspace's "a" now leads outside, but the real-path check still saw the
    // old directory (simulated by answering with the stale, inside path).
    fs.removeSync(path.join(ws, "a"));
    fs.symlinkSync(outside, path.join(ws, "a"), "dir");
    const realpath = fs.realpath.bind(fs) as (p: string) => Promise<string>;
    vi.spyOn(fs, "realpath").mockImplementation((async (p: string) =>
      p === path.join(ws, "a", "file.txt") ? p : realpath(p)) as any);
    const fchown = vi.spyOn(fs, "fchown");
    await expect(
      syncPathOwnershipWithinRoot(ws, path.join(ws, "a", "file.txt"), own())
    ).rejects.toThrow("TXT_CODE_file_ownership.outsideWorkspace");
    expect(fchown).not.toHaveBeenCalled();
  });
});
