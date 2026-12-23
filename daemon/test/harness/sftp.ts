import fs from "fs-extra";
import os from "os";
import path from "path";
import { Client, utils, type ConnectConfig, type OpenMode, type SFTPWrapper } from "ssh2";
import { vi } from "vitest";
import FileManager from "../../src/service/system_file";
import { sha256, SftpCredentialStore } from "../../src/service/sftp/credential_store";
import { SFTP_LIMITS } from "../../src/service/sftp/limits";
import { SftpServer } from "../../src/service/sftp/sftp_server";
import type { SftpSessionSummary } from "../../src/service/sftp/session_stats";

// Real SFTP server + real ssh2 client on an ephemeral port, over temp workspaces.

export const INST_A = "a1b2c3d4000000000000000000000001";
export const INST_B = "bbbbbbbb000000000000000000000002";
export const USER = "u1000000000000000000000000000001";

/** sha256 hex of a password, as the panel sends it in sftp/sync. */
export function hashOf(password: string) {
  return sha256(password).toString("hex");
}

export interface FakeInstance {
  instanceUuid: string;
  status: ReturnType<typeof vi.fn>;
  info: { storageUsage?: number; storageLimit?: number };
  config: { runAs?: string };
  isGlobalInstance: () => boolean;
  absoluteCwdPath: () => string;
}

/** An ed25519 key pair that ssh2 can read back. */
function generateKeyPair() {
  // ssh2 1.16 cannot parse about 0.3 % of the ed25519 keys it generates itself
  // ("Malformed OpenSSH private key", measured 21 of 7000). Generate until it can.
  for (let attempt = 0; ; attempt++) {
    const pair = utils.generateKeyPairSync("ed25519");
    if (!(utils.parseKey(pair.private) instanceof Error) || attempt >= 20) return pair;
  }
}

/** A client key pair, to show that public-key login is refused. */
export function makeKeyPair() {
  const pair = generateKeyPair();
  return { privateKey: pair.private, publicLine: pair.public };
}

const HOST_KEY = { privateKey: generateKeyPair().private, fingerprint: "SHA256:test" };

export function createSftpFixture(opts: { limits?: Partial<typeof SFTP_LIMITS> } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-sftp-"));
  const instances = new Map<string, FakeInstance>();
  for (const uuid of [INST_A, INST_B]) {
    const dir = path.join(root, uuid);
    fs.mkdirsSync(dir);
    instances.set(uuid, {
      instanceUuid: uuid,
      status: vi.fn(() => 0),
      info: {},
      config: {},
      isGlobalInstance: () => false,
      absoluteCwdPath: () => dir
    });
  }
  const rates = { upload: 0, download: 0 };
  const summaries: SftpSessionSummary[] = [];
  const logs: string[] = [];
  const ownership = vi.fn(async (_instance: any, _absPath: string) => undefined);
  const listen = { ip: "127.0.0.1", port: 0 };
  const store = new SftpCredentialStore(() => Array.from(instances.keys()));
  const server = new SftpServer({
    store,
    hostKey: () => HOST_KEY,
    listenAddress: () => listen,
    rates: () => rates,
    getInstance: (uuid) => instances.get(uuid) as any,
    getFileManager: (uuid) => new FileManager(instances.get(uuid)!.absoluteCwdPath()),
    syncOwnership: (instance, absPath) => ownership(instance, absPath),
    log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    onSessionEnd: (summary) => summaries.push(summary),
    limits: { ...SFTP_LIMITS, ...opts.limits }
  });
  let entitledInstances = [INST_A];

  /** Sync USER as entitled to the given instances, with the given SFTP password (if any). */
  function entitle(password?: string, instanceUuids = entitledInstances) {
    entitledInstances = instanceUuids;
    store.applySync({
      enabled: true,
      entitlements: [
        {
          userUuid: USER,
          userName: "alice",
          allInstances: false,
          instanceUuids,
          passwordHash: password ? hashOf(password) : undefined
        }
      ]
    });
  }

  /** Give USER an SFTP password on the entitled instances and wait for the listener. */
  async function issuePassword(password = "secret-password") {
    entitle(password);
    await server.reconcile();
    return password;
  }

  function port() {
    const p = server.boundAddressPort();
    if (!p) throw new Error("SFTP server is not listening");
    return p;
  }

  /** Connect and resolve with the client, or reject with the connection error. */
  function connect(config: Partial<ConnectConfig>): Promise<Client> {
    return new Promise((resolve, reject) => {
      const client = new Client();
      client
        .on("ready", () => {
          // Real clients turn Nagle off (OpenSSH logs "setting TCP_NODELAY" for SFTP
          // sessions; PuTTY-based clients such as WinSCP default to it). Without it,
          // each request/reply round trip of this ssh2 client waited ~45 ms for a
          // delayed ACK on Linux (2026-12-13: 64 open+close took 5.7 s, while OpenSSH
          // did 64 downloads in ~200 ms against the same server).
          (client as any)._sock?.setNoDelay?.(true);
          resolve(client);
        })
        .on("error", reject)
        .on("close", () => reject(new Error("connection closed")))
        .connect({
          host: "127.0.0.1",
          port: port(),
          username: INST_A.slice(0, 8),
          readyTimeout: 5000,
          hostVerifier: () => true,
          ...config
        });
    });
  }

  function openSftp(client: Client): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) =>
      client.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)))
    );
  }

  function waitClose(client: Client, timeoutMs = 5000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("client was not closed")), timeoutMs);
      client.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async function cleanup() {
    store.clear();
    await server.shutdown();
    fs.removeSync(root);
  }

  return {
    root,
    instances,
    dir: (uuid = INST_A) => instances.get(uuid)!.absoluteCwdPath(),
    rates,
    summaries,
    logs,
    ownership,
    listen,
    store,
    server,
    entitle,
    issuePassword,
    port,
    connect,
    openSftp,
    waitClose,
    cleanup
  };
}

export type SftpFixture = ReturnType<typeof createSftpFixture>;

// Promise wrappers for the ssh2 client SFTP API.
export const p = {
  readdir: (s: SFTPWrapper, dir: string) =>
    new Promise<any[]>((res, rej) => s.readdir(dir, (e, list) => (e ? rej(e) : res(list)))),
  readFile: (s: SFTPWrapper, file: string) =>
    new Promise<Buffer>((res, rej) => s.readFile(file, (e, data) => (e ? rej(e) : res(data)))),
  writeFile: (s: SFTPWrapper, file: string, data: string | Buffer, flags = "w") =>
    new Promise<void>((res, rej) =>
      s.writeFile(file, data, { flag: flags }, (e) => (e ? rej(e) : res()))
    ),
  rename: (s: SFTPWrapper, a: string, b: string) =>
    new Promise<void>((res, rej) => s.rename(a, b, (e) => (e ? rej(e) : res()))),
  unlink: (s: SFTPWrapper, file: string) =>
    new Promise<void>((res, rej) => s.unlink(file, (e) => (e ? rej(e) : res()))),
  mkdir: (s: SFTPWrapper, dir: string) =>
    new Promise<void>((res, rej) => s.mkdir(dir, (e) => (e ? rej(e) : res()))),
  rmdir: (s: SFTPWrapper, dir: string) =>
    new Promise<void>((res, rej) => s.rmdir(dir, (e) => (e ? rej(e) : res()))),
  stat: (s: SFTPWrapper, file: string) =>
    new Promise<any>((res, rej) => s.stat(file, (e, st) => (e ? rej(e) : res(st)))),
  setstat: (s: SFTPWrapper, file: string, attrs: any) =>
    new Promise<void>((res, rej) => s.setstat(file, attrs, (e) => (e ? rej(e) : res()))),
  realpath: (s: SFTPWrapper, file: string) =>
    new Promise<string>((res, rej) => s.realpath(file, (e, r) => (e ? rej(e) : res(r)))),
  symlink: (s: SFTPWrapper, target: string, link: string) =>
    new Promise<void>((res, rej) => s.symlink(target, link, (e) => (e ? rej(e) : res()))),
  open: (s: SFTPWrapper, file: string, flags: OpenMode) =>
    new Promise<Buffer>((res, rej) => s.open(file, flags, (e, h) => (e ? rej(e) : res(h)))),
  close: (s: SFTPWrapper, handle: Buffer) =>
    new Promise<void>((res, rej) => s.close(handle, (e) => (e ? rej(e) : res()))),
  write: (s: SFTPWrapper, handle: Buffer, data: Buffer, position: number) =>
    new Promise<void>((res, rej) =>
      s.write(handle, data, 0, data.length, position, (e) => (e ? rej(e) : res()))
    )
};

/** Resolve with the SFTP status code of a failing call (or "ok"). */
export async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
    return "ok";
  } catch (error: any) {
    return error?.code ?? error?.message;
  }
}
