import { t } from "@/lang/i18n";
import type { InstanceTrendResponse, TrendPeriod } from "@/services/apis/instanceTrend";
import {
  cpuAxisMax,
  formatBytes,
  formatBytesTick,
  formatPercent,
  formatRate,
  formatRateTick
} from "@/tools/trendFormat";
import dayjs from "dayjs";

export type TrendChartKind = "traffic" | "speed" | "cpu" | "mem";
export const TREND_CHART_KINDS: TrendChartKind[] = ["traffic", "speed", "cpu", "mem"];

export const TREND_COLORS = ["#257de0", "#f47230"];
const MINUTE_MS = 60_000;

type Point = [number, number | null];

interface LineSpec {
  name: string;
  /** Main line; `null` values break it at stopped periods. */
  data: Point[];
  /** Dotted lines across stopped periods, from the last point before to the first after. */
  bridges: Point[][];
}

export interface TrendChartData {
  lines: LineSpec[];
  stopped: TrendPeriod[];
  /** Start of recorded history inside the window, when the window starts earlier. */
  unrecordedUntil: number | null;
  yMax?: number;
}

const inPeriod = (time: number, periods: TrendPeriod[]) =>
  periods.some((p) => time >= p.from && time < p.to);

/**
 * Puts per-bucket values on the time axis: one point per bucket at its
 * middle, the line broken at stopped periods and bridged with a dotted line.
 */
function plotted(
  res: InstanceTrendResponse,
  value: (b: InstanceTrendResponse["buckets"][number]) => number | null
): { data: Point[]; bridges: Point[][] } {
  const half = (res.bucketMinutes * MINUTE_MS) / 2;
  const data: Point[] = [];
  const bridges: Point[][] = [];
  let last: Point | null = null;
  for (const b of res.buckets) {
    const point: Point = [b.t + half, value(b)];
    if (last && res.stoppedPeriods.some((p) => p.from >= last![0] && p.to <= point[0])) {
      data.push([(last[0] + point[0]) / 2, null]);
      if (last[1] !== null && point[1] !== null) bridges.push([last, point]);
    }
    data.push(point);
    last = point;
  }
  return { data, bridges };
}

/**
 * Cumulative bytes from the start of the window (spec "Cumulative traffic"):
 * zero at the left edge, the total at the right end, flat across stops.
 */
function cumulative(res: InstanceTrendResponse, key: "rx" | "tx"): Point[] {
  const bucketMs = res.bucketMinutes * MINUTE_MS;
  const start = Math.max(res.from, res.recordingSince);
  const data: Point[] = [[start, 0]];
  let sum = 0;
  let lastTime = start;
  const stops = [...res.stoppedPeriods].sort((a, b) => a.from - b.from);
  for (const b of res.buckets) {
    // Nothing is transferred while stopped: hold the total flat across the band.
    for (const p of stops) {
      if (p.to > lastTime && p.to <= b.t) {
        data.push([Math.max(lastTime, p.from), sum], [p.to, sum]);
        lastTime = p.to;
      }
    }
    sum += b[key] ?? 0;
    lastTime = Math.min(b.t + bucketMs, res.to);
    data.push([lastTime, sum]);
  }
  if (data[data.length - 1][0] < res.to) data.push([res.to, sum]);
  return data;
}

/** Series data of one chart, before styling. */
export function buildTrendChartData(
  kind: TrendChartKind,
  res: InstanceTrendResponse
): TrendChartData {
  const down = t("TXT_CODE_instanceTrend.download");
  const up = t("TXT_CODE_instanceTrend.upload");
  const unrecordedUntil =
    res.recordingSince > res.from ? Math.min(res.recordingSince, res.to) : null;
  const base = { stopped: res.stoppedPeriods, unrecordedUntil };

  if (kind === "traffic") {
    return {
      ...base,
      lines: [
        { name: down, data: cumulative(res, "rx"), bridges: [] },
        { name: up, data: cumulative(res, "tx"), bridges: [] }
      ]
    };
  }
  if (kind === "speed") {
    const rate = (k: "rx" | "tx") => (b: InstanceTrendResponse["buckets"][number]) =>
      b[k] === null || b.seconds <= 0 ? null : (b[k] as number) / b.seconds;
    return {
      ...base,
      lines: [
        { name: down, ...plotted(res, rate("rx")) },
        { name: up, ...plotted(res, rate("tx")) }
      ]
    };
  }
  if (kind === "cpu") {
    const line = { name: "CPU", ...plotted(res, (b) => b.cpu) };
    const visibleMax = Math.max(0, ...line.data.map((p) => p[1] ?? 0));
    return { ...base, lines: [line], yMax: cpuAxisMax(res.cpuLimit, visibleMax) };
  }
  return {
    ...base,
    lines: [{ name: t("TXT_CODE_instanceTrend.colMemory"), ...plotted(res, (b) => b.mem) }],
    yMax: 100
  };
}

function formatValue(kind: TrendChartKind, v: number) {
  if (kind === "traffic") return formatBytes(v);
  if (kind === "speed") return formatRate(v);
  return formatPercent(v);
}

function formatTick(kind: TrendChartKind, v: number) {
  if (kind === "traffic") return formatBytesTick(v);
  if (kind === "speed") return formatRateTick(v);
  return `${v}%`;
}

export function formatTooltipTime(time: number) {
  return dayjs(time).format("YYYY-MM-DD HH:mm");
}

/** Tooltip HTML for one chart; inside a stopped period it says so. */
export function trendTooltip(
  kind: TrendChartKind,
  time: number,
  values: { name: string; color: string; value: number | null }[],
  stopped: TrendPeriod[]
) {
  const head = `<div style="font-size:12px;opacity:.7;margin-bottom:4px">${formatTooltipTime(
    time
  )}</div>`;
  if (inPeriod(time, stopped)) {
    return `${head}<div>${t("TXT_CODE_instanceTrend.notRunningTip")}</div>`;
  }
  const rows = values
    .filter((v) => v.value !== null && v.value !== undefined)
    .map(
      (v) =>
        `<div style="display:flex;gap:16px;align-items:center"><span>` +
        `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${v.color};margin-right:6px"></span>` +
        `${
          v.name
        }</span><b style="margin-left:auto;font-variant-numeric:tabular-nums">${formatValue(
          kind,
          v.value as number
        )}</b></div>`
    );
  return head + (rows.length ? rows.join("") : `<div>${t("TXT_CODE_instanceTrend.noData")}</div>`);
}

/**
 * The full ECharts option of one chart (design.md §7): time axis, smooth
 * curves that never overshoot, grey "not running" bands with dotted bridges,
 * a blank "no record before this" area and a per-chart tooltip.
 */
export function buildTrendChartOption(
  kind: TrendChartKind,
  res: InstanceTrendResponse,
  window: { from: number; to: number }
) {
  const data = buildTrendChartData(kind, res);
  const markAreas: unknown[] = data.stopped.map((p) => [
    {
      xAxis: p.from,
      itemStyle: { color: "rgba(136,136,136,0.14)" },
      label: {
        show: true,
        position: "insideTop",
        color: "#888",
        formatter: t("TXT_CODE_instanceTrend.notRunning")
      }
    },
    { xAxis: p.to }
  ]);
  if (data.unrecordedUntil !== null) {
    markAreas.push([
      {
        xAxis: Math.max(window.from, res.from),
        itemStyle: { color: "rgba(0,0,0,0)" },
        label: {
          show: true,
          position: "inside",
          color: "#999",
          formatter: t("TXT_CODE_instanceTrend.noRecord")
        }
      },
      { xAxis: data.unrecordedUntil }
    ]);
  }

  const series: unknown[] = [];
  data.lines.forEach((line, i) => {
    const color = TREND_COLORS[i % TREND_COLORS.length];
    series.push({
      id: `line-${i}`,
      name: line.name,
      type: "line",
      data: line.data,
      smooth: true,
      smoothMonotone: "x",
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      areaStyle: kind === "traffic" ? undefined : { color, opacity: 0.08 },
      emphasis: { disabled: true },
      markArea: i === 0 && markAreas.length ? { silent: true, data: markAreas } : undefined
    });
    line.bridges.forEach((bridge, j) => {
      series.push({
        id: `bridge-${i}-${j}`,
        name: line.name,
        type: "line",
        data: bridge,
        showSymbol: false,
        silent: true,
        tooltip: { show: false },
        lineStyle: { width: 1.5, type: [1, 5], color, opacity: 0.75 },
        emphasis: { disabled: true }
      });
    });
  });

  return {
    animation: false,
    color: TREND_COLORS,
    grid: { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
    legend: {
      show: data.lines.length > 1,
      top: 0,
      right: 0,
      icon: "rect",
      itemWidth: 14,
      itemHeight: 2,
      data: data.lines.map((l) => l.name)
    },
    tooltip: {
      trigger: "axis",
      confine: true,
      axisPointer: { type: "line", snap: false },
      formatter: (params: any) => {
        const list = (Array.isArray(params) ? params : [params]).filter((p: any) =>
          String(p.seriesId ?? "").startsWith("line-")
        );
        const time = Number(list[0]?.axisValue ?? params?.[0]?.axisValue ?? 0);
        return trendTooltip(
          kind,
          time,
          list.map((p: any) => ({
            name: p.seriesName,
            color: p.color,
            value: p.value?.[1] ?? null
          })),
          data.stopped
        );
      }
    },
    xAxis: {
      type: "time",
      min: window.from,
      max: window.to,
      axisLabel: { hideOverlap: true },
      splitLine: { show: false }
    },
    yAxis: {
      type: "value",
      min: 0,
      max: data.yMax,
      axisLabel: { formatter: (v: number) => formatTick(kind, v) },
      splitLine: { lineStyle: { color: "rgba(128,128,128,0.15)" } }
    },
    series
  };
}
