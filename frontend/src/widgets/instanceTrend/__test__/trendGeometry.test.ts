import type { TrendBucket, TrendPeriod } from "@/services/apis/instanceTrend";
import { describe, expect, it } from "vitest";
import {
  helperTimes,
  hoverBands,
  hoverTime,
  runningSpans,
  totalLine,
  valueLine,
  type HoverBand
} from "../trendGeometry";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = Date.UTC(2026, 11, 16);
const at = (h: number, m = 0) => DAY + h * HOUR + m * MIN;
// The spec's stop: 17:02 to 17:45.
const STOP = { from: at(17, 2), to: at(17, 45) };

/** History as the daemon returns it: one row per running minute, grouped into buckets. */
function history(
  from: number,
  to: number,
  bucketMinutes: number,
  stops: TrendPeriod[],
  opts: { recordingSince?: number; noNetwork?: (ts: number) => boolean } = {}
) {
  const recordingSince = opts.recordingSince ?? 0;
  const buckets = new Map<number, TrendBucket>();
  for (let ts = Math.ceil(from / MIN) * MIN; ts < to; ts += MIN) {
    if (ts + MIN <= recordingSince || stops.some((s) => ts >= s.from && ts < s.to)) continue;
    const t = ts - (ts % (bucketMinutes * MIN));
    const b = buckets.get(t) ?? {
      t,
      minutes: 0,
      rx: null,
      tx: null,
      seconds: 0,
      cpu: 50,
      mem: 40,
      memBytes: 1,
      memLimit: 2
    };
    b.minutes++;
    if (!opts.noNetwork?.(ts)) {
      b.rx = (b.rx ?? 0) + 1001;
      b.tx = (b.tx ?? 0) + 77;
      b.seconds += 60;
    }
    buckets.set(t, b);
  }
  return {
    from,
    to,
    bucketMinutes,
    buckets: [...buckets.values()],
    stoppedPeriods: stops,
    recordingSince
  };
}
type History = ReturnType<typeof history>;

const cpu = (h: History) => valueLine(h, runningSpans(h), (b) => b.cpu);
const speed = (h: History) =>
  valueLine(h, runningSpans(h), (b) => (b.rx === null ? null : b.rx / b.seconds));
const traffic = (h: History) => totalLine(h, runningSpans(h), (b) => b.rx);
const edges = (line: ReturnType<typeof cpu>) =>
  line.segments.map((s) => s && [s[0][0], s[s.length - 1][0]]);
const total = (h: History) => h.buckets.reduce((n, b) => n + (b.rx ?? 0), 0);
const lastValue = (line: ReturnType<typeof cpu>) => line.data[line.data.length - 1][1];

describe("trend line geometry", () => {
  for (const bucketMinutes of [1, 5, 30, 120]) {
    describe(`${bucketMinutes}-minute buckets`, () => {
      const h = history(at(0, 7), at(23, 11) + 23_456, bucketMinutes, [STOP]);

      it("every line ends at 17:02, starts again at 17:45 and reaches both ends", () => {
        for (const line of [cpu(h), speed(h), traffic(h)]) {
          expect(edges(line)).toEqual([
            [h.from, STOP.from],
            [STOP.to, h.to]
          ]);
        }
      });

      it("no point lies inside the stop, and the break sits on the last point before it", () => {
        for (const line of [cpu(h), speed(h), traffic(h)]) {
          expect(line.data.filter((p) => p[0] > STOP.from && p[0] < STOP.to)).toEqual([]);
          const breaks = line.data.filter((p) => p[1] === null);
          expect(breaks.map((p) => p[0])).toEqual([STOP.from]);
          expect(line.data.every((p, i) => i === 0 || p[0] >= line.data[i - 1][0])).toBe(true);
        }
      });

      it("one crossing joins the two edges, flat for traffic", () => {
        for (const line of [cpu(h), speed(h), traffic(h)]) {
          expect(line.crossings.map((p) => p[0])).toEqual([STOP.from, STOP.to]);
        }
        const [a, b] = traffic(h).crossings;
        expect(a[1]).toBe(b[1]);
      });

      it("traffic starts at zero and ends at the bucket total", () => {
        expect(traffic(h).data[0]).toEqual([h.from, 0, -1]);
        expect(lastValue(traffic(h))).toBe(total(h));
      });

      it("several stops, at both ends of the range and inside it", () => {
        const stops = [
          { from: at(0, 7), to: at(3, 1) },
          { from: at(9, 59), to: at(10, 3) },
          { from: at(10, 4), to: at(12, 33) },
          { from: at(21, 17), to: at(23, 11) }
        ];
        const many = history(at(0, 7), at(23, 11), bucketMinutes, stops);
        for (const line of [cpu(many), speed(many), traffic(many)]) {
          expect(edges(line)).toEqual([
            [at(3, 1), at(9, 59)],
            [at(10, 3), at(10, 4)],
            [at(12, 33), at(21, 17)]
          ]);
          // Nothing crosses the stops at the start and the end of the range.
          // Two pairs in one series, with a break between them.
          expect(line.crossings.map((p) => p[0])).toEqual([
            at(9, 59),
            at(10, 3),
            at(10, 3),
            at(10, 4),
            at(12, 33)
          ]);
          expect(line.crossings.map((p) => p[1] === null)).toEqual([
            false,
            false,
            true,
            false,
            false
          ]);
        }
        expect(traffic(many).data[0]).toEqual([at(3, 1), 0, -1]);
        expect(lastValue(traffic(many))).toBe(total(many));
      });

      it("recording that began inside the range", () => {
        const recordingSince = at(8, 20) + 12_345;
        const late = history(at(0), at(23, 11), bucketMinutes, [STOP], { recordingSince });
        for (const line of [cpu(late), traffic(late)]) {
          expect(edges(line)[0]).toEqual([recordingSince, STOP.from]);
        }
        expect(traffic(late).data[0][1]).toBe(0);
        expect(lastValue(traffic(late))).toBe(total(late));
      });
    });
  }

  it("a point sits in the middle of each bucket part and carries its bucket", () => {
    const h = history(at(17), at(18), 30, [STOP]);
    h.buckets[0].cpu = 10;
    h.buckets[1].cpu = 20;
    expect(cpu(h).data).toEqual([
      [at(17), 10, 0],
      [at(17, 1), 10, 0],
      [STOP.from, 10, 0],
      [STOP.from, null, -1],
      [STOP.to, 20, 1],
      [at(17, 52) + 30_000, 20, 1],
      [at(18), 20, 1]
    ]);
  });

  it("a span whose first minute has no speed begins with the nearest known speed", () => {
    const h = history(at(17), at(18), 1, [STOP], { noNetwork: (ts) => ts === STOP.to });
    h.buckets.find((b) => b.t === at(17, 46))!.rx = 6_000;
    const second = speed(h).segments[1]!;
    expect(second[0].slice(0, 2)).toEqual([STOP.to, 100]);
    expect(second[1].slice(0, 2)).toEqual([at(17, 46) + 30_000, 100]);
    expect(lastValue(traffic(h))).toBe(total(h));
  });

  it("a span without any known value draws nothing, and nothing crosses to it", () => {
    const h = history(at(17), at(18), 1, [STOP], { noNetwork: (ts) => ts >= STOP.to });
    expect(speed(h).segments[1]).toBeNull();
    expect(speed(h).crossings).toEqual([]);
    expect(cpu(h).crossings).toHaveLength(2);
  });

  it("a bucket outside every span still counts toward the total", () => {
    const bucket = { minutes: 1, tx: 0, seconds: 60, cpu: 1, mem: 1, memBytes: 1, memLimit: 1 };
    const h = {
      ...history(at(17), at(18), 1, [STOP]),
      buckets: [
        { ...bucket, t: at(17, 10), rx: 5 }, // nearest to the first span
        { ...bucket, t: at(17, 40), rx: 7 } // nearest to the second span
      ]
    };
    const line = traffic(h);
    expect(line.segments[0]![line.segments[0]!.length - 1].slice(0, 2)).toEqual([STOP.from, 5]);
    expect(line.segments[1]![0]).toEqual([STOP.to, 5, -1]);
    expect(lastValue(line)).toBe(12);
  });

  it("an instance that never ran in the range draws no line", () => {
    const h = history(at(17), at(18), 1, [{ from: at(17), to: at(18) }]);
    expect(traffic(h)).toEqual({ segments: [], data: [], crossings: [] });
  });
});

describe("hoverTime", () => {
  // One pixel is one minute; the band is 60 px wide unless stated otherwise.
  const band = (width: number, left = true, right = true): HoverBand[] => [
    { kind: "stopped", from: at(10), to: at(10) + width * MIN, left, right }
  ];
  const shown = (px: number, bands: HoverBand[]) =>
    (hoverTime(at(10) + px * MIN, bands, MIN) - at(10)) / MIN;

  it("a 60 px band: 24 px from each edge show that edge, the middle is not running", () => {
    expect([0, 1, 23, 24].map((px) => shown(px, band(60)))).toEqual([0, 0, 0, 0]);
    expect([25, 30, 35].map((px) => shown(px, band(60)))).toEqual([25, 30, 35]);
    expect([36, 59, 60].map((px) => shown(px, band(60)))).toEqual([60, 60, 60]);
  });

  it("at most 40% of the band from each edge", () => {
    expect([15, 17, 23, 25].map((px) => shown(px, band(40)))).toEqual([0, 17, 23, 40]);
  });

  it("a 15 px band always shows the nearer edge", () => {
    expect([0, 7, 8, 15].map((px) => shown(px, band(15)))).toEqual([0, 0, 15, 15]);
  });

  it("bands at the start and the end of the range have one edge", () => {
    expect([0, 10, 35, 36, 60].map((px) => shown(px, band(60, false, true)))).toEqual([
      0, 10, 35, 60, 60
    ]);
    expect([0, 24, 25, 60].map((px) => shown(px, band(60, true, false)))).toEqual([0, 0, 25, 60]);
    expect([0, 14].map((px) => shown(px, band(15, false, true)))).toEqual([15, 15]);
    expect(shown(7, band(15, false, false))).toBe(7);
  });

  it("outside every band the time is unchanged", () => {
    expect([-1, 61, 500].map((px) => shown(px, band(60)))).toEqual([-1, 61, 500]);
  });
});

describe("hoverBands and helperTimes", () => {
  const window = { from: at(0), to: at(24) };
  const bandsOf = (h: History, view = window, line = cpu) =>
    hoverBands(h, runningSpans(h), [line(h)], view);

  it("only edges with a line count; the ends of the range and of recording do not", () => {
    const stops = [
      { from: at(0), to: at(2) },
      { from: at(5), to: at(6) },
      { from: at(20), to: at(24) }
    ];
    expect(bandsOf(history(at(0), at(24), 5, stops)).map((b) => [b.left, b.right])).toEqual([
      [false, true],
      [true, true],
      [true, false]
    ]);
    const fresh = history(at(0), at(24), 5, [{ from: at(4), to: at(6) }], {
      recordingSince: at(4)
    });
    expect(bandsOf(fresh)[0]).toEqual({
      kind: "stopped",
      from: at(4),
      to: at(6),
      left: false,
      right: true
    });
  });

  it("a band is cut to the window, and an edge outside it does not count", () => {
    const h = history(at(0), at(24), 5, [STOP]);
    expect(bandsOf(h, { from: at(17, 10), to: at(19) })).toEqual([
      { kind: "stopped", from: at(17, 10), to: STOP.to, left: false, right: true }
    ]);
    expect(bandsOf(h, { from: at(18), to: at(19) })).toEqual([]);
  });

  it("time before recording refers to the first value after it, also across a stop", () => {
    const fresh = history(at(0), at(24), 5, [{ from: at(4), to: at(6) }], {
      recordingSince: at(4)
    });
    const bands = bandsOf(fresh);
    expect([at(0, 1), at(2), at(3, 59)].map((t) => hoverTime(t, bands, MIN))).toEqual([
      at(6),
      at(6),
      at(6)
    ]);
    expect(hoverTime(at(5), bands, MIN)).toBe(at(5)); // the stop itself still reads as stopped
    expect(helperTimes(bands, window).every((t) => t > at(4))).toBe(true);

    const never = history(at(0), at(24), 5, [{ from: at(4), to: at(24) }], {
      recordingSince: at(4)
    });
    expect(hoverTime(at(2), bandsOf(never), MIN)).toBe(at(2));
  });

  it("a running span without values is a blank band with its own helper points", () => {
    const h = history(at(0), at(24), 1, [STOP], { noNetwork: (ts) => ts >= STOP.to });
    expect(bandsOf(h, window, speed)).toEqual([
      { kind: "stopped", ...STOP, left: true, right: false },
      { kind: "blank", from: STOP.to, to: at(24), left: false, right: false }
    ]);
    const times = helperTimes(bandsOf(h, window, speed), window);
    expect(times.some((t) => Math.abs(t - at(22)) < 2 * MIN)).toBe(true);
    expect(bandsOf(h, window, cpu)).toHaveLength(1);
  });

  it("puts at most 1,000 helper points strictly inside the bands", () => {
    const h = history(at(0), at(24), 5, [STOP]);
    const times = helperTimes(bandsOf(h), window);
    expect(times).toHaveLength(29); // 43 of 1,440 minutes
    expect(times.every((t) => t > STOP.from && t < STOP.to)).toBe(true);
    const all = history(at(0), at(24), 5, [window]);
    expect(helperTimes(bandsOf(all), window).length).toBeLessThanOrEqual(1000);
  });
});
