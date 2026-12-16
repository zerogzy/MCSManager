import { execFileSync, spawn } from "child_process";
import crypto from "crypto";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { pathToFileURL } from "url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { procFdAvailable } from "../../../tools/fd_path";
import { WorkspaceFs, writeFully } from "../workspace_fs";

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Observe whether anybody opens a FIFO: a child opens it for writing, which
 * blocks until a reader opens the other end (O_NONBLOCK on the reader side does
 * not change that), and reports when its open returns.
 */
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
  vi.restoreAllMocks();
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

  it.skipIf(isWindows)(
    "never opens a FIFO to read, stat or set attributes, inside or outside (second review)",
    async () => {
      const inside = path.join(ws, "pipe");
      const outsidePipe = path.join(outside, "pipe");
      execFileSync("mkfifo", [inside]);
      execFileSync("mkfifo", [outsidePipe]);
      const writers = [watchFifoOpen(inside), watchFifoOpen(outsidePipe)];
      try {
        await sleep(300); // both writers are now blocked in open()
        const w = wfs();
        await expect(w.openFile(inside, C.O_RDONLY, 0o644)).rejects.toMatchObject({
          code: "ENOTREG"
        });
        await expect(w.withTarget(inside, false, async () => "x")).rejects.toMatchObject({
          code: "ENOTREG"
        });
        expect((await w.stat(inside)).isFIFO()).toBe(true);
        const through = path.join(ws, "a", "pipe");
        await expectRefused(w.openFile(through, C.O_RDONLY, 0o644));
        await expectRefused(w.withTarget(through, false, async () => "x"));
        await expectRefused(w.stat(through));
        await sleep(300);
        expect(writers.map((writer) => writer.opened())).toEqual([false, false]);
      } finally {
        writers.forEach((writer) => writer.kill());
      }
    }
  );

  it("refuses attribute changes of the workspace root, also through a link", async () => {
    linkDir(ws, path.join(ws, "self"));
    const before = fs.statSync(ws);
    await expectRefused(wfs().withTarget(ws, false, async () => "touched"));
    await expectRefused(wfs().withTarget(path.join(ws, "self"), false, async () => "touched"));
    const after = fs.statSync(ws);
    expect(after.mode).toBe(before.mode);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    // The root's metadata stays readable.
    expect((await wfs().stat(ws)).isDirectory()).toBe(true);
    expect((await wfs().stat(path.join(ws, "self"))).isDirectory()).toBe(true);
  });

  describe("rename without overwrite (design D13, second review)", () => {
    const src = () => path.join(ws, "src.txt");
    const dst = () => path.join(ws, "dst.txt");

    it("a target that appears after the check is not overwritten", async () => {
      fs.writeFileSync(src(), "source");
      const w = new WorkspaceFs(ws, useProc, {
        // Another process creates the target between the check and the rename.
        link: async (from, to) => {
          fs.writeFileSync(to, "intruder");
          await fs.link(from, to);
        }
      });
      await expect(w.rename(src(), dst())).rejects.toMatchObject({ code: "EEXIST" });
      expect(fs.readFileSync(dst(), "utf8")).toBe("intruder");
      expect(fs.readFileSync(src(), "utf8")).toBe("source");
    });

    it("leaves exactly one name for the moved file", async () => {
      fs.writeFileSync(src(), "source");
      await wfs().rename(src(), dst());
      expect(fs.existsSync(src())).toBe(false);
      expect(fs.readFileSync(dst(), "utf8")).toBe("source");
      expect(fs.statSync(dst()).nlink).toBe(1);
    });

    it("falls back to rename where hard links are not supported", async () => {
      fs.writeFileSync(src(), "source");
      let tried = 0;
      const w = new WorkspaceFs(ws, useProc, {
        link: async () => {
          tried++;
          throw Object.assign(new Error("not supported"), { code: "ENOTSUP" });
        }
      });
      await w.rename(src(), dst());
      expect(tried).toBe(1);
      expect(fs.existsSync(src())).toBe(false);
      expect(fs.readFileSync(dst(), "utf8")).toBe("source");
    });
  });

  it.skipIf(!isWindows)("renames on a drive without hard links (FAT reports EISDIR)", async () => {
    const w = new WorkspaceFs(ws, useProc, {
      link: async () => {
        throw Object.assign(new Error("illegal operation"), { code: "EISDIR" });
      }
    });
    await w.rename(path.join(ws, "ok.txt"), path.join(ws, "renamed.txt"));
    expect(fs.readFileSync(path.join(ws, "renamed.txt"), "utf8")).toBe("inside");
    expect(fs.existsSync(path.join(ws, "ok.txt"))).toBe(false);
  });

  it("a guard that refuses prevents every change (session ended, design D2)", async () => {
    const w = new WorkspaceFs(ws, useProc, {
      beforeEffect: () => {
        throw new Error("ended");
      }
    });
    const file = path.join(ws, "ok.txt");
    for (const attempt of [
      () => w.openFile(file, C.O_WRONLY | C.O_TRUNC, 0o644),
      () => w.openFile(path.join(ws, "new.txt"), C.O_WRONLY | C.O_CREAT, 0o644),
      () => w.mkdir(path.join(ws, "newdir"), 0o755),
      () => w.unlink(file),
      () => w.rmdir(path.join(ws, "dir")),
      () => w.rename(file, path.join(ws, "moved.txt"))
    ]) {
      await expect(attempt()).rejects.toThrow("ended");
    }
    expect(fs.readdirSync(ws).sort()).toEqual(["a", "dir", "ok.txt"]);
    expect(fs.readFileSync(file, "utf8")).toBe("inside");
  });

  describe("rename across file systems (forced EXDEV, design D12)", () => {
    const exdev = async () => {
      throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
    };
    // Both rename(2) and link(2) (used for regular files, design D13) fail as across file systems.
    const wfsX = () => new WorkspaceFs(ws, useProc, { rename: exdev, link: exdev });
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

    describe("limits (second review)", () => {
      const MiB = 1024 * 1024;
      const wfsL = (copyLimits = {}) =>
        new WorkspaceFs(ws, useProc, { rename: exdev, link: exdev, copyLimits });
      /** Runs `act` once, before the first chunk of a copy is written. */
      const wfsDuring = (act: () => void) => {
        let done = false;
        const beforeChunk = () => {
          if (!done) act();
          done = true;
        };
        return new WorkspaceFs(ws, useProc, { rename: exdev, link: exdev, beforeChunk });
      };

      it("refuses trees deeper or larger than the limits and rolls back", async () => {
        fs.mkdirsSync(at("deep", "1", "2", "3"));
        fs.writeFileSync(at("deep", "1", "2", "3", "f.txt"), "x");
        await expect(
          wfsL({ maxDepth: 3 }).rename(at("deep"), at("moved-deep"))
        ).rejects.toMatchObject({ code: "EMOVELIMIT" });
        expect(fs.existsSync(at("moved-deep"))).toBe(false);
        expect(fs.readFileSync(at("deep", "1", "2", "3", "f.txt"), "utf8")).toBe("x");

        fs.mkdirsSync(at("wide"));
        for (let i = 0; i < 11; i++) fs.writeFileSync(at("wide", `f${i}`), "x");
        await expect(
          wfsL({ maxEntries: 10 }).rename(at("wide"), at("moved-wide"))
        ).rejects.toMatchObject({ code: "EMOVELIMIT" });
        expect(fs.existsSync(at("moved-wide"))).toBe(false);
        expect(fs.readdirSync(at("wide")).length).toBe(11);
      });

      it("refuses to move a directory into itself before copying anything", async () => {
        fs.mkdirsSync(at("tree", "sub"));
        fs.writeFileSync(at("tree", "f.txt"), "x");
        let renamed = false;
        const w = new WorkspaceFs(ws, useProc, {
          rename: async () => {
            renamed = true;
            await exdev();
          }
        });
        await expect(w.rename(at("tree"), at("tree", "sub", "moved"))).rejects.toMatchObject({
          code: "EMOVEINTO"
        });
        expect(renamed).toBe(false);
        expect(fs.readdirSync(at("tree", "sub"))).toEqual([]);
      });

      it("a cancelled copy is rolled back", async () => {
        fs.mkdirsSync(at("tree"));
        fs.writeFileSync(at("tree", "a.bin"), crypto.randomBytes(3 * MiB));
        fs.writeFileSync(at("tree", "b.bin"), crypto.randomBytes(MiB));
        const controller = new AbortController();
        await expect(
          // the session ends during the copy
          wfsDuring(() => controller.abort()).rename(at("tree"), at("moved"), {
            signal: controller.signal
          })
        ).rejects.toMatchObject({ code: "ECANCELED" });
        expect(fs.existsSync(at("moved"))).toBe(false);
        expect(fs.readdirSync(at("tree")).sort()).toEqual(["a.bin", "b.bin"]);
      });

      it("keeps entries created in the source during the copy", async () => {
        fs.mkdirsSync(at("tree"));
        fs.writeFileSync(at("tree", "a.txt"), "a");
        await wfsDuring(() => fs.writeFileSync(at("tree", "late.txt"), "late")).rename(
          at("tree"),
          at("moved")
        );
        expect(fs.readFileSync(at("moved", "a.txt"), "utf8")).toBe("a");
        expect(fs.existsSync(at("moved", "late.txt"))).toBe(false);
        expect(fs.readdirSync(at("tree"))).toEqual(["late.txt"]);
      });

      it.each([
        [
          "replaced",
          (file: string) => {
            fs.writeFileSync(file + ".tmp", "NEW VERSION");
            fs.renameSync(file + ".tmp", file);
          },
          "NEW VERSION"
        ],
        ["appended to", (file: string) => fs.appendFileSync(file, "+more"), "old+more"]
      ])("a file %s during the copy is not lost: the move fails", async (how, change, expected) => {
        // Windows does not replace a file that is open for reading.
        if (isWindows && how === "replaced") return;
        fs.mkdirsSync(at("src"));
        fs.writeFileSync(at("src", "world.dat"), "old");
        fs.utimesSync(at("src", "world.dat"), 1_000_000, 1_000_000);
        await expect(
          wfsDuring(() => change(at("src", "world.dat"))).rename(
            at("src", "world.dat"),
            at("world.dat")
          )
        ).rejects.toMatchObject({ code: "EMOVECHANGED" });
        expect(fs.readFileSync(at("src", "world.dat"), "utf8")).toBe(expected);
        expect(fs.existsSync(at("world.dat"))).toBe(false);
      });

      it("a file changed inside a moved tree stays in the source", async () => {
        fs.mkdirsSync(at("tree", "sub"));
        for (const name of ["a.txt", path.join("sub", "b.txt")]) {
          fs.writeFileSync(at("tree", name), "old");
          fs.utimesSync(at("tree", name), 1_000_000, 1_000_000);
        }
        await wfsDuring(() => fs.writeFileSync(at("tree", "a.txt"), "new")).rename(
          at("tree"),
          at("moved")
        );
        expect(fs.readFileSync(at("tree", "a.txt"), "utf8")).toBe("new");
        expect(fs.existsSync(at("tree", "sub"))).toBe(false);
        expect(fs.readFileSync(at("moved", "sub", "b.txt"), "utf8")).toBe("old");
      });

      // Windows does not replace a file that is open for writing.
      it.skipIf(isWindows)("a rollback keeps a file that replaced the copy", async () => {
        fs.writeFileSync(at("from.txt"), "from");
        fs.writeFileSync(at("theirs.txt"), "theirs");
        const controller = new AbortController();
        await expect(
          wfsDuring(() => {
            fs.renameSync(at("theirs.txt"), at("to.txt"));
            controller.abort();
          }).rename(at("from.txt"), at("to.txt"), { signal: controller.signal })
        ).rejects.toMatchObject({ code: "ECANCELED" });
        expect(fs.readFileSync(at("to.txt"), "utf8")).toBe("theirs");
        expect(fs.readFileSync(at("from.txt"), "utf8")).toBe("from");
      });

      it("a rollback removes only what the move created", async () => {
        fs.mkdirsSync(at("tree", "sub"));
        fs.writeFileSync(at("tree", "a.txt"), "a");
        fs.writeFileSync(at("tree", "sub", "b.txt"), "b");
        fs.mkdirsSync(at("foreign", "x", "y"));
        fs.writeFileSync(at("foreign", "x", "y", "keep.txt"), "keep");
        const controller = new AbortController();
        await expect(
          wfsDuring(() => {
            fs.renameSync(at("foreign"), at("moved", "foreign"));
            fs.writeFileSync(at("moved", "own.txt"), "own");
            controller.abort();
          }).rename(at("tree"), at("moved"), { signal: controller.signal })
        ).rejects.toMatchObject({ code: "ECANCELED" });
        expect(fs.readdirSync(at("moved")).sort()).toEqual(["foreign", "own.txt"]);
        expect(fs.readFileSync(at("moved", "foreign", "x", "y", "keep.txt"), "utf8")).toBe("keep");
        expect(fs.readFileSync(at("tree", "a.txt"), "utf8")).toBe("a");
        expect(fs.readFileSync(at("tree", "sub", "b.txt"), "utf8")).toBe("b");
      });

      it("runs a limited number of copies at once; the others wait their turn", async () => {
        // 8 chunks each: copies running together would interleave their chunks.
        for (const name of ["one", "two"]) {
          fs.mkdirsSync(at(name));
          fs.writeFileSync(at(name, "f.bin"), crypto.randomBytes(8 * MiB));
        }
        const order: string[] = [];
        const tracked = (name: string) =>
          new WorkspaceFs(ws, useProc, {
            rename: exdev,
            link: exdev,
            copyLimits: { concurrency: 1 },
            beforeChunk: () => order.push(name)
          });
        await Promise.all([
          tracked("one").rename(at("one"), at("one-moved")),
          tracked("two").rename(at("two"), at("two-moved"))
        ]);
        // The copies did not overlap: one ran completely, then the other (either
        // may get the slot first).
        const ones = Array(8).fill("one");
        const twos = Array(8).fill("two");
        expect([
          [...ones, ...twos],
          [...twos, ...ones]
        ]).toContainEqual(order);
        expect(fs.statSync(at("one-moved", "f.bin")).size).toBe(8 * MiB);
        expect(fs.statSync(at("two-moved", "f.bin")).size).toBe(8 * MiB);
      });
    });
  });
});

describe("writeFully (design D10, third review)", () => {
  it("repeats short writes until every byte is written, and fails without progress", async () => {
    const file = path.join(ws, "full.bin");
    const fd = fs.openSync(file, "w");
    const data = crypto.randomBytes(1000);
    const write = fs.write.bind(fs) as any;
    const short = vi
      .spyOn(fs, "write")
      .mockImplementation(((f: number, d: Buffer, o: number, n: number, at: number) =>
        write(f, d, o, Math.min(n, 300), at)) as any);
    await writeFully(fd, data, 900, 0);
    expect(short).toHaveBeenCalledTimes(3);
    expect(fs.readFileSync(file).equals(data.subarray(0, 900))).toBe(true);
    short.mockImplementation((async () => ({ bytesWritten: 0 })) as any);
    await expect(writeFully(fd, data, 900, 0)).rejects.toMatchObject({ code: "ENOSPC" });
    fs.closeSync(fd);
  });
});

// A session leader without a controlling terminal (the daemon under systemd)
// that opens a terminal without O_NOCTTY makes it its controlling terminal; a
// hangup of that terminal then kills it with SIGHUP. The helper must not open
// a terminal at all: neither through a link to /dev/pts nor as a device node an
// instance created in its workspace (Docker grants CAP_MKNOD by default).
const hasCommand = (command: string) => {
  try {
    execFileSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const cttyTestable =
  !isWindows && process.platform === "linux" && hasCommand("python3") && hasCommand("setsid");
const isRoot = process.getuid?.() === 0;
const FIXTURES = path.resolve(__dirname, "../../../../test/fixtures");
const OPEN_PTY = [
  "import os, sys",
  "m, s = os.openpty()",
  "print(os.ttyname(s), flush=True)",
  "os.close(s)",
  "sys.stdin.readline()",
  "os.close(m)"
].join("\n");

function firstLine(stream: NodeJS.ReadableStream) {
  return new Promise<string>((resolve, reject) => {
    let text = "";
    stream.on("data", (chunk) => {
      text += chunk;
      if (text.includes("\n")) resolve(text.split("\n")[0].trim());
    });
    stream.on("end", () => reject(new Error(`no line: ${text}`)));
  });
}

describe.skipIf(!cttyTestable)("terminals are never opened (second review)", () => {
  const cases = [
    { name: "through a link to /dev/pts", device: false },
    ...(isRoot ? [{ name: "as a device node in the workspace", device: true }] : [])
  ];

  it.each(cases)(
    "a terminal $name is neither assigned nor able to hang up the process",
    async ({ device }) => {
      const pty = spawn("python3", ["-c", OPEN_PTY], { stdio: ["pipe", "pipe", "inherit"] });
      try {
        const slave = await firstLine(pty.stdout!);
        let relative: string;
        if (device) {
          const { rdev } = fs.statSync(slave);
          const major = ((rdev >> 8) & 0xfff) | (Math.floor(rdev / 2 ** 32) * 0x1000);
          const minor = (rdev & 0xff) | ((rdev >> 12) & 0xfff00);
          execFileSync("mknod", [path.join(ws, "tty"), "c", String(major), String(minor)]);
          relative = "tty";
        } else {
          linkDir("/dev/pts", path.join(ws, "pts"));
          relative = path.join("pts", path.basename(slave));
        }
        const probe = spawn(
          "setsid",
          [
            "-w",
            process.execPath,
            "--no-warnings",
            "--import",
            pathToFileURL(path.join(FIXTURES, "ts_resolve_hook.mjs")).href,
            path.join(FIXTURES, "ctty_probe.mjs"),
            ws,
            relative
          ],
          { stdio: ["ignore", "pipe", "pipe"] }
        );
        let output = "";
        probe.stdout!.on("data", (chunk) => (output += chunk));
        probe.stderr!.on("data", (chunk) => (output += chunk));
        const exited = new Promise<number | null>((resolve) => probe.on("close", resolve));
        for (let i = 0; i < 100 && !output.includes("results="); i++) await sleep(100);
        // Hang up the terminal while the probe is still alive.
        pty.stdin!.end("hangup\n");
        const code = await exited;
        expect(output).toMatch(/before=0 after=0 /);
        expect(output).toContain(
          device ? "results=ENOTREG,ok,ENOTREG" : "results=EACCES,EACCES,EACCES"
        );
        expect(code).toBe(0);
      } finally {
        pty.kill("SIGKILL");
      }
    },
    20000
  );
});
