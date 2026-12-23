import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/apis", () => ({
  updateSettings: () => ({ execute: async () => ({}) })
}));
vi.mock("@/stores/useAppStateStore", () => ({
  useAppStateStore: () => ({ state: { isInstall: false } })
}));

// initI18n loads languages/*.json (file names like th_TH.json) under the lower-case
// codes of SUPPORTED_LANGS; every offered language must end up with its own messages.
describe("initI18n", () => {
  it("loads every supported language under its own code", async () => {
    (globalThis as any).window = {};
    const mod = await import("../i18n");
    await mod.initI18n("th_TH");
    const i18n = mod.getI18nInstance();
    const langDir = path.resolve(__dirname, "../../../../languages");
    const files = Object.fromEntries(
      fs
        .readdirSync(langDir)
        .map((f) => [f.replace(".json", "").toLowerCase(), path.join(langDir, f)])
    );

    expect(String(i18n.global.locale)).toBe("th_th");
    for (const { value } of mod.SUPPORTED_LANGS) {
      const catalog = JSON.parse(fs.readFileSync(files[value], "utf8"));
      expect(i18n.global.availableLocales, value).toContain(value);
      const key = "TXT_CODE_31b8fbd5";
      expect(
        (i18n.global.t as Function)(key, { success: 1, failed: 2 }, { locale: value }),
        value
      ).toBe(catalog[key].replace("{success}", "1").replace("{failed}", "2"));
    }
  });
});
