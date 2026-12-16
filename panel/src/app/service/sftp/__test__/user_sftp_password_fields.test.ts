import { beforeEach, describe, expect, it, vi } from "vitest";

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
import { getInstancesByUuid } from "../../instance_service";

const HASH = "ab".repeat(32);
const CREATED_AT = 1700000000000;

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
  await userSystem.setSftpPassword(uuid, { hash: HASH, createdAt: CREATED_AT });
});

describe("SFTP password fields on the user record", () => {
  it("are written by setSftpPassword and persisted as a hash only", () => {
    const user = userSystem.getInstance(uuid)!;
    expect(user.sftpPasswordHash).toBe(HASH);
    expect(user.sftpPasswordCreatedAt).toBe(CREATED_AT);
    expect(stored.get(uuid).sftpPasswordHash).toBe(HASH);
  });

  it("are cleared by setSftpPassword(null)", async () => {
    await userSystem.setSftpPassword(uuid, null);
    const user = userSystem.getInstance(uuid)!;
    expect(user.sftpPasswordHash).toBe("");
    expect(user.sftpPasswordCreatedAt).toBe(0);
  });

  it("cannot be injected through edit()", async () => {
    await userSystem.edit(uuid, { sftpPasswordHash: "cd".repeat(32), sftpPasswordCreatedAt: 1 });
    const user = userSystem.getInstance(uuid)!;
    expect(user.sftpPasswordHash).toBe(HASH);
    expect(user.sftpPasswordCreatedAt).toBe(CREATED_AT);
  });

  it("a panel password change keeps the SFTP password", async () => {
    await userSystem.edit(uuid, { passWord: "NewPassword5678" });
    expect(userSystem.getInstance(uuid)!.sftpPasswordHash).toBe(HASH);
  });

  it("the profile never contains the hash", async () => {
    const profile: any = await getInstancesByUuid(uuid);
    expect(profile.sftpPasswordHash).toBeUndefined();
    expect(JSON.stringify(profile)).not.toContain(HASH);
  });
});
