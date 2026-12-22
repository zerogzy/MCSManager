import { DatabaseSync } from "node:sqlite";
import { MINUTE_MS } from "./trend_collector";

export const TREND_BUCKET_MINUTES = [1, 5, 30, 120] as const;
export const TREND_RETENTION_MS = 30 * 24 * 60 * MINUTE_MS;
export const TREND_MAX_BUCKETS = 2000;
/** Gaps up to this long are continuous data (spec "Short Collection Gaps Are Ignored"). */
export const TREND_GAP_MS = 2 * MINUTE_MS;
/** Two neighbouring rows further apart than this have a stopped period between them. */
const STOP_DISTANCE_MS = MINUTE_MS + TREND_GAP_MS;
/**
 * The same limit for a row's own `seconds`, used when its predecessor was pruned.
 * Without a stopped period that is about 180 seconds at most, with one about 240
 * at least; half a minute keeps sampling jitter on the right side.
 */
const STOP_SECONDS = (STOP_DISTANCE_MS + MINUTE_MS / 2) / 1000;
/** Slack for a `from` computed as "30 days ago" on the client a moment earlier. */
const FROM_TOLERANCE_MS = 10 * MINUTE_MS;

export interface TrendBucket {
  /** Bucket start, aligned to a UTC multiple of the bucket size. */
  t: number;
  /** Minutes with data in the bucket. */
  minutes: number;
  /**
   * Summed bytes, without traffic that spans a stopped period; null when no
   * minute in the bucket had countable network statistics.
   */
  rx: number | null;
  tx: number | null;
  /** Seconds covered by the minutes with traffic, for the average speed. */
  seconds: number;
  cpu: number;
  mem: number;
  /** Average memory amount and the memory limit, in bytes. */
  memBytes: number;
  memLimit: number;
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

  // The newest row before the range tells whether the first row in it ends a gap.
  const before = db
    .prepare("SELECT MAX(ts) AS ts FROM samples WHERE instance_uuid = ? AND ts < ?")
    .get(instanceUuid, q.from) as { ts: number | null };
  const previousTs = before.ts ?? null;

  // The collector books everything a container moved during a gap on the first
  // row after it. `spans` marks those rows: the instance counts as stopped in
  // that time, so their traffic is left out. A new container's counter starts
  // at zero and holds only its own traffic, so it counts.
  const buckets = (
    db
      .prepare(
        `SELECT ts - (ts % ?) AS t,
                COUNT(*) AS minutes,
                SUM(CASE WHEN spans THEN NULL ELSE rx END) AS rx,
                SUM(CASE WHEN spans THEN NULL ELSE tx END) AS tx,
                SUM(CASE WHEN spans OR rx IS NULL THEN 0 ELSE seconds END) AS seconds,
                AVG(cpu) AS cpu,
                AVG(mem_pct) AS mem,
                AVG(mem_bytes) AS mem_bytes,
                MAX(mem_limit) AS mem_limit
         FROM (
           SELECT ts, seconds, rx, tx, cpu, mem_pct, mem_bytes, mem_limit,
                  COALESCE(
                    ts - LAG(ts) OVER w > ? AND container_id = LAG(container_id) OVER w,
                    seconds > ?
                  ) AS spans
           FROM samples
           WHERE instance_uuid = ? AND ts >= ? AND ts < ?
           WINDOW w AS (ORDER BY ts)
         )
         WHERE ts >= ?
         GROUP BY t ORDER BY t`
      )
      .all(
        bucketMs,
        STOP_DISTANCE_MS,
        STOP_SECONDS,
        instanceUuid,
        previousTs ?? q.from,
        q.to,
        q.from
      ) as Record<string, unknown>[]
  ).map((r) => ({
    t: Number(r.t),
    minutes: Number(r.minutes),
    rx: r.rx === null ? null : Number(r.rx),
    tx: r.tx === null ? null : Number(r.tx),
    seconds: Number(r.seconds ?? 0),
    cpu: Number(r.cpu ?? 0),
    mem: Number(r.mem ?? 0),
    memBytes: Number(r.mem_bytes ?? 0),
    memLimit: Number(r.mem_limit ?? 0)
  }));

  const stoppedPeriods = findStoppedPeriods(
    db,
    instanceUuid,
    q.from,
    q.to,
    recordingSince,
    previousTs
  );
  return { ...q, buckets, stoppedPeriods, recordingSince };
}

/**
 * Periods without rows longer than TREND_GAP_MS inside [from, to), clipped to
 * the range. `previousTs`, the row just before `from`, counts, so a stop that
 * began before the range is found. Time before recording began is not a stopped period.
 */
function findStoppedPeriods(
  db: DatabaseSync,
  instanceUuid: string,
  from: number,
  to: number,
  recordingSince: number,
  previousTs: number | null
): TrendPeriod[] {
  const gaps = db
    .prepare(
      `SELECT prev, ts FROM (
         SELECT ts, LAG(ts) OVER (ORDER BY ts) AS prev
         FROM samples WHERE instance_uuid = ? AND ts >= ? AND ts < ?
       ) WHERE prev IS NOT NULL AND ts - prev > ?`
    )
    .all(instanceUuid, previousTs ?? from, to, STOP_DISTANCE_MS) as {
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
  if (previousTs === null) {
    add(from, edges.first ?? to);
  } else if (edges.first === null) {
    add(previousTs + MINUTE_MS, to);
  }
  for (const g of gaps) add(Number(g.prev) + MINUTE_MS, Number(g.ts));
  // Trailing gap: the instance stopped after its last row.
  if (edges.last !== null) add(Number(edges.last) + MINUTE_MS, to);
  return periods;
}
