import { describe, expect, it, vi } from "vitest";

vi.mock("@/lang/i18n", () => ({ t: (key: string) => key }));

import type { InstanceTrendResponse } from "@/services/apis/instanceTrend";
import {
  buildTrendChartData,
  buildTrendChartOption,
  formatTooltipTime,
  trendTooltip
} from "../trendChartOptions";

const MIN = 60_000;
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
      mem: 40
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
const option = (kind: any, res: InstanceTrendResponse) =>
  buildTrendChartOption(kind, res, window(res)) as any;
const mainSeries = (o: any) => o.series.filter((s: any) => s.id.startsWith("line-"));
const bridges = (o: any) => o.series.filter((s: any) => s.id.startsWith("bridge-"));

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
    expect(mainSeries(o)[0].data).toEqual([
      [T0 + 30_000, 100],
      [T0 + MIN + 30_000, 101],
      [T0 + 2 * MIN + 30_000, 102]
    ]);
  });

  it("traffic is cumulative: zero at the left edge, the range total at the right end", () => {
    const res = response(60);
    const [down, up] = mainSeries(option("traffic", res)).map((s: any) => s.data);
    expect(down[0]).toEqual([res.from, 0]);
    expect(down[down.length - 1]).toEqual([res.to, 60 * 6_000]);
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

  it("speed, CPU and memory lines break at the stop and cross it dotted", () => {
    for (const kind of ["speed", "cpu", "mem"]) {
      const o = option(kind, withStop());
      const data = mainSeries(o)[0].data;
      expect(data.some((p: any) => p[1] === null)).toBe(true);
      const dotted = bridges(o)[0];
      expect(dotted.lineStyle.type).toEqual([1, 5]);
      expect(dotted.data[0][0]).toBe(T0 + 29 * MIN + 30_000);
      expect(dotted.data[1][0]).toBe(T0 + 50 * MIN + 30_000);
    }
  });

  it("the traffic line stays flat across the stop", () => {
    const [down] = mainSeries(option("traffic", withStop())).map((s: any) => s.data);
    const at = (time: number) => down.filter((p: any) => p[0] === time).map((p: any) => p[1]);
    const before = 30 * 6_000;
    expect(at(STOP.from)).toContain(before);
    expect(at(STOP.to)).toContain(before);
    expect(down.some((p: any) => p[1] === null)).toBe(false);
  });

  it("time before recording began is blank and labelled, without a grey band", () => {
    const res = response(60, { recordingSince: T0 + 20 * MIN, skip: (i) => i < 20 });
    const o = option("cpu", res);
    const area = mainSeries(o)[0].markArea.data[0];
    expect(area[0]).toMatchObject({ xAxis: T0, itemStyle: { color: "rgba(0,0,0,0)" } });
    expect(area[0].label.formatter).toBe("TXT_CODE_instanceTrend.noRecord");
    expect(area[1]).toEqual({ xAxis: T0 + 20 * MIN });
    const data = buildTrendChartData("traffic", res);
    expect(data.lines[0].data[0]).toEqual([T0 + 20 * MIN, 0]);
  });

  it("hover: one chart's tooltip with the date, time and its own values", () => {
    const o = option("speed", response(5));
    expect(o.tooltip.trigger).toBe("axis");
    expect(o.tooltip.axisPointer.type).toBe("line");
    const html = o.tooltip.formatter([
      {
        seriesId: "line-0",
        seriesName: "down",
        color: "#1",
        axisValue: T0,
        value: [T0, 2_500_000]
      },
      { seriesId: "line-1", seriesName: "up", color: "#2", axisValue: T0, value: [T0, 500] }
    ]);
    expect(html).toContain(formatTooltipTime(T0));
    expect(html).toContain("2.50 MB/s");
    expect(html).toContain("500 B/s");
  });

  it("hover inside a stopped period says the instance was not running", () => {
    const html = trendTooltip("cpu", STOP.from + MIN, [], [STOP]);
    expect(html).toContain("TXT_CODE_instanceTrend.notRunningTip");
  });
});
