import fs from "fs-extra";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { readFiles, useBackupLab, writeFiles } from "../../../../test/harness/backup";
import type { RestoreMode } from "../state_store";

const t = useBackupLab();
const { backup, ran, restore } = t;

describe("preconditions", () => {
  let id: string;
  beforeEach(async () => {
    writeFiles(t.ws, { "world/level.dat": "old" });
    id = (await backup()).backups[0].id;
    writeFiles(t.ws, { "world/level.dat": "new" });
  });
  const refused = async (code: string, items: string[] = [], mode: RestoreMode = "exact") => {
    await expect(
      t.service.startRestore(t.instance, { backupId: id, mode, items })
    ).rejects.toMatchObject({ code });
    expect(ran("restore")).toBe(0);
    expect(t.service.isActive(t.uuid)).toBe(false);
    expect(fs.readFileSync(path.join(t.ws, "world/level.dat"), "utf-8")).toBe("new");
  };

  it.each([
    [3, "instanceRunning"],
    [2, "instanceRunning"],
    [1, "instanceRunning"],
    [-1, "instanceBusy"]
  ])("refuses an instance in state %i", async (status, code) => {
    t.instance.status(status);
    await refused(code);
    expect(t.instance.status()).toBe(status);
  });

  it("refuses while a container of the instance runs", async () => {
    t.instance.config.processType = "docker";
    t.lab.containerRunning = true;
    await refused("containerRunning");
    expect(t.instance.status()).toBe(0);
    expect(t.instance.asynchronousTask).toBeUndefined();
  });

  it("refuses when Docker cannot be asked", async () => {
    t.instance.config.processType = "docker";
    t.service = t.lab.createService({
      isContainerRunning: async () => {
        throw new Error("docker is broken");
      }
    });
    await expect(
      t.service.startRestore(t.instance, { backupId: id, mode: "exact", items: [] })
    ).rejects.toThrow("docker is broken");
    expect(t.instance.status()).toBe(0);
  });

  it("refuses illegal input", async () => {
    await refused("invalidPath", ["../x"]);
    await refused("invalidSettings", [], "other" as any);
    id = "unknown";
    await refused("backupNotFound");
  });

  it("refuses a selection that does not fit into the arguments", async () => {
    const long = Array.from({ length: 6000 }, (_, i) => `${"d".repeat(200)}/${i}`);
    await refused("tooManyItems", long);
  });

  it("refuses to write through a link that replaced a parent folder", async () => {
    const outside = path.join(t.lab.dir, `outside${t.uuid}`);
    fs.moveSync(path.join(t.ws, "world"), outside);
    fs.symlinkSync(outside, path.join(t.ws, "world"), "junction");
    await refused("pathThroughLink", ["world/level.dat"]);
    expect(readFiles(outside)).toEqual({ "level.dat": "new" });
  });

  it("checks for links again when the restore leaves the queue", async () => {
    const outside = path.join(t.lab.dir, `outside${t.uuid}`);
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "ls") {
        fs.moveSync(path.join(t.ws, "world"), outside);
        fs.symlinkSync(outside, path.join(t.ws, "world"), "junction");
      }
      return run();
    };
    const status = await restore(id, ["world/level.dat"]);
    expect(status.taskError).toMatchObject({ reason: "pathThroughLink" });
    expect(status.unfinished).toBeUndefined();
    expect(ran("restore")).toBe(0);
  });

  it("refuses to delete files of an instance that lives inside", async () => {
    const nested = t.lab.addInstance(`${t.uuid}b`, path.join(t.ws, "nested/b"));
    writeFiles(nested.absoluteCwdPath(), { save: "s" });
    await refused("nestedInstance");
    await refused("nestedInstance", ["nested"]);
    // Neither another folder nor the mode that deletes nothing can harm it.
    await restore(id, ["world"]);
    writeFiles(t.ws, { "world/level.dat": "new" });
    await restore(id, [], "keep");
    expect(readFiles(t.ws)).toEqual({ "world/level.dat": "old", "nested/b/save": "s" });
  });
});
