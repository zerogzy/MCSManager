import { execFileSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs-extra";
import http from "http";
import os from "os";
import path from "path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SEVEN_ZIP_PATH } from "../../../const";
import { BackupComponent } from "../component";

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const BINARY = "the right binary";

let dir: string;
let archive: Buffer;
let served: Buffer | undefined;
let requests = 0;
let failures = 0;
let server: http.Server;
let baseUrl: string;
let caseNo = 0;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-component-"));
  const plain = path.join(dir, "restic");
  fs.writeFileSync(plain, BINARY);
  fs.chmodSync(SEVEN_ZIP_PATH, 0o755);
  execFileSync(SEVEN_ZIP_PATH, ["a", "-tbzip2", path.join(dir, "restic.bz2"), plain]);
  archive = fs.readFileSync(path.join(dir, "restic.bz2"));
  server = http.createServer((_req, res) => {
    requests++;
    if (!served || failures-- > 0) return res.writeHead(404).end();
    res.end(served);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.removeSync(dir);
});

beforeEach(() => {
  served = archive;
  requests = 0;
  failures = 0;
});

function create(url = baseUrl, binarySha256 = sha256(BINARY)) {
  const lib = path.join(dir, `lib-${caseNo++}`);
  fs.mkdirsSync(lib);
  const log = { info: vi.fn(), warn: vi.fn() };
  const component = new BackupComponent({
    file: path.join(lib, "restic_test"),
    sevenZip: SEVEN_ZIP_PATH,
    log,
    platform: "test",
    baseUrl: url,
    retryDelayMs: 1,
    release: {
      version: "1.0.0",
      platforms: { test: { file: "restic.bz2", archiveSha256: sha256(archive), binarySha256 } }
    }
  });
  return { component, lib, log };
}

it("uses an installed binary with the right hash without downloading", async () => {
  const { component } = create();
  fs.writeFileSync(component.file, BINARY);
  await component.start();
  expect(component.state).toBe("ok");
  expect(requests).toBe(0);
});

it("downloads a missing binary and reports the state meanwhile", async () => {
  const { component, lib } = create();
  const done = component.start();
  await vi.waitFor(() => expect(component.state).toBe("downloading"), { interval: 1 });
  await done;
  expect(component.state).toBe("ok");
  expect(fs.readFileSync(component.file, "utf-8")).toBe(BINARY);
  expect(fs.readdirSync(lib)).toEqual(["restic_test"]);
  if (process.platform !== "win32") {
    expect(fs.statSync(component.file).mode & 0o777).toBe(0o755);
  }
});

it("downloads a binary again that was deleted while the daemon runs", async () => {
  const { component } = create();
  fs.writeFileSync(component.file, BINARY);
  await component.start();
  fs.removeSync(component.file);
  expect(component.state).toBe("downloading");
  await component.settled();
  expect(component.state).toBe("ok");
  expect(fs.readFileSync(component.file, "utf-8")).toBe(BINARY);
});

it("replaces a binary of another version", async () => {
  const { component } = create();
  fs.writeFileSync(component.file, "an older version");
  await component.start();
  expect(component.state).toBe("ok");
  expect(fs.readFileSync(component.file, "utf-8")).toBe(BINARY);
});

it("stays missing when the address cannot be reached, and a retry works", async () => {
  const { component, lib, log } = create();
  served = undefined;
  await component.start();
  expect(component.state).toBe("missing");
  expect(fs.readdirSync(lib)).toEqual([]);
  expect(log.warn).toHaveBeenCalledOnce();

  served = archive;
  await component.start();
  expect(component.state).toBe("ok");
});

it("survives two failed attempts", async () => {
  const { component, log } = create();
  failures = 2;
  await component.start();
  expect(component.state).toBe("ok");
  expect(requests).toBe(3);
  expect(log.warn).not.toHaveBeenCalled();
});

it("never rejects when nothing listens", async () => {
  const { component } = create("http://127.0.0.1:1");
  await expect(component.start()).resolves.toBeUndefined();
  expect(component.state).toBe("missing");
});

it("deletes an altered archive before extracting it", async () => {
  const { component, lib, log } = create();
  served = Buffer.concat([archive, Buffer.from("x")]);
  await component.start();
  expect(component.state).toBe("missing");
  expect(fs.readdirSync(lib)).toEqual([]);
  expect(log.warn.mock.calls[0][0]).toContain("restic.bz2 has sha256");
});

it("deletes an extracted binary with an unexpected hash", async () => {
  const { component, lib } = create(baseUrl, sha256("something else"));
  await component.start();
  expect(component.state).toBe("missing");
  expect(fs.readdirSync(lib)).toEqual([]);
});

it("runs one download at a time", async () => {
  const { component } = create();
  await Promise.all([component.start(), component.start()]);
  expect(requests).toBe(1);
});
