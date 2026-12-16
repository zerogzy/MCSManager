<script setup lang="ts">
import type { TrendSummary } from "@/hooks/useInstanceTrend";
import { t } from "@/lang/i18n";
import { formatBytes, formatPercent } from "@/tools/trendFormat";
import { computed } from "vue";
import { TREND_COLORS } from "./trendChartOptions";

const props = defineProps<{
  summary: TrendSummary;
}>();

/** Number and unit, shown in two sizes: "1.00 MB", "51%". */
const split = (text: string) => {
  const unit = text.replace(/^[\d.]+/, "");
  return { number: text.slice(0, text.length - unit.length), unit };
};
const NO_DATA = { number: "—", unit: "" };
const bytes = (v: number | null) => (v === null ? NO_DATA : split(formatBytes(v)));
const percent = (v: number | null, digits?: number) =>
  v === null ? NO_DATA : split(formatPercent(v, digits));

// Each gradient ends in the colour of the matching line. Fixed pairs, because
// older browsers lack `color-mix`.
const cards = computed(() => [
  {
    icon: "download",
    label: t("TXT_CODE_instanceTrend.totalDownload"),
    color: TREND_COLORS.download,
    light: "#62a1e9",
    ...bytes(props.summary.download)
  },
  {
    icon: "upload",
    label: t("TXT_CODE_instanceTrend.totalUpload"),
    color: TREND_COLORS.upload,
    light: "#f79a6a",
    ...bytes(props.summary.upload)
  },
  {
    icon: "cpu",
    label: t("TXT_CODE_instanceTrend.avgCpu"),
    color: TREND_COLORS.cpu,
    light: "#55c0c0",
    ...percent(props.summary.cpu, 0)
  },
  {
    icon: "mem",
    label: t("TXT_CODE_instanceTrend.avgMemory"),
    color: TREND_COLORS.mem,
    light: "#ac8af9",
    ...percent(props.summary.mem)
  }
]);
</script>

<template>
  <div class="trend-summary">
    <div class="trend-tiles">
      <div v-for="card in cards" :key="card.icon" class="trend-tile">
        <span
          class="trend-tile-icon"
          :style="{ background: `linear-gradient(140deg, ${card.light}, ${card.color})` }"
        >
          <svg
            viewBox="0 0 24 24"
            :width="card.icon === 'cpu' || card.icon === 'mem' ? 21 : 27"
            :height="card.icon === 'cpu' || card.icon === 'mem' ? 21 : 27"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <template v-if="card.icon === 'cpu'">
              <rect x="5.5" y="5.5" width="13" height="13" rx="2.5" />
              <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
              <path
                d="M9.5 5.5v-3M14.5 5.5v-3M9.5 21.5v-3M14.5 21.5v-3M5.5 9.5h-3M5.5 14.5h-3M21.5 9.5h-3M21.5 14.5h-3"
              />
            </template>
            <template v-else-if="card.icon === 'mem'">
              <path d="M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v8.5h-19V8A1.5 1.5 0 0 1 4 6.5z" />
              <path d="M7 10v3M12 10v3M17 10v3M6 16.5v3M10 16.5v3M14 16.5v3M18 16.5v3" />
            </template>
            <template v-else>
              <path
                d="M6.9 18.8a5.2 5.2 0 0 1-.9-10.32 6.5 6.5 0 0 1 12.4 1.25 4.6 4.6 0 0 1-.8 9.07z"
                fill="currentColor"
                stroke="none"
              />
              <path
                :d="
                  card.icon === 'download'
                    ? 'M12 9.8v5.6M9.7 13.2l2.3 2.3 2.3-2.3'
                    : 'M12 15.5V9.9M9.7 12.2 12 9.9l2.3 2.3'
                "
                :stroke="card.color"
              />
            </template>
          </svg>
        </span>
        <div class="trend-tile-text">
          <div class="trend-tile-label" :title="card.label">{{ card.label }}</div>
          <div class="trend-tile-value">
            {{ card.number }}<small v-if="card.unit">{{ card.unit }}</small>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.trend-summary {
  container-type: inline-size;
  margin-bottom: 12px;
}
.trend-tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.trend-tile {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--color-gray-3);
  border-radius: 6px;
  background: var(--color-gray-2);
}
.trend-tile-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 11px;
  color: #fff;
}
.trend-tile-text {
  min-width: 0;
  text-align: left;
}
.trend-tile-label {
  overflow: hidden;
  font-size: 13px;
  line-height: 1.4;
  color: var(--color-gray-8);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trend-tile-value {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  small {
    font-size: 13px;
    font-weight: 400;
    color: var(--color-gray-8);
    white-space: pre;
  }
}
@container (max-width: 859.98px) {
  .trend-tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (max-width: 420px) {
  .trend-tiles {
    gap: 8px;
  }
  .trend-tile {
    gap: 8px;
    padding: 10px;
  }
  .trend-tile-value {
    font-size: 18px;
  }
}
</style>
