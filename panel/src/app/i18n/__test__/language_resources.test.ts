import fs from "node:fs";
import path from "node:path";
import { normalizeLanguageCode } from "mcsmanager-common";
import { describe, expect, it } from "vitest";
import { $t, i18next } from "../index";

// Every language the frontend offers (frontend/src/lang/i18n.ts SUPPORTED_LANGS) must
// switch panel messages once its code is normalized, whatever case or separator
// it arrives in. Thai used to be registered as "th_TH" while the settings route
// switched to "th_th", so Thai silently fell back to English.

const SUPPORTED = [
  "en_us",
  "zh_cn",
  "zh_tw",
  "ja_jp",
  "ru_ru",
  "de_de",
  "fr_fr",
  "pt_br",
  "th_th",
  "es_es",
  "ko_kr",
  "tr_tr"
];
const langDir = path.resolve(__dirname, "../../../../../languages");
const catalogs: Record<string, Record<string, string>> = {};
for (const file of fs.readdirSync(langDir).filter((f) => f.endsWith(".json"))) {
  catalogs[normalizeLanguageCode(file.replace(".json", ""))] = JSON.parse(
    fs.readFileSync(path.join(langDir, file), "utf8")
  );
}

// A plain message (no placeholder) that differs from English, so a fallback to
// English cannot pass for the language itself.
function probeKey(code: string): string {
  const en = catalogs.en_us;
  const own = catalogs[code];
  const key = Object.keys(own).find(
    (k) => own[k] && !own[k].includes("{{") && (code === "en_us" || own[k] !== en[k])
  );
  if (!key) throw new Error(`no probe key for ${code}`);
  return key;
}

describe("panel i18n resources", () => {
  it("offers exactly the languages in languages/", () => {
    expect(Object.keys(catalogs).sort()).toEqual([...SUPPORTED].sort());
  });

  it.each(SUPPORTED)("switches to %s", async (code) => {
    const key = probeKey(code);
    const [lang, region] = code.split("_");
    for (const variant of [
      code,
      `${lang}_${region.toUpperCase()}`,
      `${code.toUpperCase().replace("_", "-")}`
    ]) {
      await i18next.changeLanguage(normalizeLanguageCode(variant));
      expect(i18next.hasResourceBundle(i18next.language, "translation"), variant).toBe(true);
      expect($t(key), variant).toBe(catalogs[code][key]);
    }
  });
});
