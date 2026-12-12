import net from "net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});

import {
  codeOf,
  createSftpFixture,
  hashOf,
  INST_A,
  INST_B,
  makeKeyPair,
  SftpFixture,
  USER
} from "../../../../test/harness/sftp";

let fx: SftpFixture;

beforeEach(() => {
  fx = createSftpFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

function channelRefused(open: (cb: (err: any) => void) => void) {
  return new Promise<boolean>((resolve) => open((err) => resolve(!!err)));
}

describe("SftpServer: listener lifecycle", () => {
  it("does not listen while no entitled user has a password", async () => {
    fx.entitle();
    await fx.server.reconcile();
    expect(fx.server.isListening()).toBe(false);
  });

  it("starts listening when an entitled user gets a password", async () => {
    fx.entitle();
    await fx.issuePassword();
    expect(fx.server.isListening()).toBe(true);
    expect(fx.server.info()).toMatchObject({ listening: true, fingerprint: "SHA256:test" });
  });

  it("stops listening when the node is disabled or the password is disabled", async () => {
    await fx.issuePassword();
    fx.store.applySync({ enabled: false, entitlements: [] });
    await fx.server.reconcile();
    expect(fx.server.isListening()).toBe(false);
    await fx.issuePassword();
    expect(fx.server.isListening()).toBe(true);
    fx.entitle(undefined);
    await fx.server.reconcile();
    expect(fx.server.isListening()).toBe(false);
  });

  it("reports a port that is already in use", async () => {
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", () => r()));
    fx.listen.port = (blocker.address() as net.AddressInfo).port;
    try {
      fx.entitle("pw");
      await expect(fx.server.reconcile()).rejects.toThrow(String(fx.listen.port));
      expect(fx.server.info().error).toContain(String(fx.listen.port));
    } finally {
      blocker.close();
    }
  });

  it("rebinds on port change and closes sessions on the old port", async () => {
    fx.entitle();
    const password = await fx.issuePassword();
    const client = await fx.connect({ password });
    const closed = fx.waitClose(client);
    const oldPort = fx.port();
    // Pick a concrete free port as the new configured SFTP port.
    const probe = net.createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
    const newPort = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    fx.listen.port = newPort;
    await fx.server.reconcile();
    await closed;
    expect(fx.port()).toBe(newPort);
    // The old port no longer accepts connections.
    const refused = await new Promise<boolean>((resolve) => {
      const s = net.connect(oldPort, "127.0.0.1");
      s.once("connect", () => (s.destroy(), resolve(false)));
      s.once("error", () => resolve(true));
    });
    expect(refused).toBe(true);
    const again = await fx.connect({ password });
    again.end();
  });
});

describe("SftpServer: authentication", () => {
  it("accepts the issued password and rejects a wrong one", async () => {
    fx.entitle();
    const password = await fx.issuePassword();
    const client = await fx.connect({ password });
    client.end();
    await expect(fx.connect({ password: "wrong" })).rejects.toMatchObject({
      level: "client-authentication"
    });
  });

  it("rejects the password on an instance the user is not entitled to", async () => {
    fx.entitle(undefined, [INST_B]);
    await fx.issuePassword("pw-for-b");
    // The fixture connects with INST_A's account.
    await expect(fx.connect({ password: "pw-for-b" })).rejects.toMatchObject({
      level: "client-authentication"
    });
    const client = await fx.connect({ username: INST_B.slice(0, 8), password: "pw-for-b" });
    client.end();
  });

  it("refuses public-key login", async () => {
    await fx.issuePassword();
    await expect(fx.connect({ privateKey: makeKeyPair().privateKey })).rejects.toMatchObject({
      level: "client-authentication"
    });
  });

  it("a password reset closes the open session and refuses the old password", async () => {
    const client = await fx.connect({ password: await fx.issuePassword("old-password") });
    const closed = fx.waitClose(client);
    await fx.issuePassword("new-password");
    await closed;
    await expect(fx.connect({ password: "old-password" })).rejects.toMatchObject({
      level: "client-authentication"
    });
    (await fx.connect({ password: "new-password" })).end();
  });

  it("one user disabling keeps another user's session, login and the shared port", async () => {
    const ADMIN = "u2000000000000000000000000000002";
    const syncBoth = async (userPassword?: string) => {
      fx.store.applySync({
        enabled: true,
        entitlements: [
          {
            userUuid: USER,
            userName: "alice",
            allInstances: false,
            instanceUuids: [INST_A],
            passwordHash: userPassword ? hashOf(userPassword) : undefined
          },
          {
            userUuid: ADMIN,
            userName: "root",
            allInstances: true,
            instanceUuids: [],
            passwordHash: hashOf("admin-password")
          }
        ]
      });
      await fx.server.reconcile();
    };
    await syncBoth("user-password");
    const port = fx.port();
    const user = await fx.connect({ password: "user-password" });
    const admin = await fx.connect({ password: "admin-password" });
    const userClosed = fx.waitClose(user);
    let adminClosed = false;
    admin.once("close", () => (adminClosed = true));

    await syncBoth(undefined); // USER disables the password
    await userClosed;
    await expect(fx.connect({ password: "user-password" })).rejects.toMatchObject({
      level: "client-authentication"
    });
    expect(fx.server.isListening()).toBe(true);
    expect(fx.port()).toBe(port);
    // The administrator's open session still works, and new logins still succeed.
    const sftp = await fx.openSftp(admin);
    await new Promise<void>((resolve, reject) =>
      sftp.readdir("/", (err) => (err ? reject(err) : resolve()))
    );
    expect(adminClosed).toBe(false);
    admin.end();
    (await fx.connect({ password: "admin-password" })).end();
    (await fx.connect({ username: INST_B.slice(0, 8), password: "admin-password" })).end();
  });

  it("offers only the password method", async () => {
    fx.entitle();
    await fx.issuePassword();
    const methods = await new Promise<string[]>((resolve) => {
      const tried: string[] = [];
      fx.connect({
        tryKeyboard: true,
        authHandler: (remaining: string[] | null, _partial: boolean, next: any) => {
          if (remaining) tried.push(...remaining);
          if (tried.length === 0) return next({ type: "none", username: "a1b2c3d4" });
          resolve(Array.from(new Set(tried)));
          return next(false);
        }
      } as any).catch(() => resolve(tried));
    });
    expect(methods).toEqual(["password"]);
  });

  it("closes the connection after 6 failed attempts", async () => {
    fx.entitle();
    await fx.issuePassword();
    let attempts = 0;
    await expect(
      fx.connect({
        authHandler: (_m: any, _p: any, next: any) => {
          attempts++;
          if (attempts > 10) return next(false);
          return next({ type: "password", username: "a1b2c3d4", password: "bad" });
        }
      } as any)
    ).rejects.toBeTruthy();
    // 6 counted attempts + the 7th that triggers the disconnect (+1 handler call racing the close).
    expect(attempts).toBeLessThanOrEqual(8);
  });
});

describe("SftpServer: transport", () => {
  it("disables Nagle on accepted sockets (request/response latency)", async () => {
    const spy = vi.spyOn(net.Socket.prototype, "setNoDelay");
    try {
      fx.entitle();
      const client = await fx.connect({ password: await fx.issuePassword() });
      expect(spy.mock.calls.some((call) => call[0] === true)).toBe(true);
      client.end();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("SftpServer: SFTP-only channels", () => {
  it("refuses shell, exec, other subsystems and port forwarding", async () => {
    fx.entitle();
    const password = await fx.issuePassword();
    const client = await fx.connect({ password });
    expect(await channelRefused((cb) => client.shell(cb))).toBe(true);
    expect(await channelRefused((cb) => client.exec("id", cb))).toBe(true);
    expect(await channelRefused((cb) => client.subsys("netconf", cb))).toBe(true);
    expect(
      await channelRefused((cb) => client.forwardOut("127.0.0.1", 1, "127.0.0.1", 22, cb))
    ).toBe(true);
    expect(await channelRefused((cb) => client.forwardIn("127.0.0.1", 0, cb))).toBe(true);
    // The SFTP subsystem still works on the same connection.
    const sftp = await fx.openSftp(client);
    expect(await codeOf(new Promise((r, j) => sftp.readdir("/", (e) => (e ? j(e) : r(1)))))).toBe(
      "ok"
    );
    client.end();
  });
});
