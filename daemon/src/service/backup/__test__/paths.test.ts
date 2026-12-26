import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  areaContains,
  assertRelativePath,
  checkItemOnDisk,
  covers,
  escapePattern,
  normalizeItems
} from "../paths";

const isWindows = process.platform === "win32";

describe("form of a path", () => {
  it.each(["world", "a/b", "a b ", "[1.20.1] jei.jar", "..a", "-x", "中文/文件"])(
    "accepts %j",
    (value) => expect(assertRelativePath(value)).toBe(value)
  );

  it.each([
    "",
    "/",
    "/etc",
    "..",
    "../other/world",
    "a/../b",
    "a/./b",
    "a//b",
    "a/",
    "a\0b",
    "x".repeat(5000),
    undefined,
    null,
    3,
    {}
  ])("refuses %j", (value) => {
    expect(() => assertRelativePath(value)).toThrow(/^invalidPath/);
  });

  it.runIf(isWindows)("refuses Windows separators and drives", () => {
    for (const value of ["a\\b", "C:", "a:b"]) expect(() => assertRelativePath(value)).toThrow();
  });

  it("refuses a list with one illegal path instead of dropping it", () => {
    expect(() => normalizeItems(["world", "../x"])).toThrow(/^invalidPath/);
    expect(() => normalizeItems("world")).toThrow(/^invalidPath/);
  });

  it("drops duplicates and items below another item", () => {
    expect(normalizeItems(["b/c/d", "a", "b/c", "a", "ab/x"])).toEqual(["a", "ab/x", "b/c"]);
  });
});

describe("links on the way to an item", () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-paths-"));
    fs.outputFileSync(path.join(root, "outside/data/file"), "x");
    fs.mkdirsSync(path.join(root, "ws/real"));
    fs.symlinkSync(path.join(root, "outside"), path.join(root, "ws/link"), "junction");
  });
  afterAll(() => fs.removeSync(root));

  it("refuses an item below a link, and accepts the link itself", async () => {
    const ws = path.join(root, "ws");
    await expect(checkItemOnDisk(ws, "link/data")).rejects.toThrow("pathThroughLink: link/data");
    await expect(checkItemOnDisk(ws, "link/none")).rejects.toThrow("pathThroughLink");
    expect(await checkItemOnDisk(ws, "link")).toBe(true);
    expect(await checkItemOnDisk(ws, "real")).toBe(true);
    expect(await checkItemOnDisk(ws, "real/none/x")).toBe(false);
  });
});

it("escapes the characters restic would read as a pattern", () => {
  expect(escapePattern("mods/[1.20.1] jei.jar")).toBe(
    isWindows ? "mods/[[]1.20.1] jei.jar" : "mods/\\[1.20.1] jei.jar"
  );
  if (!isWindows) expect(escapePattern("a*b?c\\d")).toBe("a\\*b\\?c\\\\d");
});

describe("areas", () => {
  const area = (include: string[], exclude: string[] = []) => ({ include, exclude });

  it.each([
    ["the same whole restore", area([""]), area([""]), true],
    ["whole over part", area([""]), area(["world"]), true],
    ["part over whole", area(["world"]), area([""]), false],
    ["folder over file", area(["world"]), area(["world/a", "world/b"]), true],
    ["similar name", area(["world"]), area(["world2"]), false],
    ["one of two missing", area(["a"]), area(["a", "b"]), false],
    ["a hole inside", area([""], ["a/x"]), area(["a"]), false],
    ["the same hole", area([""], ["a/x"]), area([""], ["a/x"]), true],
    ["a smaller hole", area([""], ["a/x"]), area([""], ["a"]), true],
    ["a hole elsewhere", area([""], ["b"]), area(["a"]), true],
    ["a hole above", area([""], ["a"]), area(["a/x"]), false]
  ])("covers: %s", (_, a, b, expected) => expect(covers(a, b)).toBe(expected));

  it("knows whether another folder lies in the area", () => {
    const root = path.resolve("/srv/a");
    const inside = (value: string, ...args: Parameters<typeof area>) =>
      areaContains(root, area(...args), path.resolve(value));
    expect(inside("/srv/a/b", [""])).toBe(true);
    expect(inside("/srv/a", [""])).toBe(true);
    expect(inside("/srv/a/..b", [""])).toBe(true);
    expect(inside("/srv/ab", [""])).toBe(false);
    expect(inside("/srv", [""])).toBe(false);
    expect(inside("/srv/a/b/c", ["b"])).toBe(true);
    expect(inside("/srv/a/b", [""], ["b"])).toBe(false);
  });
});
