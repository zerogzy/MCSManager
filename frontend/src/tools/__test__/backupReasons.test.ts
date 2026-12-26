import fs from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";

const catalog = vi.hoisted(() => ({ texts: {} as Record<string, string> }));
vi.mock("@/lang/i18n", () => ({
  t: (key: string, params: Record<string, string> = {}) =>
    (catalog.texts[key] ?? `missing ${key}`).replace(/\{(\w+)\}/g, (_, name) => params[name])
}));

import { failureText, refusalText, storageProblem } from "../backupReasons";

const root = path.resolve(__dirname, "../../../..");
catalog.texts = JSON.parse(fs.readFileSync(path.join(root, "languages/zh_CN.json"), "utf-8"));

/** The codes of a union type in the source of the node, so a new one is noticed. */
function codesOf(type: string): string[] {
  const source = fs.readFileSync(path.join(root, "daemon/src/service/backup/reasons.ts"), "utf-8");
  const union = source.split(`export type ${type} =`)[1].split(";")[0];
  return [...union.matchAll(/"(\w+)"/g)].map((match) => match[1]);
}

const unknown = "未知错误，详情见节点日志";

describe("backup reason texts", () => {
  it("has a text for every refusal of the node and the panel", () => {
    const codes = [...codesOf("BackupRefusal"), "nodeOffline", "nodeOutdated"];
    expect(codes.length).toBeGreaterThan(20);
    for (const code of codes) {
      expect(refusalText(code, "world"), code).not.toMatch(/missing|未知错误/);
    }
  });

  it("has a text for every failure of a task", () => {
    const codes = codesOf("BackupFailure");
    expect(codes.length).toBeGreaterThan(10);
    for (const code of codes.filter((v) => v !== "unknown")) {
      expect(failureText(code, "world"), code).not.toMatch(/missing|未知错误/);
    }
    expect(failureText("unknown")).toBe(unknown);
  });

  it("names the file or instance the reason is about", () => {
    expect(failureText("fileUnreadable", "world/level.dat")).toContain("world/level.dat");
    expect(refusalText("invalidPath", "../x")).toContain("../x");
    expect(refusalText("nestedInstance", "生存服")).toContain("生存服");
  });

  it("falls back for a code of a newer node", () => {
    expect(refusalText("somethingNew")).toBe(unknown);
    expect(failureText("somethingNew")).toBe(unknown);
  });

  it("has a text for every storage problem", () => {
    expect(storageProblem("ok")).toBe("");
    for (const state of ["notConfigured", "unreachable", "denied", "noBucket"] as const) {
      expect(storageProblem(state)).toMatch(/^(?!missing).+/);
    }
  });
});
