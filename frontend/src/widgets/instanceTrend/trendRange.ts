import { DAY_MS, HOUR_MS } from "@/hooks/useInstanceTrend";

/** Range presets of the trend page (spec "Trend Page Time Range"); 6 hours is the default. */
export const TREND_PRESETS = {
  "1h": HOUR_MS,
  "6h": 6 * HOUR_MS,
  "24h": DAY_MS,
  "7d": 7 * DAY_MS,
  "30d": 30 * DAY_MS
} as const;

export type TrendRangeKey = keyof typeof TREND_PRESETS | "custom";

export const DEFAULT_TREND_RANGE: TrendRangeKey = "6h";

/** Auto-refresh interval of the trend page while a preset is selected. */
export const TREND_REFRESH_MS = 60_000;
