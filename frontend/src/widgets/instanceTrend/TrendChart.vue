<script setup lang="ts">
import { useInstanceTrend, wholeMs } from "@/hooks/useInstanceTrend";
import type { TrendPreload } from "@/hooks/useTrendPreload";
import { useTrendViewport, type TimeWindow, type ViewportLimit } from "@/hooks/useTrendViewport";
import { t } from "@/lang/i18n";
import type { InstanceTrendResponse } from "@/services/apis/instanceTrend";
import { useAppConfigStore } from "@/stores/useAppConfigStore";
import dayjs from "dayjs";
import { format, init, type ECharts } from "echarts";
import { computed, onBeforeUnmount, onMounted, ref, toRef, watch } from "vue";
import { buildTrendChart, type TrendChartKind } from "./trendChartOptions";
import { hoverTime, type HoverBand } from "./trendGeometry";

const props = defineProps<{
  kind: TrendChartKind;
  title: string;
  subtitle?: string;
  daemonId: string;
  instanceUuid: string;
  /** The page's selected range. */
  range: TimeWindow;
  /** History of the whole range, shared by every chart that is not zoomed. */
  rangeData?: InstanceTrendResponse;
  /** The range `rangeData` was requested for; a drag moves `range` away from it. */
  rangeLoaded?: TimeWindow;
  /** History beside the visible windows, shared by the page's charts. */
  preload: TrendPreload;
}>();

const emit = defineEmits<{
  (e: "range-move", range: TimeWindow): void;
  (e: "zoom-change", zoomed: boolean): void;
  (e: "drag-change", dragging: boolean): void;
}>();

/** Wait after the last wheel or drag step before loading finer data. */
const ZOOM_FETCH_DELAY_MS = 250;

const { isDarkTheme } = useAppConfigStore();

const el = ref<HTMLDivElement>();
let chart: ECharts | undefined;
let unbind: (() => void) | undefined;
let resizeObserver: ResizeObserver | undefined;

const viewport = useTrendViewport({
  range: toRef(props, "range"),
  onRangeMove: (r) => emit("range-move", r)
});
const zoomData = useInstanceTrend(
  () => props.daemonId,
  () => props.instanceUuid,
  { onResponse: (res, asked) => props.preload.add(res, asked) }
);

/** The response for exactly the visible window. A zoomed chart loads its own, finer data. */
const exact = computed(() => {
  const [data, loaded] = viewport.zoomed.value
    ? [zoomData.data.value, zoomData.loaded.value]
    : [props.rangeData, props.rangeLoaded];
  const w = wholeMs(viewport.visible.value);
  return loaded?.from === w.from && loaded.to === w.to ? data : undefined;
});

/**
 * While the window moves, and until its exact response arrives, the chart draws the
 * window from everything loaded so far.
 */
const shown = computed(() => {
  if (exact.value) return exact.value;
  void props.preload.version.value; // the preloaded history itself is not reactive
  return props.preload.slice(viewport.visible.value) ?? props.rangeData;
});

const zoomLabel = computed(() => {
  if (!viewport.zoomed.value) return "";
  const w = viewport.visible.value;
  const fmt = (v: number) => dayjs(v).format("MM-DD HH:mm");
  return t("TXT_CODE_instanceTrend.showing", { from: fmt(w.from), to: fmt(w.to) });
});

const noticeText: Record<ViewportLimit, string> = {
  zoomIn: "TXT_CODE_instanceTrend.zoomInLimit",
  zoomOut: "TXT_CODE_instanceTrend.zoomOutLimit",
  historyStart: "TXT_CODE_instanceTrend.historyStartLimit",
  now: "TXT_CODE_instanceTrend.nowLimit"
};

let bands: HoverBand[] = [];
/** Every line is switched off in the legend, so there is no value to point at. */
let linesHidden = false;
const onLegendChange = (e: any) => {
  linesHidden = Object.values(e.selected ?? {}).every((on) => !on);
  showTooltip();
};
/** Where the pointer rests inside the chart, so the tooltip survives a render. */
let pointer: [number, number] | undefined;

const hideTooltip = () => {
  chart?.dispatchAction({ type: "updateAxisPointer", currTrigger: "leave" });
  chart?.dispatchAction({ type: "hideTip" });
};

/** Shows the moment the pointer refers to (design D4): near a stopped period's edge, that edge. */
const showTooltip = () => {
  if (!chart || !pointer || !shown.value) return;
  const [x, y] = pointer;
  if (linesHidden || !chart.containPixel({ gridIndex: 0 }, [x, y])) return hideTooltip();
  const axis = { xAxisIndex: 0 };
  const time = Number(chart.convertFromPixel(axis, x));
  const msPerPixel = Number(chart.convertFromPixel(axis, x + 1)) - time;
  const target = hoverTime(time, bands, msPerPixel);
  chart.dispatchAction({
    type: "showTip",
    x: target === time ? x : Number(chart.convertToPixel(axis, target)),
    y
  });
};

const onPointerMove = (e: { offsetX: number; offsetY: number }) => {
  pointer = [e.offsetX, e.offsetY];
  showTooltip();
};

const onPointerOut = () => {
  pointer = undefined;
  hideTooltip();
};

const render = () => {
  if (!chart || !shown.value) return;
  const built = buildTrendChart(props.kind, shown.value, viewport.visible.value, {
    dark: isDarkTheme.value,
    width: chartWidth,
    labelWidth: format.getTextRect(t("TXT_CODE_instanceTrend.notRunning")).width,
    pointer: () => pointer
  });
  bands = built.bands;
  chart.setOption(built.option, { notMerge: true }); // also switches every line on again
  linesHidden = false;
  // With our own trigger, ECharts does not show the tooltip again by itself.
  showTooltip();
};

/** The band labels depend on the width, so a new width needs a render. */
let chartWidth = 0;
const onResize = () => {
  chart?.resize();
  const width = el.value?.clientWidth ?? 0;
  if (width === chartWidth) return;
  chartWidth = width;
  render();
};

/** Keeps the history beside a zoomed chart's window loaded; the page does it for the range. */
const wantBeside = () => props.preload.want(props.kind, viewport.view.value);

let fetchTimer: ReturnType<typeof setTimeout> | undefined;
const scheduleZoomFetch = () => {
  if (fetchTimer) clearTimeout(fetchTimer);
  if (!viewport.zoomed.value) return;
  fetchTimer = setTimeout(async () => {
    const w = viewport.visible.value;
    if (await zoomData.load(w.from, w.to)) wantBeside();
  }, ZOOM_FETCH_DELAY_MS);
};

watch([() => viewport.visible.value, shown, isDarkTheme], render);
watch(
  () => viewport.visible.value,
  () => {
    if (viewport.dragging.value) wantBeside();
    scheduleZoomFetch();
  }
);
// Both at once: a chart that is removed while zoomed or dragged must still report the
// end of it, or the page would never refresh again.
watch(
  viewport.zoomed,
  (z) => {
    if (!z) wantBeside();
    emit("zoom-change", z);
  },
  { flush: "sync" }
);
watch(viewport.dragging, (d) => emit("drag-change", d), { flush: "sync" });

/** Plot area of the chart in client pixels, from the axis scale. */
const plotArea = () => {
  const rect = el.value!.getBoundingClientRect();
  const w = viewport.visible.value;
  const left = Number(chart?.convertToPixel({ xAxisIndex: 0 }, w.from) ?? 0);
  const right = Number(chart?.convertToPixel({ xAxisIndex: 0 }, w.to) ?? rect.width);
  return { left: rect.left + left, width: Math.max(1, right - left) };
};

onMounted(() => {
  chart = init(el.value!);
  chartWidth = el.value!.clientWidth;
  // The chart's own events also cover touch.
  const zr = chart.getZr();
  zr.on("mousemove", onPointerMove);
  zr.on("click", onPointerMove);
  zr.on("globalout", onPointerOut);
  chart.on("legendselectchanged", onLegendChange);
  render();
  unbind = viewport.bind(el.value!, plotArea);
  resizeObserver = new ResizeObserver(onResize);
  resizeObserver.observe(el.value!);
});

onBeforeUnmount(() => {
  viewport.reset();
  if (fetchTimer) clearTimeout(fetchTimer);
  unbind?.();
  resizeObserver?.disconnect();
  const zr = chart?.getZr();
  zr?.off("mousemove", onPointerMove);
  zr?.off("click", onPointerMove);
  zr?.off("globalout", onPointerOut);
  chart?.off("legendselectchanged", onLegendChange);
  chart?.dispose();
  chart = undefined;
});

defineExpose({ reset: viewport.reset, zoomed: viewport.zoomed, viewport });
</script>

<template>
  <div class="trend-chart">
    <header class="trend-chart-head">
      <span class="trend-chart-title">{{ title }}</span>
      <a-typography-text v-if="subtitle" type="secondary" class="trend-chart-sub">
        {{ subtitle }}
      </a-typography-text>
      <a-typography-text v-if="zoomLabel" type="secondary" class="trend-chart-zoom">
        {{ zoomLabel }}
      </a-typography-text>
    </header>
    <div class="trend-chart-plot">
      <!-- The pointer arrives before a drag begins: time to load the newest minutes. -->
      <div
        ref="el"
        class="trend-chart-canvas"
        :class="{ dragging: viewport.dragging.value }"
        @mouseenter="preload.refresh()"
      />
      <transition name="trend-notice">
        <div v-if="viewport.notice.value" class="trend-notice">
          {{ t(noticeText[viewport.notice.value]) }}
        </div>
      </transition>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.trend-chart {
  position: relative;
  min-width: 0;
  padding: 10px 12px 6px;
  border: 1px solid var(--color-gray-4);
  border-radius: 8px;
}
.trend-chart-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  min-height: 22px;
}
.trend-chart-title {
  font-weight: 600;
}
.trend-chart-sub,
.trend-chart-zoom {
  font-size: 12px;
}
.trend-chart-zoom {
  margin-left: auto;
}
.trend-chart-plot {
  position: relative;
}
.trend-chart-canvas {
  height: 240px;
  cursor: grab;
  user-select: none;
  touch-action: none;
  &.dragging {
    cursor: grabbing;
  }
}
.trend-notice {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2;
  padding: 2px 10px;
  border-radius: 999px;
  background: rgba(23, 23, 23, 0.88);
  color: #fff;
  font-size: 12px;
  white-space: nowrap;
  pointer-events: none;
}
.trend-notice-leave-active {
  transition: opacity 0.15s;
}
.trend-notice-leave-to {
  opacity: 0;
}
</style>
