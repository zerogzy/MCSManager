import type {
  InstanceTrendResponse,
  TrendBucket,
  TrendPeriod
} from "@/services/apis/instanceTrend";

// Line shapes and hover rules of the trend charts, as pure functions. They start
// from the stopped periods, not from neighbouring buckets, so a line ends exactly
// where a stop begins at every bucket size.

const MINUTE_MS = 60_000;

/** `[time, value, bucket index]`. A null value breaks the line; -1 means no bucket. */
export type TrendPoint = [number, number | null, number];

/** The part of a bucket that lies inside one running span. */
interface BucketPart {
  from: number;
  to: number;
  bucket: number;
  /** Which fraction of the bucket's time, from 0 to 1, this part covers. */
  shareFrom: number;
  shareTo: number;
}

export interface RunningSpan extends TrendPeriod {
  parts: BucketPart[];
}

export interface LineGeometry {
  /** Points of each running span; null for a span that draws nothing. */
  segments: (TrendPoint[] | null)[];
  /** All segments as one series, broken between them. */
  data: TrendPoint[];
  /**
   * Pairs of points that join two neighbouring segments across a stopped period,
   * broken between the pairs. One series for all of them, however many stops there are.
   */
  crossings: TrendPoint[];
}

type GeometryInput = Pick<
  InstanceTrendResponse,
  "from" | "to" | "bucketMinutes" | "buckets" | "stoppedPeriods" | "recordingSince"
>;

/** The recorded range minus the stopped periods, each span with its parts of the buckets. */
export function runningSpans(res: GeometryInput): RunningSpan[] {
  const spans: RunningSpan[] = [];
  let at = Math.max(res.from, res.recordingSince);
  for (const stop of [...res.stoppedPeriods].sort((a, b) => a.from - b.from)) {
    if (stop.from > at) spans.push({ from: at, to: stop.from, parts: [] });
    at = Math.max(at, stop.to);
  }
  if (res.to > at) spans.push({ from: at, to: res.to, parts: [] });
  if (!spans.length) return spans;

  const bucketMs = res.bucketMinutes * MINUTE_MS;
  let first = 0; // spans and buckets are both in time order
  res.buckets.forEach((b, bucket) => {
    const end = b.t + bucketMs;
    while (first < spans.length - 1 && spans[first].to <= b.t) first++;
    const cut: { span: RunningSpan; from: number; to: number }[] = [];
    for (let i = first; i < spans.length && spans[i].from < end; i++) {
      const from = Math.max(b.t, spans[i].from);
      const to = Math.min(end, spans[i].to);
      if (to > from) cut.push({ span: spans[i], from, to });
    }
    if (!cut.length) {
      // Outside every span: keep its traffic, at the nearest span's edge.
      const distance = (s: RunningSpan) => Math.max(s.from - end, b.t - s.to);
      const span = spans.reduce((a, s) => (distance(s) < distance(a) ? s : a));
      const edge = b.t < span.from ? span.from : span.to;
      span.parts.push({ from: edge, to: edge, bucket, shareFrom: 0, shareTo: 1 });
      return;
    }
    const total = cut.reduce((n, c) => n + c.to - c.from, 0);
    let covered = 0;
    for (const c of cut) {
      const shareFrom = covered / total;
      covered += c.to - c.from;
      c.span.parts.push({
        from: c.from,
        to: c.to,
        bucket,
        shareFrom,
        shareTo: covered / total
      });
    }
  });
  return spans;
}

function joined(segments: (TrendPoint[] | null)[]): LineGeometry {
  const data: TrendPoint[] = [];
  const crossings: TrendPoint[] = [];
  segments.forEach((segment, i) => {
    if (!segment) return;
    // The break sits on the previous segment's last point: inside the stopped
    // period it would attract the pointer.
    const breakAfter = (points: TrendPoint[]) => {
      if (points.length) points.push([points[points.length - 1][0], null, -1]);
    };
    breakAfter(data);
    const previous = segments[i - 1];
    if (previous) {
      breakAfter(crossings);
      crossings.push(previous[previous.length - 1], segment[0]);
    }
    data.push(...segment);
  });
  return { segments, data, crossings };
}

/**
 * An average per bucket (speed, CPU, memory): one point in the middle of each
 * bucket part, plus one on each edge of the span that repeats the nearest value.
 */
export function valueLine(
  res: GeometryInput,
  spans: RunningSpan[],
  value: (b: TrendBucket) => number | null
): LineGeometry {
  return joined(
    spans.map((span) => {
      const points: TrendPoint[] = [];
      for (const part of span.parts) {
        const v = part.to > part.from ? value(res.buckets[part.bucket]) : null;
        if (v !== null) points.push([(part.from + part.to) / 2, v, part.bucket]);
      }
      if (!points.length) return null;
      const last = points[points.length - 1];
      return [
        [span.from, points[0][1], points[0][2]],
        ...points,
        [span.to, last[1], last[2]]
      ] as TrendPoint[];
    })
  );
}

/**
 * Running total of the traffic: zero where the range begins, flat across stopped
 * periods, the sum of all buckets at the end.
 */
export function totalLine(
  res: GeometryInput,
  spans: RunningSpan[],
  amount: (b: TrendBucket) => number | null
): LineGeometry {
  let sum = 0;
  return joined(
    spans.map((span) => {
      const points: TrendPoint[] = [[span.from, sum, -1]];
      const add = (time: number, bucket: number) => {
        if (time > points[points.length - 1][0]) points.push([time, sum, bucket]);
        else if (points.length > 1) points[points.length - 1][1] = sum;
      };
      for (const part of span.parts) {
        const total = amount(res.buckets[part.bucket]) ?? 0;
        // Rounding the running share keeps whole bytes, and the parts add up exactly.
        sum += Math.round(total * part.shareTo) - Math.round(total * part.shareFrom);
        add(part.to, part.bucket);
      }
      add(span.to, -1);
      return points;
    })
  );
}

/** A part of the visible window without a line to snap to. */
export interface HoverBand extends TrendPeriod {
  /** "blank": the instance ran, or nothing was recorded, but there are no values. */
  kind: "stopped" | "blank";
  /** A line ends at `from` / begins at `to`, so that edge has values to show. */
  left: boolean;
  right: boolean;
  /** When set, the whole band refers to this moment: the first value after it. */
  shows?: number;
}

export function hoverBands(
  res: GeometryInput,
  spans: RunningSpan[],
  lines: LineGeometry[],
  window: TrendPeriod
): HoverBand[] {
  const starts = new Set<number>();
  const ends = new Set<number>();
  for (const line of lines) {
    for (const segment of line.segments) {
      if (!segment) continue;
      starts.add(segment[0][0]);
      ends.add(segment[segment.length - 1][0]);
    }
  }
  const bands: HoverBand[] = res.stoppedPeriods.map((p) => ({
    kind: "stopped",
    from: p.from,
    to: p.to,
    left: p.from >= window.from && ends.has(p.from),
    right: p.to <= window.to && starts.has(p.to)
  }));
  // Without these, the pointer would snap to a stopped period however far away.
  spans.forEach((span, i) => {
    if (lines.some((line) => line.segments[i])) return;
    bands.push({ kind: "blank", from: span.from, to: span.to, left: false, right: false });
  });
  if (res.recordingSince > res.from) {
    const first = Math.min(...starts);
    bands.push({
      kind: "blank",
      from: res.from,
      to: Math.min(res.recordingSince, res.to),
      left: false,
      right: false,
      shows: first <= window.to ? first : undefined
    });
  }
  return bands
    .map((b) => ({ ...b, from: Math.max(b.from, window.from), to: Math.min(b.to, window.to) }))
    .filter((b) => b.to > b.from);
}

/** At most this far from an edge, a stopped period shows the values at that edge. */
const EDGE_PX = 24;
/** And at most this share of the stopped period, from each side. */
const EDGE_SHARE = 0.4;

/** The moment a pointer at `time` refers to (spec "Hover Around Stopped Periods"). */
export function hoverTime(time: number, bands: HoverBand[], msPerPixel: number): number {
  const band = bands.find((b) => time >= b.from && time <= b.to);
  if (!band) return time;
  if (band.shows !== undefined) return band.shows;
  const { from, to, left, right } = band;
  const width = to - from;
  const near =
    width < EDGE_PX * msPerPixel ? width : Math.min(EDGE_PX * msPerPixel, width * EDGE_SHARE);
  const toLeft = left && time - from <= near ? time - from : Infinity;
  const toRight = right && to - time <= near ? to - time : Infinity;
  if (toLeft === Infinity && toRight === Infinity) return time;
  return toLeft <= toRight ? from : to;
}

const HELPER_POINTS = 1000;

/**
 * Times inside the bands, one thousandth of the window apart and so at most 1,000
 * in all. An invisible series on them lets the crosshair follow the pointer.
 */
export function helperTimes(bands: HoverBand[], window: TrendPeriod): number[] {
  const step = (window.to - window.from) / HELPER_POINTS;
  const times: number[] = [];
  for (const b of bands) {
    if (b.shows !== undefined) continue;
    const n = Math.floor((b.to - b.from) / step);
    for (let i = 0; i < n; i++) times.push(b.from + ((i + 0.5) * (b.to - b.from)) / n);
  }
  return times.slice(0, HELPER_POINTS);
}
