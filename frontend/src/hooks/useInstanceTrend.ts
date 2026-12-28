import {
  instanceTrendHistory,
  type InstanceTrendResponse,
  type TrendBucket
} from "@/services/apis/instanceTrend";
import type { AskedRange } from "@/tools/trendCache";
import { ref, shallowRef, toRaw } from "vue";
import type { TimeWindow } from "./useTrendViewport";

const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/**
 * Bucket size for a visible span (design.md §3): at most 6 h → 1 minute,
 * 24 h → 5, 7 d → 30, otherwise 120. Keeps a chart at about 360 to 720 points.
 */
export function chooseBucketMinutes(spanMs: number): number {
  spanMs = Math.round(spanMs); // a dragged window's width drifts by fractions of a millisecond
  if (spanMs <= 6 * HOUR_MS) return 1;
  if (spanMs <= DAY_MS) return 5;
  if (spanMs <= 7 * DAY_MS) return 30;
  return 120;
}

export interface TrendSummary {
  /** Bytes received (download) and sent (upload) in the range; null when unknown. */
  download: number | null;
  upload: number | null;
  /** Averages over the minutes with data; null without data. */
  cpu: number | null;
  mem: number | null;
}

/** The four summary numbers of the range (spec "Trend Summary Numbers"). */
export function summarizeTrend(buckets: TrendBucket[]): TrendSummary {
  let download: number | null = null;
  let upload: number | null = null;
  let minutes = 0;
  let cpu = 0;
  let mem = 0;
  for (const b of buckets) {
    if (b.rx !== null) download = (download ?? 0) + b.rx;
    if (b.tx !== null) upload = (upload ?? 0) + b.tx;
    // Bucket values are averages over their minutes: weight them back.
    minutes += b.minutes;
    cpu += b.cpu * b.minutes;
    mem += b.mem * b.minutes;
  }
  return {
    download,
    upload,
    cpu: minutes ? cpu / minutes : null,
    mem: minutes ? mem / minutes : null
  };
}

/** The window in the whole milliseconds a query uses. */
export const wholeMs = (w: TimeWindow): TimeWindow => ({
  from: Math.floor(w.from),
  to: Math.floor(w.to)
});

/**
 * Loads one instance's history for a range; each call replaces the previous result.
 * `onResponse` also gets the responses that a newer call superseded.
 */
export function useInstanceTrend(
  daemonId: () => string,
  instanceUuid: () => string,
  opts: {
    onResponse?: (res: InstanceTrendResponse, asked: AskedRange) => void;
    now?: () => number;
  } = {}
) {
  const now = opts.now ?? Date.now;
  const data = shallowRef<InstanceTrendResponse>();
  /** The range `data` was requested for. */
  const loaded = shallowRef<TimeWindow>();
  const error = ref<string>();
  const loading = ref(false);
  let sequence = 0;

  const load = async (from: number, to: number, bucketMinutes = chooseBucketMinutes(to - from)) => {
    const id = ++sequence;
    const asked = { ...wholeMs({ from, to }), at: now() };
    loading.value = true;
    try {
      const state = await instanceTrendHistory().execute({
        params: {
          daemonId: daemonId(),
          uuid: instanceUuid(),
          from: asked.from,
          to: asked.to,
          bucket: bucketMinutes
        },
        forceRequest: true
      });
      if (state.value) opts.onResponse?.(toRaw(state.value), asked);
      if (id !== sequence) return undefined; // a newer request superseded this one
      data.value = state.value;
      loaded.value = { from: asked.from, to: asked.to };
      error.value = undefined;
      return state.value;
    } catch (err: any) {
      if (id === sequence) error.value = String(err?.message ?? err);
      return undefined;
    } finally {
      if (id === sequence) loading.value = false;
    }
  };

  return { data, loaded, error, loading, load };
}
