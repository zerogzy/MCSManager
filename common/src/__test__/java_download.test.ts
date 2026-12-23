import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveInsideDir, validateJavaDownloadRequest } from "../java_download";

describe("validateJavaDownloadRequest", () => {
  it.each(["8", "11", "15", "17", "21", "25", "17.0.2", "21.0.1.5"])("accepts zulu %s", (version) => {
    expect(validateJavaDownloadRequest("zulu", version)).toBeNull();
  });

  it.each([
    "../../evil",
    "..",
    "21/..",
    "21\\..\\x",
    "21/../../x",
    "/etc",
    "C:\\Windows",
    "21 ",
    "",
    "1234",
    "21.",
    ".21",
    "21..1",
    "21.0.0.0.0",
    "21a"
  ])("rejects version %j", (version) => {
    expect(validateJavaDownloadRequest("zulu", version)).toBe("TXT_CODE_java_manager.invalidVersion");
  });

  it.each([undefined, null, 21, ["21"], { v: "21" }])("rejects non-string version %j", (version) => {
    expect(validateJavaDownloadRequest("zulu", version)).toBe("TXT_CODE_java_manager.invalidVersion");
  });

  it.each(["", "ZULU", "temurin", "../zulu", "zulu/..", "..", "zulu\0", undefined, 1])("rejects name %j", (name) => {
    expect(validateJavaDownloadRequest(name, "21")).toBe("TXT_CODE_java_manager.invalidName");
  });
});

describe("resolveInsideDir", () => {
  const base = path.resolve("/srv/mcsm/data/JavaData");

  it("returns the resolved path for a child", () => {
    expect(resolveInsideDir(base, "zulu_21")).toBe(path.join(base, "zulu_21"));
    expect(resolveInsideDir(base, "..zulu")).toBe(path.join(base, "..zulu"));
  });

  it.each(["", ".", "..", "../x", "zulu/../..", "/etc", path.resolve("/srv/other")])("refuses %j", (child) => {
    expect(resolveInsideDir(base, child)).toBeNull();
  });
});

describe("java download messages exist in every language catalog", () => {
  const dir = path.join(__dirname, "../../../languages");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  it.each(files)("%s", (file) => {
    const catalog = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    for (const key of [
      "TXT_CODE_java_manager.invalidName",
      "TXT_CODE_java_manager.invalidVersion",
      "TXT_CODE_java_manager.pathEscape"
    ]) {
      expect(typeof catalog[key], `${file} ${key}`).toBe("string");
      expect(catalog[key].trim()).not.toBe("");
    }
  });
});
