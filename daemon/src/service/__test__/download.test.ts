import fs from "fs-extra";
import { createServer, type Server } from "http";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../log", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import { downloadFileToLocalFile } from "../download";
import { downloadSteam } from "../../tools/steam_cmd";

const BODY = "file-body-".repeat(1000);

let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/file") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(BODY);
      return;
    }
    if (req.url === "/broken") {
      // Promise a longer body, then drop the connection mid-transfer.
      res.writeHead(200, { "content-length": String(BODY.length * 2) });
      res.write(BODY, () => res.socket?.destroy());
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no server address");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mcsm-download-"));
});
afterEach(async () => {
  await fs.remove(tmp);
});

describe("downloadFileToLocalFile", () => {
  it("writes the response body to the target file and resolves true", async () => {
    const target = path.join(tmp, "out.bin");
    await expect(downloadFileToLocalFile(`${base}/file`, target)).resolves.toBe(true);
    expect(await fs.readFile(target, "utf-8")).toBe(BODY);
  });

  it("replaces an existing file", async () => {
    const target = path.join(tmp, "out.bin");
    await fs.writeFile(target, "old content that is longer than nothing");
    await downloadFileToLocalFile(`${base}/file`, target);
    expect(await fs.readFile(target, "utf-8")).toBe(BODY);
  });

  it("rejects with the error message (a string) when the request fails", async () => {
    const target = path.join(tmp, "out.bin");
    const reason = await downloadFileToLocalFile(`${base}/missing`, target).catch((e) => e);
    expect(typeof reason).toBe("string");
    expect(reason).toContain("404");
    expect(fs.existsSync(target)).toBe(false);
  });

  it("rejects and removes the partial file when the transfer breaks", async () => {
    const target = path.join(tmp, "out.bin");
    await expect(downloadFileToLocalFile(`${base}/broken`, target)).rejects.toBeTruthy();
    await vi.waitFor(() => expect(fs.existsSync(target)).toBe(false));
  });
});

describe("downloadSteam", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = process.cwd();
    process.chdir(tmp);
  });
  afterEach(() => {
    process.chdir(cwd);
  });

  it("downloads into lib/tmp_steamcmd.zip (creating lib/) and resolves its path", async () => {
    const zipPath = await downloadSteam(`${base}/file`);
    expect(zipPath).toBe(path.normalize(path.join(tmp, "lib", "tmp_steamcmd.zip")));
    expect(await fs.readFile(zipPath, "utf-8")).toBe(BODY);
  });

  it("replaces a leftover download", async () => {
    await fs.outputFile(path.join(tmp, "lib", "tmp_steamcmd.zip"), "leftover");
    const zipPath = await downloadSteam(`${base}/file`);
    expect(await fs.readFile(zipPath, "utf-8")).toBe(BODY);
  });

  it("rejects with the error message (a string) when the request fails", async () => {
    const reason = await downloadSteam(`${base}/missing`).catch((e) => e);
    expect(typeof reason).toBe("string");
    expect(reason).toContain("404");
  });

  it("rejects and removes the partial file when the transfer breaks", async () => {
    await expect(downloadSteam(`${base}/broken`)).rejects.toBeTruthy();
    await vi.waitFor(() =>
      expect(fs.existsSync(path.join(tmp, "lib", "tmp_steamcmd.zip"))).toBe(false)
    );
  });
});
