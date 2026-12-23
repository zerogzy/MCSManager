import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/apis", () => ({
  updateSettings: () => ({ execute: async () => ({}) })
}));
vi.mock("@/stores/useAppStateStore", () => ({
  useAppStateStore: () => ({ state: { isInstall: false } })
}));

// languages/*.json is shared with daemon and panel, whose i18next messages use
// {{name}}. vue-i18n's syntax is {name}, and since vue-i18n 11 a {{name}} message
// throws "Not allowed nest placeholder" when rendered. Every key the frontend source
// names must therefore render in every language without throwing or leaving {{ }}.

const root = path.resolve(__dirname, "../../..");
const langDir = path.resolve(root, "../languages");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__test__" ? [] : sourceFiles(full);
    return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
  });
}

const referencedKeys = [
  ...new Set(
    sourceFiles(path.join(root, "src")).flatMap((file) =>
      [...fs.readFileSync(file, "utf8").matchAll(/["'`](TXT_CODE_[\w.]+)["'`]/g)].map((m) => m[1])
    )
  )
].sort();

const messages: Record<string, Record<string, string>> = {};
for (const file of fs.readdirSync(langDir).filter((f) => f.endsWith(".json"))) {
  messages[file.replace(".json", "").toLowerCase()] = JSON.parse(
    fs.readFileSync(path.join(langDir, file), "utf8")
  );
}

describe("frontend keys render under vue-i18n in every language", () => {
  it("finds the frontend's keys and all 12 catalogs", () => {
    expect(referencedKeys.length).toBeGreaterThan(500);
    expect(Object.keys(messages).length).toBe(12);
  });

  it.each(Object.keys(messages))("%s", async (lang) => {
    (globalThis as any).window = {};
    const { createAppI18n } = await import("../i18n");
    const i18n = createAppI18n(lang, messages);
    const t = i18n.global.t as (key: string, values: Record<string, string>) => string;
    const problems: string[] = [];
    for (const key of referencedKeys) {
      const source = messages[lang][key] ?? messages.en_us[key];
      if (source === undefined) continue; // not in any catalog: shown as the key
      const values: Record<string, string> = {};
      for (const m of String(source).matchAll(/\{\s*(\w+)\s*\}/g)) values[m[1]] = `<${m[1]}>`;
      try {
        const out = t(key, values);
        if (out.includes("{{")) problems.push(`${key}: ${out}`);
      } catch (error) {
        problems.push(`${key}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
