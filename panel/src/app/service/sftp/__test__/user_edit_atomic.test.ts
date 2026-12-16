import { beforeEach, describe, expect, it, vi } from "vitest";

// A refused administrative edit changes nothing: before, a new permission level
// was applied in memory and a later validation error skipped both the save and
// the SFTP sync (harden-sftp-server design D7, second review).

const stored = vi.hoisted(() => new Map<string, any>());
vi.mock("../../../common/storage/sys_storage", () => ({
  default: {
    getStorage: () => ({
      store: vi.fn(async (_category: string, uuid: string, obj: any) => {
        stored.set(uuid, JSON.parse(JSON.stringify(obj)));
      }),
      delete: vi.fn(async () => undefined),
      list: vi.fn(async () => []),
      load: vi.fn(async () => null)
    })
  }
}));
vi.mock("../../remote_command", () => ({ default: class {} }));
vi.mock("../../remote_service", () => ({
  default: { services: new Map(), getInstance: () => undefined }
}));
vi.mock("../../../setting", () => ({ systemConfig: {} }));

import userSystem from "../../user_service";

let uuid = "";

beforeEach(async () => {
  stored.clear();
  userSystem.objects.clear();
  const user = await userSystem.create({
    userName: "alice",
    passWord: "Password1234",
    permission: 1
  } as any);
  uuid = user.uuid;
  userSystem.setUserInstances(uuid, [{ daemonId: "d1", instanceUuid: "i1" }] as any);
});

describe("UserSubsystem.edit", () => {
  it.each([
    ["an invalid instance list", { permission: -1, instances: [{ daemonId: "d1" }] }],
    ["instances that are not a list", { permission: -1, instances: { daemonId: "d1" } }],
    ["an invalid new user name", { permission: -1, userName: "bad\nname" }]
  ])("refused with %s, it changes nothing", async (_, config) => {
    const changed = vi.fn();
    userSystem.onChange(changed);
    const before = JSON.parse(JSON.stringify(userSystem.getInstance(uuid)));
    const savedBefore = JSON.parse(JSON.stringify(stored.get(uuid)));
    await expect(userSystem.edit(uuid, config)).rejects.toThrow();
    expect(JSON.parse(JSON.stringify(userSystem.getInstance(uuid)))).toEqual(before);
    expect(userSystem.getInstance(uuid)!.permission).toBe(1);
    expect(stored.get(uuid)).toEqual(savedBefore);
    expect(changed).not.toHaveBeenCalled();
  });

  it("applies a valid edit and notifies the change", async () => {
    const changed = vi.fn();
    userSystem.onChange(changed);
    await userSystem.edit(uuid, { permission: -1, instances: [] });
    expect(userSystem.getInstance(uuid)!.permission).toBe(-1);
    expect(userSystem.getInstance(uuid)!.instances).toEqual([]);
    expect(stored.get(uuid).permission).toBe(-1);
    expect(changed).toHaveBeenCalled();
  });
});
