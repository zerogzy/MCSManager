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
    expect(t.service.purgeStatus(t.uuid)).toEqual({ state: "done" });
    // It must not be started before the panel asks again.
    expect(t.instance.status()).toBe(-1);
    expect(t.service.flags(t.uuid).deleting).toBe(true);
    expect(t.service.isPurged(t.uuid)).toBe(true);
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({ action: "remove" });
    expect(t.instance.status()).toBe(0);
    t.service.instanceRemoved(t.uuid);
    expect(fs.existsSync(path.join(t.lab.dir, `data/InstanceBackup/${t.uuid}.json`))).toBe(false);
  });

  it.each(["timeout", "shutdown"])("releases the instance at a %s", async (end) => {
    t.service = t.lab.createService({ purgedHoldMs: end === "timeout" ? 300 : undefined });
    await backup();
    await t.service.prepareInstanceDeletion(t.instance);
    await until(() => t.service.isPurged(t.uuid));
    if (end === "shutdown") await t.service.shutdown();
    await until(() => t.instance.status() === 0);
    expect(t.service.purgeStatus(t.uuid)).toEqual({ state: "none" });
    expect(t.service.flags(t.uuid).deleting).toBe(false);
  });

  it("cannot be cancelled while it waits", async () => {
    await backup();
    const other = t.lab.addInstance(`${t.uuid}b`);
    fs.outputFileSync(path.join(other.absoluteCwdPath(), "a"), "a");
    const gate = Promise.withResolvers<void>();
    t.lab.intercept = async (options, run) => {
      await gate.promise;
      return run();
    };
    await t.service.startBackup(other);
    await t.service.prepareInstanceDeletion(t.instance);
    const { task } = await t.service.status(t.instance);
    expect(task).toMatchObject({ kind: "purge", queued: true, cancellable: false });
    gate.resolve();
    await idle(other);
    await until(() => t.service.isPurged(t.uuid));
  });

  it("notices data that stays on a server with the same names", async () => {
    const [old] = (await backup()).backups;
    const first = t.lab.storage!;
    const elsewhere = async () => (await t.service.summary([t.instance])).instances[0].elsewhere;
    // Another address of the same server.
    t.lab.storage = Object.assign(Object.create(first), { address: "alias/bucket" });
    expect(await elsewhere()).toBe(false);
    // Another server.
    t.lab.storage = Object.assign(t.lab.makeStorage(`new${t.uuid}`), { location: first.location });
    // The summary waits only a short time for the storage.
    await until(elsewhere);
    expect((await t.service.status(t.instance)).backups).toEqual([]);
    expect(await t.service.prepareInstanceDeletion(t.instance)).toEqual({ action: "remove" });
    // Backups on both servers, and back to the first one.
    await backup();
    t.lab.storage = first;
    await until(async () => (await t.service.status(t.instance)).backups[0]?.id === old.id);
    expect(await elsewhere()).toBe(true);
  });

  it("remembers the old server when the backups are cleared right after the change", async () => {
    await backup();
    const { location } = t.lab.storage!;
    t.lab.storage = Object.assign(t.lab.makeStorage(`new${t.uuid}`), { location });
    await t.service.startClear(t.instance);
    await idle();
    expect((await t.service.summary([t.instance])).instances[0].elsewhere).toBe(true);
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
