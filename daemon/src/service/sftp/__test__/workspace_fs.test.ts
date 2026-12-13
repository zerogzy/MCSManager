import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { procFdAvailable } from "../../../tools/fd_path";
import { WorkspaceFs } from "../workspace_fs";

// The workspace helper is called directly with paths whose directory component
// is a link to outside the workspace: the textual sandbox check that normally
// runs first is bypassed on purpose, which is exactly the state a concurrent
// swap produces between that check and the filesystem call (design D1).

const C = fs.constants;
const isWindows = process.platform === "win32";
const modes = [
  ...(procFdAvailable() ? [{ name: "/proc/self/fd", useProc: true }] : []),
  { name: "realpath fallback", useProc: false }
];

let root: string;
let ws: string;
let outside: string;

function linkDir(target: string, at: string) {
  fs.symlinkSync(target, at, isWindows ? "junction" : "dir");
}

/** File links need privileges on Windows; returns false when unavailable. */
function tryLinkFile(target: string, at: string) {
  try {
    fs.symlinkSync(target, at, "file");
    return true;
  } catch {
    return false;
  }
}

const expectRefused = async (promise: Promise<unknown>) => {
  await expect(promise).rejects.toMatchObject({ code: "EACCES" });
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-wsfs-"));
  ws = path.join(root, "ws");
  outside = path.join(root, "outside");
  fs.mkdirsSync(ws);
  fs.mkdirsSync(path.join(outside, "sub"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  fs.writeFileSync(path.join(ws, "ok.txt"), "inside");
  fs.mkdirsSync(path.join(ws, "dir"));
  // "a" inside the workspace leads outside (what a swap would leave behind).
  linkDir(outside, path.join(ws, "a"));
});

afterEach(() => {
  fs.removeSync(root);
});

describe.each(modes)("WorkspaceFs ($name)", ({ useProc }) => {
  const wfs = () => new WorkspaceFs(ws, useProc);
  const secret = () => path.join(ws, "a", "secret.txt");
  const outsideUnchanged = () => {
    expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("secret");
    expect(fs.readdirSync(outside).sort()).toEqual(["secret.txt", "sub"]);
  };

  it("refuses to read through a directory link leading outside", async () => {
    await expectRefused(wfs().openFile(secret(), C.O_RDONLY, 0o644));
    await expectRefused(wfs().stat(secret()));
    await expectRefused(wfs().openDir(path.join(ws, "a")));
  });

  it("refuses writes, truncation and creation outside, with no effect", async () => {
    await expectRefused(wfs().openFile(secret(), C.O_WRONLY | C.O_TRUNC, 0o644));
    await expectRefused(wfs().openFile(secret(), C.O_RDWR, 0o644));
    await expectRefused(
      wfs().openFile(path.join(ws, "a", "new.txt"), C.O_WRONLY | C.O_CREAT, 0o644)
    );
    outsideUnchanged();
  });

  it("refuses attribute changes outside", async () => {
    await expectRefused(wfs().withTarget(secret(), false, async () => "touched"));
    await expectRefused(wfs().withTarget(secret(), true, async () => "touched"));
    outsideUnchanged();
  });

  it("refuses removal, directory creation and renames outside", async () => {
    await expectRefused(wfs().unlink(secret()));
    await expectRefused(wfs().rmdir(path.join(ws, "a", "sub")));
    await expectRefused(wfs().mkdir(path.join(ws, "a", "made"), 0o755));
    await expectRefused(wfs().rename(secret(), path.join(ws, "taken.txt")));
    await expectRefused(wfs().rename(path.join(ws, "ok.txt"), path.join(ws, "a", "moved.txt")));
    outsideUnchanged();
    expect(fs.existsSync(path.join(ws, "ok.txt"))).toBe(true);
  });

  it("follows a file link only when it resolves inside the workspace", async () => {
    if (!tryLinkFile(path.join(outside, "secret.txt"), path.join(ws, "out.txt"))) return;
    tryLinkFile(path.join(ws, "ok.txt"), path.join(ws, "in.txt"));
    tryLinkFile(path.join(outside, "missing.txt"), path.join(ws, "dangling.txt"));
    await expectRefused(wfs().openFile(path.join(ws, "out.txt"), C.O_RDONLY, 0o644));
    await expectRefused(wfs().openFile(path.join(ws, "out.txt"), C.O_WRONLY | C.O_TRUNC, 0o644));
    await expectRefused(
      wfs().openFile(path.join(ws, "dangling.txt"), C.O_WRONLY | C.O_CREAT, 0o644)
    );
    expect(fs.existsSync(path.join(outside, "missing.txt"))).toBe(false);
    outsideUnchanged();
    const read = await wfs().openFile(path.join(ws, "in.txt"), C.O_RDONLY, 0o644);
    fs.closeSync(read.fd);
    const write = await wfs().openFile(path.join(ws, "in.txt"), C.O_WRONLY | C.O_APPEND, 0o644);
    fs.writeSync(write.fd, "+");
    fs.closeSync(write.fd);
    expect(fs.readFileSync(path.join(ws, "ok.txt"), "utf8")).toBe("inside+");
  });

  it("works normally inside the workspace", async () => {
    const w = wfs();
    const created = await w.openFile(
      path.join(ws, "dir", "new.txt"),
      C.O_WRONLY | C.O_CREAT | C.O_EXCL,
      0o644
    );
    fs.writeSync(created.fd, "hello");
    fs.closeSync(created.fd);
    const truncated = await w.openFile(
      path.join(ws, "dir", "new.txt"),
      C.O_WRONLY | C.O_TRUNC,
      0o644
    );
    expect(truncated.stat.size).toBe(0);
    fs.closeSync(truncated.fd);
    await w.mkdir(path.join(ws, "dir", "made"), 0o755);
    await w.rename(path.join(ws, "dir", "new.txt"), path.join(ws, "dir", "made", "moved.txt"));
    await expect(
      w.rename(path.join(ws, "ok.txt"), path.join(ws, "dir", "made", "moved.txt"))
    ).rejects.toMatchObject({ code: "EEXIST" });
    expect((await w.stat(path.join(ws, "dir", "made", "moved.txt"))).size).toBe(0);
    await w.unlink(path.join(ws, "dir", "made", "moved.txt"));
    await w.rmdir(path.join(ws, "dir", "made"));
    expect(fs.readdirSync(path.join(ws, "dir"))).toEqual([]);
    await expect(w.mkdir(path.join(ws, "x", "y"), 0o755)).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(w.unlink(path.join(ws, "dir"))).rejects.toMatchObject({ code: "EISDIR" });
    await expect(w.openFile(path.join(ws, "dir"), C.O_RDONLY, 0o644)).rejects.toMatchObject({
      code: "EISDIR"
    });
    const dir = await w.openDir(path.join(ws, "dir"));
    expect(fs.readdirSync(dir.dir)).toEqual([]);
    await dir.close();
  });

  it.skipIf(isWindows)("refuses a FIFO at once instead of blocking", async () => {
    const fifo = path.join(ws, "pipe");
    execFileSync("mkfifo", [fifo]);
    const started = Date.now();
    await expect(wfs().openFile(fifo, C.O_RDONLY, 0o644)).rejects.toMatchObject({
      code: "ENOTREG"
    });
    await expect(wfs().openFile(fifo, C.O_WRONLY, 0o644)).rejects.toMatchObject({
      code: expect.stringMatching(/^(ENOTREG|ENXIO)$/)
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  describe("rename across file systems (forced EXDEV, design D12)", () => {
    const exdev = async () => {
      throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
    };
    const wfsX = () => new WorkspaceFs(ws, useProc, { rename: exdev });
    const at = (...parts: string[]) => path.join(ws, ...parts);

    it("moves a file by copying it, keeping contents, mode and times", async () => {
      const data = crypto.randomBytes(3 * 1024 * 1024 + 123);
      fs.mkdirsSync(at("src"));
      fs.writeFileSync(at("src", "a.bin"), data);
      if (!isWindows) fs.chmodSync(at("src", "a.bin"), 0o640);
      fs.utimesSync(at("src", "a.bin"), 1_000_000, 1_000_000);
      await wfsX().rename(at("src", "a.bin"), at("a.bin"));
      expect(fs.existsSync(at("src", "a.bin"))).toBe(false);
      expect(fs.readFileSync(at("a.bin")).equals(data)).toBe(true);
      const st = fs.statSync(at("a.bin"));
      expect(Math.floor(st.mtimeMs / 1000)).toBe(1_000_000);
      if (!isWindows) expect(st.mode & 0o777).toBe(0o640);
    });

    it("moves a directory tree with nested directories and links", async () => {
      fs.mkdirsSync(at("tree", "sub", "empty"));
      fs.writeFileSync(at("tree", "f1.txt"), "one");
      fs.writeFileSync(at("tree", "sub", "f2.txt"), "two");
      const linked = tryLinkFile("f1.txt", at("tree", "link.txt"));
      await wfsX().rename(at("tree"), at("dir", "moved"));
      expect(fs.existsSync(at("tree"))).toBe(false);
      expect(fs.readFileSync(at("dir", "moved", "f1.txt"), "utf8")).toBe("one");
      expect(fs.readFileSync(at("dir", "moved", "sub", "f2.txt"), "utf8")).toBe("two");
      expect(fs.statSync(at("dir", "moved", "sub", "empty")).isDirectory()).toBe(true);
      if (linked) expect(fs.readlinkSync(at("dir", "moved", "link.txt"))).toBe("f1.txt");
    });

    it.skipIf(isWindows)("rolls back and keeps the source when the tree holds a FIFO", async () => {
      fs.mkdirsSync(at("tree", "sub"));
      fs.writeFileSync(at("tree", "f1.txt"), "one");
      fs.writeFileSync(at("tree", "sub", "f2.txt"), "two");
      execFileSync("mkfifo", [at("tree", "sub", "zz-pipe")]);
      await expect(wfsX().rename(at("tree"), at("moved"))).rejects.toMatchObject({
        code: "ENOTREG"
      });
      expect(fs.existsSync(at("moved"))).toBe(false);
      expect(fs.readFileSync(at("tree", "f1.txt"), "utf8")).toBe("one");
      expect(fs.readFileSync(at("tree", "sub", "f2.txt"), "utf8")).toBe("two");
      expect(fs.readdirSync(at("tree", "sub")).sort()).toEqual(["f2.txt", "zz-pipe"]);
    });

    it("still refuses a target whose parent leads outside", async () => {
      await expectRefused(wfsX().rename(at("ok.txt"), at("a", "moved.txt")));
      outsideUnchanged();
      expect(fs.existsSync(at("ok.txt"))).toBe(true);
    });

    it("never overwrites an existing target", async () => {
      fs.writeFileSync(at("taken.txt"), "keep");
      await expect(wfsX().rename(at("ok.txt"), at("taken.txt"))).rejects.toMatchObject({
        code: "EEXIST"
      });
      expect(fs.readFileSync(at("taken.txt"), "utf8")).toBe("keep");
      expect(fs.readFileSync(at("ok.txt"), "utf8")).toBe("inside");
    });
  });
});
