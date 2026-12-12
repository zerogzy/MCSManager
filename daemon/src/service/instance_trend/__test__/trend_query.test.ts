import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MINUTE_MS } from "../trend_collector";
import { normalizeTrendQuery, queryTrend, TrendQueryError, TREND_RETENTION_MS } from "../trend_query";
import { TrendRow, TrendStore } from "../trend_store";

const UUID = "a".repeat(32);
const HOUR = 60 * MINUTE_MS;
// A UTC day boundary, so bucket alignment is easy to read.
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

function row(ts: number, partial: Partial<TrendRow> = {}): TrendRow {
  return {
    instanceUuid: UUID,
    ts,
    seconds: 60,
    cpu: 100,
    memPct: 40,
    memBytes: 1e9,
    memLimit: 2.5e9,
    rx: 600,
    tx: 1200,
    rxTotal: 0,
    txTotal: 0,
    containerId: "c0ffee012345",
    ...partial
  };
}

/** Rows for every minute in [from, to), except those in `skip`. */
function minutes(from: number, to: number, skip: (ts: number) => boolean = () => false) {
  const rows: TrendRow[] = [];
  for (let ts = from; ts < to; ts += MINUTE_MS) if (!skip(ts)) rows.push(row(ts));
  return rows;
}

describe("normalizeTrendQuery", () => {
  const ok = { from: NOW - 6 * HOUR, to: NOW, bucketMinutes: 1 };
  const bad = (input: object, message: RegExp) =>
    expect(() => normalizeTrendQuery({ ...ok, ...input }, NOW)).toThrow(message);

  it("accepts a valid range", () => {
    expect(normalizeTrendQuery(ok, NOW)).toEqual(ok);
  });
  it("rejects non-integers", () => {
    bad({ from: "1" }, /integers/);
    bad({ to: 1.5 }, /integers/);
    bad({ bucketMinutes: undefined }, /integers/);
  });
  it("rejects a bucket size outside 1, 5, 30, 120", () => {
    bad({ bucketMinutes: 10 }, /one of/);
  });
  it("rejects a start that is not before the end", () => {
    bad({ from: NOW, to: NOW - HOUR }, /earlier/);
    bad({ from: NOW - HOUR, to: NOW - HOUR }, /earlier/);
  });
  it("rejects a start more than 30 days ago and clamps a start just past it", () => {
    bad({ from: NOW - TREND_RETENTION_MS - 11 * MINUTE_MS, bucketMinutes: 30 }, /30 days/);
    const q = normalizeTrendQuery(
      { from: NOW - TREND_RETENTION_MS - 2_000, to: NOW, bucketMinutes: 30 },
      NOW
    );
    expect(q.from).toBe(NOW - TREND_RETENTION_MS);
  });
  it("clamps the end to now and rejects a future-only range", () => {
    expect(normalizeTrendQuery({ ...ok, to: NOW + HOUR }, NOW).to).toBe(NOW);
    bad({ from: NOW + HOUR, to: NOW + 2 * HOUR }, /current time/);
  });
  it("rejects more than 2,000 buckets", () => {
    bad({ from: NOW - 7 * 24 * HOUR, bucketMinutes: 1 }, /2000 buckets/);
    expect(() =>
      normalizeTrendQuery({ from: NOW - 30 * 24 * HOUR, to: NOW, bucketMinutes: 30 }, NOW)
    ).not.toThrow();
  });
  it("throws TrendQueryError", () => {
    expect(() => normalizeTrendQuery({ ...ok, bucketMinutes: 2 }, NOW)).toThrow(TrendQueryError);
  });
});

describe("queryTrend", () => {
  let dir: string;
  let store: TrendStore;
  const query = (from: number, to: number, bucketMinutes: number, recordingStartedAt = 0) =>
    queryTrend(store.database!, UUID, { from, to, bucketMinutes }, {
      now: NOW,
      recordingStartedAt,
      createdAt: 0
    });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-trend-query-"));
    store = new TrendStore(path.join(dir, "trend.db"), { error: () => {}, warn: () => {} });
    store.open();
  });
  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("sums traffic and averages CPU and memory per bucket", () => {
    store.upsertRows([
      row(NOW - 10 * MINUTE_MS, { cpu: 100, memPct: 10, rx: 100, seconds: 60 }),
      row(NOW - 9 * MINUTE_MS, { cpu: 300, memPct: 30, rx: 200, seconds: 58 }),
      row(NOW - 8 * MINUTE_MS, { cpu: 50, rx: null, tx: null, seconds: 60 }),
      row(NOW - 5 * MINUTE_MS, { cpu: 10, memPct: 50, rx: 5 })
    ]);
    const r = query(NOW - HOUR, NOW, 5);
    expect(r.buckets).toHaveLength(2);
    const [first, second] = r.buckets;
    expect(first.t).toBe(NOW - 10 * MINUTE_MS);
    expect(first.minutes).toBe(3);
    expect(first.rx).toBe(300);
    expect(first.seconds).toBe(118); // the minute without network statistics is left out
    expect(first.cpu).toBe(150);
    expect(first.mem).toBeCloseTo(26.667, 2);
    expect(second).toMatchObject({ t: NOW - 5 * MINUTE_MS, minutes: 1, rx: 5, cpu: 10, mem: 50 });
  });

  it("returns null traffic for a bucket without network statistics", () => {
    store.upsertRows([row(NOW - 2 * MINUTE_MS, { rx: null, tx: null })]);
    const [b] = query(NOW - HOUR, NOW, 1).buckets;
    expect(b.rx).toBeNull();
    expect(b.tx).toBeNull();
    expect(b.seconds).toBe(0);
  });

  it("24 hours in 5-minute buckets", () => {
    store.upsertRows(minutes(NOW - 24 * HOUR, NOW));
    const r = query(NOW - 24 * HOUR, NOW, 5);
    expect(r.buckets).toHaveLength(288);
    expect(r.buckets.every((b) => b.minutes === 5 && b.rx === 3000 && b.seconds === 300)).toBe(
      true
    );
    expect(r.stoppedPeriods).toEqual([]);
  });

  it("does not report a 1-minute gap", () => {
    const missing = NOW - 30 * MINUTE_MS;
    store.upsertRows(minutes(NOW - HOUR, NOW - MINUTE_MS, (ts) => ts === missing));
    expect(query(NOW - HOUR, NOW, 1).stoppedPeriods).toEqual([]);
  });

  it("does not report a 2-minute gap but reports a 3-minute one", () => {
    const two = (ts: number) => ts >= NOW - 40 * MINUTE_MS && ts < NOW - 38 * MINUTE_MS;
    store.upsertRows(minutes(NOW - HOUR, NOW - MINUTE_MS, two));
    expect(query(NOW - HOUR, NOW, 1).stoppedPeriods).toEqual([]);
    store.deleteInstance(UUID);
    const three = (ts: number) => ts >= NOW - 40 * MINUTE_MS && ts < NOW - 37 * MINUTE_MS;
    store.upsertRows(minutes(NOW - HOUR, NOW - MINUTE_MS, three));
    expect(query(NOW - HOUR, NOW, 1).stoppedPeriods).toEqual([
      { from: NOW - 40 * MINUTE_MS, to: NOW - 37 * MINUTE_MS }
    ]);
  });

  it("reports a 20-minute gap, also at coarse buckets", () => {
    const gap = (ts: number) => ts >= NOW - 50 * MINUTE_MS && ts < NOW - 30 * MINUTE_MS;
    store.upsertRows(minutes(NOW - 2 * HOUR, NOW - MINUTE_MS, gap));
    const expected = [{ from: NOW - 50 * MINUTE_MS, to: NOW - 30 * MINUTE_MS }];
    expect(query(NOW - 2 * HOUR, NOW, 1).stoppedPeriods).toEqual(expected);
    expect(query(NOW - 2 * HOUR, NOW, 120).stoppedPeriods).toEqual(expected);
  });

  it("counts the row just before the range, so a stop that began earlier is found", () => {
    store.upsertRows([row(NOW - 3 * HOUR), ...minutes(NOW - 30 * MINUTE_MS, NOW - MINUTE_MS)]);
    expect(query(NOW - HOUR, NOW, 1).stoppedPeriods).toEqual([
      { from: NOW - HOUR, to: NOW - 30 * MINUTE_MS }
    ]);
  });

  it("reports a stop at the end of the range, but not the newest unwritten minute", () => {
    store.upsertRows(minutes(NOW - HOUR, NOW - 20 * MINUTE_MS));
    expect(query(NOW - HOUR, NOW, 1).stoppedPeriods).toEqual([
      { from: NOW - 20 * MINUTE_MS, to: NOW }
    ]);
    store.upsertRows(minutes(NOW - 20 * MINUTE_MS, NOW - MINUTE_MS));
    expect(query(NOW - HOUR, NOW + 30_000, 1).stoppedPeriods).toEqual([]);
  });

  it("does not mark time before recording began as stopped", () => {
    const recordingStartedAt = NOW - 3 * HOUR;
    store.upsertRows(minutes(NOW - 2 * HOUR, NOW - MINUTE_MS));
    const r = query(NOW - 6 * HOUR, NOW, 1, recordingStartedAt);
    expect(r.recordingSince).toBe(recordingStartedAt);
    // Not running between the start of recording and the first row.
    expect(r.stoppedPeriods).toEqual([{ from: NOW - 3 * HOUR, to: NOW - 2 * HOUR }]);
  });

  it("reports the whole range as stopped when an instance never ran in it", () => {
    expect(query(NOW - HOUR, NOW, 1).stoppedPeriods).toEqual([{ from: NOW - HOUR, to: NOW }]);
  });

  it("recordingSince uses the instance creation time when it is later", () => {
    const createdAt = NOW - 2 * HOUR;
    const r = queryTrend(store.database!, UUID, { from: NOW - 6 * HOUR, to: NOW, bucketMinutes: 1 }, {
      now: NOW,
      recordingStartedAt: NOW - 10 * HOUR,
      createdAt
    });
    expect(r.recordingSince).toBe(createdAt);
    expect(r.stoppedPeriods).toEqual([{ from: createdAt, to: NOW }]);
  });

  it("returns only the requested instance", () => {
    store.upsertRows([row(NOW - 2 * MINUTE_MS, { instanceUuid: "b".repeat(32) })]);
    expect(query(NOW - HOUR, NOW, 1).buckets).toEqual([]);
  });
});
