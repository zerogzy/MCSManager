import fs from "fs-extra";
import os from "os";
import path from "path";
import { utils } from "ssh2";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const logs = vi.hoisted(() => [] as string[]);
vi.mock("../../log", () => {
  const f: any = (...args: any[]) => logs.push(args.map(String).join(" "));
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});

import { getSftpHostKey, hostKeyFilePath, resetSftpHostKeyCache } from "../host_key";

let tmpDir = "";
let originalCwd = "";

beforeAll(() => {
  originalCwd = process.cwd();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-sftp-hostkey-"));
  process.chdir(tmpDir);
});

afterAll(() => {
  process.chdir(originalCwd);
  fs.removeSync(tmpDir);
});

describe("SFTP host key", () => {
  it("generates an ed25519 key under data/Config on first use", () => {
    const key = getSftpHostKey();
    const file = hostKeyFilePath();
    expect(file).toBe(path.join(tmpDir, "data", "Config", "sftp_host_ed25519_key"));
    expect(fs.existsSync(file)).toBe(true);
    const parsed: any = utils.parseKey(fs.readFileSync(file, "utf-8"));
    expect(parsed.type).toBe("ssh-ed25519");
    expect(key.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  });

  it("is stable across reloads (same fingerprint after a restart)", () => {
    const first = getSftpHostKey().fingerprint;
    resetSftpHostKeyCache();
    const second = getSftpHostKey().fingerprint;
    expect(second).toBe(first);
  });

  it.skipIf(process.platform === "win32")("is readable by its owner only", () => {
    getSftpHostKey();
    expect(fs.statSync(hostKeyFilePath()).mode & 0o777).toBe(0o600);
  });

  it("never logs the private key", () => {
    const { privateKey } = getSftpHostKey();
    const body = privateKey.split("\n").filter((l) => l && !l.startsWith("-----"));
    for (const line of logs) {
      for (const chunk of body) expect(line).not.toContain(chunk);
    }
  });

  it("leaves no temporary file behind", () => {
    const dir = path.dirname(hostKeyFilePath());
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
});
