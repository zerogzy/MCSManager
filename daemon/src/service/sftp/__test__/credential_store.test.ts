import { describe, expect, it, vi } from "vitest";
import { sha256, SftpCredentialStore, SftpIdentity } from "../credential_store";

const INST_A = "a1b2c3d4000000000000000000000001";
const INST_A2 = "a1b2c3d4ffffffffffffffffffffffff"; // same 8-char prefix as INST_A
const INST_B = "bbbbbbbb000000000000000000000002";
const USER = "u1000000000000000000000000000001";
const ADMIN = "u2000000000000000000000000000002";

const hex = (password: string) => sha256(password).toString("hex");

function newStore() {
  return new SftpCredentialStore(() => [INST_A, INST_A2, INST_B, "global0001"]);
}

/** USER is assigned INST_A (and optionally more); ADMIN sees every instance. */
function sync(
  store: SftpCredentialStore,
  passwords: { user?: string; admin?: string } = { user: "user-pw", admin: "admin-pw" },
  userInstances = [INST_A]
) {
  store.applySync({
    enabled: true,
    entitlements: [
      {
        userUuid: USER,
        userName: "alice",
        instanceUuids: userInstances,
        allInstances: false,
        passwordHash: passwords.user ? hex(passwords.user) : undefined
      },
      {
        userUuid: ADMIN,
        userName: "root",
        instanceUuids: [],
        allInstances: true,
        passwordHash: passwords.admin ? hex(passwords.admin) : undefined
      }
    ]
  });
}

function fakeSession(store: SftpCredentialStore, identity: SftpIdentity) {
  const close = vi.fn();
  store.registerSession({ identity, close });
  return close;
}

describe("SftpCredentialStore", () => {
  it("accepts a user's password only on instances the user is entitled to", () => {
    const store = newStore();
    sync(store);
    const id = store.verifyPassword("a1b2c3d4", "user-pw");
    expect(id).toMatchObject({ userUuid: USER, userName: "alice", instanceUuid: INST_A });
    expect(store.verifyPassword("a1b2c3d4", "wrong")).toBeUndefined();
    // USER is not assigned INST_B.
    expect(store.verifyPassword("bbbbbbbb", "user-pw")).toBeUndefined();
  });

  it("one password works on every entitled instance, each under its own account", () => {
    const store = newStore();
    sync(store, { user: "user-pw" }, [INST_A, INST_B]);
    expect(store.verifyPassword("a1b2c3d4", "user-pw")?.instanceUuid).toBe(INST_A);
    expect(store.verifyPassword("bbbbbbbb", "user-pw")?.instanceUuid).toBe(INST_B);
  });

  it("resolves a prefix collision to an instance the user is entitled to", () => {
    const store = newStore();
    // USER only has INST_A2, which shares the account prefix with INST_A.
    sync(store, { user: "user-pw", admin: "admin-pw" }, [INST_A2]);
    expect(store.verifyPassword("a1b2c3d4", "user-pw")?.instanceUuid).toBe(INST_A2);
    expect(store.verifyPassword("a1b2c3d4", "admin-pw")?.userUuid).toBe(ADMIN);
  });

  it("keeps per-user passwords on the same instance independent", () => {
    const store = newStore();
    sync(store);
    expect(store.verifyPassword("a1b2c3d4", "user-pw")?.userUuid).toBe(USER);
    expect(store.verifyPassword("a1b2c3d4", "admin-pw")?.userUuid).toBe(ADMIN);
  });

  it("a reset closes the user's sessions on every instance and only those", () => {
    const store = newStore();
    sync(store, { user: "old", admin: "adm" }, [INST_A, INST_B]);
    const onA = fakeSession(store, store.verifyPassword("a1b2c3d4", "old")!);
    const onB = fakeSession(store, store.verifyPassword("bbbbbbbb", "old")!);
    const admin = fakeSession(store, store.verifyPassword("a1b2c3d4", "adm")!);
    sync(store, { user: "new", admin: "adm" }, [INST_A, INST_B]);
    expect(onA).toHaveBeenCalledWith("password changed");
    expect(onB).toHaveBeenCalledWith("password changed");
    expect(admin).not.toHaveBeenCalled();
    expect(store.verifyPassword("a1b2c3d4", "old")).toBeUndefined();
    expect(store.verifyPassword("a1b2c3d4", "new")).toBeDefined();
  });

  it("disabling the password closes the user's sessions and refuses logins", () => {
    const store = newStore();
    sync(store);
    const close = fakeSession(store, store.verifyPassword("a1b2c3d4", "user-pw")!);
    sync(store, { admin: "admin-pw" });
    expect(close).toHaveBeenCalledWith("password changed");
    expect(store.verifyPassword("a1b2c3d4", "user-pw")).toBeUndefined();
  });

  it("one user disabling leaves other users' sessions, logins and the listener alone", () => {
    const store = newStore();
    sync(store);
    const userSession = fakeSession(store, store.verifyPassword("a1b2c3d4", "user-pw")!);
    const adminOnA = fakeSession(store, store.verifyPassword("a1b2c3d4", "admin-pw")!);
    const adminOnB = fakeSession(store, store.verifyPassword("bbbbbbbb", "admin-pw")!);
    sync(store, { admin: "admin-pw" });
    expect(userSession).toHaveBeenCalledWith("password changed");
    expect(adminOnA).not.toHaveBeenCalled();
    expect(adminOnB).not.toHaveBeenCalled();
    expect(store.verifyPassword("a1b2c3d4", "user-pw")).toBeUndefined();
    expect(store.verifyPassword("a1b2c3d4", "admin-pw")?.userUuid).toBe(ADMIN);
    expect(store.verifyPassword("bbbbbbbb", "admin-pw")?.userUuid).toBe(ADMIN);
    expect(store.hasUsableCredential()).toBe(true);
  });

  it("an unchanged password keeps its sessions across syncs", () => {
    const store = newStore();
    sync(store);
    const close = fakeSession(store, store.verifyPassword("a1b2c3d4", "user-pw")!);
    sync(store);
    sync(store);
    expect(close).not.toHaveBeenCalled();
  });

  it("never accepts the global instance, even for administrators", () => {
    const store = new SftpCredentialStore(() => ["global0001"]);
    sync(store);
    expect(store.isEntitled(ADMIN, "global0001")).toBe(false);
    expect(store.resolveAccount("global00")).toEqual([]);
    expect(store.verifyPassword("global00", "admin-pw")).toBeUndefined();
  });

  it("sync is a full replacement: a dropped entitlement closes the user's sessions", () => {
    const store = newStore();
    sync(store);
    const userSession = fakeSession(store, store.verifyPassword("a1b2c3d4", "user-pw")!);
    const adminSession = fakeSession(store, store.verifyPassword("a1b2c3d4", "admin-pw")!);
    // The user is unassigned from INST_A (e.g. switch off / ban / unassign).
    store.applySync({
      enabled: true,
      entitlements: [
        {
          userUuid: ADMIN,
          userName: "root",
          instanceUuids: [],
          allInstances: true,
          passwordHash: hex("admin-pw")
        }
      ]
    });
    expect(userSession).toHaveBeenCalledWith("entitlement changed");
    expect(adminSession).not.toHaveBeenCalled();
    expect(store.verifyPassword("a1b2c3d4", "user-pw")).toBeUndefined();
    // Re-entitling with the stored hash (switch on again) restores the login.
    sync(store);
    expect(store.verifyPassword("a1b2c3d4", "user-pw")).toBeDefined();
  });

  it("a fresh store (daemon restart) accepts passwords again after the next sync", () => {
    const before = newStore();
    sync(before);
    expect(before.verifyPassword("a1b2c3d4", "user-pw")).toBeDefined();
    const after = newStore();
    expect(after.verifyPassword("a1b2c3d4", "user-pw")).toBeUndefined();
    sync(after);
    expect(after.verifyPassword("a1b2c3d4", "user-pw")).toBeDefined();
  });

  it("a disabled node (no SFTP address) accepts nothing and closes everything", () => {
    const store = newStore();
    sync(store);
    const close = fakeSession(store, store.verifyPassword("bbbbbbbb", "admin-pw")!);
    store.applySync({ enabled: false, entitlements: [] });
    expect(close).toHaveBeenCalled();
    expect(store.verifyPassword("bbbbbbbb", "admin-pw")).toBeUndefined();
    expect(store.hasUsableCredential()).toBe(false);
  });

  it("has a usable credential only while an entitled user has a password", () => {
    const store = newStore();
    sync(store, {});
    expect(store.hasUsableCredential()).toBe(false);
    sync(store, { user: "user-pw" });
    expect(store.hasUsableCredential()).toBe(true);
    // A password on a user with no instances opens nothing.
    sync(store, { user: "user-pw" }, []);
    expect(store.hasUsableCredential()).toBe(false);
  });
});

describe("SftpCredentialStore: deleted instances", () => {
  it("a sync closes sessions on instances that no longer exist, even for administrators", () => {
    let uuids = [INST_A, INST_B];
    const store = new SftpCredentialStore(() => uuids);
    sync(store);
    const close = fakeSession(store, store.verifyPassword("bbbbbbbb", "admin-pw")!);
    uuids = [INST_A];
    sync(store);
    expect(close).toHaveBeenCalledWith("entitlement changed");
    expect(store.verifyPassword("bbbbbbbb", "admin-pw")).toBeUndefined();
  });
});
