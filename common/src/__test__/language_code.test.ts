import { describe, expect, it } from "vitest";
import { normalizeLanguageCode } from "../language_code";

describe("normalizeLanguageCode", () => {
  it.each([
    ["th_th", "th_th"],
    ["th_TH", "th_th"],
    ["TH-TH", "th_th"],
    [" zh_CN\n", "zh_cn"],
    ["pt-BR", "pt_br"],
    ["en_us", "en_us"]
  ])("%j -> %j", (input, expected) => {
    expect(normalizeLanguageCode(input)).toBe(expected);
  });

  it.each([undefined, null, 1, {}])("returns an empty string for %j", (input) => {
    expect(normalizeLanguageCode(input)).toBe("");
  });
});
