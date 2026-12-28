import { instanceTrendHistory, type InstanceTrendResponse } from "@/services/apis/instanceTrend";
import { TrendCache, type AskedRange } from "@/tools/trendCache";
import { getCurrentScope, onScopeDispose, shallowRef, toRaw } from "vue";
import { chooseBucketMinutes } from "./useInstanceTrend";
import type { TimeWindow } from "./useTrendViewport";

/** Wait after a failed request, or before asking for the very same range again. */
const RETRY_MS = 5_000;
const TIMEOUT_MS = 30_000;

/**
 * Loads the history on both sides of the visible windows ahead of time, so a drag
 * can draw every frame from memory. One per page: the page's range and every zoomed
 * chart share it. These responses are only for drawing while a window moves; the
 * exact one for its resting place comes from `useInstanceTrend`.
 */
export function useTrendPreload(
  daemonId: () => string,
  instanceUuid: () => string,
  now: () => number = Date.now
) {
  const cache = new TrendCache(now);
  /** Counts the responses, to draw again when one arrives. */
  const version = shallowRef(0);
  const wanted = new Map<string, { window: TimeWindow; bucket: number; later: boolean }>();
  let busy = false;
  let disposed = false;
  let retryAt = 0;
  let last = { key: "", at: 0 };

  const next = () => {
    let first: (TimeWindow & { bucket: number }) | undefined;
    for (const { window, bucket, later } of wanted.values()) {
      const range = cache.missing(window, bucket, later);
      if (range?.visible) return { ...range, bucket };
      if (range) first ??= { ...range, bucket };
    }
    return first;
  };

  /** Requests what is missing, one request at a time. */
  const pump = async () => {
    if (busy || disposed || now() < retryAt) return;
    const range = next();
    if (!range) return;
    const { from, to, bucket } = range;
    const key = `${from}-${to}-${bucket}`;
    if (key === last.key && now() < last.at + RETRY_MS) return;
    last = { key, at: now() };
    busy = true;
    try {
      const at = now();
      const state = await instanceTrendHistory().execute({
        params: { daemonId: daemonId(), uuid: instanceUuid(), from, to, bucket },
        forceRequest: true,
        timeout: TIMEOUT_MS
      });
      if (state.value) add(toRaw(state.value), { from, to, at });
    } catch {
      // The exact request of the same page reports what is wrong with the node.
      retryAt = now() + RETRY_MS;
    } finally {
      busy = false;
    }
    pump();
  };

  const add = (res: InstanceTrendResponse, asked: AskedRange) => {
    if (disposed) return;
    cache.add(res, asked);
    version.value++;
  };

  /** Keeps both sides of this window loaded from now on; null stops that. */
  const want = (key: string, window: TimeWindow | null) => {
    if (!window) {
      wanted.delete(key);
      return;
    }
    const before = wanted.get(key);
    const moved = before ? window.from + window.to - before.window.from - before.window.to : 0;
    wanted.set(key, {
      window,
      bucket: chooseBucketMinutes(window.to - window.from),
      later: moved === 0 ? before?.later ?? false : moved > 0
    });
    pump();
  };

  const slice = (window: TimeWindow) =>
    cache.slice(window, chooseBucketMinutes(window.to - window.from));

  if (getCurrentScope()) onScopeDispose(() => (disposed = true));

  /** `refresh`: time has passed, so the newest minutes may be missing by now. */
  return { version, add, want, slice, refresh: pump };
}

export type TrendPreload = ReturnType<typeof useTrendPreload>;
