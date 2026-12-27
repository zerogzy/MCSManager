import fs from "fs-extra";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  DIFFICULT_NAMES,
  readFiles,
  SIMILAR_NAMES,
  until,
  useBackupLab,
  writeFiles
} from "../../../../test/harness/backup";

const t = useBackupLab();
const { idle, backup, ran, restore } = t;

describe("content", () => {
  it("returns to the state at backup time", async () => {
    writeFiles(t.ws, { "world/a": "old", "plugins/x.jar": "x" });
    const id = (await backup()).backups[0].id;
    writeFiles(t.ws, { "world/a": "new!", "plugins/new.jar": "n", "extra/deep/file": "e" });
    fs.removeSync(path.join(t.ws, "plugins/x.jar"));
    const status = await restore(id);
    expect(status.taskError).toBeUndefined();
    expect(status.unfinished).toBeUndefined();
    expect(readFiles(t.ws)).toEqual({ "world/a": "old", "plugins/x.jar": "x" });
    expect(fs.existsSync(path.join(t.ws, "extra"))).toBe(false);
    expect(t.instance.status()).toBe(0);
    expect(t.instance.asynchronousTask).toBeUndefined();
  });

  it("only puts files back in the second mode", async () => {
    writeFiles(t.ws, { "world/a": "old" });
    const id = (await backup()).backups[0].id;
    writeFiles(t.ws, { "world/a": "new!", "world/b": "b" });
    await restore(id, [], "keep");
    expect(readFiles(t.ws)).toEqual({ "world/a": "old", "world/b": "b" });
  });

  it("never touches an excluded folder", async () => {
    writeFiles(t.ws, { "plugins/a": "a", "plugins/dynmap/tile": "old", other: "o" });
    const id = (await backup({ mode: "exclude", items: ["plugins/dynmap"] })).backups[0].id;
    const change = () =>
      writeFiles(t.ws, {
        "plugins/a": "changed",
        "plugins/b": "b",
        "plugins/dynmap/tile": "new",
        "plugins/dynmap/tile2": "new2",
        other: "changed"
      });
    const kept = { "plugins/dynmap/tile": "new", "plugins/dynmap/tile2": "new2" };
    change();
    await restore(id);
    expect(readFiles(t.ws)).toEqual({ "plugins/a": "a", other: "o", ...kept });
    change();
    await restore(id, ["plugins"]);
    expect(readFiles(t.ws)).toEqual({ "plugins/a": "a", other: "changed", ...kept });
  });

  it("never touches items outside a selection scope", async () => {
    writeFiles(t.ws, { "world/a": "a", jar: "1" });
    const id = (await backup({ mode: "include", items: ["world"] })).backups[0].id;
    writeFiles(t.ws, { "world/b": "b", jar: "2", "logs/x": "x" });
    await restore(id);
    expect(readFiles(t.ws)).toEqual({ "world/a": "a", jar: "2", "logs/x": "x" });
  });

  it("stays in a selection scope when a parent folder is selected", async () => {
    writeFiles(t.ws, { "plugins/a/x": "x", "plugins/a.jar": "1", "plugins/b/y": "y" });
    const scope = { mode: "include" as const, items: ["plugins/a", "plugins/a.jar"] };
    const id = (await backup(scope)).backups[0].id;
    writeFiles(t.ws, { "plugins/a/x": "changed", "plugins/a/new": "n", "plugins/c/z": "z" });
    await restore(id, ["plugins"]);
    const kept = { "plugins/b/y": "y", "plugins/c/z": "z" };
    expect(readFiles(t.ws)).toEqual({ "plugins/a/x": "x", "plugins/a.jar": "1", ...kept });

    const request = { backupId: id, mode: "exact" as const, items: ["plugins/b"] };
    await expect(t.service.startRestore(t.instance, request)).rejects.toMatchObject({
      code: "noItems"
    });
    expect(t.instance.status()).toBe(0);
  });

  it("takes names literally", async () => {
    const files = Object.fromEntries(
      [...DIFFICULT_NAMES, ...SIMILAR_NAMES].map((name) => [`mods/${name}`, name])
    );
    writeFiles(t.ws, files);
    const id = (await backup()).backups[0].id;
    const changed = Object.fromEntries(Object.keys(files).map((v) => [v, "changed"]));
    for (const name of DIFFICULT_NAMES.map((v) => `mods/${v}`)) {
      writeFiles(t.ws, changed);
      const status = await restore(id, [name]);
      expect(status.taskError).toBeUndefined();
      expect(readFiles(t.ws)).toEqual({ ...changed, [name]: files[name] });
    }
  });

  it("does not delete a selected item the backup does not contain", async () => {
    writeFiles(t.ws, { a: "a" });
    const id = (await backup()).backups[0].id;
    writeFiles(t.ws, { later: "l" });
    const status = await restore(id, ["later"]);
    expect(status.taskError).toMatchObject({ reason: "noSelectedFiles", file: "later" });
    expect(status.unfinished).toBeUndefined();
    expect(readFiles(t.ws)).toEqual({ a: "a", later: "l" });
  });
});

describe("while a restore runs", () => {
  it("keeps the instance busy from acceptance on, and ends only through cancel", async () => {
    writeFiles(t.ws, { a: "a" });
    const id = (await backup()).backups[0].id;
    const gate = Promise.withResolvers<void>();
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "restore") await gate.promise;
      return run();
    };
    await t.service.startRestore(t.instance, { backupId: id, mode: "exact", items: [] });
    expect(t.instance.status()).toBe(-1);
    expect(t.service.flags(t.uuid).restoring).toBe(true);
    await until(() => ran("restore") === 1);

    // What kill and the generic task stop do.
    await t.instance.asynchronousTask.stop();
    expect(t.instance.status()).toBe(-1);
    expect(t.service.isActive(t.uuid)).toBe(true);

    t.service.cancel(t.instance);
    gate.resolve();
    await idle();
    expect(t.instance.status()).toBe(0);
    const status = await t.service.status(t.instance);
    expect(status.taskError).toBeUndefined();
    expect(status.unfinished).toMatchObject({ backupId: id, mode: "exact", items: [] });
  });

  it("sets no mark when it is cancelled in the queue", async () => {
    const id = (await backup()).backups[0].id;
    const other = t.lab.addInstance(`${t.uuid}b`);
    const gate = Promise.withResolvers<void>();
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "backup") await gate.promise;
      return run();
    };
    await t.service.startBackup(other);
    await t.service.startRestore(t.instance, { backupId: id, mode: "exact", items: [] });
    expect((await t.service.status(t.instance)).task).toMatchObject({ queued: true, ahead: 1 });
    t.service.cancel(t.instance);
    await until(() => t.instance.status() === 0);
    expect(t.service.isRestoreUnfinished(t.uuid)).toBe(false);
    gate.resolve();
    await until(() => !t.service.isActive(other.instanceUuid));
  });
});
