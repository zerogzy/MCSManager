import fs from "fs-extra";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { useBackupLab, writeFiles } from "../../../../test/harness/backup";

const t = useBackupLab();
const { backup, restore, failRestore } = t;

describe("unfinished restore", () => {
  let id: string;
  beforeEach(async () => {
    writeFiles(t.ws, { "world/a": "a", "plugins/p": "p" });
    id = (await backup()).backups[0].id;
    failRestore();
    const status = await restore(id);
    expect(status.taskError).toMatchObject({ kind: "restore" });
    expect(status.unfinished).toMatchObject({ backupId: id, mode: "exact", items: [] });
    t.lab.intercept = undefined;
  });

  it("blocks backups, and schedules skip without a failure or a deletion", async () => {
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({
      code: "restoreUnfinished"
    });
    await t.service.runScheduledBackup(t.uuid);
    const status = await t.service.status(t.instance);
    expect(status.lastFailure).toBeUndefined();
    expect(status.backups).toHaveLength(1);
    expect(t.service.workspaceLock(t.uuid)).toBe("unfinished");
    expect(t.service.flags(t.uuid)).toMatchObject({ restoring: false, restoreUnfinished: true });
  });

  it("survives a restart", () => {
    t.service = t.lab.createService();
    t.service.recover();
    expect(t.service.isRestoreUnfinished(t.uuid)).toBe(true);
  });

  it("stays after a partial restore and goes after a covering one", async () => {
    expect((await restore(id, ["world"])).unfinished).toMatchObject({ items: [] });
    expect((await restore(id)).unfinished).toBeUndefined();
  });

  it("can be dismissed", () => {
    t.service.dismissUnfinished(t.instance);
    expect(t.service.isRestoreUnfinished(t.uuid)).toBe(false);
  });

  it("is not set when the storage is already unreachable", async () => {
    t.service.dismissUnfinished(t.instance);
    t.lab.intercept = async (options, run) => {
      // Fails after acceptance, before restic writes.
      if (options.args[4] === "ls")
        return { code: 1, stderr: "x", cancelled: false, stalled: false };
      return run();
    };
    const status = await restore(id, ["world"]);
    expect(status.taskError).toBeDefined();
    expect(status.unfinished).toBeUndefined();
  });

  it("remembers a crash during a restore", async () => {
    t.service.dismissUnfinished(t.instance);
    const store = path.join(t.lab.dir, `data/InstanceBackup/${t.uuid}.json`);
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "restore") fs.copySync(store, `${store}.crashed`);
      return run();
    };
    await restore(id);
    expect(t.service.isRestoreUnfinished(t.uuid)).toBe(false);
    fs.moveSync(`${store}.crashed`, store, { overwrite: true });
    t.service = t.lab.createService();
    t.service.recover();
    expect(t.service.isRestoreUnfinished(t.uuid)).toBe(true);
    expect((await t.service.status(t.instance)).lastFailure).toBeUndefined();
  });
});
