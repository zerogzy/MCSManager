import { instanceTrendHistory, type InstanceTrendResponse } from "@/services/apis/instanceTrend";
import { TrendCache, type AskedRange } from "@/tools/trendCache";
import { getCurrentScope, onScopeDispose, shallowRef, toRaw } from "vue";
import { chooseBucketMinutes } from "./useInstanceTrend";
import type { TimeWindow } from "./useTrendViewport";

/** Wait after a request that failed, or whose answer left the same part missing. */
const RETRY_MS = 5_000;
const TIMEOUT_MS = 30_000;

/** A window to keep loaded on both sides, and the side to load first. */
interface Wanted {
  window: TimeWindow;
  bucket: number;
  later: boolean;
}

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
  const wanted = new Map<string, Wanted>();
  let busy = false;
  let disposed = false;
  let retryAt = 0;

  const missing = ({ window, bucket, later }: Wanted) => cache.missing(window, bucket, later);

  const next = () => {
    let first: { range: TimeWindow; wish: Wanted } | undefined;
    for (const wish of wanted.values()) {
      const range = missing(wish);
      if (range?.visible) return { range, wish };
      if (range) first ??= { range, wish };
    }
    return first;
  };

  /**
   * Whether an answer left missing what it was asked for: more than half of it. After a
   * helpful one, at most the seam to the other side is asked for again. Exact bounds say
   * nothing, as the current time and the 30-day limit move on. Looks at the window of
   * the request, not at the current one: a drag asks for another range on every move.
   */
  const stillMissing = (asked: TimeWindow, wish: Wanted) => {
    const range = missing(wish);
    if (!range) return false;
    const again = Math.min(range.to, asked.to) - Math.max(range.from, asked.from);
    return again > (asked.to - asked.from) / 2;
  };

  /** Requests what is missing, one request at a time. */
  const pump = async () => {
    if (busy || disposed || now() < retryAt) return;
    const found = next();
    if (!found) return;
    const { from, to } = found.range;
    busy = true;
    try {
      const at = now();
      const state = await instanceTrendHistory().execute({
        params: { daemonId: daemonId(), uuid: instanceUuid(), from, to, bucket: found.wish.bucket },
        forceRequest: true,
        timeout: TIMEOUT_MS
      });
      if (state.value) add(toRaw(state.value), { from, to, at });
      if (stillMissing({ from, to }, found.wish)) retryAt = now() + RETRY_MS;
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
