<script setup lang="ts">
import { t } from "@/lang/i18n";

const gestures = [
  {
    key: t("TXT_CODE_instanceTrend.helpWheel"),
    text: t("TXT_CODE_instanceTrend.helpWheelText")
  },
  {
    key: t("TXT_CODE_instanceTrend.helpDrag"),
    text: t("TXT_CODE_instanceTrend.helpDragText")
  },
  {
    key: t("TXT_CODE_instanceTrend.helpDblClick"),
    text: t("TXT_CODE_instanceTrend.helpDblClickText")
  }
];
</script>

<template>
  <a-popover
    :title="t('TXT_CODE_instanceTrend.helpTitle')"
    :trigger="['hover', 'focus']"
    placement="bottom"
  >
    <template #content>
      <div class="trend-help-card">
        <div v-for="g in gestures" :key="g.key" class="trend-help-row">
          <kbd>{{ g.key }}</kbd>
          <span>{{ g.text }}</span>
        </div>
        <div class="trend-help-row trend-help-band">
          <i />
          <span>{{ t("TXT_CODE_instanceTrend.notRunningTip") }}</span>
        </div>
      </div>
    </template>
    <a-button
      class="trend-help-button"
      size="middle"
      :aria-label="t('TXT_CODE_instanceTrend.helpTitle')"
    >
      <svg
        viewBox="0 0 24 24"
        width="17"
        height="17"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="6.5" y="3" width="11" height="18" rx="5.5" />
        <path d="M12 7v3.5" />
      </svg>
    </a-button>
  </a-popover>
</template>

<style lang="scss" scoped>
.trend-help-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  padding: 0;
}
.trend-help-card {
  max-width: 280px;
  text-align: left;
  font-size: 13px;
}
.trend-help-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  kbd {
    flex: none;
    padding: 0 7px;
    border: 1px solid var(--color-gray-5);
    border-radius: 4px;
    background: var(--color-gray-2);
    font-family: inherit;
    font-size: 12px;
    line-height: 20px;
  }
}
.trend-help-band {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--color-gray-4);
  i {
    flex: none;
    width: 38px;
    height: 16px;
    border-radius: 3px;
    // The colour of the "not running" band in the charts, a little stronger.
    background: rgba(136, 136, 136, 0.22);
  }
}
</style>
