import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { StateFolder, writeInPlace } from "../state_folder";

let root: string;
let folder: StateFolder;
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hide-state-"));
  folder = new StateFolder(root, async () => {});
  await folder.open();
});
afterEach(() => fs.removeSync(root));

it("is mounted once, however many ask for it at the same time", async () => {
  let mounts = 0;
  const other = new StateFolder(root, async () => {
    mounts++;
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await Promise.all([other.open(), other.open(), other.open()]);
  expect(mounts).toBe(1);
});

it("changes a file in place, longer and shorter", () => {
  const file = path.join(root, "file");
  writeInPlace(file, "12345\n");
  const { ino } = fs.statSync(file);
  for (const text of ["9\n", "123456789\n", "", "1\n"]) {
    writeInPlace(file, text);
    expect(fs.readFileSync(file, "utf8")).toBe(text);
  }
  expect(fs.statSync(file).ino).toBe(ino);
});

it("reads boxes back, also one without a state", () => {
  const complete = folder.createBox();
  folder.save(complete, { id: "abc" } as any);
  const unfinished = folder.createBox();
  const boxes = folder.readBoxes();
  expect(boxes.get(complete)).toEqual({ id: "abc" });
  expect(boxes.has(unfinished)).toBe(true);
  expect(boxes.get(unfinished)).toBeUndefined();
});

it("shares folders about cores and removes unused ones", () => {
  const files = { online: "0\n", "cpu0/topology/core_id": "0\n", "cpu1/": "" };
  const name = folder.createCoreFolder(files);
  expect(folder.createCoreFolder({ ...files })).toBe(name);
  const other = folder.createCoreFolder({ online: "1\n" });
  expect(other).not.toBe(name);
  expect(fs.readFileSync(path.join(folder.coreFolder(name), "cpu0/topology/core_id"), "utf8")).toBe(
    "0\n"
  );
  expect(fs.readdirSync(path.join(folder.coreFolder(name), "cpu1"))).toEqual([]);
  folder.removeUnusedCoreFolders(new Set([name]));
  expect(fs.existsSync(folder.coreFolder(name))).toBe(true);
  expect(fs.existsSync(folder.coreFolder(other))).toBe(false);
});
