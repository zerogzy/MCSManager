import { beforeEach, describe, expect, it, vi } from "vitest";
import { User } from "../../../entity/user";

const calls = vi.hoisted(() => [] as any[]);
const cfg = vi.hoisted(() => ({ canSftp: true, canFileManager: true }) as any);
const services = vi.hoisted(() => new Map<string, any>());
const sync = vi.hoisted(() => ({
  syncSftpNow: vi.fn(async () => [] as any[]),
  sftpNodeName: (service: any) =>
    String(service.config.remarks || "").trim() || `${service.config.ip}:${service.config.port}`
}));
const daemon = vi.hoisted(() => ({ error: "" }));

vi.mock("../../remote_command", () => {
  class RemoteRequestTimeoutError extends Error {}
  return {
    RemoteRequestTimeoutError,
    default: class {
      constructor(public service: any) {}
      async request(event: string, data: any) {
        calls.push({ event, data });
        if (this.service.old) throw new RemoteRequestTimeoutError("timeout");
        if (event === "sftp/info") {
          return {
            port: 24446,
            fingerprint: "SHA256:host",
            listening: !daemon.error,
            error: daemon.error
          };
        }
        return undefined;
      }
    }
  };
});
vi.mock("../../remote_service", () => ({
  default: { services, getInstance: (id: string) => services.get(id) }
}));
vi.mock("../../../setting", () => ({ systemConfig: cfg }));
vi.mock("../sync", () => sync);
const users = vi.hoisted(() => ({
  setSftpPassword: vi.fn(async (uuid: string, value: any) => {
    users.stored = { uuid, value };
  }),
  stored: null as any
}));
vi.mock("../../user_service", () => ({ default: users }));

import {
  assertSftpAccess,
  disableSftpPassword,
  generateSftpPassword,
  generateSftpPasswordFor,
  unsyncedNodesFor,
  getSftpDetails,
  hashSftpPassword,
  SFTP_ADDRESS_NOT_SET,
  SftpForbiddenError
} from "../sftp_service";

const NODE = "node-1";
const INST = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const HASH = "ab".repeat(32);

function user(permission: number, instances: [string, string][] = [[NODE, INST]], hash = "") {
  const u = new User();
  u.uuid = permission >= 10 ? "admin-uuid" : "user-uuid";
  u.userName = "u";
  u.permission = permission;
  u.instances = instances.map(([daemonId, instanceUuid]) => ({ daemonId, instanceUuid }));
  u.sftpPasswordHash = hash;
  u.sftpPasswordCreatedAt = hash ? 1700000000000 : 0;
  return u;
}

beforeEach(() => {
  calls.length = 0;
  cfg.canSftp = true;
  cfg.canFileManager = true;
  daemon.error = "";
  services.clear();
  services.set(NODE, { uuid: NODE, available: true, config: { sftpAddress: "sftp.example.com" } });
  sync.syncSftpNow.mockClear();
  users.setSftpPassword.mockClear();
  users.stored = null;
});

describe("SFTP password generation", () => {
  it("is 24 unambiguous characters and hashed as sha256 hex", () => {
    const pw = generateSftpPassword();
    expect(pw).toMatch(/^[A-HJ-NP-Za-km-np-z2-9]{24}$/);
    expect(generateSftpPassword()).not.toBe(pw);
    expect(hashSftpPassword("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });
});

describe("assertSftpAccess", () => {
  it("allows an owner while both switches are on", () => {
    expect(assertSftpAccess(user(1), NODE, INST).uuid).toBe(NODE);
  });

  it("refuses regular users when the SFTP switch is off", () => {
    cfg.canSftp = false;
    expect(() => assertSftpAccess(user(1), NODE, INST)).toThrow(SftpForbiddenError);
  });

  it("refuses regular users when the file manager switch is off", () => {
    cfg.canFileManager = false;
    expect(() => assertSftpAccess(user(1), NODE, INST)).toThrow(SftpForbiddenError);
  });

  it("lets administrators through with both switches off", () => {
    cfg.canSftp = false;
    cfg.canFileManager = false;
    expect(() => assertSftpAccess(user(10, []), NODE, INST)).not.toThrow();
  });

  it("refuses non-owners and the global instance (even for admins)", () => {
    expect(() => assertSftpAccess(user(1, []), NODE, INST)).toThrow(SftpForbiddenError);
    expect(() => assertSftpAccess(user(10), NODE, "global0001")).toThrow(SftpForbiddenError);
  });

  it("reports a missing node SFTP address with the stable error prefix", () => {
    services.get(NODE).config.sftpAddress = "";
    expect(() => assertSftpAccess(user(1), NODE, INST)).toThrow(SFTP_ADDRESS_NOT_SET);
  });
});

describe("connection details", () => {
  it("carry host, port, account, fingerprint and password state, never the hash", async () => {
    const details = await getSftpDetails(user(1, [[NODE, INST]], HASH), NODE, INST);
    expect(details).toEqual({
      host: "sftp.example.com",
      port: 24446,
      account: "a1b2c3d4",
      fingerprint: "SHA256:host",
      listenError: "",
      password: { active: true, createdAt: 1700000000000 }
    });
    expect(JSON.stringify(details)).not.toContain(HASH);
  });

  it("report a user without a password as inactive", async () => {
    const details = await getSftpDetails(user(1), NODE, INST);
    expect(details.password).toEqual({ active: false, createdAt: 0 });
  });

  it("pass on the node listener error", async () => {
    daemon.error = "SFTP port 24446 is already in use";
    const details = await getSftpDetails(user(1), NODE, INST);
    expect(details.listenError).toContain("24446");
  });

  it("an old node is reported as not supporting SFTP", async () => {
    services.get(NODE).old = true;
    await expect(getSftpDetails(user(1), NODE, INST)).rejects.toThrow(
      /TXT_CODE_sftp.nodeUnsupported|not support/
    );
  });
});

describe("SFTP password generate / reset / disable", () => {
  it("generates: stores only the hash and its time, syncs, returns the password once", async () => {
    const result = await generateSftpPasswordFor(user(1));
    expect(result.action).toBe("generate");
    expect(users.stored.uuid).toBe("user-uuid");
    expect(users.stored.value.hash).toBe(hashSftpPassword(result.password));
    expect(users.stored.value.createdAt).toBe(result.createdAt);
    expect(JSON.stringify(users.stored)).not.toContain(result.password);
    expect(sync.syncSftpNow).toHaveBeenCalledWith();
    // Nothing is sent to a daemon directly; the hash travels with the sync.
    expect(calls).toEqual([]);
  });

  it("resets when a password exists", async () => {
    const result = await generateSftpPasswordFor(user(1, undefined, HASH));
    expect(result.action).toBe("reset");
    expect(users.stored.value.hash).not.toBe(HASH);
  });

  it("refuses regular users without SFTP access and stores nothing", async () => {
    cfg.canSftp = false;
    await expect(generateSftpPasswordFor(user(1))).rejects.toThrow(SftpForbiddenError);
    expect(users.setSftpPassword).not.toHaveBeenCalled();
    expect(sync.syncSftpNow).not.toHaveBeenCalled();
  });

  it("administrators may generate with the switches off", async () => {
    cfg.canSftp = false;
    cfg.canFileManager = false;
    await expect(generateSftpPasswordFor(user(10, []))).resolves.toMatchObject({
      action: "generate"
    });
  });

  it("disables: clears the fields and syncs", async () => {
    expect(await disableSftpPassword(user(1, undefined, HASH))).toEqual({
      existed: true,
      unsyncedNodes: []
    });
    expect(users.stored).toEqual({ uuid: "user-uuid", value: null });
    expect(sync.syncSftpNow).toHaveBeenCalled();
    expect((await disableSftpPassword(user(1))).existed).toBe(false);
  });

  it("refuses disabling for regular users without SFTP access; administrators may", async () => {
    cfg.canSftp = false;
    await expect(disableSftpPassword(user(1, undefined, HASH))).rejects.toThrow(SftpForbiddenError);
    expect(users.setSftpPassword).not.toHaveBeenCalled();
    expect(sync.syncSftpNow).not.toHaveBeenCalled();
    await expect(disableSftpPassword(user(10, [], HASH))).resolves.toMatchObject({
      existed: true
    });
  });
});

describe("nodes the password change did not reach (harden-sftp-server D7)", () => {
  beforeEach(() => {
    services.set("node-2", {
      uuid: "node-2",
      available: false,
      config: { sftpAddress: "b.example.com", remarks: "", ip: "10.0.0.2", port: 24444 }
    });
    services.set("node-3", {
      uuid: "node-3",
      available: true,
      config: { sftpAddress: "", remarks: "No SFTP" }
    });
    services.get(NODE).config.remarks = "Survival";
  });
  const failed = (...ids: string[]) => ids.map((daemonId) => ({ daemonId, ok: false }));

  it("lists only failed nodes that matter to the user", () => {
    const outcomes = [...failed(NODE, "node-2", "node-3"), { daemonId: "ok", ok: true }];
    // Administrators: every failed node with an SFTP address.
    expect(unsyncedNodesFor(user(10, []), outcomes)).toEqual(["Survival", "10.0.0.2:24444"]);
    // Regular users: only nodes where they have an instance.
    expect(unsyncedNodesFor(user(1), outcomes)).toEqual(["Survival"]);
    expect(unsyncedNodesFor(user(1), [{ daemonId: NODE, ok: true }])).toEqual([]);
  });

  it("generate, reset and disable return them", async () => {
    sync.syncSftpNow.mockResolvedValue(failed(NODE));
    expect((await generateSftpPasswordFor(user(1))).unsyncedNodes).toEqual(["Survival"]);
    expect((await disableSftpPassword(user(1, undefined, HASH))).unsyncedNodes).toEqual([
      "Survival"
    ]);
    sync.syncSftpNow.mockResolvedValue([]);
  });
});
