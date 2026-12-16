import { describe, expect, it } from "vitest";
import { User } from "../../../entity/user";
import { computeSftpSync, isEntitled, sftpAccessKey } from "../entitlements";

const NODE = "node-1";
const OTHER = "node-2";

function user(uuid: string, permission: number, instances: [string, string][] = [], hash = "") {
  const u = new User();
  u.uuid = uuid;
  u.userName = uuid;
  u.permission = permission;
  u.instances = instances.map(([daemonId, instanceUuid]) => ({ daemonId, instanceUuid }));
  u.sftpPasswordHash = hash;
  return u;
}

const ADMIN_HASH = "ab".repeat(32);
const admin = user("admin", 10, [], ADMIN_HASH);
const alice = user("alice", 1, [
  [NODE, "i1"],
  [NODE, "i2"],
  [OTHER, "i3"],
  [NODE, "global0001"],
  [NODE, "i1"]
]);
const unassigned = user("bob", 1, [[OTHER, "i9"]]);
const banned = user("eve", -1, [[NODE, "i1"]]);
const guest = user("guest", 0, [[NODE, "i1"]]);
const users = [admin, alice, unassigned, banned, guest];
const ON = { canSftp: true, canFileManager: true };

describe("computeSftpSync", () => {
  it("node without an SFTP address is disabled with no entitlements", () => {
    expect(computeSftpSync(NODE, "", users, ON)).toEqual({ enabled: false, entitlements: [] });
  });

  it("both switches on: admins get all instances, users their assigned ones on this node", () => {
    const payload = computeSftpSync(NODE, "sftp.example.com", users, ON);
    expect(payload.enabled).toBe(true);
    expect(payload.entitlements).toEqual([
      {
        userUuid: "admin",
        userName: "admin",
        passwordHash: ADMIN_HASH,
        allInstances: true,
        instanceUuids: []
      },
      {
        userUuid: "alice",
        userName: "alice",
        passwordHash: undefined,
        allInstances: false,
        instanceUuids: ["i1", "i2"]
      }
    ]);
  });

  it.each([
    ["SFTP switch off", { canSftp: false, canFileManager: true }],
    ["file manager off", { canSftp: true, canFileManager: false }],
    ["both off", { canSftp: false, canFileManager: false }]
  ])("%s: only administrators remain", (_, switches) => {
    const payload = computeSftpSync(NODE, "sftp.example.com", users, switches);
    expect(payload.entitlements.map((e) => e.userUuid)).toEqual(["admin"]);
  });

  it("banned users, guests and users without instances on the node are excluded", () => {
    const ids = computeSftpSync(OTHER, "x.example.com", users, ON).entitlements.map(
      (e) => e.userUuid
    );
    expect(ids).toEqual(["admin", "alice", "bob"]);
    expect(ids).not.toContain("eve");
    expect(ids).not.toContain("guest");
  });

  it("never includes the global instance", () => {
    const payload = computeSftpSync(NODE, "sftp.example.com", users, ON);
    for (const e of payload.entitlements) expect(e.instanceUuids).not.toContain("global0001");
  });
});

describe("isEntitled", () => {
  it.each([
    [admin, NODE, "anything", ON, true],
    [admin, NODE, "global0001", ON, false],
    [admin, NODE, "i1", { canSftp: false, canFileManager: false }, true],
    [alice, NODE, "i1", ON, true],
    [alice, NODE, "i3", ON, false],
    [alice, OTHER, "i3", ON, true],
    [alice, NODE, "i1", { canSftp: false, canFileManager: true }, false],
    [alice, NODE, "i1", { canSftp: true, canFileManager: false }, false],
    [banned, NODE, "i1", ON, false],
    [guest, NODE, "i1", ON, false]
  ])("%#", (u, daemonId, instanceUuid, switches, expected) => {
    expect(isEntitled(u as User, daemonId as string, instanceUuid as string, switches as any)).toBe(
      expected
    );
  });
});

describe("sftpAccessKey (harden-sftp-server D7)", () => {
  const base = {
    permission: 1,
    instances: [
      { daemonId: "n1", instanceUuid: "i1" },
      { daemonId: "n2", instanceUuid: "i2" }
    ],
    sftpPasswordHash: "ab".repeat(32)
  };

  it("is empty for users without an SFTP password and for missing users", () => {
    expect(sftpAccessKey({ ...base, sftpPasswordHash: "" })).toBe("");
    expect(sftpAccessKey(undefined)).toBe("");
    expect(sftpAccessKey(null)).toBe("");
  });

  it("changes with the permission level and the assigned instances", () => {
    const key = sftpAccessKey(base);
    expect(key).not.toBe("");
    expect(sftpAccessKey({ ...base, permission: -1 })).not.toBe(key);
    expect(sftpAccessKey({ ...base, permission: 10 })).not.toBe(key);
    expect(sftpAccessKey({ ...base, instances: base.instances.slice(0, 1) })).not.toBe(key);
  });

  it("ignores instance order and fields that do not affect SFTP access", () => {
    const key = sftpAccessKey(base);
    expect(sftpAccessKey({ ...base, instances: [...base.instances].reverse() })).toBe(key);
    expect(sftpAccessKey({ ...base, userName: "renamed", apiKey: "x" } as any)).toBe(key);
  });
});
