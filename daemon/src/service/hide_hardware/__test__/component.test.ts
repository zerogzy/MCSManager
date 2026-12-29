import { createHash } from "crypto";
import fs from "fs-extra";
import http from "http";
import os from "os";
import path from "path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { HidingComponent } from "../component";

const BINARY = "#!/bin/sh\necho right\n";
const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");

let dir: string;
let server: http.Server;
let baseUrl: string;
let served: string | undefined;
let urls: string[] = [];
let caseNo = 0;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-hiding-component-"));
  server = http.createServer((req, res) => {
    urls.push(req.url!);
    if (served === undefined) return res.writeHead(404).end();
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
  served = BINARY;
  urls = [];
});

function create(options: { platform?: string; baseUrl?: string } = {}) {
  const lib = path.join(dir, `lib-${caseNo++}`);
  fs.mkdirsSync(lib);
  const component = new HidingComponent({
    file: path.join(lib, "hide_hardware_linux_x64"),
    log: { info: vi.fn(), warn: vi.fn() },
    platform: "linux_x64",
    baseUrl,
    retryDelayMs: 1,
    retryIntervalMs: 20,
    release: { version: "1.0.0", file: "hide_hardware_linux_x64", sha256: sha256(BINARY) },
    ...options
  });
  return { component, lib };
}

it("downloads the file and leaves nothing else behind", async () => {
  const { component, lib } = create();
  await component.start();
  expect(component.state).toBe("ok");
  expect(urls).toEqual(["/hide_hardware_linux_x64"]);
  expect(fs.readdirSync(lib)).toEqual(["hide_hardware_linux_x64"]);
  await expect(component.verified()).resolves.toBe(component.file);
});

it("tries again every interval while the file cannot be downloaded", async () => {
  const { component } = create();
  served = undefined;
  await component.keepInstalled();
  expect(component.state).toBe("missing");
  served = BINARY;
  await vi.waitFor(() => expect(component.state).toBe("ok"), { timeout: 5000 });
  component.stopRetrying();
});

it("is missing when nothing listens", async () => {
  const { component } = create({ baseUrl: "http://127.0.0.1:1" });
  await component.start();
  expect(component.state).toBe("missing");
});

it("deletes an altered download", async () => {
  const { component, lib } = create();
  served = BINARY + "rm -rf /\n";
  await component.start();
  expect(component.state).toBe("missing");
  expect(fs.readdirSync(lib)).toEqual([]);
  await expect(component.verified()).rejects.toThrow("missing or was changed");
  await component.settled();
});

it("does not start a download with every launch while the file is missing", async () => {
  const { component } = create();
  served = undefined;
  await component.start();
  const tries = urls.length;
  await expect(component.verified()).rejects.toThrow("missing or was changed");
  await component.settled();
  expect(urls).toHaveLength(tries);
});

it("replaces another version", async () => {
  const { component } = create();
  fs.writeFileSync(component.file, "older");
  await component.start();
  expect(fs.readFileSync(component.file, "utf-8")).toBe(BINARY);
});

it("does not hand out a file that was changed after the start, and replaces it", async () => {
  const { component } = create();
  await component.start();
  fs.writeFileSync(component.file, "changed");
  await expect(component.verified()).rejects.toThrow("missing or was changed");
  await component.settled();
  await expect(component.verified()).resolves.toBe(component.file);
});

it("downloads nothing for another platform", async () => {
  const { component } = create({ platform: "linux_arm64" });
  await component.start();
  expect(component.state).toBe("missing");
  expect(urls).toEqual([]);
});
