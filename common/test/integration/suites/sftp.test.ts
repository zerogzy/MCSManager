import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import {
  world,
  REPO,
  requestPanel,
  login,
  setUserInstances,
  waitFor,
  saveState,
  setupSecurityWorld,
  setSetting,
  searchUser,
  readUserFile,
  createInstance,
  deleteInstance,
  di,
  u1,
  adm
} from "../lib";

// SFTP access end-to-end (real daemon + panel, real SFTP client, no mocks).
//
// The SFTP client is ssh2's Client resolved from daemon/node_modules, so the
// `common` package gains no dependency. The daemon's SFTP listener binds its
// default port 24446 on all addresses; the node SFTP address is set to
// 127.0.0.1 so the client connects locally. Each user has one SFTP password
// (design D3); each instance has its own account (first 8 characters of its UUID).

const daemonRequire = createRequire(path.join(REPO, "daemon/package.json"));
const { Client, utils: sshUtils } = daemonRequire("ssh2");

const SFTP_PORT = 24446;
const iu = () => world.instance.uuid!;
const accountOf = (uuid: string) => uuid.slice(0, 8);
const sha256Hex = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

type Session = { client: any; sftp: any; closed: Promise<void> };
type Auth = { password?: string; privateKey?: string; username?: string };

function connect(auth: Auth): Promise<Session> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let closedResolve: () => void;
    const closed = new Promise<void>((r) => (closedResolve = r));
    client
      .on("ready", () => {
        client.sftp((err: any, sftp: any) => {
          if (err) return reject(err);
          resolve({ client, sftp, closed });
        });
      })
      .on("error", reject)
      .on("close", () => {
        closedResolve();
        reject(new Error("connection closed before ready"));
      })
      .connect({
        host: "127.0.0.1",
        port: SFTP_PORT,
        username: accountOf(iu()),
        readyTimeout: 10000,
        hostVerifier: () => true,
        ...auth
      });
  });
}

async function refused(auth: Auth) {
  try {
    const s = await connect(auth);
    s.client.end();
    return false;
  } catch {
    return true;
  }
}

async function closedWithin(session: Session, ms = 10000) {
  return Promise.race([
    session.closed.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), ms))
  ]);
}

const sftpCall = <T = any>(fn: (cb: (err: any, value?: T) => void) => void) =>
  new Promise<T>((resolve, reject) => fn((err, value) => (err ? reject(err) : resolve(value as T))));

const readdir = (s: Session, dir: string) =>
  sftpCall<any[]>((cb) => s.sftp.readdir(dir, cb)).then((l) => l.map((e) => e.filename));
const writeFile = (s: Session, file: string, data: string, flag = "w") =>
  sftpCall((cb) => s.sftp.writeFile(file, data, { flag }, cb));
const readFile = (s: Session, file: string) =>
  sftpCall<Buffer>((cb) => s.sftp.readFile(file, cb)).then((b) => b.toString());

function details(who: { cookie: string; token: string }) {
  return requestPanel({
    method: "GET",
    path: "/files/sftp",
    cookie: who.cookie,
    token: who.token,
    query: { daemonId: di(), uuid: iu() }
  });
}

function generatePassword(who: { cookie: string; token: string }) {
  return requestPanel({ method: "POST", path: "/auth/sftp_password", ...who });
}

function disablePassword(who: { cookie: string; token: string }) {
  return requestPanel({ method: "DELETE", path: "/auth/sftp_password", ...who });
}

async function setNodeSftpAddress(address: string) {
  return requestPanel({
    method: "PUT",
    path: "/service/remote_service",
    key: world.key,
    query: { uuid: di() },
    body: { sftpAddress: address, setting: {} }
  });
}

const state: { userPassword?: string; adminPassword?: string; secrets: string[] } = {
  secrets: []
};

function remember(password: string) {
  state.secrets.push(password, sha256Hex(password));
  return password;
}

describe("sftp: SFTP access to instance workspaces (real daemon + panel + ssh2 client)", () => {
  it("setup: users, instance owned by u1, test.mjs uploaded", async () => {
    await setupSecurityWorld();
    saveState();
  });

  it("node without SFTP address: details return the dedicated error", async () => {
    const r = await details(adm());
    expect(r.httpStatus).not.toBe(200);
    expect(String(r.data)).toMatch(/^SFTP_ADDRESS_NOT_SET/);
  });

  it("an SFTP address with a port is rejected and nothing changes", async () => {
    const bad = await setNodeSftpAddress("127.0.0.1:2222");
    expect(bad.httpStatus).not.toBe(200);
    expect(String(bad.data)).toMatch(/port|端口/i);
    const list = await requestPanel({ method: "GET", path: "/service/remote_services_list", key: world.key });
    const node = (list.data || []).find((n: any) => n.uuid === di());
    expect(node.sftpAddress ?? "").toBe("");
  });

  it("set the node SFTP address", async () => {
    const r = await setNodeSftpAddress("127.0.0.1");
    expect(r.httpStatus, JSON.stringify(r.raw).slice(0, 200)).toBe(200);
    const list = await requestPanel({ method: "GET", path: "/service/remote_services_list", key: world.key });
    expect((list.data || []).find((n: any) => n.uuid === di()).sftpAddress).toBe("127.0.0.1");
  });

  it("regular user is blocked while the SFTP switch is off (default)", async () => {
    const d = await details(u1());
    expect(d.httpStatus).toBe(403);
    const p = await generatePassword(u1());
    expect(p.httpStatus).toBe(403);
    expect(readUserFile(world.u1.uuid!).sftpPasswordHash ?? "").toBe("");
  });

  it("switch on: u1 gets details and a password stored only as a hash; the port listens", async () => {
    await setSetting({ canSftp: true });
    const d = await details(u1());
    expect(d.httpStatus, JSON.stringify(d.raw).slice(0, 200)).toBe(200);
    expect(d.data).toMatchObject({
      host: "127.0.0.1",
      port: SFTP_PORT,
      account: accountOf(iu()),
      listenError: "",
      password: { active: false, createdAt: 0 }
    });
    expect(d.data).not.toHaveProperty("instanceName");
    expect(d.data.fingerprint).toMatch(/^SHA256:/);

    const p = await generatePassword(u1());
    expect(p.httpStatus, JSON.stringify(p.raw).slice(0, 200)).toBe(200);
    expect(p.data.password).toMatch(/^[A-Za-z0-9]{24}$/);
    state.userPassword = remember(p.data.password);

    const again = await details(u1());
    expect(again.data.password).toEqual({ active: true, createdAt: p.data.createdAt });
    expect(JSON.stringify(again.data)).not.toContain(state.userPassword);
    expect(JSON.stringify(again.data)).not.toContain(sha256Hex(state.userPassword!));

    const stored = readUserFile(world.u1.uuid!);
    expect(stored.sftpPasswordHash).toBe(sha256Hex(state.userPassword!));
    expect(JSON.stringify(stored)).not.toContain(state.userPassword);
    const row = await searchUser(world.u1.name);
    expect(row?.sftpPasswordHash).toBeUndefined();
  });

  it("password login: list, upload, download, resume, rename, delete", async () => {
    const s = await connect({ password: state.userPassword });
    try {
      expect(await readdir(s, "/")).toContain("test.mjs");
      await writeFile(s, "/sftp-a.txt", "hello");
      expect(await readFile(s, "/sftp-a.txt")).toBe("hello");
      await writeFile(s, "/sftp-a.txt", " world", "a");
      expect(await readFile(s, "/sftp-a.txt")).toBe("hello world");
      await sftpCall((cb) => s.sftp.rename("/sftp-a.txt", "/sftp-b.txt", cb));
      const names = await readdir(s, "/");
      expect(names).toContain("sftp-b.txt");
      expect(names).not.toContain("sftp-a.txt");
      await writeFile(s, "/sftp-c.txt", "c");
      await expect(sftpCall((cb) => s.sftp.rename("/sftp-b.txt", "/sftp-c.txt", cb))).rejects.toBeTruthy();
      await sftpCall((cb) => s.sftp.unlink("/sftp-c.txt", cb));
      expect(await readdir(s, "/")).not.toContain("sftp-c.txt");
    } finally {
      s.client.end();
    }
  });

  it("../ escape is refused and shell / exec are refused", async () => {
    const s = await connect({ password: state.userPassword });
    try {
      const real = await sftpCall<string>((cb) => s.sftp.realpath("/../../..", cb));
      expect(real).toBe("/");
      await expect(readFile(s, "/../../daemon/data/Config/global.json")).rejects.toBeTruthy();
      const shellErr = await new Promise((r) => s.client.shell((err: any) => r(err)));
      expect(shellErr).toBeTruthy();
      const execErr = await new Promise((r) => s.client.exec("id", (err: any) => r(err)));
      expect(execErr).toBeTruthy();
    } finally {
      s.client.end();
    }
  });

  it("a wrong password and a public key are refused", async () => {
    expect(await refused({ password: "wrong-password-xxxxxxxxxx" })).toBe(true);
    const key = sshUtils.generateKeyPairSync("ed25519");
    expect(await refused({ privateKey: key.private })).toBe(true);
  });

  it("the same password logs in to a second instance under its own account", async () => {
    const second = await createInstance("sftp-second");
    try {
      // Not assigned yet: refused.
      expect(
        await refused({ username: accountOf(second), password: state.userPassword })
      ).toBe(true);
      await setUserInstances(world.key, world.u1.uuid!, [
        { daemonId: di(), instanceUuid: iu() },
        { daemonId: di(), instanceUuid: second }
      ]);
      const s = await waitFor(
        async () => {
          try {
            return await connect({ username: accountOf(second), password: state.userPassword });
          } catch {
            return undefined;
          }
        },
        { timeout: 15000, interval: 500, msg: "login to the second instance" }
      );
      expect(await readdir(s!, "/")).not.toContain("test.mjs");
      s!.client.end();
    } finally {
      await setUserInstances(world.key, world.u1.uuid!, [{ daemonId: di(), instanceUuid: iu() }]);
      await deleteInstance(second);
    }
  });

  it("a panel password change keeps the SFTP password", async () => {
    const r = await requestPanel({
      method: "PUT",
      path: "/auth/update",
      cookie: u1().cookie,
      token: u1().token,
      body: { passWord: world.u1.pass }
    });
    expect(r.httpStatus, `/auth/update: ${JSON.stringify(r.raw).slice(0, 160)}`).toBe(200);
    // The route logs the user out after a password change.
    const rl = await login(world.u1.name, world.u1.pass);
    expect(rl.ok, `re-login u1: ${JSON.stringify(rl.raw).slice(0, 160)}`).toBe(true);
    world.u1.cookie = rl.cookie;
    world.u1.token = rl.token;
    saveState();
    expect(readUserFile(world.u1.uuid!).sftpPasswordHash).toBe(sha256Hex(state.userPassword!));
    const s = await connect({ password: state.userPassword });
    s.client.end();
  });

  it("reset closes the old session and the old password stops working", async () => {
    const s = await connect({ password: state.userPassword });
    const p = await generatePassword(u1());
    expect(p.httpStatus).toBe(200);
    expect(await closedWithin(s)).toBe(true);
    expect(await refused({ password: state.userPassword })).toBe(true);
    state.userPassword = remember(p.data.password);
    const ok = await connect({ password: state.userPassword });
    ok.client.end();
  });

  it("disable cuts the session and refuses the password; the administrator is unaffected", async () => {
    const a = await generatePassword(adm());
    expect(a.httpStatus, JSON.stringify(a.raw).slice(0, 200)).toBe(200);
    state.adminPassword = remember(a.data.password);
    const s = await connect({ password: state.userPassword });
    const adminSession = await connect({ password: state.adminPassword });
    const r = await disablePassword(u1());
    expect(r.httpStatus).toBe(200);
    expect(await closedWithin(s)).toBe(true);
    expect(await refused({ password: state.userPassword })).toBe(true);
    // Same shared port: the administrator's session and logins keep working.
    expect(await closedWithin(adminSession, 1500)).toBe(false);
    expect(await readdir(adminSession, "/")).toContain("test.mjs");
    adminSession.client.end();
    const again = await connect({ password: state.adminPassword });
    again.client.end();
    expect(readUserFile(world.u1.uuid!).sftpPasswordHash).toBe("");
    const d = await details(u1());
    expect(d.data.password).toEqual({ active: false, createdAt: 0 });
    const p = await generatePassword(u1());
    state.userPassword = remember(p.data.password);
  });

  it("unassigning the instance closes u1's session; reassigning restores access", async () => {
    const s = await connect({ password: state.userPassword });
    await setUserInstances(world.key, world.u1.uuid!, []);
    expect(await closedWithin(s)).toBe(true);
    expect(await refused({ password: state.userPassword })).toBe(true);
    await setUserInstances(world.key, world.u1.uuid!, [{ daemonId: di(), instanceUuid: iu() }]);
    await waitFor(async () => !(await refused({ password: state.userPassword })), {
      timeout: 15000,
      interval: 500,
      msg: "password login after reassign"
    });
  });

  it("a ban has closed the session by the time the edit request returns", async () => {
    const s = await connect({ password: state.userPassword });
    const ban = await requestPanel({
      method: "PUT",
      path: "/auth",
      key: world.key,
      body: { uuid: world.u1.uuid, config: { permission: -1 } }
    });
    expect(ban.httpStatus).toBe(200);
    // The edit waits for the sync; the old debounced push came >= 300 ms later.
    expect(await closedWithin(s, 150)).toBe(true);
    expect(await refused({ password: state.userPassword })).toBe(true);
    const unban = await requestPanel({
      method: "PUT",
      path: "/auth",
      key: world.key,
      body: { uuid: world.u1.uuid, config: { permission: 1 } }
    });
    expect(unban.httpStatus).toBe(200);
    expect(await refused({ password: state.userPassword })).toBe(false);
  });

  it("switch off: regular user's session is closed, the administrator is unaffected", async () => {
    const p = await generatePassword(adm());
    expect(p.httpStatus, JSON.stringify(p.raw).slice(0, 200)).toBe(200);
    state.adminPassword = remember(p.data.password);
    const userSession = await connect({ password: state.userPassword });
    const adminSession = await connect({ password: state.adminPassword });
    await setSetting({ canSftp: false });
    expect(await closedWithin(userSession)).toBe(true);
    expect(await closedWithin(adminSession, 1500)).toBe(false);
    expect(await readdir(adminSession, "/")).toContain("test.mjs");
    adminSession.client.end();
    expect(await refused({ password: state.userPassword })).toBe(true);
    // With the switch off a regular user can neither generate nor disable.
    const d = await disablePassword(u1());
    expect(d.httpStatus).toBe(403);
    expect(readUserFile(world.u1.uuid!).sftpPasswordHash).toBe(sha256Hex(state.userPassword!));
  });

  it("session summaries and password changes reach the operation log; no secrets are logged", async () => {
    await waitFor(
      async () => {
        const r = await requestPanel({ method: "GET", path: "/overview/operation_logs", key: world.key, query: { limit: 200 } });
        const items: any[] = r.data || [];
        return items.some(
          (x) => x.type === "instance_file_sftp_session" && x.instance_id === iu() && x.uploads >= 1
        );
      },
      { timeout: 20000, interval: 1000, msg: "sftp session summary in the operation log" }
    );
    const r = await requestPanel({ method: "GET", path: "/overview/operation_logs", key: world.key, query: { limit: 200 } });
    const items: any[] = r.data || [];
    const actions = items
      .filter((x) => x.type === "user_sftp_password_change")
      .map((x) => x.action);
    for (const action of ["generate", "reset", "disable"]) expect(actions).toContain(action);
    const text = JSON.stringify(items);
    for (const secret of state.secrets) expect(text).not.toContain(secret);
  });
});
