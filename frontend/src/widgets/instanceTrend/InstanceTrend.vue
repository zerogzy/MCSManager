<script setup lang="ts">
import CardPanel from "@/components/CardPanel.vue";
import { router } from "@/config/router";
import { useLayoutCardTools } from "@/hooks/useCardTools";
import { summarizeTrend, useInstanceTrend } from "@/hooks/useInstanceTrend";
import { matchPreset, type TimeWindow } from "@/hooks/useTrendViewport";
import { t } from "@/lang/i18n";
import { TREND_NODE_OFFLINE, TREND_NODE_OUTDATED } from "@/services/apis/instanceTrend";
import { formatBytes, formatPercent } from "@/tools/trendFormat";
import type { LayoutCard } from "@/types";
import { INSTANCE_STATUS, INSTANCE_STATUS_CODE } from "@/types/const";
import { ArrowLeftOutlined } from "@ant-design/icons-vue";
import { computed, onMounted, onUnmounted, ref } from "vue";
import TrendChart from "./TrendChart.vue";
import type { TrendChartKind } from "./trendChartOptions";
import TrendRangeControl from "./TrendRangeControl.vue";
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
const trend = useInstanceTrend(
  () => daemonId,
  () => instanceUuid
);

const charts = ref<InstanceType<typeof TrendChart>[]>([]);
const zoomedCharts = ref(new Set<string>());
const dragging = ref(false);

const load = () => trend.load(range.value.from, range.value.to);

/** Presets and the custom picker: every chart goes back to the whole range. */
const onRangeChange = (key: TrendRangeKey, next: TimeWindow) => {
  rangeKey.value = key;
  range.value = next;
  charts.value.forEach((c) => c?.reset());
  load();
};

/** A drag moved the selected range: custom, or the matching preset when it ends now. */
let dragLoadTimer: ReturnType<typeof setTimeout> | undefined;
const onRangeMove = (next: TimeWindow) => {
  range.value = next;
  rangeKey.value = matchPreset(next, now(), TREND_PRESETS) ?? "custom";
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

const tiles = computed(() => [
  {
    label: t("TXT_CODE_instanceTrend.totalDownload"),
    value: summary.value.download === null ? "—" : formatBytes(summary.value.download)
  },
  {
    label: t("TXT_CODE_instanceTrend.totalUpload"),
    value: summary.value.upload === null ? "—" : formatBytes(summary.value.upload)
  },
  {
    label: t("TXT_CODE_instanceTrend.avgCpu"),
    value: summary.value.cpu === null ? "—" : formatPercent(summary.value.cpu, 0)
  },
  {
    label: t("TXT_CODE_instanceTrend.avgMemory"),
    value: summary.value.mem === null ? "—" : formatPercent(summary.value.mem)
  }
]);

const chartDefs = computed<{ kind: TrendChartKind; title: string; subtitle?: string }[]>(() => {
  const cpuLimit = data.value?.cpuLimit ?? 0;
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
    { kind: "mem", title: t("TXT_CODE_instanceTrend.chartMemory") }
  ];
  return hostNetwork.value ? all.filter((c) => c.kind === "cpu" || c.kind === "mem") : all;
});

const statusText = computed(() =>
  data.value ? INSTANCE_STATUS[data.value.status as INSTANCE_STATUS_CODE] ?? "" : ""
);

const back = () => router.push({ path: "/overview" });

let refreshTimer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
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
      <div class="trend-bar">
        <a-button size="small" @click="back">
          <arrow-left-outlined />
          {{ t("TXT_CODE_instanceTrend.back") }}
        </a-button>
        <span class="trend-instance-name" :title="data?.nickname">{{ data?.nickname ?? "" }}</span>
        <a-tag v-if="data">Docker</a-tag>
        <a-typography-text type="secondary">{{ statusText }}</a-typography-text>
        <span class="trend-spacer" />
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
        <div class="trend-tiles">
          <div v-for="tile in tiles" :key="tile.label" class="trend-tile">
            <div class="trend-tile-label">{{ tile.label }}</div>
            <div class="trend-tile-value">{{ tile.value }}</div>
          </div>
        </div>
        <a-typography-text type="secondary" class="trend-help">
          {{ t("TXT_CODE_instanceTrend.chartHelp") }}
        </a-typography-text>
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
  gap: 8px 10px;
  margin-bottom: 12px;
}
.trend-instance-name {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.trend-spacer {
  flex: 1;
}
.trend-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 8px;
  margin-bottom: 10px;
}
.trend-tile {
  padding: 9px 12px;
  border: 1px solid var(--color-gray-4);
  border-radius: 8px;
}
.trend-tile-label {
  font-size: 12px;
  color: var(--color-gray-8);
}
.trend-tile-value {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.trend-help {
  display: block;
  font-size: 12px;
  margin: 0 2px 10px;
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
