/**
 * Normalizes a language code to the form the panel and daemon register their
 * i18next resources under: trimmed, "-" replaced by "_", lower case
 * ("th_TH", "TH-TH", " th_th\n" -> "th_th"). i18next looks resources up by the
 * exact code, so a code in any other case or form silently falls back to English.
 */
export function normalizeLanguageCode(lang: unknown): string {
  if (typeof lang !== "string") return "";
  return lang.trim().replace(/-/g, "_").toLowerCase();
}
