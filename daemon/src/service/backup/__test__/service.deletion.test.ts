import fs from "fs-extra";
import path from "path";
import { describe, expect, it } from "vitest";
import { until, useBackupLab } from "../../../../test/harness/backup";

const t = useBackupLab();
const { idle, backup } = t;

describe("deleting the instance", () => {
  it("removes an instance without data regardless of the storage", async () => {
    t.lab.storage!.result = "unreachable";
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({ action: "remove" });
  });

  it("deletes the backups first, and holds the instance meanwhile", async () => {
    await backup();
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({ action: "purge" });
    expect(t.instance.status()).toBe(-1);
    expect(t.service.flags(t.uuid).deleting).toBe(true);
    expect(() => t.service.cancel(t.instance)).toThrow("cannotCancel");
    await until(() => t.service.purgeStatus(t.uuid).state !== "running");
    await until(() => t.instance.status() === 0);
    expect(t.service.purgeStatus(t.uuid)).toEqual({ state: "done" });
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({ action: "remove" });
    t.service.instanceRemoved(t.uuid);
    expect(fs.existsSync(path.join(t.lab.dir, `data/InstanceBackup/${t.uuid}.json`))).toBe(false);
  });

  it("refuses while the storage is unreachable, and proceeds without a storage", async () => {
    await backup();
    t.lab.storage!.result = "unreachable";
    // The probe of the backup is cached for a few seconds.
    await t.service.status(t.instance, true);
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({
      action: "refuse",
      reason: "storageUnreachable"
    });
    t.lab.storage = undefined;
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({ action: "remove" });
  });

  it("keeps the instance when the deletion fails halfway", async () => {
    await backup();
    t.lab.storage!.deleteError = new Error("connection reset");
    await t.service.prepareInstanceDeletion(t.instance);
    await until(() => t.service.purgeStatus(t.uuid).state === "failed");
    await until(() => t.instance.status() === 0);
    expect((await t.service.status(t.instance)).backups).toHaveLength(1);
    t.lab.storage!.deleteError = undefined;
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({ action: "purge" });
    await idle();
  });

  it("summarizes what a deletion removes and what stays elsewhere", async () => {
    const summary = async () => {
      const { storage, instances } = await t.service.summary([t.instance]);
      const { instanceUuid, ...rest } = instances[0];
      expect(instanceUuid).toBe(t.uuid);
      return { storage, ...rest };
    };
    const nothing = { backups: 0, inStorage: false, elsewhere: false };
    expect(await summary()).toEqual({ storage: "ok", ...nothing });
    await backup();
    const stored = { backups: 1, inStorage: true, elsewhere: false };
    expect(await summary()).toEqual({ storage: "ok", ...stored });
    t.lab.storage!.result = "denied";
    expect(await summary()).toEqual({ storage: "denied", ...stored });
    t.lab.storage = undefined;
    expect(await summary()).toEqual({ storage: "notConfigured", ...nothing, elsewhere: true });
  });

  it("refuses during a backup", async () => {
    await t.service.startBackup(t.instance);
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({
      action: "refuse",
      reason: "taskActive"
    });
    await idle();
  });
});
