import { HISTORY_SPAN_MS } from "@/hooks/useTrendViewport";
import type {
  InstanceTrendResponse,
  TrendBucket,
  TrendPeriod
} from "@/services/apis/instanceTrend";

// Trend history that was already loaded, kept per bucket size, so a moving chart
// can draw any window of it without waiting for a request. Pure data: what to
// request and when is decided by hooks/useTrendPreload.ts.

const MINUTE_MS = 60_000;
const BUCKET_SIZES = [1, 5, 30, 120];
/** The node does not report a stop up to this long (spec "Short Collection Gaps Are Ignored"). */
const SHORT_GAP_MS = 2 * MINUTE_MS;
/** A node writes the row of a minute after it ended, so the newest ones may still be missing. */
const SETTLE_MS = 3 * MINUTE_MS;
/** Up to this long after the newest response, its last values still count as current. */
const FRESH_MS = 90_000;
/** Requests reach at least this many buckets beyond the window: a narrow one needs fewer of them. */
const MIN_AHEAD_BUCKETS = 360;

/** What was asked for, and when: the node clips a range at its own clock. */
export interface AskedRange extends TrendPeriod {
  at: number;
}

/**
 * One gapless stretch of history. `from` to `to` can be drawn. Only `solidFrom` to
 * `solidTo` is final: the first bucket of a response may lack the minutes before its
 * range, and the last one those that were not recorded yet.
 */
interface Chunk extends TrendPeriod {
  solidFrom: number;
  solidTo: number;
  buckets: TrendBucket[];
  stops: TrendPeriod[];
}

const clip = (periods: TrendPeriod[], from: number, to: number) =>
  periods
    .map((p) => ({ from: Math.max(p.from, from), to: Math.min(p.to, to) }))
    .filter((p) => p.to > p.from);

/** Joins periods that overlap or touch. */
function union(periods: TrendPeriod[]): TrendPeriod[] {
  const joined: TrendPeriod[] = [];
  for (const p of [...periods].sort((a, b) => a.from - b.from)) {
    const last = joined[joined.length - 1];
    if (last && p.from <= last.to) last.to = Math.max(last.to, p.to);
    else joined.push({ ...p });
  }
  return joined;
}

/** Two stretches whose final parts touch, as one. */
function join(a: Chunk, b: Chunk, bucketMs: number): Chunk {
  const solidFrom = Math.min(a.solidFrom, b.solidFrom);
  const solidTo = Math.max(a.solidTo, b.solidTo);
  const first = a.from < b.from ? a : b;
  const last = a.to > b.to ? a : b;
  const isSolid = (c: Chunk, t: number) => t + bucketMs > c.solidFrom && t + bucketMs <= c.solidTo;
  const owner = (t: number) => {
    if (isSolid(b, t)) return b;
    if (isSolid(a, t)) return a;
    return t < solidFrom ? first : last;
  };
  return {
    from: first.from,
    to: last.to,
    solidFrom,
    solidTo,
    buckets: [
      ...a.buckets.filter((x) => owner(x.t) === a),
      ...b.buckets.filter((x) => owner(x.t) === b)
    ].sort((x, y) => x.t - y.t),
    stops: union([
      ...clip(first.stops, first.from, solidFrom),
      ...clip(a.stops, a.solidFrom, a.solidTo),
      ...clip(b.stops, b.solidFrom, b.solidTo),
      ...clip(last.stops, solidTo, last.to)
    ])
  };
}

/** Index of the first bucket that ends after `time`. */
function firstEndingAfter(buckets: TrendBucket[], time: number, bucketMs: number) {
  let low = 0;
  let high = buckets.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (buckets[mid].t + bucketMs > time) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** Recorded minutes that start inside [from, to): the node counts a minute by its start. */
function minutesBetween(from: number, to: number, stops: TrendPeriod[]) {
  const starts = (a: number, b: number) =>
    b > a ? Math.ceil(b / MINUTE_MS) - Math.ceil(a / MINUTE_MS) : 0;
  return clip(stops, from, to).reduce((n, s) => n - starts(s.from, s.to), starts(from, to));
}

export class TrendCache {
  private readonly chunks = new Map<number, Chunk[]>();
  private meta?: InstanceTrendResponse;
  /** How far the node's clock is behind this one. */
  private lag = 0;
  /** Where the node's history begins, when that is later than this clock says. */
  private historyStart = 0;

  constructor(private readonly now: () => number) {}

  private bounds() {
    const now = this.now();
    return {
      earliest: Math.max(now - HISTORY_SPAN_MS, this.historyStart),
      latest: now - this.lag
    };
  }

  /** Adds a response, whichever request it belongs to. */
  add(res: InstanceTrendResponse, asked: AskedRange) {
    if (res.to < asked.to || asked.to > asked.at - this.lag) {
      this.lag = Math.max(0, asked.at - res.to);
    }
    if (res.from > asked.from) this.historyStart = res.from;
    this.meta = res;

    const size = res.bucketMinutes;
    const bucketMs = size * MINUTE_MS;
    const beginsHistory =
      res.from > asked.from || res.from < asked.at - HISTORY_SPAN_MS + MINUTE_MS;
    const settled = Math.min(res.to, asked.at - this.lag - SETTLE_MS);
    let chunk: Chunk = {
      from: res.from,
      to: res.to,
      solidFrom: beginsHistory ? res.from : Math.ceil(res.from / bucketMs) * bucketMs,
      solidTo: Math.floor(settled / bucketMs) * bucketMs,
      buckets: res.buckets,
      stops: res.stoppedPeriods
    };
    if (chunk.solidTo <= chunk.solidFrom) return;

    const apart: Chunk[] = [];
    for (const c of this.chunks.get(size) ?? []) {
      if (c.solidFrom <= chunk.solidTo && chunk.solidFrom <= c.solidTo) {
        chunk = join(c, chunk, bucketMs);
      } else apart.push(c);
    }
    this.chunks.set(size, [...apart, chunk]);
    this.prune();
  }

  /** Forgets what left the 30 days, so a page that stays open does not grow forever. */
  private prune() {
    const { earliest } = this.bounds();
    for (const [size, chunks] of this.chunks) {
      const kept = chunks.filter((c) => c.solidTo > earliest);
      for (const c of kept) {
        const old = firstEndingAfter(c.buckets, earliest, size * MINUTE_MS);
        if (old > 0) c.buckets = c.buckets.slice(old);
        c.stops = c.stops.filter((s) => s.to > earliest);
      }
      this.chunks.set(size, kept);
    }
  }

  /**
   * The window in the form of a response, or undefined when nothing of it is loaded.
   * Prefers the window's own bucket size, but larger buckets that cover all of it
   * over a blank part. Smaller ones would hand the chart too many points.
   */
  slice(window: TrendPeriod, bucketMinutes: number): InstanceTrendResponse | undefined {
    const from = Math.floor(window.from);
    const to = Math.floor(window.to);
    const { latest } = this.bounds();
    let best: { chunk: Chunk; size: number; from: number; to: number } | undefined;
    for (const size of BUCKET_SIZES.filter((s) => s >= bucketMinutes)) {
      for (const chunk of this.chunks.get(size) ?? []) {
        const end = latest - chunk.to <= FRESH_MS ? Math.max(chunk.to, latest) : chunk.to;
        const part = { chunk, size, from: Math.max(from, chunk.from), to: Math.min(to, end) };
        if (part.to <= part.from) continue;
        if (!best || part.to - part.from > best.to - best.from) best = part;
      }
    }
    return best && this.cut(best.chunk, best.size, best.from, best.to);
  }

  private cut(chunk: Chunk, size: number, from: number, to: number): InstanceTrendResponse {
    const bucketMs = size * MINUTE_MS;
    const { recordingSince } = this.meta!;
    // A stop that lasted until the newest response still goes on.
    const stops = chunk.stops.map((s) =>
      s.to === chunk.to ? { from: s.from, to: Math.max(s.to, to) } : s
    );
    const firstMinute = Math.floor(recordingSince / MINUTE_MS) * MINUTE_MS;
    const buckets: TrendBucket[] = [];
    for (let i = firstEndingAfter(chunk.buckets, from, bucketMs); i < chunk.buckets.length; i++) {
      const b = chunk.buckets[i];
      if (b.t >= to) break;
      const end = b.t + bucketMs;
      if (b.t >= from && end <= to) {
        buckets.push(b);
        continue;
      }
      // Cut by the window's edge: the share of its recorded minutes that lie inside.
      const start = Math.max(b.t, chunk.from, firstMinute);
      const all = minutesBetween(start, Math.min(end, chunk.to), stops);
      const inside = minutesBetween(Math.max(start, from), Math.min(end, chunk.to, to), stops);
      const share = all > 0 ? inside / all : Number(b.t >= from);
      if (share <= 0) continue;
      buckets.push({
        ...b,
        minutes: b.minutes * share,
        rx: b.rx === null ? null : b.rx * share,
        tx: b.tx === null ? null : b.tx * share,
        seconds: b.seconds * share
      });
    }
    return {
      ...this.meta!,
      from,
      to,
      bucketMinutes: size,
      buckets,
      stoppedPeriods: clip(stops, from, to).filter((s) => s.to - s.from > SHORT_GAP_MS)
    };
  }

  /**
   * The next range to request for a window, or undefined while a whole window's
   * width is loaded on both sides of it. A request then reaches two widths, so a
   * steady drag needs one about every width. `visible` tells that the window itself
   * misses more than the bucket at its edge; `later` is the side to load first.
   */
  missing(
    window: TrendPeriod,
    bucketMinutes: number,
    later: boolean
  ): (TrendPeriod & { visible: boolean }) | undefined {
    const bucketMs = bucketMinutes * MINUTE_MS;
    const { earliest, latest } = this.bounds();
    const width = window.to - window.from;
    const ahead = Math.max(2 * width, MIN_AHEAD_BUCKETS * bucketMs);
    const near = { from: window.from - width, to: window.to + width };

    let at = Math.max(window.from - ahead, earliest);
    const end = Math.min(window.to + ahead, latest);
    const gaps: TrendPeriod[] = [];
    const chunks = [...(this.chunks.get(bucketMinutes) ?? [])];
    for (const c of chunks.sort((a, b) => a.solidFrom - b.solidFrom)) {
      if (c.solidFrom > at) gaps.push({ from: at, to: Math.min(c.solidFrom, end) });
      at = Math.max(at, latest - c.to <= FRESH_MS ? latest : c.solidTo);
    }
    gaps.push({ from: at, to: end });

    const inside = (g: TrendPeriod, w: TrendPeriod) =>
      Math.min(g.to, w.to) - Math.max(g.from, w.from);
    const found = gaps
      .filter((g) => g.to > g.from && inside(g, near) > 0)
      .map((g) => ({ ...g, visible: inside(g, window) > bucketMs }))
      .sort((a, b) => Number(b.visible) - Number(a.visible) || (later ? b.to - a.to : a.to - b.to));
    if (!found.length) return undefined;

    // Whole buckets, and a little of what is loaded already: a stop across the seam
    // is only reported when enough of it lies inside the request.
    const overlap = Math.max(bucketMs, SETTLE_MS);
    const { from, to, visible } = found[0];
    return {
      from: Math.max(Math.floor(from / bucketMs) * bucketMs - overlap, Math.ceil(earliest)),
      to: Math.min(Math.ceil(to / bucketMs) * bucketMs + overlap, Math.floor(this.now())),
      visible
    };
  }
}
