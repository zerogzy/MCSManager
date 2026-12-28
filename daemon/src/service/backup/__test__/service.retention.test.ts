import fs from "fs-extra";
import path from "path";
import { describe, expect, it } from "vitest";
import type { ResticResult } from "../restic_runner";
import { readFiles, until, useBackupLab, writeFiles } from "../../../../test/harness/backup";

const t = useBackupLab();
const { idle, backup, names, ran, failReading } = t;

describe("retention and limit", () => {
  it("keeps the newest N, and a failed backup deletes nothing", async () => {
    await t.service.changeSettings(t.instance, { keep: 2 });
    for (const content of ["1", "2", "3"]) {
      writeFiles(t.ws, { a: content });
      await backup();
    }
    const { backups } = await t.service.status(t.instance);
    expect(backups).toHaveLength(2);
    expect(backups[0].time).toBeGreaterThan(backups[1].time);

    await t.service.changeSettings(t.instance, { keep: 1 });
    failReading(2, "a");
    expect((await backup()).backups).toHaveLength(2);
    t.lab.intercept = undefined;
    expect((await backup()).backups).toHaveLength(1);
  });

  it("counts a backup as successful when the cleanup fails, and repeats the cleanup", async () => {
    await t.service.changeSettings(t.instance, { keep: 1 });
    await backup();
    t.lab.intercept = async (options, run) =>
      options.args[4] === "forget"
        ? { code: 1, stderr: "broken", cancelled: false, stalled: false }
        : run();
    const status = await backup();
    expect(status.lastFailure).toBeUndefined();
    expect(status.backups).toHaveLength(2);
    t.lab.intercept = undefined;
    expect((await backup()).backups).toHaveLength(1);
  });

  it("refuses a backup at the limit, and records it for a schedule", async () => {
    writeFiles(t.ws, { a: "a" });
    await backup();
    const storage = t.lab.storage!;
    storage.usedBytes = async () => 1024 ** 3;
    await t.service.changeSettings(t.instance, { limitGb: 1 });
    await t.service.status(t.instance, true);
    await until(async () => (await t.service.status(t.instance)).usedBytes === 1024 ** 3);
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({ code: "limitReached" });
    await t.service.runScheduledBackup(t.uuid);
    const status = await t.service.status(t.instance);
    expect(status.lastFailure?.reason).toBe("limitReached");
    expect(status.backups).toHaveLength(1);
  });

  it.each([1, 0])("frees leftovers before it refuses a backup (%i backups)", async (count) => {
    writeFiles(t.ws, { a: "a" });
    const storage = t.lab.storage!;
    const realSize = storage.usedBytes;
    if (count) await backup();
    // A failed backup fills the storage up to the limit.
    let wasted = 0;
    storage.usedBytes = async (uuid) => (await realSize(uuid)) + wasted;
    const deleteAll = storage.deleteAll.bind(storage);
    storage.deleteAll = async (uuid) => {
      wasted = 0;
      return deleteAll(uuid);
    };
    await t.service.changeSettings(t.instance, { limitGb: 1 });
    t.lab.intercept = async (options, run) => {
      if (["prune", "forget"].includes(options.args[4])) wasted = 0;
      if (options.args[4] !== "backup") return run();
      return { code: 1, stderr: "broken", cancelled: false, stalled: false };
    };
    if (count) t.service = t.lab.createService();
    await t.service.runScheduledBackup(t.uuid);
    const failed = await t.service.status(t.instance);
    expect(failed.lastFailure?.reason).toBe("unknown");

    wasted = 1024 ** 3;
    await t.service.status(t.instance, true);
    await until(async () => (await t.service.status(t.instance)).usedBytes >= 1024 ** 3);
    expect((await t.service.status(t.instance)).leftover).toBe(true);
    const run = t.lab.intercept;
    t.lab.intercept = (options, real) =>
      options.args[4] === "backup" ? real() : run(options, real);
    const status = await backup();
    expect(status.lastFailure).toBeUndefined();
    expect(status.leftover).toBe(false);
    expect(status.backups).toHaveLength(count + 1);
  });

  it.each([
    { keep: 0 },
    { keep: 101 },
    { keep: 1.5 },
    { limitGb: 0 },
    { limitGb: 0.5 },
    { keep: "3" as any },
    { scope: { mode: "x" as any, items: [] } },
    { scope: { mode: "include" as const, items: [] } },
    { keep: 3, scope: { mode: "include" as const, items: ["ok", "../other/world"] } }
  ])("refuses the settings %j and changes nothing", async (change) => {
    const before = (await t.service.status(t.instance)).settings;
    await expect(t.service.changeSettings(t.instance, change)).rejects.toThrow();
    expect((await t.service.status(t.instance)).settings).toEqual(before);
  });
});

describe("deleting", () => {
  const BROKEN: ResticResult = { code: 1, stderr: "broken", cancelled: false, stalled: false };
  /** Lets the storage fail to answer one of the two questions once restic has removed a backup. */
  const failAfterForget = (question: "list" | "space") => {
    let removed = false;
    t.lab.intercept = async (options, run) => {
      if (removed && question === "list" && options.args[4] === "snapshots") return BROKEN;
      const result = await run();
      if (options.args[4] !== "forget") return result;
      removed = true;
      if (question === "space") {
        t.lab.storage!.usedBytes = async () => {
          throw new Error("The operation was aborted due to timeout");
        };
      }
      return result;
    };
  };
  /** Deletes the older of two backups and returns the first status without the task. */
  const deleteOlder = async () => {
    await backup();
    const { backups } = await backup();
    await t.service.startDelete(t.instance, backups[1].id);
    await until(() => !t.service.isActive(t.uuid));
    return { kept: backups[0], status: await t.service.status(t.instance) };
  };

  it.each(["list", "space"] as const)(
    "succeeds although the %s cannot be read afterwards",
    async (question) => {
      const { usedBytes } = t.lab.storage!;
      failAfterForget(question);
      const { kept, status } = await deleteOlder();
      expect(status.taskError).toBeUndefined();
      expect(status).toMatchObject({ backups: [kept], leftover: false, reading: true });

      // A refresh would only join the reading that is about to fail.
      await until(async () => !(await t.service.status(t.instance)).reading);
      t.lab.intercept = undefined;
      t.lab.storage!.usedBytes = usedBytes;
      await t.service.status(t.instance, true);
      const real = await usedBytes(t.uuid);
      await until(async () => (await t.service.status(t.instance)).usedBytes === real);
      expect((await t.service.status(t.instance)).backups).toEqual([kept]);
      expect(ran("prune")).toBe(0);
    }
  );

  it("still fails when restic cannot remove the backup", async () => {
    t.lab.intercept = async (options, run) => (options.args[4] === "forget" ? BROKEN : run());
    const { status } = await deleteOlder();
    expect(status.taskError).toMatchObject({ kind: "delete", reason: "unknown" });
    expect(status).toMatchObject({ leftover: true });
    expect(status.backups).toHaveLength(2);
  });

  it("does not keep scheduled backups at the limit when the freed space was not counted", async () => {
    const storage = t.lab.storage!;
    const { usedBytes } = storage;
    storage.usedBytes = async () => 1024 ** 3;
    failAfterForget("space");
    // Nobody looks at the page, so only the backup itself can count again.
    await backup();
    const { backups } = await backup();
    await t.service.changeSettings(t.instance, { limitGb: 1 });
    await t.service.startDelete(t.instance, backups[1].id);
    await until(() => !t.service.isActive(t.uuid));
    t.lab.intercept = undefined;
    storage.usedBytes = usedBytes;
    await t.service.runScheduledBackup(t.uuid);
    const status = await t.service.status(t.instance);
    expect(status.lastFailure).toBeUndefined();
    expect(status.backups).toHaveLength(2);
  });

  it("frees the space of a deleted backup and keeps the others complete", async () => {
    const noise = (seed: number) =>
      Buffer.from(Array.from({ length: 200000 }, (_, i) => (i * i * seed + (i >> 3)) & 255));
    fs.writeFileSync(path.join(t.ws, "only-in-first"), noise(31));
    writeFiles(t.ws, { shared: "shared" });
    await backup();
    fs.removeSync(path.join(t.ws, "only-in-first"));
    const full = await backup();
    await t.service.startDelete(t.instance, full.backups[1].id);
    const { task } = await t.service.status(t.instance);
    expect(task).toMatchObject({ kind: "delete", backupId: full.backups[1].id });
    await idle();
    const status = await t.service.status(t.instance);
    expect(status.backups).toEqual([full.backups[0]]);
    expect(status.usedBytes).toBeLessThan(full.usedBytes / 2);
    expect(await names(status.backups[0].id)).toEqual(["shared"]);
  });

  it("leaves nothing behind after the last backup and after clearing", async () => {
    const [entry] = (await backup()).backups;
    await t.service.startDelete(t.instance, entry.id);
    await idle();
    expect(readable()).toEqual([]);
    await backup();
    await backup();
    await t.service.startClear(t.instance);
    await idle();
    expect(readable()).toEqual([]);
    expect(await t.service.status(t.instance)).toMatchObject({ backups: [], usedBytes: 0 });
    expect((await backup()).backups).toHaveLength(1);

    function readable() {
      const folder = t.lab.storage!.folder(t.uuid);
      return fs.existsSync(folder) ? Object.keys(readFiles(folder)) : [];
    }
  });

  it("shows what still exists when clearing fails", async () => {
    await backup();
    t.lab.storage!.deleteError = new Error("reset");
    await t.service.startClear(t.instance);
    await idle();
    const status = await t.service.status(t.instance);
    expect(status.taskError).toMatchObject({ kind: "clear", reason: "unknown" });
    expect(status.lastFailure).toBeUndefined();
    expect(status.backups).toHaveLength(1);
  });

  it("refuses an unknown backup", async () => {
    await expect(t.service.startDelete(t.instance, "none")).rejects.toMatchObject({
      code: "backupNotFound"
    });
  });
});
