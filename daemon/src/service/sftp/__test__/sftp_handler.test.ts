import { execFileSync } from "child_process";
import fs from "fs-extra";
import path from "path";
import { utils } from "ssh2";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});

import { codeOf, createSftpFixture, INST_B, p, SftpFixture } from "../../../../test/harness/sftp";
import { toNodeOpenFlags, toVirtualPath } from "../sftp_handler";

const { STATUS_CODE } = utils.sftp;

let fx: SftpFixture;
let sftp: any;
let client: any;
let linkOk = false;

beforeAll(async () => {
  fx = createSftpFixture();
  fx.entitle();
  const password = await fx.issuePassword();
  client = await fx.connect({ password });
  sftp = await fx.openSftp(client);
  fs.writeFileSync(path.join(fx.dir(INST_B), "secret.txt"), "SECRET-B");
  try {
    fs.symlinkSync(
      fx.dir(INST_B),
      path.join(fx.dir(), "escape"),
      process.platform === "win32" ? "junction" : "dir"
    );
    linkOk = true;
  } catch {
    linkOk = false;
  }
});

afterAll(async () => {
  client?.end();
  await fx.cleanup();
});

beforeEach(() => {
  fx.instances.get("a1b2c3d4000000000000000000000001")!.status.mockImplementation(() => 0);
});

const local = (...parts: string[]) => path.join(fx.dir(), ...parts);

describe("toVirtualPath", () => {
  it.each([
    ["", "/"],
    [".", "/"],
    ["/", "/"],
    ["a/b/", "/a/b"],
    ["/../../etc/passwd", "/etc/passwd"],
    ["..\\..\\x", "/x"],
    ["a/./b/../c", "/a/c"]
  ])("%s -> %s", (input, expected) => {
    expect(toVirtualPath(input)).toBe(expected);
  });

  it("rejects NUL bytes", () => {
    expect(() => toVirtualPath("a\0b")).toThrow();
  });
});

describe("SFTP handler: basic operations", () => {
  it("realpath maps the workspace root to /", async () => {
    expect(await p.realpath(sftp, ".")).toBe("/");
    expect(await p.realpath(sftp, "/../..")).toBe("/");
  });

  it("writes, lists, stats and reads files", async () => {
    await p.writeFile(sftp, "/hello.txt", "hello world");
    expect(fs.readFileSync(local("hello.txt"), "utf-8")).toBe("hello world");
    const names = (await p.readdir(sftp, "/")).map((e) => e.filename);
    expect(names).toContain("hello.txt");
    expect((await p.stat(sftp, "/hello.txt")).size).toBe(11);
    expect((await p.readFile(sftp, "/hello.txt")).toString()).toBe("hello world");
  });

  it("lists large directories in batches", async () => {
    fs.mkdirsSync(local("many"));
    for (let i = 0; i < 300; i++) fs.writeFileSync(local("many", `f${i}.txt`), "x");
    const list = await p.readdir(sftp, "/many");
    expect(list.length).toBe(300);
  });

  it("resumes an upload at an offset", async () => {
    fs.writeFileSync(local("resume.bin"), "PREFIX-");
    const handle = await p.open(sftp, "/resume.bin", "r+");
    await p.write(sftp, handle, Buffer.from("SUFFIX"), 7);
    await p.close(sftp, handle);
    expect(fs.readFileSync(local("resume.bin"), "utf-8")).toBe("PREFIX-SUFFIX");
  });

  it("creates and removes directories; rmdir only removes empty ones", async () => {
    await p.mkdir(sftp, "/dir1");
    expect(fs.statSync(local("dir1")).isDirectory()).toBe(true);
    fs.writeFileSync(local("dir1", "f.txt"), "x");
    expect(await codeOf(p.rmdir(sftp, "/dir1"))).toBe(STATUS_CODE.FAILURE);
    expect(fs.existsSync(local("dir1", "f.txt"))).toBe(true);
    await p.unlink(sftp, "/dir1/f.txt");
    await p.rmdir(sftp, "/dir1");
    expect(fs.existsSync(local("dir1"))).toBe(false);
  });

  it("refuses to remove a directory with REMOVE and the root with RMDIR", async () => {
    fs.mkdirsSync(local("keep"));
    expect(await codeOf(p.unlink(sftp, "/keep"))).toBe(STATUS_CODE.FAILURE);
    expect(await codeOf(p.rmdir(sftp, "/"))).toBe(STATUS_CODE.PERMISSION_DENIED);
    expect(fs.existsSync(local("keep"))).toBe(true);
  });

  it("renames, but never onto an existing target", async () => {
    fs.writeFileSync(local("a.txt"), "A");
    fs.writeFileSync(local("b.txt"), "B");
    expect(await codeOf(p.rename(sftp, "/a.txt", "/b.txt"))).toBe(STATUS_CODE.FAILURE);
    expect(fs.readFileSync(local("a.txt"), "utf-8")).toBe("A");
    expect(fs.readFileSync(local("b.txt"), "utf-8")).toBe("B");
    await p.rename(sftp, "/a.txt", "/c.txt");
    expect(fs.existsSync(local("a.txt"))).toBe(false);
    expect(fs.readFileSync(local("c.txt"), "utf-8")).toBe("A");
  });

  it("applies set-stat for times, size and permission bits; ignores ownership", async () => {
    fs.writeFileSync(local("attrs.txt"), "0123456789");
    await p.setstat(sftp, "/attrs.txt", {
      mtime: 1_000_000,
      atime: 1_000_000,
      size: 4,
      uid: 0,
      gid: 0
    });
    const st = fs.statSync(local("attrs.txt"));
    expect(st.size).toBe(4);
    expect(Math.floor(st.mtimeMs / 1000)).toBe(1_000_000);
    if (process.platform !== "win32") {
      await p.setstat(sftp, "/attrs.txt", { mode: 0o4755 });
      // setuid is stripped: permission bits only.
      expect(fs.statSync(local("attrs.txt")).mode & 0o7777).toBe(0o755);
    }
  });

  it("refuses symlink creation as unsupported", async () => {
    expect(await codeOf(p.symlink(sftp, "/hello.txt", "/link.txt"))).toBe(
      STATUS_CODE.OP_UNSUPPORTED
    );
    expect(fs.existsSync(local("link.txt"))).toBe(false);
  });

  it("creates a directory only when its parent exists", async () => {
    expect(await codeOf(p.mkdir(sftp, "/nope/deeper"))).toBe(STATUS_CODE.NO_SUCH_FILE);
    expect(fs.existsSync(local("nope"))).toBe(false);
  });

  it("refuses set-stat on the workspace root", async () => {
    const before = fs.statSync(fx.dir()).mode;
    expect(await codeOf(p.setstat(sftp, "/", { mode: 0o700 }))).toBe(STATUS_CODE.PERMISSION_DENIED);
    expect(fs.statSync(fx.dir()).mode).toBe(before);
  });

  it("refuses set-stat through a link that points to the workspace root", async () => {
    fs.symlinkSync(fx.dir(), local("self"), process.platform === "win32" ? "junction" : "dir");
    try {
      const before = fs.statSync(fx.dir());
      expect(
        await codeOf(p.setstat(sftp, "/self", { mode: 0o700, atime: 1000, mtime: 1000 }))
      ).toBe(STATUS_CODE.PERMISSION_DENIED);
      const after = fs.statSync(fx.dir());
      expect(after.mode).toBe(before.mode);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    } finally {
      fs.unlinkSync(local("self"));
    }
  });

  it.skipIf(process.platform === "win32")("never applies the world-write bit", async () => {
    fs.writeFileSync(local("ww.txt"), "x");
    await p.setstat(sftp, "/ww.txt", { mode: 0o777 });
    expect(fs.statSync(local("ww.txt")).mode & 0o7777).toBe(0o775);
  });

  it.skipIf(process.platform === "win32")(
    "refuses to open a FIFO at once and keeps serving",
    async () => {
      execFileSync("mkfifo", [local("pipe")]);
      const started = Date.now();
      expect(await codeOf(p.open(sftp, "/pipe", "r"))).toBe(STATUS_CODE.FAILURE);
      expect(await codeOf(p.open(sftp, "/pipe", "r+"))).toBe(STATUS_CODE.FAILURE);
      expect(Date.now() - started).toBeLessThan(2000);
      expect((await p.stat(sftp, "/hello.txt")).size).toBeGreaterThan(0);
    }
  );
});

describe("SFTP handler: workspace confinement", () => {
  it("dot-dot cannot reach another instance", async () => {
    const target = `/../${INST_B}/secret.txt`;
    expect(await codeOf(p.readFile(sftp, target))).toBe(STATUS_CODE.NO_SUCH_FILE);
    expect(await codeOf(p.writeFile(sftp, `/../${INST_B}/secret.txt`, "PWNED"))).not.toBe("ok");
    expect(fs.readFileSync(path.join(fx.dir(INST_B), "secret.txt"), "utf-8")).toBe("SECRET-B");
  });

  it("a symlink to another workspace cannot be read, written, renamed or deleted through", async () => {
    if (!linkOk) return;
    const secret = path.join(fx.dir(INST_B), "secret.txt");
    expect(await codeOf(p.readFile(sftp, "/escape/secret.txt"))).toBe(
      STATUS_CODE.PERMISSION_DENIED
    );
    expect(await codeOf(p.writeFile(sftp, "/escape/new.txt", "x"))).toBe(
      STATUS_CODE.PERMISSION_DENIED
    );
    expect(await codeOf(p.unlink(sftp, "/escape/secret.txt"))).toBe(STATUS_CODE.PERMISSION_DENIED);
    expect(await codeOf(p.rename(sftp, "/escape/secret.txt", "/stolen.txt"))).toBe(
      STATUS_CODE.PERMISSION_DENIED
    );
    expect(await codeOf(p.readdir(sftp, "/escape"))).toBe(STATUS_CODE.PERMISSION_DENIED);
    expect(fs.readFileSync(secret, "utf-8")).toBe("SECRET-B");
    expect(fs.existsSync(path.join(fx.dir(INST_B), "new.txt"))).toBe(false);
    expect(fs.existsSync(local("stolen.txt"))).toBe(false);
  });
});

describe("toNodeOpenFlags", () => {
  const M = utils.sftp.OPEN_MODE;
  const C = fs.constants;
  it.each([
    [M.READ, C.O_RDONLY],
    [M.WRITE, C.O_WRONLY],
    [M.READ | M.WRITE, C.O_RDWR],
    [M.WRITE | M.APPEND, C.O_WRONLY | C.O_APPEND],
    [M.WRITE | M.CREAT | M.TRUNC, C.O_WRONLY | C.O_CREAT | C.O_TRUNC],
    [M.WRITE | M.CREAT | M.EXCL, C.O_WRONLY | C.O_CREAT | C.O_EXCL],
    [M.READ | M.WRITE | M.CREAT | M.APPEND, C.O_RDWR | C.O_CREAT | C.O_APPEND]
  ])("%i -> %i", (pflags, expected) => {
    expect(toNodeOpenFlags(pflags)).toBe(expected);
  });

  it.each([0, M.CREAT, M.READ | M.TRUNC, M.WRITE | M.EXCL])("rejects %i", (pflags) => {
    expect(toNodeOpenFlags(pflags)).toBeUndefined();
  });

  it("resumes an upload opened WRITE-only and WRITE|APPEND (WinSCP resume)", async () => {
    fs.writeFileSync(local("resume-winscp.bin"), "AAAA");
    const h1 = await p.open(sftp, "/resume-winscp.bin", M.WRITE as any);
    await p.write(sftp, h1, Buffer.from("BB"), 4);
    await p.close(sftp, h1);
    const h2 = await p.open(sftp, "/resume-winscp.bin", (M.WRITE | M.APPEND) as any);
    await p.write(sftp, h2, Buffer.from("CC"), 6);
    await p.close(sftp, h2);
    expect(fs.readFileSync(local("resume-winscp.bin"), "utf-8")).toBe("AAAABBCC");
  });
});

describe("SFTP handler: pipelined requests", () => {
  it("a CLOSE sent right after unacknowledged WRITEs waits for them (WinSCP pipelining)", async () => {
    // A tiny upload rate makes every WRITE wait in the limiter, so without
    // per-handle ordering the CLOSE would run first and the WRITEs hit EBADF.
    fx.rates.upload = 0.1;
    try {
      const handle = await p.open(sftp, "/pipelined.bin", "w");
      // Small enough that the ssh2 client sends each WRITE as one packet, in order.
      const chunk = Buffer.alloc(8 * 1024, 7);
      const writes = [0, 1, 2, 3].map(
        (i) =>
          new Promise<unknown>((resolve) =>
            sftp.write(handle, chunk, 0, chunk.length, i * chunk.length, (e: any) => resolve(e))
          )
      );
      const closed = new Promise<unknown>((resolve) => sftp.close(handle, (e: any) => resolve(e)));
      const results = await Promise.all([...writes, closed]);
      expect(results.map((e: any) => (e ? `${e.code}:${e.message}` : "ok"))).toEqual([
        "ok",
        "ok",
        "ok",
        "ok",
        "ok"
      ]);
      expect(fs.statSync(local("pipelined.bin")).size).toBe(4 * 8 * 1024);
    } finally {
      fx.rates.upload = 0;
    }
  });
});

describe("SFTP handler: reply order", () => {
  it("answers pipelined WRITEs on one handle in request order (WinSCP requires it)", async () => {
    const handle = await p.open(sftp, "/ordered.bin", "w");
    const order: number[] = [];
    const writes = Array.from({ length: 40 }, (_, i) => {
      // Mixed sizes so fs completion order would differ without per-handle ordering.
      const chunk = Buffer.alloc(i % 2 ? 1 : 30 * 1024, i);
      return new Promise<void>((resolve, reject) =>
        sftp.write(handle, chunk, 0, chunk.length, i * 32 * 1024, (e: any) => {
          order.push(i);
          return e ? reject(e) : resolve();
        })
      );
    });
    await Promise.all(writes);
    await p.close(sftp, handle);
    expect(order).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });
});

describe("SFTP handler: handle limit", () => {
  it("refuses the 65th open handle and keeps the others working", async () => {
    fs.writeFileSync(local("h.txt"), "handle");
    const handles: Buffer[] = [];
    for (let i = 0; i < 64; i++) handles.push(await p.open(sftp, "/h.txt", "r"));
    expect(await codeOf(p.open(sftp, "/h.txt", "r"))).toBe(STATUS_CODE.FAILURE);
    const buf = Buffer.alloc(6);
    await new Promise<void>((res, rej) =>
      sftp.read(handles[0], buf, 0, 6, 0, (e: any) => (e ? rej(e) : res()))
    );
    expect(buf.toString()).toBe("handle");
    for (const h of handles) await p.close(sftp, h);
  });
});
