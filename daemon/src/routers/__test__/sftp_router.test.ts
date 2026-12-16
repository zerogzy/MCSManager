import crypto from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dispatch, flush, packetsFor } from "../../../test/harness/router";
import { fakeInstance, mockGlobalConfig, mockInstanceSystem } from "../../../test/harness/mocks";

// sftp/* control routes: strict payload validation and the auth gate.

vi.mock("../../service/log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});
vi.mock("../../entity/config", () => mockGlobalConfig());
vi.mock("../../service/system_instance", () =>
  mockInstanceSystem([fakeInstance("a1b2c3d4000000000000000000000001"), fakeInstance("global0001")])
);

const service = vi.hoisted(() => ({ reconcileError: null as any }));
vi.mock("../../service/sftp", async () => {
  const { SftpCredentialStore } = await import("../../service/sftp/credential_store");
  const store = new SftpCredentialStore(() => ["a1b2c3d4000000000000000000000001"]);
  return {
    sftpService: {
      store,
      rememberPanelSocket: vi.fn(),
      reconcile: vi.fn(async () => {
        if (service.reconcileError) throw service.reconcileError;
      }),
      info: vi.fn(() => ({
        fingerprint: "SHA256:test",
        port: 24446,
        listening: !service.reconcileError,
        error: service.reconcileError ? String(service.reconcileError.message) : ""
      }))
    }
  };
});

import "../auth_router";
import "../sftp_router";
import { sftpService } from "../../service/sftp";

const INST = "a1b2c3d4000000000000000000000001";
const USER = "u1000000000000000000000000000001";
const PASSWORD = "Pw24charsAbcdefgh23456789";
const HASH = crypto.createHash("sha256").update(PASSWORD).digest("hex");
const AUTHED = { key: "test-key", login: true, id: "s1", type: "TOP_LEVEL" };

async function call(event: string, data: any, session: any = AUTHED) {
  const { socket } = dispatch(event, data, { session });
  for (let i = 0; i < 50 && packetsFor(socket, event).length === 0; i++) await flush();
  return { pkt: packetsFor(socket, event)[0], socket };
}

const entitled = (extra: any = {}) => ({
  enabled: true,
  entitlements: [
    {
      userUuid: USER,
      userName: "alice",
      allInstances: false,
      instanceUuids: [INST],
      passwordHash: HASH,
      ...extra
    }
  ]
});

beforeEach(() => {
  service.reconcileError = null;
  sftpService.store.clear();
  vi.clearAllMocks();
});

describe("sftp router", () => {
  it("rejects every sftp route from a socket that has not authenticated", async () => {
    for (const event of ["sftp/sync", "sftp/info"]) {
      const { pkt } = await call(event, entitled(), {});
      expect(pkt.status).toBe(500);
    }
    expect(sftpService.rememberPanelSocket).not.toHaveBeenCalled();
    expect(sftpService.store.isEntitled(USER, INST)).toBe(false);
    expect(sftpService.info).not.toHaveBeenCalled();
  });

  it("applies a valid sync with a password hash, remembers the socket and reports info", async () => {
    const { pkt } = await call("sftp/sync", entitled());
    expect(pkt.status).toBe(200);
    expect(pkt.data).toMatchObject({ port: 24446, listening: true });
    expect(sftpService.rememberPanelSocket).toHaveBeenCalled();
    expect(sftpService.reconcile).toHaveBeenCalled();
    expect(sftpService.store.verifyPassword("a1b2c3d4", PASSWORD)?.userUuid).toBe(USER);
  });

  it("accepts an entitlement without a password", async () => {
    const { pkt } = await call("sftp/sync", entitled({ passwordHash: undefined }));
    expect(pkt.status).toBe(200);
    expect(sftpService.store.isEntitled(USER, INST)).toBe(true);
    expect(sftpService.store.hasUsableCredential()).toBe(false);
  });

  it.each([
    ["no object", "nope"],
    ["missing enabled", { entitlements: [] }],
    ["non-array entitlements", { enabled: true, entitlements: "x" }]
  ])("a sync with %s disables SFTP instead of keeping the previous state", async (_, payload) => {
    await call("sftp/sync", entitled());
    vi.mocked(sftpService.reconcile).mockClear();
    const { pkt } = await call("sftp/sync", payload);
    expect(pkt.status).toBe(500);
    expect(sftpService.store.isEnabled()).toBe(false);
    expect(sftpService.store.isEntitled(USER, INST)).toBe(false);
    expect(sftpService.store.verifyPassword("a1b2c3d4", PASSWORD)).toBeUndefined();
    expect(sftpService.reconcile).toHaveBeenCalled(); // closes the port
  });

  const OTHER = "u2000000000000000000000000000002";
  const other = { ...entitled().entitlements[0], userUuid: OTHER, userName: "bob" };

  it.each([
    ["bad user uuid", { userUuid: "../etc" }],
    ["bad instance uuid", { instanceUuids: ["a b"] }],
    ["short password hash", { passwordHash: "abc" }],
    ["uppercase password hash", { passwordHash: HASH.toUpperCase() }],
    ["non-string password hash", { passwordHash: 42 }],
    ["non-boolean allInstances", { allInstances: "yes" }]
  ])("an entry with %s grants nothing while the others apply", async (_, change) => {
    const payload = {
      enabled: true,
      entitlements: [{ ...entitled().entitlements[0], ...change }, other]
    };
    const { pkt } = await call("sftp/sync", payload);
    expect(pkt.status).toBe(200);
    expect(pkt.data.rejected).toBe(1);
    expect(sftpService.store.verifyPassword("a1b2c3d4", PASSWORD)?.userUuid).toBe(OTHER);
    expect(sftpService.store.isEntitled(USER, INST)).toBe(false);
    expect(sftpService.store.isEntitled(OTHER, INST)).toBe(true);
  });

  it("a user listed twice gets nothing", async () => {
    const payload = {
      enabled: true,
      entitlements: [entitled().entitlements[0], entitled().entitlements[0], other]
    };
    const { pkt } = await call("sftp/sync", payload);
    expect(pkt.status).toBe(200);
    expect(pkt.data.rejected).toBe(2);
    expect(sftpService.store.isEntitled(USER, INST)).toBe(false);
    expect(sftpService.store.isEntitled(OTHER, INST)).toBe(true);
  });

  it("applies the sync and reports a listener bind failure through info", async () => {
    service.reconcileError = new Error("SFTP port 24446 is already in use");
    const { pkt } = await call("sftp/sync", entitled());
    expect(pkt.status).toBe(200);
    expect(pkt.data).toMatchObject({ listening: false });
    expect(pkt.data.error).toContain("24446");
    expect(sftpService.store.isEntitled(USER, INST)).toBe(true);
  });

  it("never echoes the password hash", async () => {
    const { pkt } = await call("sftp/sync", entitled());
    expect(JSON.stringify(pkt.data)).not.toContain(HASH);
    const info = await call("sftp/info", {});
    expect(JSON.stringify(info.pkt.data)).not.toContain(HASH);
  });
});
