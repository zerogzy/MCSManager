import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, type EffectScope } from "vue";

const execute = vi.hoisted(() => vi.fn());
vi.mock("@/services/apis/instanceTrend", () => ({
  instanceTrendHistory: () => ({ execute })
}));

import { fakeTrendNode, MIN } from "@/tools/__test__/fakeTrendNode";
import { useTrendPreload, type TrendPreload } from "../useTrendPreload";

const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 11, 12, 0, 17);
const LATENCY = 400;
const range = { from: NOW - 6 * HOUR, to: NOW };
const node = fakeTrendNode({ now: () => Date.now() });

let scope: EffectScope;
let preload: TrendPreload;
let running = 0;
let mostRunning = 0;

/** The page's own request for the exact range. */
const loadExact = (w: { from: number; to: number }) =>
  preload.add(node({ ...w, bucket: 1 }), { ...w, at: Date.now() });
const settle = () => vi.advanceTimersByTimeAsync(5 * LATENCY);
const calls = () => execute.mock.calls.map((c) => c[0].params);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  execute.mockReset();
  running = mostRunning = 0;
  execute.mockImplementation(async ({ params }) => {
    mostRunning = Math.max(mostRunning, ++running);
    await new Promise((r) => setTimeout(r, LATENCY));
    running--;
    return { value: node(params) };
  });
  scope = effectScope();
  preload = scope.run(() =>
    useTrendPreload(
      () => "d1",
      () => "u1"
    )
  )!;
});
afterEach(() => {
  scope.stop();
  vi.useRealTimers();
});

/** Moves the window at a steady speed (widths per second); returns the frames with a blank part. */
async function drag(widths: number, speed: number, start = range) {
  let blank = 0;
  const width = start.to - start.from;
  const frames = Math.round((widths / speed) * 60);
  for (let i = 1; i <= frames; i++) {
    const shift = (i / frames) * widths * width;
    const w = { from: start.from - shift, to: start.to - shift };
    preload.want("range", w);
    const shown = preload.slice(w);
    if (!shown || shown.from > w.from || shown.to < Math.floor(w.to)) blank++;
    await vi.advanceTimersByTimeAsync(1000 / 60);
  }
  return blank;
}

describe("useTrendPreload", () => {
  it("a range that ends now needs one more request, a range in the middle two", async () => {
    loadExact(range);
    preload.want("range", range);
    await settle();
    expect(calls()).toHaveLength(1);

    const middle = { from: NOW - 96 * HOUR, to: NOW - 90 * HOUR };
    loadExact(middle);
    preload.want("range", middle);
    await settle();
    expect(calls()).toHaveLength(3);
    expect(mostRunning).toBe(1);
  });

  it("drags at a normal speed without a blank frame, one request at a time", async () => {
    loadExact(range);
    preload.want("range", range);
    await settle();
    expect(await drag(1, 1)).toBe(0);
    expect(calls().length).toBeLessThanOrEqual(2);
    await settle();
    const before = calls().length;
    const start = { from: range.from - 6 * HOUR, to: range.to - 6 * HOUR };
    expect(await drag(5, 1, start)).toBe(0);
    expect(calls().length - before).toBeLessThanOrEqual(5);
    expect(mostRunning).toBe(1);
  });

  it("asks for the next part during the drag, before the loaded one runs out", async () => {
    loadExact(range);
    preload.want("range", range);
    await settle();
    expect(calls()).toHaveLength(1);
    const at = (h: number) => ({ from: range.from - h * HOUR, to: range.to - h * HOUR });
    preload.want("range", at(5));
    expect(calls()).toHaveLength(1);
    preload.want("range", at(7)); // five hours are left
    expect(calls()).toHaveLength(2);
  });

  it("uses a late response although the window has moved on", async () => {
    loadExact(range);
    const at = (h: number) => ({ from: range.from - h * HOUR, to: range.to - h * HOUR });
    preload.want("range", at(1));
    preload.want("range", at(2));
    preload.want("range", at(3));
    expect(calls()).toHaveLength(1);
    const version = preload.version.value;
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(preload.version.value).toBe(version + 1);
    expect(preload.slice(at(3))!.from).toBe(at(3).from);
  });

  it("a window with a blank part goes before the margin of another", async () => {
    loadExact(range);
    preload.want("cpu", range); // in flight
    const far = { from: NOW - 400 * HOUR, to: NOW - 394 * HOUR };
    preload.want("range", far);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(calls()[1].from).toBeLessThan(far.from);
  });

  it("an auto-refresh needs no request of its own", async () => {
    loadExact(range);
    preload.want("range", range);
    await settle();
    execute.mockClear();
    for (let i = 1; i <= 10; i++) {
      await vi.advanceTimersByTimeAsync(MIN);
      preload.refresh();
      const next = { from: Date.now() - 6 * HOUR, to: Date.now() };
      loadExact(next);
      preload.want("range", next);
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("waits after a failure instead of asking on every move", async () => {
    execute.mockRejectedValue(new Error("offline"));
    loadExact(range);
    for (let i = 0; i < 60; i++) {
      preload.want("range", { from: range.from - i * MIN, to: range.to - i * MIN });
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(execute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    preload.refresh();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  describe("an answer that leaves the same part missing counts as a failure", () => {
    const SECONDS = 30;
    /** One request at once, then one per 5 seconds of waiting. */
    const LIMIT = 1 + SECONDS / 5;
    const answers: [string, (params: any) => unknown][] = [
      ["no content", () => undefined],
      ["an end long before the one asked for", (p) => node({ ...p, to: p.from + 2 * MIN })],
      ["another bucket size", (p) => node({ ...p, bucket: 120 })]
    ];
    const reply = (answer: (params: any) => unknown) =>
      execute.mockImplementation(async ({ params }) => {
        await new Promise((r) => setTimeout(r, 50));
        return { value: answer(params) };
      });

    it.each(answers)("at the current time: %s", async (_, answer) => {
      loadExact(range);
      preload.want("range", range);
      await settle();
      await vi.advanceTimersByTimeAsync(10 * MIN);
      execute.mockClear();
      reply(answer);
      for (let i = 0; i < SECONDS * 20; i++) {
        preload.refresh();
        preload.want("range", range);
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(execute.mock.calls.length).toBeGreaterThan(0);
      expect(execute.mock.calls.length).toBeLessThanOrEqual(LIMIT);
    });

    it.each(answers)("in a drag, which asks for another range each time: %s", async (_, answer) => {
      loadExact(range);
      reply(answer);
      for (let i = 0; i < SECONDS * 20; i++) {
        preload.want("range", { from: range.from - i * MIN, to: range.to - i * MIN });
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(execute.mock.calls.length).toBeLessThanOrEqual(LIMIT);
    });

    it.each([
      [20, 13],
      [30, 0]
    ])("nothing loaded, both ends at the limits: %d to %d days ago", async (from, to) => {
      const wide = { from: NOW - from * 24 * HOUR, to: NOW - to * 24 * HOUR };
      reply(() => undefined);
      for (let i = 0; i < SECONDS * 20; i++) {
        preload.refresh();
        preload.want("range", wide);
        await vi.advanceTimersByTimeAsync(50);
      }
      // Both ends of the range move with the clock.
      const [first, second] = calls();
      expect(second.from).toBeGreaterThan(first.from);
      expect(second.to).toBeGreaterThan(first.to);
      expect(calls().length).toBeLessThanOrEqual(LIMIT);
    });

    it("a helpful answer is followed by the other side at once", async () => {
      const middle = { from: NOW - 96 * HOUR, to: NOW - 90 * HOUR };
      loadExact(middle);
      preload.want("range", middle);
      await vi.advanceTimersByTimeAsync(LATENCY);
      expect(calls()).toHaveLength(2);
      expect(calls()[1].from).toBeGreaterThan(calls()[0].to);
    });

    it("loads on once the answers are complete again", async () => {
      loadExact(range);
      reply(() => undefined);
      preload.want("range", range);
      await vi.advanceTimersByTimeAsync(5_100);
      reply(node);
      preload.refresh();
      await settle();
      const earlier = { from: range.from - 6 * HOUR, to: range.to - 6 * HOUR };
      expect(preload.slice(earlier)!.from).toBe(earlier.from);
    });
  });

  it("stops when the page closes", async () => {
    loadExact(range);
    preload.want("range", range);
    const version = preload.version.value;
    scope.stop();
    await settle();
    expect(preload.version.value).toBe(version);
    expect(calls()).toHaveLength(1);
  });
});
