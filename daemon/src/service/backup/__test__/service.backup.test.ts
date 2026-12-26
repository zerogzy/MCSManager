import fs from "fs-extra";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  DIFFICULT_NAMES,
  SIMILAR_NAMES,
  until,
  useBackupLab,
  writeFiles
} from "../../../../test/harness/backup";

const t = useBackupLab();
const { idle, backup, names, ran } = t;

describe("backup", () => {
  it("backs up, lists and measures", async () => {
    writeFiles(t.ws, { "world/level.dat": "one", "server.properties": "x" });
    const status = await backup();
    expect(status.backups).toHaveLength(1);
    expect(status.backups[0]).toMatchObject({
      trigger: "manual",
      files: 2,
      size: 4,
      scope: { mode: "all", items: [] }
    });
    expect(Math.abs(status.backups[0].time - Date.now())).toBeLessThan(60000);
    expect(status.usedBytes).toBeGreaterThan(0);
    expect(status.lastFailure).toBeUndefined();
    expect(await names(status.backups[0].id)).toEqual(["world", "server.properties"]);
  });

  it("adds an entry for unchanged files without storing them again", async () => {
    fs.writeFileSync(
      path.join(t.ws, "big"),
      Buffer.alloc(300000, "abcdefg").map((v, i) => v ^ (i * 7919))
    );
    const first = await backup();
    const second = await backup();
    expect(second.backups).toHaveLength(2);
    expect(second.usedBytes - first.usedBytes).toBeLessThan(5000);
  });

  it("leaves excluded items out", async () => {
    writeFiles(t.ws, {
      "plugins/a.jar": "a",
      "plugins/dynmap/tile": "t",
      "plugins/dynmap2/x": "x"
    });
    await t.service.changeSettings(t.instance, {
      scope: { mode: "exclude", items: ["plugins/dynmap"] }
    });
    const [entry] = (await backup()).backups;
    expect(await names(entry.id, "plugins")).toEqual(["dynmap2", "a.jar"]);
    expect(entry.scope).toEqual({ mode: "exclude", items: ["plugins/dynmap"] });
  });

  it("selects and excludes difficult names literally", async () => {
    const all = [...DIFFICULT_NAMES, ...SIMILAR_NAMES];
    writeFiles(t.ws, Object.fromEntries(all.map((name) => [`mods/${name}`, "x"])));
    const items = DIFFICULT_NAMES.map((name) => `mods/${name}`);
    const included = (await backup({ mode: "include", items })).backups[0].id;
    expect((await names(included, "mods")).sort()).toEqual([...DIFFICULT_NAMES].sort());
    const excluded = (await backup({ mode: "exclude", items })).backups[0].id;
    expect((await names(excluded, "mods")).sort()).toEqual([...SIMILAR_NAMES].sort());
  });

  it("skips a missing selected item and records only what exists", async () => {
    writeFiles(t.ws, { "world/a": "a", other: "o" });
    await t.service.changeSettings(t.instance, {
      scope: { mode: "include", items: ["world", "world_nether"] }
    });
    const [entry] = (await backup()).backups;
    expect(await names(entry.id)).toEqual(["world"]);
    expect(entry.scope).toEqual({ mode: "include", items: ["world"] });
  });

  it("fails when no selected item exists", async () => {
    await t.service.changeSettings(t.instance, { scope: { mode: "include", items: ["world"] } });
    const status = await backup();
    expect(status.lastFailure?.reason).toBe("noSelectedFiles");
    expect(ran("backup")).toBe(0);
  });

  it("says that there is nothing to back up", async () => {
    await t.service.startBackup(t.instance);
    await idle();
    expect((await t.service.status(t.instance)).lastFailure?.reason).toBe("noSelectedFiles");
  });

  it("refuses a selected item that a link leads out of the workspace", async () => {
    writeFiles(t.lab.dir, { [`outside${t.uuid}/data/secret`]: "s" });
    await t.service.changeSettings(t.instance, {
      scope: { mode: "include", items: ["link/data"] }
    });
    fs.symlinkSync(path.join(t.lab.dir, `outside${t.uuid}`), path.join(t.ws, "link"), "junction");
    const status = await backup();
    expect(status.lastFailure).toMatchObject({ reason: "fileUnreadable", file: "link/data" });
    expect(ran("backup")).toBe(0);
  });

  it.runIf(process.platform === "linux")("stores a link as a link", async () => {
    fs.symlinkSync("/etc", path.join(t.ws, "etc"));
    const [entry] = (await backup()).backups;
    const { items } = await t.service.listFiles(t.instance, entry.id, "", 1);
    expect(items).toMatchObject([{ name: "etc", type: "symlink" }]);
    expect((await t.service.listFiles(t.instance, entry.id, "etc", 1)).total).toBe(0);
  });
});

describe("cancelling", () => {
  it("leaves no entry and no failure, and the next backup works", async () => {
    writeFiles(t.ws, { a: "a" });
    await backup();
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "backup") t.service.cancel(t.instance);
      return run();
    };
    const status = await backup();
    expect(status.backups).toHaveLength(1);
    expect(status.lastFailure).toBeUndefined();
    t.lab.intercept = undefined;
    expect((await backup()).backups).toHaveLength(2);
  });

  it("queues a second instance and refuses a second task of the same one", async () => {
    const other = t.lab.addInstance(`${t.uuid}b`);
    const gate = Promise.withResolvers<void>();
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "backup") await gate.promise;
      return run();
    };
    await t.service.startBackup(t.instance);
    await t.service.startBackup(other);
    await until(() => ran("backup") === 1);
    expect((await t.service.status(other)).task).toMatchObject({
      kind: "backup",
      queued: true,
      ahead: 1,
      cancellable: true
    });
    expect((await t.service.status(t.instance)).task).toMatchObject({ queued: false, ahead: 0 });
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({ code: "taskActive" });
    t.service.cancel(other);
    await until(async () => !(await t.service.status(other)).task);
    gate.resolve();
    await idle();
    expect((await t.service.status(other)).backups).toEqual([]);
  });
});
