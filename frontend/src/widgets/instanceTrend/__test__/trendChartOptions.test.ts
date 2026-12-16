import { describe, expect, it, vi } from "vitest";

vi.mock("@/lang/i18n", () => ({ t: (key: string) => key }));

import type { InstanceTrendResponse } from "@/services/apis/instanceTrend";
import { buildTrendChart, formatTooltipTime, tooltipPosition } from "../trendChartOptions";

const MIN = 60_000;
const GIB = 1024 ** 3;
const T0 = Date.UTC(2026, 11, 11, 6, 0, 0);

/** One-minute buckets for [from, from + n minutes), with an optional gap. */
function response(
  n: number,
  opts: Partial<InstanceTrendResponse> & { skip?: (i: number) => boolean } = {}
): InstanceTrendResponse {
  const buckets = [];
  for (let i = 0; i < n; i++) {
    if (opts.skip?.(i)) continue;
    buckets.push({
      t: T0 + i * MIN,
      minutes: 1,
      rx: 6_000,
      tx: 1_200,
      seconds: 60,
      cpu: 100 + i,
      mem: 51,
      memBytes: 2.04 * GIB,
      memLimit: 4 * GIB
    });
  }
  return {
    from: T0,
    to: T0 + n * MIN,
    bucketMinutes: 1,
    buckets,
    stoppedPeriods: [],
    recordingSince: 0,
    instanceUuid: "u",
    nickname: "n",
    status: 3,
    processType: "docker",
    networkMode: "bridge",
    cpuLimit: 0,
    ...opts
  };
}

const window = (res: InstanceTrendResponse) => ({ from: res.from, to: res.to });
const option = (kind: any, res: InstanceTrendResponse, view: object = {}) =>
  buildTrendChart(kind, res, window(res), { dark: false, width: 680, ...view }).option;
const mainSeries = (o: any) => o.series.filter((s: any) => s.id.startsWith("line-"));
const crossings = (o: any) => o.series.filter((s: any) => s.id.startsWith("crossing-"));
const helper = (o: any) => o.series.find((s: any) => s.id === "stopped");
/** A tooltip parameter as ECharts passes it for a series' point. */
const hit = (o: any, id: string, index: number) => ({
  seriesId: id,
  value: o.series.find((s: any) => s.id === id).data[index]
});

// A 20-minute stop between minute 30 and minute 50.
const STOP = { from: T0 + 30 * MIN, to: T0 + 50 * MIN };
const withStop = () => response(60, { skip: (i) => i >= 30 && i < 50, stoppedPeriods: [STOP] });

describe("trend chart options", () => {
  it("uses a time axis over the window and smooth curves that do not overshoot", () => {
    const res = response(10);
    const o = option("cpu", res);
    expect(o.xAxis).toMatchObject({ type: "time", min: res.from, max: res.to });
    for (const s of mainSeries(o)) {
      expect(s).toMatchObject({
        type: "line",
        smooth: true,
        smoothMonotone: "x",
        showSymbol: false
      });
    }
  });

  it("plots the bucket averages at real time, no peaks", () => {
    const o = option("cpu", response(3));
    expect(mainSeries(o)[0].data.map((p: any) => p.slice(0, 2))).toEqual([
      [T0, 100],
      [T0 + 30_000, 100],
      [T0 + MIN + 30_000, 101],
      [T0 + 2 * MIN + 30_000, 102],
      [T0 + 3 * MIN, 102]
    ]);
  });

  it("traffic is cumulative: zero at the left edge, the range total at the right end", () => {
    const res = response(60);
    const [down, up] = mainSeries(option("traffic", res)).map((s: any) => s.data);
    expect(down[0].slice(0, 2)).toEqual([res.from, 0]);
    expect(down[down.length - 1].slice(0, 2)).toEqual([res.to, 60 * 6_000]);
    expect(up[up.length - 1][1]).toBe(60 * 1_200);
  });

  it("speed is bytes per second of each bucket", () => {
    const [down] = mainSeries(option("speed", response(1))).map((s: any) => s.data);
    expect(down[0][1]).toBe(100);
  });

  it("puts a unit on every traffic and speed tick", () => {
    const traffic = option("traffic", response(2)).yAxis.axisLabel.formatter;
    expect([0, 500_000_000, 1_500_000_000].map(traffic)).toEqual(["0 B", "500 MB", "1.5 GB"]);
    const speed = option("speed", response(2)).yAxis.axisLabel.formatter;
    expect([0, 800, 2_000_000].map(speed)).toEqual(["0 B/s", "800 B/s", "2 MB/s"]);
  });

  it("a nearly idle traffic or speed axis runs to 1 KB, a busy one is automatic", () => {
    for (const kind of ["traffic", "speed"]) {
      const { max } = option(kind, response(2)).yAxis;
      expect(max({ min: 0, max: 0.02 })).toBe(1000);
      expect(max({ min: 0, max: 1000 })).toBeNull();
    }
    const tick = option("speed", response(2)).yAxis.axisLabel.formatter;
    expect([0, 200, 400, 600, 800, 1000].map(tick)).toEqual([
      "0 B/s",
      "200 B/s",
      "400 B/s",
      "600 B/s",
      "800 B/s",
      "1 KB/s"
    ]);
  });

  it("CPU axis: the configured limit", () => {
    const o = option("cpu", response(5, { cpuLimit: 400 }));
    expect(o.yAxis.max).toBe(400);
    expect(o.yAxis.axisLabel.formatter(200)).toBe("200%");
  });

  it("CPU axis without a limit: visible maximum 230% gives 300%", () => {
    const res = response(1);
    res.buckets[0].cpu = 230;
    expect(option("cpu", res).yAxis.max).toBe(300);
  });

  it("memory axis is fixed at 0 to 100%", () => {
    const o = option("mem", response(3));
    expect(o.yAxis).toMatchObject({ min: 0, max: 100 });
  });

  it("a stopped period is a grey band labelled not running", () => {
    const o = option("speed", withStop());
    const area = mainSeries(o)[0].markArea.data[0];
    expect(area[0]).toMatchObject({ xAxis: STOP.from });
    expect(area[0].label.formatter).toBe("TXT_CODE_instanceTrend.notRunning");
    expect(area[0].itemStyle.color).toMatch(/rgba\(136,136,136/);
    expect(area[1]).toEqual({ xAxis: STOP.to });
  });

  it("the band has its label from 48 px on", () => {
    const label = (width: number) =>
      mainSeries(option("speed", withStop(), { width }))[0].markArea.data[0][0].label.show;
    expect(label(80 + 3 * 48)).toBe(true); // the stop is a third of the window
    expect(label(80 + 3 * 48 - 3)).toBe(false);
  });

  it("a longer label, as in English or Russian, needs a wider band", () => {
    const label = (band: number) =>
      mainSeries(option("speed", withStop(), { width: 80 + 3 * band, labelWidth: 70 }))[0].markArea
        .data[0][0].label.show;
    expect(label(59)).toBe(false);
    expect(label(78)).toBe(true);
  });

  it("every line breaks at the stop and crosses it with one pale solid line", () => {
    for (const kind of ["traffic", "speed", "cpu", "mem"]) {
      const o = option(kind, withStop());
      expect(crossings(o)).toHaveLength(mainSeries(o).length);
      mainSeries(o).forEach((line: any, i: number) => {
        expect(line.data.filter((p: any) => p[1] === null).map((p: any) => p[0])).toEqual([
          STOP.from
        ]);
        const crossing = crossings(o)[i];
        expect(crossing.data.map((p: any) => p[0])).toEqual([STOP.from, STOP.to]);
        expect(crossing.lineStyle).toEqual({
          width: 2,
          type: "solid",
          color: line.lineStyle.color,
          opacity: 0.35
        });
        expect(crossing.tooltip.show).toBe(false);
      });
    }
  });

  it("the traffic line has the same value at both edges of the stop", () => {
    const [down] = crossings(option("traffic", withStop())).map((s: any) => s.data);
    expect(down.map((p: any) => p[1])).toEqual([30 * 6_000, 30 * 6_000]);
  });

  it("CPU and memory use their own colours, traffic and speed share download and upload", () => {
    const colors = (kind: string) =>
      mainSeries(option(kind, response(3))).map((s: any) => s.itemStyle.color);
    expect(colors("traffic")).toEqual(["#257de0", "#f47230"]);
    expect(colors("speed")).toEqual(["#257de0", "#f47230"]);
    expect(colors("cpu")).toEqual(["#13a8a8"]);
    expect(colors("mem")).toEqual(["#8b5cf6"]);
  });

  it("the dark theme has a light legend and a dark tooltip with light text", () => {
    const dark = option("speed", response(3), { dark: true });
    expect(dark.legend.textStyle.color).toBe("#bfbfbf");
    expect(dark.tooltip.backgroundColor).toBe("#262626");
    expect(dark.tooltip.textStyle.color).toBe("#d9d9d9");
    const light = option("speed", response(3));
    expect(light.legend.textStyle.color).toBe("#595959");
    expect(light.tooltip.backgroundColor).toBe("#ffffff");
  });

  it("an invisible helper series lies inside the stop and has no marker", () => {
    const { data, symbol, lineStyle, name } = helper(option("cpu", withStop()));
    expect(data.length).toBeGreaterThan(300);
    expect(data.length).toBeLessThanOrEqual(1000);
    expect(data.every((p: any) => p[0] > STOP.from && p[0] < STOP.to)).toBe(true);
    expect({ symbol, opacity: lineStyle.opacity, name }).toEqual({
      symbol: "none",
      opacity: 0,
      name: undefined
    });
    expect(helper(option("cpu", response(5)))).toBeUndefined();
  });

  it("the axis does not begin after the first point of a fractional window", () => {
    const res = response(5);
    const { option: o } = buildTrendChart(
      "cpu",
      res,
      { from: T0 + 0.7, to: res.to + 0.4 },
      { dark: false, width: 680 }
    );
    expect(o.xAxis).toMatchObject({ min: T0, max: res.to });
  });

  it("time before recording began is blank and labelled, without a grey band", () => {
    const res = response(60, { recordingSince: T0 + 20 * MIN, skip: (i) => i < 20 });
    const o = option("cpu", res);
    const area = mainSeries(o)[0].markArea.data[0];
    expect(area[0]).toMatchObject({ xAxis: T0, itemStyle: { color: "rgba(0,0,0,0)" } });
    expect(area[0].label.formatter).toBe("TXT_CODE_instanceTrend.noRecord");
    expect(area[1]).toEqual({ xAxis: T0 + 20 * MIN });
    expect(mainSeries(option("traffic", res))[0].data[0]).toEqual([T0 + 20 * MIN, 0, -1]);
  });

  it("hover: one chart's tooltip with the date, time and its own values", () => {
    const res = response(5);
    res.buckets[1].rx = 150_000_000;
    res.buckets[1].tx = 30_000;
    const o = option("speed", res);
    expect(o.tooltip).toMatchObject({ trigger: "axis", triggerOn: "none" });
    expect(o.tooltip.axisPointer.type).toBe("line");
    const html = o.tooltip.formatter([hit(o, "line-0", 2), hit(o, "line-1", 2)]);
    expect(html).toContain(formatTooltipTime(T0 + MIN));
    expect(html).toContain("2.50 MB/s");
    expect(html).toContain("500 B/s");
  });

  it("memory tooltip: amount, limit and percentage on one line", () => {
    const o = option("mem", response(3));
    const html = o.tooltip.formatter([hit(o, "line-0", 1)]);
    expect(html).toContain("2.04 GB / 4 GB");
    expect(html).toContain("51%");
    expect(html).toContain("white-space:nowrap");
    const unlimited = response(3);
    unlimited.buckets.forEach((b) => (b.memLimit = 0));
    const plain = option("mem", unlimited);
    expect(plain.tooltip.formatter([hit(plain, "line-0", 1)])).not.toContain("/ 0 B");
  });

  it("at the edge of a stop the tooltip shows that moment and the last value before it", () => {
    const o = option("cpu", withStop());
    const data = mainSeries(o)[0].data;
    const index = data.findIndex((p: any) => p[1] === null);
    // ECharts hands over both points of that moment: the value and the break.
    const html = o.tooltip.formatter([hit(o, "line-0", index - 1), hit(o, "line-0", index)]);
    expect(html).toContain(formatTooltipTime(STOP.from));
    expect(html).toContain("129%");
    expect(html).not.toContain("notRunningTip");
  });

  it("inside a stop the tooltip says not running, with the time of the helper point", () => {
    const o = option("cpu", withStop());
    const html = o.tooltip.formatter([hit(o, "stopped", 200)]);
    expect(html).toContain("TXT_CODE_instanceTrend.notRunningTip");
    expect(html).toContain(formatTooltipTime(helper(o).data[200][0]));
  });

  it("running time without network statistics says no data, not not running", () => {
    const res = withStop();
    res.buckets.forEach((b) => {
      if (b.t >= STOP.to) b.rx = b.tx = null;
    });
    const o = option("speed", res);
    const blank = o.series.find((s: any) => s.id === "blank");
    expect(blank.data.every((p: any) => p[0] > STOP.to && p[0] < res.to)).toBe(true);
    const html = o.tooltip.formatter([hit(o, "blank", 50)]);
    expect(html).toContain("TXT_CODE_instanceTrend.noData");
    expect(html).toContain(formatTooltipTime(blank.data[50][0]));
    // Without any stop and any statistics, the chart still answers the pointer.
    const none = response(5);
    none.buckets.forEach((b) => (b.rx = b.tx = null));
    expect(option("speed", none).series.some((s: any) => s.id === "blank")).toBe(true);
    expect(option("cpu", none).series.some((s: any) => s.id === "blank")).toBe(false);
  });

  it("many stops add one series per line, not one per stop", () => {
    const stops = Array.from({ length: 100 }, (_, i) => ({
      from: T0 + (i * 10 + 5) * MIN,
      to: T0 + (i * 10 + 10) * MIN
    }));
    const res = response(1005, { skip: (i) => i % 10 >= 5, stoppedPeriods: stops });
    const o = option("speed", res);
    expect(crossings(o)).toHaveLength(2);
    expect(crossings(o)[0].data.filter((p: any) => p[1] === null)).toHaveLength(99);
    expect(o.series.length).toBeLessThanOrEqual(5);
  });

  it("without any point the tooltip says there is no data", () => {
    const o = option("cpu", response(3));
    expect(o.tooltip.formatter([{ axisValue: T0 }])).toContain("TXT_CODE_instanceTrend.noData");
    expect(o.tooltip.formatter([])).toContain("TXT_CODE_instanceTrend.noData");
  });

  it("places the tooltip next to the pointer and flips it at the chart's border", () => {
    const size = { contentSize: [100, 50], viewSize: [400, 240] } as any;
    expect(tooltipPosition([100, 20], size)).toEqual([116, 36]);
    expect(tooltipPosition([350, 230], size)).toEqual([234, 190]);
    const o = option("cpu", response(3), { pointer: () => [100, 20] });
    expect(o.tooltip.position([9, 9], null, null, null, size)).toEqual([116, 36]);
  });
});
