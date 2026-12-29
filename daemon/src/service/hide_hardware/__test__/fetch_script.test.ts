import { execFile } from "child_process";
import fs from "fs-extra";
import http from "http";
import os from "os";
import path from "path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

const REPO = path.resolve(__dirname, "../../../../..");
let dir: string;
let server: http.Server;
let baseUrl: string;
let served = "";
let sources: string;
let release: string;
let out: string;

beforeAll(async () => {
  server = http.createServer((_req, res) => res.end(served));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-fetch-hiding-"));
  sources = path.join(dir, "sources");
  release = path.join(dir, "release.json");
  out = path.join(dir, "out");
  fs.copySync(path.join(REPO, "daemon/native/hide-hardware"), sources, {
    filter: (file) => path.basename(file) !== "out"
  });
  fs.writeFileSync(path.join(dir, "built"), "component");
  return () => fs.removeSync(dir);
});

function run(...args: string[]) {
  const all = ["--release", release, "--sources", sources, "--base-url", baseUrl, ...args];
  return new Promise<{ code: number; output: string }>((resolve) =>
    execFile(
      process.execPath,
      [path.join(REPO, "scripts/fetch-hide-hardware.mjs"), ...all],
      (error, stdout, stderr) =>
        resolve({ code: Number(error?.code ?? 0), output: stdout + stderr })
    )
  );
}

it("places the verified file and the license", async () => {
  await run("--record", path.join(dir, "built"));
  served = "component";
  expect(await run("--out", out)).toMatchObject({ code: 0 });
  expect(fs.readFileSync(path.join(out, "hide_hardware_linux_x64"), "utf-8")).toBe("component");
  const license = fs.readFileSync(path.join(out, "hide-hardware-license.txt"), "utf-8");
  expect(license).toContain("libbpf");
  expect(license).toContain("GNU GENERAL PUBLIC LICENSE");
});

it("fails for another hash and leaves no file", async () => {
  await run("--record", path.join(dir, "built"));
  served = "altered";
  const result = await run("--out", out);
  expect(result.code).toBe(1);
  expect(result.output).toContain("expected sha256");
  expect(fs.existsSync(out)).toBe(false);
});

it("records a local build and places it", async () => {
  await run("--record", path.join(dir, "built"), "--out", out);
  expect(fs.readJsonSync(release)).toMatchObject({ file: "hide_hardware_linux_x64", size: 9 });
  expect(fs.readdirSync(out).sort()).toEqual([
    "hide-hardware-license.txt",
    "hide_hardware_linux_x64"
  ]);
});

it("wants a new version for changed sources", async () => {
  await run("--record", path.join(dir, "built"));
  const main = path.join(sources, "src/main.c");
  const text = fs.readFileSync(main, "utf-8");

  fs.writeFileSync(main, text.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"));
  expect(await run("--check-sources", "--published")).toMatchObject({ code: 0 });

  fs.writeFileSync(main, text + "// changed\n");
  expect(await run("--check-sources")).toMatchObject({ code: 1 });

  fs.writeFileSync(path.join(sources, "VERSION"), "99.0.0\n");
  expect(await run("--check-sources")).toMatchObject({ code: 0 });
  expect(await run("--check-sources", "--published")).toMatchObject({ code: 1 });
});

it("the committed release description fits the committed sources", async () => {
  release = path.join(REPO, "daemon/src/service/hide_hardware/component_release.json");
  expect(await run("--check-sources")).toMatchObject({ code: 0 });
});
