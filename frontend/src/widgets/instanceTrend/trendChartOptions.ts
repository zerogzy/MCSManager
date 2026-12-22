import { t } from "@/lang/i18n";
import type { InstanceTrendResponse, TrendBucket } from "@/services/apis/instanceTrend";
import {
  cpuAxisMax,
  formatBytes,
  formatBytesTick,
  formatMemory,
  formatPercent,
  formatRate,
  formatRateTick
} from "@/tools/trendFormat";
import dayjs from "dayjs";
import {
  helperTimes,
  hoverBands,
  runningSpans,
  totalLine,
  valueLine,
  type HoverBand,
  type LineGeometry,
  type RunningSpan
} from "./trendGeometry";

export type TrendChartKind = "traffic" | "speed" | "cpu" | "mem";
export const TREND_CHART_KINDS: TrendChartKind[] = ["traffic", "speed", "cpu", "mem"];

export const TREND_COLORS = {
  download: "#257de0",
  upload: "#f47230",
  cpu: "#13a8a8",
  mem: "#8b5cf6"
};

/** Series ids of the invisible points where no line can be hovered (design D4). */
const STOPPED_ID = "stopped";
const BLANK_ID = "blank";
/** A narrower stopped period is drawn without its label. */
const MIN_LABEL_PX = 48;
const LABEL_PADDING_PX = 4;
/** About what the axis labels and the grid's margins take from the chart's width. */
const PLOT_MARGIN_PX = 80;
/** Traffic and speed axes reach at least 1 KB, so a nearly idle one has distinct ticks. */
const MIN_BYTES_AXIS = 1000;
const TOOLTIP_GAP_PX = 16;

const LIGHT_THEME = {
  text: "#595959",
  axisLine: "#bfbfbf",
  tooltipBackground: "#ffffff",
  tooltipBorder: "#d9d9d9",
  tooltipText: "#262626"
};
const DARK_THEME: typeof LIGHT_THEME = {
  text: "#bfbfbf",
  axisLine: "#595959",
  tooltipBackground: "#262626",
  tooltipBorder: "#434343",
  tooltipText: "#d9d9d9"
};

interface ChartLine extends LineGeometry {
  name: string;
  color: string;
}

/** What the chart needs to know about its surroundings. */
export interface TrendChartView {
  dark: boolean;
  /** Width of the chart element in pixels. */
  width: number;
  /** Width of the "not running" label in pixels; it differs a lot between languages. */
  labelWidth?: number;
  /** Last pointer position inside the chart; the tooltip is placed next to it. */
  pointer?: () => [number, number] | undefined;
}

function chartLines(
  kind: TrendChartKind,
  res: InstanceTrendResponse,
  spans: RunningSpan[]
): ChartLine[] {
  const download = { name: t("TXT_CODE_instanceTrend.download"), color: TREND_COLORS.download };
  const upload = { name: t("TXT_CODE_instanceTrend.upload"), color: TREND_COLORS.upload };
  if (kind === "traffic") {
    return [
      { ...download, ...totalLine(res, spans, (b) => b.rx) },
      { ...upload, ...totalLine(res, spans, (b) => b.tx) }
    ];
  }
  if (kind === "speed") {
    const rate = (bytes: number | null, b: TrendBucket) =>
      bytes === null || b.seconds <= 0 ? null : bytes / b.seconds;
    return [
      { ...download, ...valueLine(res, spans, (b) => rate(b.rx, b)) },
      { ...upload, ...valueLine(res, spans, (b) => rate(b.tx, b)) }
    ];
  }
  if (kind === "cpu") {
    return [{ name: "CPU", color: TREND_COLORS.cpu, ...valueLine(res, spans, (b) => b.cpu) }];
  }
  const name = t("TXT_CODE_instanceTrend.colMemory");
  return [{ name, color: TREND_COLORS.mem, ...valueLine(res, spans, (b) => b.mem) }];
}

function axisMax(kind: TrendChartKind, res: InstanceTrendResponse, lines: ChartLine[]) {
  if (kind === "mem") return 100;
  if (kind === "cpu") {
    const visibleMax = lines[0].data.reduce((max, p) => Math.max(max, p[1] ?? 0), 0);
    return cpuAxisMax(res.cpuLimit, visibleMax);
  }
  return (extent: { max: number }) => (extent.max < MIN_BYTES_AXIS ? MIN_BYTES_AXIS : null);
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

/**
 * Tooltip HTML for the points the chart snapped to. Only i18n texts, formatted
 * numbers and constant colours go in here: never add user input such as the
 * instance name without escaping it.
 */
function tooltipHtml(
  kind: TrendChartKind,
  res: InstanceTrendResponse,
  lines: ChartLine[],
  params: any
) {
  const all = (Array.isArray(params) ? params : [params]).filter(Boolean);
  const head = (time: number) =>
    `<div style="font-size:12px;opacity:.7;margin-bottom:4px">${formatTooltipTime(time)}</div>`;

  const stopped = all.find((p) => p.seriesId === STOPPED_ID);
  if (stopped) {
    return `${head(stopped.value[0])}<div>${t("TXT_CODE_instanceTrend.notRunningTip")}</div>`;
  }
  const rows = lines.flatMap((line, i) => {
    // The edge of a stopped period holds a value and the break after it.
    const p = all.find((x) => x.seriesId === `line-${i}` && typeof x.value?.[1] === "number");
    return p ? [{ line, value: p.value as [number, number, number] }] : [];
  });
  if (!rows.length) {
    const time = Number(all[0]?.value?.[0] ?? all[0]?.axisValue);
    return `${Number.isFinite(time) ? head(time) : ""}<div>${t(
      "TXT_CODE_instanceTrend.noData"
    )}</div>`;
  }
  const body = rows.map(({ line, value }) => {
    let text = `<b style="font-variant-numeric:tabular-nums">${formatValue(kind, value[1])}</b>`;
    const bucket = kind === "mem" ? res.buckets[value[2]] : undefined;
    if (bucket && bucket.memLimit > 0) {
      const amount = `${formatMemory(bucket.memBytes)} / ${formatMemory(bucket.memLimit)}`;
      text =
        `<b style="font-variant-numeric:tabular-nums">${amount}</b>` +
        `<span style="margin-left:10px;opacity:.7">${formatPercent(value[1])}</span>`;
    }
    return (
      `<div style="display:flex;gap:16px;align-items:center;white-space:nowrap"><span>` +
      `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${line.color};margin-right:6px"></span>` +
      `${line.name}</span><span style="margin-left:auto">${text}</span></div>`
    );
  });
  return head(rows[0].value[0]) + body.join("");
}

/** Next to the pointer, on its other side where the chart ends. */
export function tooltipPosition(
  pointer: [number, number],
  size: { contentSize: [number, number]; viewSize: [number, number] }
): [number, number] {
  const [x, y] = pointer;
  const [width, height] = size.contentSize;
  const [viewWidth, viewHeight] = size.viewSize;
  const right = x + TOOLTIP_GAP_PX;
  const left = right + width > viewWidth ? x - TOOLTIP_GAP_PX - width : right;
  return [Math.max(0, left), Math.max(0, Math.min(y + TOOLTIP_GAP_PX, viewHeight - height))];
}

/**
 * One chart (design D3 to D5): the full ECharts option, and the stopped periods
 * the hover rules need. Lines stop exactly at a grey "not running" band, which a
 * pale line crosses; time before recording began stays blank.
 */
export function buildTrendChart(
  kind: TrendChartKind,
  res: InstanceTrendResponse,
  window: { from: number; to: number },
  view: TrendChartView
): { option: any; bands: HoverBand[] } {
  const theme = view.dark ? DARK_THEME : LIGHT_THEME;
  // Queries use whole milliseconds. The axis must not begin after the data's first point.
  const visible = { from: Math.floor(window.from), to: Math.floor(window.to) };
  const spans = runningSpans(res);
  const lines = chartLines(kind, res, spans);
  const bands = hoverBands(res, spans, lines, visible);
  const stopped = bands.filter((b) => b.kind === "stopped");
  const pxPerMs = Math.max(0, view.width - PLOT_MARGIN_PX) / (visible.to - visible.from);

  const minLabelPx = Math.max(MIN_LABEL_PX, (view.labelWidth ?? 0) + 2 * LABEL_PADDING_PX);

  const markAreas: unknown[] = stopped.map((b) => [
    {
      xAxis: b.from,
      itemStyle: { color: "rgba(136,136,136,0.14)" },
      label: {
        show: (b.to - b.from) * pxPerMs >= minLabelPx,
        position: "insideTop",
        color: "#888",
        formatter: t("TXT_CODE_instanceTrend.notRunning")
      }
    },
    { xAxis: b.to }
  ]);
  if (res.recordingSince > res.from) {
    markAreas.push([
      {
        xAxis: Math.max(visible.from, res.from),
        itemStyle: { color: "rgba(0,0,0,0)" },
        label: {
          show: true,
          position: "inside",
          color: "#999",
          formatter: t("TXT_CODE_instanceTrend.noRecord")
        }
      },
      { xAxis: Math.min(res.recordingSince, res.to) }
    ]);
  }

  const series: unknown[] = [];
  lines.forEach(({ name, color, data, crossings }, i) => {
    series.push({
      id: `line-${i}`,
      name,
      type: "line",
      data,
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
    if (crossings.length) {
      series.push({
        id: `crossing-${i}`,
        name,
        type: "line",
        data: crossings,
        showSymbol: false,
        connectNulls: false,
        silent: true,
        tooltip: { show: false },
        lineStyle: { width: 2, type: "solid", color, opacity: 0.35 },
        emphasis: { disabled: true }
      });
    }
  });
  const pushHelper = (id: string, where: HoverBand[]) => {
    const times = helperTimes(where, visible);
    if (!times.length) return;
    series.push({
      id,
      type: "line",
      data: times.map((time) => [time, 0]),
      symbol: "none",
      silent: true,
      lineStyle: { opacity: 0 },
      emphasis: { disabled: true }
    });
  };
  pushHelper(STOPPED_ID, stopped);
  pushHelper(
    BLANK_ID,
    bands.filter((b) => b.kind === "blank")
  );

  const option = {
    animation: false,
    color: lines.map((l) => l.color),
    grid: { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
    legend: {
      show: lines.length > 1,
      top: 0,
      right: 0,
      icon: "rect",
      itemWidth: 14,
      itemHeight: 2,
      textStyle: { color: theme.text },
      data: lines.map((l) => l.name)
    },
    tooltip: {
      trigger: "axis",
      // TrendChart.vue shows it: near the edge of a stopped period it must show
      // the edge, not the point under the pointer.
      triggerOn: "none",
      confine: true,
      axisPointer: { type: "line" },
      backgroundColor: theme.tooltipBackground,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText },
      extraCssText: "text-align:left",
      position: (
        point: [number, number],
        _params: unknown,
        _el: unknown,
        _rect: unknown,
        size: { contentSize: [number, number]; viewSize: [number, number] }
      ) => tooltipPosition(view.pointer?.() ?? point, size),
      formatter: (params: any) => tooltipHtml(kind, res, lines, params)
    },
    xAxis: {
      type: "time",
      min: visible.from,
      max: visible.to,
      axisLabel: { hideOverlap: true, color: theme.text },
      axisLine: { lineStyle: { color: theme.axisLine } },
      splitLine: { show: false }
    },
    yAxis: {
      type: "value",
      min: 0,
      max: axisMax(kind, res, lines),
      axisLabel: { color: theme.text, formatter: (v: number) => formatTick(kind, v) },
      splitLine: { lineStyle: { color: "rgba(128,128,128,0.15)" } }
    },
    series
  };
  return { option, bands };
}
