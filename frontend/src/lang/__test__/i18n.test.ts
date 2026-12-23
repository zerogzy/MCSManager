import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TranslateFn } from "../i18n";

vi.mock("@/services/apis", () => ({
  updateSettings: () => ({ execute: async () => ({}) })
}));

vi.mock("@/stores/useAppStateStore", () => ({
  useAppStateStore: () => ({ state: { isInstall: false } })
}));

describe("resolveWithEnglishFallback", () => {
  let resolveWithEnglishFallback: typeof import("../i18n")["resolveWithEnglishFallback"];

  beforeEach(async () => {
    (globalThis as any).window = {};
    ({ resolveWithEnglishFallback } = await import("../i18n"));
  });

  it("returns the primary translation when it is not empty", () => {
    const translate = vi.fn().mockReturnValue("你好");
    expect(resolveWithEnglishFallback(translate, ["K"])).toBe("你好");
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it("falls back to English when the current locale yields an empty string", () => {
    const translate = vi.fn((...args: any[]) => (args[2]?.locale === "en_us" ? "Hello" : ""));
    expect(resolveWithEnglishFallback(translate, ["K"])).toBe("Hello");
    expect(translate).toHaveBeenNthCalledWith(2, "K", {}, { locale: "en_us" });
  });

  it("falls back to English for a missing (undefined) message", () => {
    const translate = vi.fn((...args: any[]) =>
      args[2]?.locale === "en_us" ? "Hello" : undefined
    ) as unknown as TranslateFn;
    expect(resolveWithEnglishFallback(translate, ["K"])).toBe("Hello");
  });

  it("falls back to English for a null message", () => {
    const translate = vi.fn((...args: any[]) =>
      args[2]?.locale === "en_us" ? "Hello" : null
    ) as unknown as TranslateFn;
    expect(resolveWithEnglishFallback(translate, ["K"])).toBe("Hello");
  });

  it("forwards interpolation params to the English fallback", () => {
    const params = { name: "MCS" };
    const translate = vi.fn((...args: any[]) => (args[2]?.locale === "en_us" ? "Hello MCS" : ""));
    expect(resolveWithEnglishFallback(translate, ["K", params])).toBe("Hello MCS");
    expect(translate).toHaveBeenNthCalledWith(2, "K", params, { locale: "en_us" });
  });

  it("strips an explicit locale but keeps params for the English fallback", () => {
    const params = { name: "MCS" };
    const translate = vi.fn().mockReturnValue("");
    resolveWithEnglishFallback(translate, ["K", "zh_cn", params]);
    expect(translate).toHaveBeenNthCalledWith(2, "K", params, { locale: "en_us" });
  });

  it("returns the primary value when English is also empty", () => {
    const translate = vi.fn().mockReturnValue("");
    expect(resolveWithEnglishFallback(translate, ["K"])).toBe("");
  });
});

// The same fallback driven through a real vue-i18n instance created with the app's
// options (createAppI18n), current locale zh_cn.
describe("English fallback with a real createI18n instance", () => {
  const messages = {
    en_us: {
      greet: "Hello {name}",
      onlyEnglish: "English only",
      emptyInChinese: "English text",
      emptyWithName: "Hi {name}",
      list: "first {0}, second {1}"
    },
    zh_cn: {
      greet: "你好 {name}",
      emptyInChinese: "",
      emptyWithName: "",
      list: "",
      emptyNoEnglish: ""
    }
  };
  let i18nModule: typeof import("../i18n");
  let tr: (...args: any[]) => string;

  beforeEach(async () => {
    (globalThis as any).window = {};
    vi.spyOn(console, "warn").mockImplementation(() => {});
    i18nModule = await import("../i18n");
    const i18n = i18nModule.createAppI18n("zh_cn", messages);
    tr = (...args: any[]) =>
      i18nModule.resolveWithEnglishFallback((...inner: any[]) => (i18n.global.t as Function)(...inner), args);
  });

  it("uses the current locale when it has the message", () => {
    expect(tr("greet", { name: "MCS" })).toBe("你好 MCS");
  });

  it("shows English for a key the current locale lacks", () => {
    expect(tr("onlyEnglish")).toBe("English only");
  });

  it("shows English for an empty message", () => {
    expect(tr("emptyInChinese")).toBe("English text");
    expect(tr("emptyWithName", { name: "MCS" })).toBe("Hi MCS");
    expect(tr("list", ["a", "b"])).toBe("first a, second b");
  });

  it("does not show the text en_us when English lacks the key too", () => {
    // vue-i18n shows a missing message as its key.
    expect(tr("emptyNoEnglish")).toBe("emptyNoEnglish");
    for (const key of [...Object.keys(messages.en_us), ...Object.keys(messages.zh_cn)]) {
      expect(tr(key, { name: "x" })).not.toBe("en_us");
    }
  });
});
