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

import { codeOf, createSftpFixture, INST_A, p, SftpFixture } from "../../../../test/harness/sftp";

const { STATUS_CODE } = utils.sftp;
const STATUS_BUSY = -1;
const STATUS_STARTING = 2;

let fx: SftpFixture;
let sftp: any;
let client: any;

beforeAll(async () => {
  fx = createSftpFixture();
  fx.entitle();
  client = await fx.connect({ password: await fx.issuePassword() });
  sftp = await fx.openSftp(client);
});

afterAll(async () => {
  client?.end();
  await fx.cleanup();
});

const inst = () => fx.instances.get(INST_A)!;
const local = (...parts: string[]) => path.join(fx.dir(), ...parts);

beforeEach(() => {
  inst().status.mockImplementation(() => 0);
  inst().info.storageUsage = 0;
  inst().info.storageLimit = 0;
  fx.ownership.mockClear();
});

describe.each([
  ["busy", STATUS_BUSY],
  ["starting", STATUS_STARTING]
])("instance state gate while %s", (_, status) => {
  it("still lists, reads and writes", async () => {
    fs.writeFileSync(local("gate.txt"), "data");
    inst().status.mockImplementation(() => status);
    expect((await p.readdir(sftp, "/")).length).toBeGreaterThan(0);
    expect((await p.readFile(sftp, "/gate.txt")).toString()).toBe("data");
    await p.writeFile(sftp, "/gate-upload.txt", "uploaded");
    expect(fs.readFileSync(local("gate-upload.txt"), "utf-8")).toBe("uploaded");
  });

  it("refuses delete, rename, mkdir and set-stat", async () => {
    fs.writeFileSync(local("keep.txt"), "keep");
    fs.mkdirsSync(local("keepdir"));
    inst().status.mockImplementation(() => status);
    const denied = STATUS_CODE.PERMISSION_DENIED;
    expect(await codeOf(p.unlink(sftp, "/keep.txt"))).toBe(denied);
    expect(await codeOf(p.rmdir(sftp, "/keepdir"))).toBe(denied);
    expect(await codeOf(p.rename(sftp, "/keep.txt", "/moved.txt"))).toBe(denied);
    expect(await codeOf(p.mkdir(sftp, "/newdir"))).toBe(denied);
    expect(await codeOf(p.setstat(sftp, "/keep.txt", { size: 0 }))).toBe(denied);
    expect(fs.readFileSync(local("keep.txt"), "utf-8")).toBe("keep");
    expect(fs.existsSync(local("keepdir"))).toBe(true);
    expect(fs.existsSync(local("newdir"))).toBe(false);
  });
});

describe("disk quota", () => {
  it("refuses new files and writes once usage reached the limit, reads still work", async () => {
    fs.writeFileSync(local("full.txt"), "original");
    inst().info.storageLimit = 1024;
    inst().info.storageUsage = 1024;
    const err = await new Promise<any>((resolve) =>
      sftp.writeFile("/new-on-full.txt", "x", (e: any) => resolve(e))
    );
    expect(err?.code).toBe(STATUS_CODE.FAILURE);
    expect(String(err?.message)).toMatch(/quota/i);
    expect(fs.existsSync(local("new-on-full.txt"))).toBe(false);
    expect(await codeOf(p.mkdir(sftp, "/dir-on-full"))).toBe(STATUS_CODE.FAILURE);
    expect((await p.readFile(sftp, "/full.txt")).toString()).toBe("original");
  });

  it("refuses WRITE on a handle opened before the quota was reached", async () => {
    const handle = await p.open(sftp, "/growing.txt", "w");
    await p.write(sftp, handle, Buffer.from("first"), 0);
    inst().info.storageLimit = 10;
    inst().info.storageUsage = 20;
    expect(await codeOf(p.write(sftp, handle, Buffer.from("second"), 5))).toBe(STATUS_CODE.FAILURE);
    await p.close(sftp, handle);
    expect(fs.readFileSync(local("growing.txt"), "utf-8")).toBe("first");
  });

  it("a limit of 0 means no quota", async () => {
    inst().info.storageLimit = 0;
    inst().info.storageUsage = 999999;
    await p.writeFile(sftp, "/no-quota.txt", "ok");
    expect(fs.existsSync(local("no-quota.txt"))).toBe(true);
  });
});

describe("ownership sync", () => {
  it("syncs ownership when a written file is closed and when a directory is created", async () => {
    await p.writeFile(sftp, "/owned.txt", "x");
    await p.mkdir(sftp, "/owned-dir");
    const targets = fx.ownership.mock.calls.map((c) => c[1]);
    expect(targets).toContain(local("owned.txt"));
    expect(targets).toContain(local("owned-dir"));
    expect(fx.ownership.mock.calls[0][0]).toBe(inst());
  });

  it("does not sync ownership for reads", async () => {
    fs.writeFileSync(local("read-only.txt"), "x");
    await p.readFile(sftp, "/read-only.txt");
    expect(fx.ownership).not.toHaveBeenCalled();
  });

  it("an ownership failure does not fail the upload", async () => {
    fx.ownership.mockImplementationOnce(async () => {
      throw new Error("chown failed");
    });
    await p.writeFile(sftp, "/owner-fail.txt", "x");
    expect(fs.existsSync(local("owner-fail.txt"))).toBe(true);
  });
});
