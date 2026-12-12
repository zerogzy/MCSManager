import { DatabaseSync } from "node:sqlite";
import { MINUTE_MS } from "./trend_collector";

export const TREND_BUCKET_MINUTES = [1, 5, 30, 120] as const;
export const TREND_RETENTION_MS = 30 * 24 * 60 * MINUTE_MS;
export const TREND_MAX_BUCKETS = 2000;
/** Gaps up to this long are continuous data (spec "Short Collection Gaps Are Ignored"). */
export const TREND_GAP_MS = 2 * MINUTE_MS;
/** Slack for a `from` computed as "30 days ago" on the client a moment earlier. */
const FROM_TOLERANCE_MS = 10 * MINUTE_MS;

export interface TrendBucket {
  /** Bucket start, aligned to a UTC multiple of the bucket size. */
  t: number;
  /** Minutes with data in the bucket. */
  minutes: number;
  /** Summed bytes; null when no minute in the bucket had network statistics. */
  rx: number | null;
  tx: number | null;
  /** Seconds covered by the minutes with traffic, for the average speed. */
  seconds: number;
  cpu: number;
  mem: number;
}

export interface TrendPeriod {
  from: number;
  to: number;
}

export interface TrendQueryResult {
  from: number;
  to: number;
  bucketMinutes: number;
  buckets: TrendBucket[];
  stoppedPeriods: TrendPeriod[];
  recordingSince: number;
}

export class TrendQueryError extends Error {}

export interface TrendQueryInput {
  from: unknown;
  to: unknown;
  bucketMinutes: unknown;
}

/** Validates and normalizes a query. Throws TrendQueryError on invalid input. */
export function normalizeTrendQuery(input: TrendQueryInput, now: number) {
  const { from, to, bucketMinutes } = input;
  if (!Number.isInteger(from) || !Number.isInteger(to) || !Number.isInteger(bucketMinutes)) {
    throw new TrendQueryError("from, to and bucketMinutes must be integers");
  }
  if (!(TREND_BUCKET_MINUTES as readonly number[]).includes(bucketMinutes as number)) {
    throw new TrendQueryError("bucketMinutes must be one of 1, 5, 30 or 120");
  }
  let start = from as number;
  let end = to as number;
  if (start >= end) throw new TrendQueryError("from must be earlier than to");
  const earliest = now - TREND_RETENTION_MS;
  if (start < earliest - FROM_TOLERANCE_MS) {
    throw new TrendQueryError("from must lie within the last 30 days");
  }
  start = Math.max(start, earliest);
  end = Math.min(end, now);
  if (start >= end) throw new TrendQueryError("from must be earlier than the current time");
  const bucketMs = (bucketMinutes as number) * MINUTE_MS;
  const firstBucket = start - (start % bucketMs);
  if (Math.ceil((end - firstBucket) / bucketMs) > TREND_MAX_BUCKETS) {
    throw new TrendQueryError(`the range holds more than ${TREND_MAX_BUCKETS} buckets`);
  }
  return { from: start, to: end, bucketMinutes: bucketMinutes as number };
}

/**
 * Reads one instance's history (design.md §3). `recordingSince` is the later
 * of the store's first start and the instance's creation time.
 */
export function queryTrend(
  db: DatabaseSync,
  instanceUuid: string,
  input: TrendQueryInput,
  opts: { now: number; recordingStartedAt: number; createdAt: number }
): TrendQueryResult {
  const q = normalizeTrendQuery(input, opts.now);
  const bucketMs = q.bucketMinutes * MINUTE_MS;
  const recordingSince = Math.max(opts.recordingStartedAt, opts.createdAt || 0);

  const buckets = (
    db
      .prepare(
        `SELECT ts - (ts % ?) AS t,
                COUNT(*) AS minutes,
                SUM(rx) AS rx,
                SUM(tx) AS tx,
                SUM(CASE WHEN rx IS NOT NULL THEN seconds ELSE 0 END) AS seconds,
                AVG(cpu) AS cpu,
                AVG(mem_pct) AS mem
         FROM samples
         WHERE instance_uuid = ? AND ts >= ? AND ts < ?
         GROUP BY t ORDER BY t`
      )
      .all(bucketMs, instanceUuid, q.from, q.to) as Record<string, unknown>[]
  ).map((r) => ({
    t: Number(r.t),
    minutes: Number(r.minutes),
    rx: r.rx === null ? null : Number(r.rx),
    tx: r.tx === null ? null : Number(r.tx),
    seconds: Number(r.seconds ?? 0),
    cpu: Number(r.cpu ?? 0),
    mem: Number(r.mem ?? 0)
  }));

  const stoppedPeriods = findStoppedPeriods(db, instanceUuid, q.from, q.to, recordingSince);
  return { ...q, buckets, stoppedPeriods, recordingSince };
}

/**
 * Periods without rows longer than TREND_GAP_MS inside [from, to), clipped to
 * the range. The row just before `from` counts, so a stop that began before
 * the range is found. Time before recording began is not a stopped period.
 */
function findStoppedPeriods(
  db: DatabaseSync,
  instanceUuid: string,
  from: number,
  to: number,
  recordingSince: number
): TrendPeriod[] {
  const before = db
    .prepare("SELECT MAX(ts) AS ts FROM samples WHERE instance_uuid = ? AND ts < ?")
    .get(instanceUuid, from) as { ts: number | null };
  const gaps = db
    .prepare(
      `SELECT prev, ts FROM (
         SELECT ts, LAG(ts) OVER (ORDER BY ts) AS prev
         FROM samples WHERE instance_uuid = ? AND ts >= ? AND ts < ?
       ) WHERE prev IS NOT NULL AND ts - prev > ?`
    )
    .all(instanceUuid, before.ts ?? from, to, MINUTE_MS + TREND_GAP_MS) as {
    prev: number;
    ts: number;
  }[];
  const edges = db
    .prepare(
      "SELECT MIN(ts) AS first, MAX(ts) AS last FROM samples WHERE instance_uuid = ? AND ts >= ? AND ts < ?"
    )
    .get(instanceUuid, from, to) as { first: number | null; last: number | null };

  const periods: TrendPeriod[] = [];
  const add = (start: number, end: number) => {
    const s = Math.max(start, from, recordingSince);
    const e = Math.min(end, to);
    if (e - s > TREND_GAP_MS) periods.push({ from: s, to: e });
  };

  // Leading gap: no earlier row, so the instance was not running from the
  // start of recording (or of the range) until its first row.
  // With an earlier row, the LAG query (which starts at that row) finds it.
  if (before.ts === null || before.ts === undefined) {
    add(from, edges.first ?? to);
  } else if (edges.first === null) {
    add(Number(before.ts) + MINUTE_MS, to);
  }
  for (const g of gaps) add(Number(g.prev) + MINUTE_MS, Number(g.ts));
  // Trailing gap: the instance stopped after its last row.
  if (edges.last !== null) add(Number(edges.last) + MINUTE_MS, to);
  return periods;
}
