<script setup lang="ts">
import { HISTORY_SPAN_MS, type TimeWindow } from "@/hooks/useTrendViewport";
import { t } from "@/lang/i18n";
import dayjs, { type Dayjs } from "dayjs";
import { ref, watch } from "vue";
import { TREND_PRESETS, type TrendRangeKey } from "./trendRange";

const props = defineProps<{
  rangeKey: TrendRangeKey;
  range: TimeWindow;
  now?: () => number;
}>();

const emit = defineEmits<{
  (e: "change", key: TrendRangeKey, range: TimeWindow): void;
}>();

const now = () => (props.now ?? Date.now)();
const presetKeys = Object.keys(TREND_PRESETS) as Exclude<TrendRangeKey, "custom">[];
const presetLabel: Record<string, string> = {
  "1h": "TXT_CODE_instanceTrend.range1h",
  "6h": "TXT_CODE_instanceTrend.range6h",
  "24h": "TXT_CODE_instanceTrend.range24h",
  "7d": "TXT_CODE_instanceTrend.range7d",
  "30d": "TXT_CODE_instanceTrend.range30d"
};

const pickerOpen = ref(false);
// The picker edits a draft; only confirming applies it, cancelling restores the range.
const draft = ref<[Dayjs, Dayjs]>([dayjs(props.range.from), dayjs(props.range.to)]);
const confirmed = ref(false);

// Follow range changes made elsewhere (dragging a chart) while the picker is closed.
watch(
  () => props.range,
  (r) => {
    if (!pickerOpen.value) draft.value = [dayjs(r.from), dayjs(r.to)];
  }
);

const selectPreset = (key: Exclude<TrendRangeKey, "custom">) => {
  const to = now();
  emit("change", key, { from: to - TREND_PRESETS[key], to });
};

const openCustom = () => {
  draft.value = [dayjs(props.range.from), dayjs(props.range.to)];
  confirmed.value = false;
  pickerOpen.value = true;
};

const onOpenChange = (open: boolean) => {
  pickerOpen.value = open;
  if (!open && !confirmed.value) {
    draft.value = [dayjs(props.range.from), dayjs(props.range.to)];
  }
};

const onOk = (value: [Dayjs, Dayjs] | [string, string]) => {
  const [start, end] = (value as [Dayjs, Dayjs]).map((v) => dayjs(v));
  if (!start || !end || !start.isBefore(end)) return;
  confirmed.value = true;
  emit("change", "custom", { from: start.valueOf(), to: end.valueOf() });
};

const earliest = () => dayjs(now() - HISTORY_SPAN_MS);
const latest = () => dayjs(now());

/** Days before the 30-day history or after today cannot be picked. */
const disabledDate = (current: Dayjs) =>
  current.isBefore(earliest(), "day") || current.isAfter(latest(), "day");

const numbers = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

/** On the first and last allowed day, times outside the history cannot be picked. */
const disabledTime = (current: Dayjs | null) => {
  if (!current) return {};
  const lo = earliest();
  const hi = latest();
  if (current.isSame(lo, "day")) {
    return {
      disabledHours: () => numbers(0, lo.hour()),
      disabledMinutes: (h: number) => (h === lo.hour() ? numbers(0, lo.minute()) : [])
    };
  }
  if (current.isSame(hi, "day")) {
    return {
      disabledHours: () => numbers(hi.hour() + 1, 24),
      disabledMinutes: (h: number) => (h === hi.hour() ? numbers(hi.minute() + 1, 60) : [])
    };
  }
  return {};
};

defineExpose({ disabledDate, disabledTime, onOk, onOpenChange, openCustom, draft });
</script>

<template>
  <div class="trend-range">
    <a-radio-group :value="rangeKey" button-style="solid" size="default">
      <a-radio-button v-for="key in presetKeys" :key="key" :value="key" @click="selectPreset(key)">
        {{ t(presetLabel[key]) }}
      </a-radio-button>
      <a-radio-button value="custom" @click="openCustom">
        {{ t("TXT_CODE_instanceTrend.rangeCustom") }}
      </a-radio-button>
    </a-radio-group>
    <a-range-picker
      v-model:value="draft"
      :open="pickerOpen"
      :class="['trend-range-picker', { hidden: rangeKey !== 'custom' && !pickerOpen }]"
      size="middle"
      show-time
      format="YYYY-MM-DD HH:mm"
      :allow-clear="false"
      :disabled-date="disabledDate"
      :disabled-time="disabledTime"
      :placeholder="[t('TXT_CODE_instanceTrend.start'), t('TXT_CODE_instanceTrend.end')]"
      @open-change="onOpenChange"
      @ok="onOk"
    />
  </div>
</template>

<style lang="scss" scoped>
.trend-range {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.trend-range-picker {
  width: 340px;
  max-width: 100%;
  &.hidden {
    // Kept mounted so the popup can open from the "custom" button.
    // Out of the flow, or it takes a line of its own on narrow screens.
    position: absolute;
    right: 0;
    bottom: 0;
    visibility: hidden;
    width: 0;
    padding: 0;
    border: 0;
  }
}
</style>
