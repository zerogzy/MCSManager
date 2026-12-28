import { describe, expect, it } from "vitest";
import { TrendCache } from "../trendCache";
import { fakeTrendNode, MIN, rxOf, type FakeNodeOptions } from "./fakeTrendNode";

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0) + 17_345;

function setup(opts: Partial<FakeNodeOptions> = {}) {
  let time = NOW;
  const now = opts.now ?? (() => time);
  const node = fakeTrendNode({ ...opts, now });
  const cache = new TrendCache(() => time);
  const load = (from: number, to: number, bucket = 1) => {
    const asked = { from, to, at: time };
    const res = node({ from, to, bucket });
    cache.add(res, asked);
    return res;
  };
  return { cache, node, load, wait: (ms: number) => (time += ms) };
}

const sum = (buckets: { rx: number | null }[]) => buckets.reduce((n, b) => n + (b.rx ?? 0), 0);

describe("TrendCache.slice", () => {
  // Stops of 3 to 200 minutes, in an irregular pattern.
  const running = (ts: number) => {
    const m = ts / MIN;
    return m % 611 > 200 && m % 97 > 4 && m % 53 > 1;
  };

  it("with 1-minute buckets, equals a request for the same window, wherever it lies", () => {
    const { cache, node, load } = setup({ running });
    // Three responses that share a few minutes, added out of order.
    load(NOW - 6 * HOUR, NOW);
    load(NOW - 30 * HOUR, NOW - 17 * HOUR);
    load(NOW - 18 * HOUR, NOW - 6 * HOUR + 4 * MIN);
    for (let i = 0; i < 300; i++) {
      const to = NOW - i * 4.37 * MIN;
      const window = { from: to - (i % 7) * 30 * MIN - 15 * MIN, to };
      const expected = node({ from: Math.floor(window.from), to: Math.floor(to), bucket: 1 });
      expect(cache.slice(window, 1)).toEqual(expected);
    }
  });

  it("with larger buckets, is close to a request, and exact inside the edges", () => {
    const { cache, node, load } = setup({ running });
    load(NOW - DAY, NOW, 5);
    load(NOW - 3 * DAY, NOW - DAY + 10 * MIN, 5);
    for (let i = 0; i < 100; i++) {
      const to = Math.floor(NOW - i * 17.3 * MIN);
      const from = to - DAY;
      const cut = cache.slice({ from, to }, 5)!;
      const exact = node({ from, to, bucket: 5 });
      const inner = (r: typeof cut) => r.buckets.filter((b) => b.t >= from && b.t + 5 * MIN <= to);
      expect(inner(cut)).toEqual(inner(exact));
      expect(cut.stoppedPeriods).toEqual(exact.stoppedPeriods);
      // Only the two cut buckets are estimates: never off by more than one minute's worth each.
      expect(Math.abs(sum(cut.buckets) - sum(exact.buckets))).toBeLessThan(2 * rxOf(52 * MIN));
    }
  });

  it("counts a cut bucket by its recorded minutes inside the window", () => {
    // Runs only in the first hour of each two-hour bucket.
    const { cache, load } = setup({ running: (ts) => (ts / MIN) % 120 < 60 });
    const t = Math.floor(NOW / (2 * HOUR)) * 2 * HOUR - DAY;
    load(NOW - 20 * DAY, NOW, 120);
    const whole = cache.slice({ from: t, to: t + 10 * DAY }, 120)!.buckets[0];
    const from = (offset: number) => cache.slice({ from: t + offset, to: NOW }, 120)!.buckets[0];
    expect(whole).toMatchObject({ t, minutes: 60 });
    // Three quarters of the running hour, not of the two hours.
    expect(from(15 * MIN)).toMatchObject({ t, minutes: 45, cpu: whole.cpu });
    expect(from(15 * MIN).rx).toBeCloseTo(whole.rx! * 0.75, 6);
    expect(from(15 * MIN).rx! / from(15 * MIN).seconds).toBeCloseTo(whole.rx! / whole.seconds, 6);
    // Nothing of it ran inside the window.
    expect(from(90 * MIN).t).toBe(t + 2 * HOUR);
  });

  it("joins a stop that several responses each saw a part of", () => {
    const stop = { from: NOW - 5 * HOUR - 17_345, to: NOW - HOUR - 17_345 };
    const { cache, load } = setup({ running: (ts) => ts < stop.from || ts >= stop.to });
    load(NOW - 2 * HOUR, NOW);
    load(NOW - 8 * HOUR, NOW - 4 * HOUR);
    expect(cache.slice({ from: NOW - 8 * HOUR, to: NOW }, 1)!.to).not.toBe(NOW); // still apart
    load(NOW - 4 * HOUR - 5 * MIN, NOW - 2 * HOUR + 5 * MIN);
    expect(cache.slice({ from: NOW - 8 * HOUR, to: NOW }, 1)!.stoppedPeriods).toEqual([stop]);
  });

  it("keeps the time before recording began", () => {
    const recordingSince = NOW - 3 * HOUR;
    const { cache, node, load } = setup({ recordingSince });
    load(NOW - 6 * HOUR, NOW);
    const window = { from: NOW - 5 * HOUR, to: NOW - HOUR };
    expect(cache.slice(window, 1)).toEqual(node({ ...window, bucket: 1 }));
    expect(cache.slice(window, 1)!.recordingSince).toBe(recordingSince);
  });

  it("replaces the newest minutes once they are recorded", () => {
    const { cache, node, load, wait } = setup();
    load(NOW - HOUR, NOW);
    wait(10 * MIN);
    const now = NOW + 10 * MIN;
    load(NOW - 5 * MIN, now);
    const window = { from: NOW - HOUR, to: now };
    expect(cache.slice(window, 1)).toEqual(node({ ...window, bucket: 1 }));
  });

  it("goes on to the current time for a short while, a stop too", () => {
    const running = setup();
    running.load(NOW - HOUR, NOW);
    running.wait(MIN);
    expect(running.cache.slice({ from: NOW - HOUR, to: NOW + MIN }, 1)!.to).toBe(NOW + MIN);
    running.wait(MIN);
    expect(running.cache.slice({ from: NOW - HOUR, to: NOW + 2 * MIN }, 1)!.to).toBe(NOW);

    const stopped = setup({ running: (ts) => ts < NOW - 30 * MIN });
    stopped.load(NOW - HOUR, NOW);
    stopped.wait(MIN);
    const { stoppedPeriods } = stopped.cache.slice({ from: NOW - HOUR, to: NOW + MIN }, 1)!;
    expect(stoppedPeriods[0].to).toBe(NOW + MIN);
  });

  it("prefers larger buckets that cover the window over a blank part, never smaller ones", () => {
    const { cache, load } = setup();
    load(NOW - 7 * DAY, NOW, 30);
    load(NOW - 6 * HOUR, NOW, 1);
    const size = (from: number, bucket: number) =>
      cache.slice({ from, to: from + 5 * HOUR }, bucket)?.bucketMinutes;
    expect(size(NOW - 5 * HOUR, 1)).toBe(1);
    expect(size(NOW - 9 * HOUR, 1)).toBe(30);
    expect(size(NOW - 5 * HOUR, 120)).toBeUndefined();
  });

  it("does not grow with what lies outside the window", () => {
    const { cache, load } = setup();
    load(NOW - 24 * HOUR, NOW);
    expect(cache.slice({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR }, 1)!.buckets).toHaveLength(360);
  });
});

describe("TrendCache.missing", () => {
  const window = { from: NOW - 6 * HOUR, to: NOW };

  it("asks for two widths beside the window, and for nothing while one width is loaded", () => {
    const { cache, load } = setup();
    load(window.from, window.to);
    const range = cache.missing(window, 1, false)!;
    expect(range.visible).toBe(false);
    expect(range.from).toBeLessThanOrEqual(NOW - 18 * HOUR);
    expect(range.from).toBeGreaterThan(NOW - 18 * HOUR - 5 * MIN);
    // Only what is missing, plus a few minutes.
    expect(range.to).toBeLessThan(window.from + 6 * MIN);
    load(range.from, range.to);
    expect(cache.missing(window, 1, false)).toBeUndefined();
    const dragged = (ms: number) => ({ from: window.from - ms, to: window.to - ms });
    expect(cache.missing(dragged(5.9 * HOUR), 1, false)).toBeUndefined();
    expect(cache.missing(dragged(6.1 * HOUR), 1, false)).toMatchObject({ visible: false });
    expect(cache.missing(dragged(13 * HOUR), 1, false)).toMatchObject({ visible: true });
  });

  it("starts with the side of the drag", () => {
    const { cache, load } = setup();
    const middle = { from: NOW - 5 * DAY, to: NOW - 5 * DAY + 6 * HOUR };
    load(middle.from, middle.to);
    expect(cache.missing(middle, 1, false)!.to).toBeLessThan(middle.to);
    expect(cache.missing(middle, 1, true)!.from).toBeGreaterThan(middle.from);
  });

  it("stays within 30 days and the current time, and is then satisfied", () => {
    const { cache, load } = setup();
    for (const [from, to, bucket] of [
      [NOW - 30 * DAY, NOW - 30 * DAY + 6 * HOUR, 1],
      [NOW - 30 * DAY, NOW, 120],
      [NOW - 7 * DAY, NOW, 30]
    ]) {
      load(from, to, bucket);
      for (let i = 0; i < 2; i++) {
        const range = cache.missing({ from, to }, bucket, true);
        if (!range) break;
        load(range.from, range.to, bucket); // the fake node rejects a range out of bounds
      }
      expect(cache.missing({ from, to }, bucket, true)).toBeUndefined();
    }
  });

  it("never asks for more than 2,000 buckets, even with nothing loaded", () => {
    for (const [width, bucket] of [
      [6 * HOUR, 1],
      [DAY, 5],
      [7 * DAY, 30],
      [15 * MIN, 1]
    ]) {
      const { cache, load } = setup();
      const from = NOW - 15 * DAY;
      const range = cache.missing({ from, to: from + width }, bucket, true)!;
      load(range.from, range.to, bucket); // the fake node rejects more
      expect(cache.missing({ from, to: from + width }, bucket, true)).toBeUndefined();
    }
  });

  it("asks for the newest minutes again once they are out of date", () => {
    const { cache, load, wait } = setup();
    load(NOW - DAY, NOW);
    wait(MIN);
    expect(cache.missing({ from: NOW - HOUR, to: NOW }, 1, true)).toBeUndefined();
    wait(MIN);
    const range = cache.missing({ from: NOW - HOUR, to: NOW }, 1, true)!;
    expect(range.to).toBe(NOW + 2 * MIN);
    expect(range.from).toBeGreaterThan(NOW - 10 * MIN);
  });

  it.each([-5 * MIN, 5 * MIN])("a node clock that differs by %d ms ends in no request", (skew) => {
    const { cache, load } = setup({ now: () => NOW + skew });
    const all = { from: NOW - 30 * DAY, to: NOW };
    load(all.from, all.to, 120);
    expect(cache.missing(all, 120, true)).toBeUndefined();
  });
});
