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
