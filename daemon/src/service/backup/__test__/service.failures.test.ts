import fs from "fs-extra";
import path from "path";
import { describe, expect, it } from "vitest";
import { useBackupLab, writeFiles } from "../../../../test/harness/backup";

const t = useBackupLab();
const { backup, ran, failReading } = t;

describe("failures", () => {
  it("retries once and keeps nothing of the first attempt", async () => {
    writeFiles(t.ws, { a: "a" });
    failReading(1, "a");
    const status = await backup();
    expect(ran("backup")).toBe(2);
    expect(status.backups).toHaveLength(1);
    expect(status.lastFailure).toBeUndefined();
    // Really gone, not only hidden.
    expect(fs.readdirSync(path.join(t.lab.storage!.folder(t.uuid), "snapshots"))).toHaveLength(1);
  });

  it("fails after the second attempt, names the file and keeps the list", async () => {
    writeFiles(t.ws, { a: "a" });
    const before = await backup();
    failReading(2, "plugins/secret");
    const status = await backup();
    expect(ran("backup")).toBe(3);
    expect(status.lastFailure).toMatchObject({ reason: "fileUnreadable", file: "plugins/secret" });
    expect(status.backups).toEqual(before.backups);

    // The next success clears the failure and removes what the failure left.
    const after = await backup();
    expect(after.lastFailure).toBeUndefined();
    expect(after.backups).toHaveLength(2);
    expect(fs.readdirSync(path.join(t.lab.storage!.folder(t.uuid), "snapshots"))).toHaveLength(2);
  });

  it("keeps the failure across a restart, without the raw text", async () => {
    writeFiles(t.ws, { a: "a" });
    t.lab.intercept = async () => ({
      code: 1,
      stderr: "Fatal: TOPSECRET http://10.0.0.1 broke",
      cancelled: false,
      stalled: false
    });
    await backup();
    t.service = t.lab.createService();
    const status = await t.service.status(t.instance);
    expect(status.lastFailure).toMatchObject({ reason: "unknown", file: "" });
    expect(JSON.stringify(status)).not.toMatch(/10\.0\.0\.1|TOPSECRET/);
    expect(t.lab.log.join("\n")).toContain("http://10.0.0.1 broke");
    expect(t.lab.log.join("\n")).not.toContain("TOPSECRET");
  });

  it("reports a stalled task", async () => {
    t.lab.intercept = async () => ({ code: null, stderr: "", cancelled: false, stalled: true });
    expect((await backup()).lastFailure?.reason).toBe("stalled");
  });

  it.each([
    ["unreachable", "storageUnreachable"],
    ["denied", "storageDenied"],
    ["noBucket", "storageDenied"]
  ] as const)("refuses while the storage is %s", async (result, code) => {
    t.lab.storage!.result = result;
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({ code });
    expect((await t.service.status(t.instance)).storage).toBe(result);
    expect(t.lab.commands).toEqual([]);
  });

  it("refuses without storage, component or free instance", async () => {
    t.lab.component = "missing";
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({
      code: "componentMissing"
    });
    t.lab.component = "ok";
    t.instance.status(-1);
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({ code: "instanceBusy" });
    t.lab.storage = undefined;
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({
      code: "notConfigured"
    });
    expect((await t.service.status(t.instance)).storage).toBe("notConfigured");
  });

  it("refuses the global instance and the root directory", async () => {
    const targets = [
      t.lab.addInstance("global0001"),
      t.lab.addInstance("rooted", path.parse(t.lab.dir).root)
    ];
    const code = "unsupportedInstance";
    for (const target of targets) {
      await expect(t.service.status(target)).rejects.toMatchObject({ code });
      await expect(t.service.startBackup(target)).rejects.toMatchObject({ code });
      await expect(t.service.startClear(target)).rejects.toMatchObject({ code });
      await expect(t.service.listFiles(target, "x", "", 1)).rejects.toMatchObject({ code });
      expect(() => t.service.dismissUnfinished(target)).toThrow(code);
    }
    expect(t.lab.commands).toEqual([]);
  });

  it("does not take a list that did not arrive for an empty one", async () => {
    await backup();
    const { backups } = await backup();
    t.lab.intercept = async (options, run) =>
      options.args[4] === "snapshots"
        ? { code: 0, stderr: "", cancelled: false, stalled: false }
        : run();
    await t.service.startDelete(t.instance, backups[1].id);
    await t.idle();
    const status = await t.service.status(t.instance);
    expect(status.taskError).toMatchObject({ kind: "delete", reason: "unknown" });
    expect(status.backups).toEqual(backups);
    expect(fs.readdirSync(path.join(t.lab.storage!.folder(t.uuid), "snapshots"))).toHaveLength(2);
  });

  it("unlocks and repeats a command when the repository is locked", async () => {
    await backup();
    let locked = true;
    t.lab.intercept = async (options, run) => {
      if (options.args[4] !== "backup" || !locked) return run();
      locked = false;
      return { code: 11, stderr: "locked", cancelled: false, stalled: false };
    };
    expect((await backup()).backups).toHaveLength(2);
    expect(ran("unlock")).toBe(1);
  });
});
