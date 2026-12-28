<script setup lang="ts">
import CardPanel from "@/components/CardPanel.vue";
import { router } from "@/config/router";
import { useLayoutCardTools } from "@/hooks/useCardTools";
import { summarizeTrend, useInstanceTrend } from "@/hooks/useInstanceTrend";
import { useTrendPreload } from "@/hooks/useTrendPreload";
import { matchPreset, type TimeWindow } from "@/hooks/useTrendViewport";
import { t } from "@/lang/i18n";
import { TREND_NODE_OFFLINE, TREND_NODE_OUTDATED } from "@/services/apis/instanceTrend";
import { scrollContainersToTop } from "@/tools/dom";
import { formatMemory } from "@/tools/trendFormat";
import type { LayoutCard } from "@/types";
import { INSTANCE_STATUS, INSTANCE_STATUS_CODE } from "@/types/const";
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  InfoCircleOutlined,
  LineChartOutlined,
  LoadingOutlined
} from "@ant-design/icons-vue";
import { computed, onMounted, onUnmounted, ref } from "vue";
import TrendChart from "./TrendChart.vue";
import type { TrendChartKind } from "./trendChartOptions";
import TrendHelp from "./TrendHelp.vue";
import TrendRangeControl from "./TrendRangeControl.vue";
import TrendSummary from "./TrendSummary.vue";
import {
  DEFAULT_TREND_RANGE,
  TREND_PRESETS,
  TREND_REFRESH_MS,
  type TrendRangeKey
} from "./trendRange";

const props = defineProps<{
  card: LayoutCard;
  /** Clock source, for tests. */
  now?: () => number;
}>();

const now = () => (props.now ?? Date.now)();
const { getMetaOrRouteValue } = useLayoutCardTools(props.card);
const daemonId = getMetaOrRouteValue("daemonId", false) ?? "";
const instanceUuid = getMetaOrRouteValue("instanceId", false) ?? "";

const presetRange = (key: Exclude<TrendRangeKey, "custom">): TimeWindow => {
  const to = now();
  return { from: to - TREND_PRESETS[key], to };
};

const rangeKey = ref<TrendRangeKey>(DEFAULT_TREND_RANGE);
const range = ref<TimeWindow>(presetRange(DEFAULT_TREND_RANGE as "6h"));
const preload = useTrendPreload(
  () => daemonId,
  () => instanceUuid,
  now
);
const trend = useInstanceTrend(
  () => daemonId,
  () => instanceUuid,
  { onResponse: preload.add, now }
);

const charts = ref<InstanceType<typeof TrendChart>[]>([]);
const zoomedCharts = ref(new Set<string>());
const dragging = ref(false);

/** The range itself, exactly; then what lies beside it, for the next drag. */
const load = async () => {
  if (await trend.load(range.value.from, range.value.to)) preload.want("range", range.value);
};

let dragLoadTimer: ReturnType<typeof setTimeout> | undefined;

/** Presets and the custom picker: every chart goes back to the whole range. */
const onRangeChange = (key: TrendRangeKey, next: TimeWindow) => {
  rangeKey.value = key;
  range.value = next;
  charts.value.forEach((c) => c?.reset());
  if (dragLoadTimer) clearTimeout(dragLoadTimer);
  preload.want("range", null); // not before the range itself
  load();
};

/** A drag moved the selected range: custom, or the matching preset when it ends now. */
const onRangeMove = (next: TimeWindow) => {
  range.value = next;
  rangeKey.value = matchPreset(next, now(), TREND_PRESETS) ?? "custom";
  preload.want("range", next);
  if (dragLoadTimer) clearTimeout(dragLoadTimer);
  dragLoadTimer = setTimeout(load, 250);
};

const onZoomChange = (kind: string, zoomed: boolean) => {
  const next = new Set(zoomedCharts.value);
  if (zoomed) next.add(kind);
  else next.delete(kind);
  zoomedCharts.value = next;
};

/**
 * Once a minute while a preset is selected (spec "Trend Auto-Refresh"); never
 * for a custom range, while a chart is zoomed or during a drag.
 */
const canAutoRefresh = () =>
  rangeKey.value !== "custom" && zoomedCharts.value.size === 0 && !dragging.value;

const autoRefresh = () => {
  if (!canAutoRefresh()) return;
  range.value = presetRange(rangeKey.value as Exclude<TrendRangeKey, "custom">);
  load();
};

const data = computed(() => trend.data.value);
const summary = computed(() => summarizeTrend(data.value?.buckets ?? []));
const hostNetwork = computed(() => data.value?.networkMode === "host");
const nodeState = computed(() => {
  if (trend.error.value === TREND_NODE_OFFLINE) return "offline";
  if (trend.error.value === TREND_NODE_OUTDATED) return "outdated";
  return trend.error.value ? "error" : "ok";
});

const chartDefs = computed<{ kind: TrendChartKind; title: string; subtitle?: string }[]>(() => {
  const cpuLimit = data.value?.cpuLimit ?? 0;
  const buckets = data.value?.buckets ?? [];
  const memLimit = buckets[buckets.length - 1]?.memLimit ?? 0;
  const all: { kind: TrendChartKind; title: string; subtitle?: string }[] = [
    {
      kind: "traffic",
      title: t("TXT_CODE_instanceTrend.chartTraffic"),
      subtitle: t("TXT_CODE_instanceTrend.chartTrafficSub")
    },
    { kind: "speed", title: t("TXT_CODE_instanceTrend.chartSpeed") },
    {
      kind: "cpu",
      title: t("TXT_CODE_instanceTrend.chartCpu"),
      subtitle: cpuLimit
        ? t("TXT_CODE_instanceTrend.chartCpuSubLimit", { limit: cpuLimit })
        : t("TXT_CODE_instanceTrend.chartCpuSubNoLimit")
    },
    {
      kind: "mem",
      title: t("TXT_CODE_instanceTrend.chartMemory"),
      subtitle: memLimit > 0 ? `100% = ${formatMemory(memLimit)}` : undefined
    }
  ];
  return hostNetwork.value ? all.filter((c) => c.kind === "cpu" || c.kind === "mem") : all;
});

/** Same three states, colours and icons as the terminal page. */
const status = computed(() => {
  const code = data.value?.status as INSTANCE_STATUS_CODE | undefined;
  if (code === undefined) return undefined;
  const text = INSTANCE_STATUS[code] ?? "";
  if (code === INSTANCE_STATUS_CODE.RUNNING) {
    return { text, color: "green", icon: CheckCircleOutlined };
  }
  if (code === INSTANCE_STATUS_CODE.BUSY) return { text, color: "red", icon: LoadingOutlined };
  return { text, color: undefined, icon: InfoCircleOutlined };
});

const back = () => router.push({ path: "/overview" });

/** The first element of the page, to scroll the page back to its top when it opens. */
const pageTop = ref<HTMLElement>();

let refreshTimer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  // Opened from a scrolled list, the page would start in the middle of its charts.
  if (pageTop.value) scrollContainersToTop(pageTop.value);
  load();
  refreshTimer = setInterval(autoRefresh, TREND_REFRESH_MS);
});
onUnmounted(() => {
  if (refreshTimer) clearInterval(refreshTimer);
  if (dragLoadTimer) clearTimeout(dragLoadTimer);
});

defineExpose({ rangeKey, range, summary, autoRefresh, onRangeChange, onRangeMove, onZoomChange });
</script>

<template>
  <card-panel :full-height="false">
    <template #body>
      <div ref="pageTop" class="trend-bar">
        <a-tooltip :title="t('TXT_CODE_instanceTrend.back')">
          <a-button
            class="trend-back"
            size="middle"
            :aria-label="t('TXT_CODE_instanceTrend.back')"
            @click="back"
          >
            <arrow-left-outlined />
          </a-button>
        </a-tooltip>
        <a-typography-title class="trend-instance-name" :level="4" :title="data?.nickname">
          <line-chart-outlined class="trend-instance-icon" />
          {{ data?.nickname ?? "" }}
        </a-typography-title>
        <span v-if="data" class="trend-tags">
          <a-tag v-if="status?.text" class="trend-status" :color="status.color">
            <component :is="status.icon" />
            {{ status.text }}
          </a-tag>
          <a-tag color="purple">Docker</a-tag>
        </span>
        <span class="trend-spacer" />
        <trend-help />
        <trend-range-control
          :range-key="rangeKey"
          :range="range"
          :now="props.now"
          @change="onRangeChange"
        />
      </div>

      <a-result
        v-if="nodeState === 'offline'"
        status="warning"
        :title="t('TXT_CODE_instanceTrend.nodeOffline')"
      />
      <a-result
        v-else-if="nodeState === 'outdated'"
        status="warning"
        :title="t('TXT_CODE_instanceTrend.nodeOutdated')"
      />
      <a-result v-else-if="nodeState === 'error'" status="error" :title="trend.error.value" />
      <template v-else>
        <trend-summary :summary="summary" />
        <a-alert
          v-if="hostNetwork"
          class="trend-host-network"
          type="info"
          show-icon
          :message="t('TXT_CODE_instanceTrend.hostNetwork')"
        />
        <div class="trend-charts">
          <trend-chart
            v-for="c in chartDefs"
            :key="c.kind"
            ref="charts"
            :kind="c.kind"
            :title="c.title"
            :subtitle="c.subtitle"
            :daemon-id="daemonId"
            :instance-uuid="instanceUuid"
            :range="range"
            :range-data="data"
            :range-loaded="trend.loaded.value"
            :preload="preload"
            @range-move="onRangeMove"
            @zoom-change="(z: boolean) => onZoomChange(c.kind, z)"
            @drag-change="(d: boolean) => (dragging = d)"
          />
        </div>
      </template>
    </template>
  </card-panel>
</template>

<style lang="scss" scoped>
.trend-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 16px;
}
.trend-back {
  flex: none;
  width: 32px;
  padding: 0;
}
.trend-instance-name.ant-typography {
  max-width: min(480px, 100%);
  margin: 0 2px 0 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trend-instance-icon {
  margin-right: 4px;
  color: var(--color-primary);
}
.trend-tags {
  white-space: nowrap;
}
.trend-spacer {
  flex: 1;
}
.trend-host-network {
  margin-bottom: 10px;
}
.trend-charts {
  display: grid;
  // Two by two, so four charts never leave one alone on a row.
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  @media (max-width: 900px) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
