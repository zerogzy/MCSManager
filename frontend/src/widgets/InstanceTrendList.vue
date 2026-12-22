<script setup lang="ts">
import CardPanel from "@/components/CardPanel.vue";
import { router } from "@/config/router";
import { t } from "@/lang/i18n";
import { remoteNodeList } from "@/services/apis";
import {
  instanceTrendList,
  type InstanceTrendListEntry,
  type InstanceTrendListResponse
} from "@/services/apis/instanceTrend";
import { formatMemory, formatPercent, formatRate } from "@/tools/trendFormat";
import { reportErrorMsg } from "@/tools/validator";
import type { LayoutCard } from "@/types";
import { INSTANCE_STATUS, INSTANCE_STATUS_CODE } from "@/types/const";
import { SearchOutlined } from "@ant-design/icons-vue";
import type { TableColumnType } from "ant-design-vue";
import { computed, onMounted, onUnmounted, ref } from "vue";

defineProps<{
  card: LayoutCard;
}>();

const TREND_LIST_REFRESH_MS = 5000;
const TREND_PAGE_PATH = "/overview/instance_trend";

const listApi = instanceTrendList();
const nodesApi = remoteNodeList();

const query = ref({
  daemonId: "all",
  status: "",
  instanceName: "",
  page: 1,
  pageSize: 10
});
const result = ref<InstanceTrendListResponse>();
const loading = ref(false);

const load = async (showLoading = true) => {
  if (showLoading) loading.value = true;
  try {
    const state = await listApi.execute({
      params: {
        daemonId: query.value.daemonId,
        page: query.value.page,
        page_size: query.value.pageSize,
        status: query.value.status || undefined,
        instance_name: query.value.instanceName || undefined
      },
      forceRequest: true
    });
    result.value = state.value;
  } catch (error: any) {
    if (showLoading) reportErrorMsg(error.message);
  } finally {
    loading.value = false;
  }
};

const search = () => {
  query.value.page = 1;
  load();
};

const nodeOptions = computed(() => [
  { value: "all", label: t("TXT_CODE_instanceTrend.allNodes") },
  ...(nodesApi.state.value ?? []).map((n) => ({
    value: n.uuid,
    label: n.remarks || `${n.ip}:${n.port}`
  }))
]);

const isDocker = (row: Partial<InstanceTrendListEntry>) => row.processType === "docker";
const canOpen = (row: Partial<InstanceTrendListEntry>) =>
  isDocker(row) && row.supportsTrend === true;
const isRunning = (row: Partial<InstanceTrendListEntry>) =>
  row.status === INSTANCE_STATUS_CODE.RUNNING;
const hasLive = (row: Partial<InstanceTrendListEntry>) => isDocker(row) && isRunning(row);

/** Current CPU, memory or speed of a running Docker instance; "—" otherwise. */
const liveText = (row: Partial<InstanceTrendListEntry>, key: string) => {
  if (!hasLive(row)) return "—";
  if (key === "cpu" && row.cpuUsage != null) return formatPercent(row.cpuUsage, 0);
  if (key === "memory" && row.memoryUsagePercent != null) {
    return `${formatPercent(row.memoryUsagePercent, 0)} / ${formatMemory(row.memoryLimit ?? 0)}`;
  }
  if (key === "speed" && row.rxRate != null) {
    return `↓ ${formatRate(row.rxRate)}  ↑ ${formatRate(row.txRate ?? 0)}`;
  }
  return "—";
};

const openTrend = async (row: InstanceTrendListEntry) => {
  if (!canOpen(row)) return;
  await router.push({
    path: TREND_PAGE_PATH,
    query: { daemonId: row.daemonId, instanceId: row.instanceUuid }
  });
  // The router keeps the window's scroll position; the trend page starts at its header.
  window.scrollTo({ top: 0 });
};

const columns = computed<TableColumnType<InstanceTrendListEntry>[]>(() => [
  { key: "name", title: t("TXT_CODE_instanceTrend.colName"), ellipsis: true, width: "22%" },
  { key: "status", title: t("TXT_CODE_instanceTrend.colStatus"), width: 100 },
  { key: "type", title: t("TXT_CODE_instanceTrend.colType"), width: 110 },
  { key: "cpu", title: "CPU", width: 80 },
  { key: "memory", title: t("TXT_CODE_instanceTrend.colMemory"), width: 150 },
  { key: "speed", title: t("TXT_CODE_instanceTrend.colSpeed"), width: 210 },
  { key: "node", title: t("TXT_CODE_instanceTrend.colNode"), ellipsis: true },
  { key: "action", title: "", width: 190, align: "right" }
]);

const rowClass = (row: InstanceTrendListEntry) =>
  canOpen(row) ? "trend-row clickable" : "trend-row disabled";
const customRow = (row: InstanceTrendListEntry) => ({ onClick: () => openTrend(row) });

let timer: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  nodesApi.execute().catch(() => {});
  await load();
  // Live values refresh every 5 s; skipped while the browser tab is hidden.
  timer = setInterval(() => {
    if (!document.hidden && !loading.value) load(false);
  }, TREND_LIST_REFRESH_MS);
});
onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <card-panel>
    <template #title>
      {{ card.title }}
      <a-typography-text type="secondary" class="trend-hint">
        {{ t("TXT_CODE_instanceTrend.listHint") }}
      </a-typography-text>
    </template>
    <template #body>
      <div class="trend-toolbar">
        <a-input-group compact class="trend-search">
          <a-select v-model:value="query.status" style="width: 100px" @change="search">
            <a-select-option value="">{{ t("TXT_CODE_c48f6f64") }}</a-select-option>
            <a-select-option
              v-for="code in [INSTANCE_STATUS_CODE.RUNNING, INSTANCE_STATUS_CODE.STOPPED]"
              :key="code"
              :value="String(code)"
            >
              {{ INSTANCE_STATUS[code] }}
            </a-select-option>
          </a-select>
          <a-input
            v-model:value.trim="query.instanceName"
            :placeholder="t('TXT_CODE_ce132192')"
            style="width: calc(100% - 100px)"
            allow-clear
            @press-enter="search"
            @change="search"
          >
            <template #suffix><search-outlined /></template>
          </a-input>
        </a-input-group>
        <a-select
          v-model:value="query.daemonId"
          class="trend-node-select"
          :options="nodeOptions"
          @change="search"
        />
      </div>
      <a-table
        :columns="columns"
        :data-source="result?.data ?? []"
        :row-key="(row: InstanceTrendListEntry) => `${row.daemonId}:${row.instanceUuid}`"
        :row-class-name="rowClass"
        :custom-row="customRow"
        :pagination="false"
        :loading="loading"
        :locale="{ emptyText: t('TXT_CODE_instanceTrend.empty') }"
        size="middle"
        table-layout="fixed"
        :scroll="{ x: 1000 }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <a-tooltip :title="record.nickname" placement="topLeft">
              <span class="trend-name">{{ record.nickname }}</span>
            </a-tooltip>
          </template>
          <template v-else-if="column.key === 'status'">
            <span class="trend-status">
              <i :class="['trend-dot', { on: isRunning(record) }]" />
              {{ INSTANCE_STATUS[record.status as INSTANCE_STATUS_CODE] ?? "-" }}
            </span>
          </template>
          <template v-else-if="column.key === 'type'">
            <a-tag>
              {{ isDocker(record) ? "Docker" : t("TXT_CODE_instanceTrend.typeNonDocker") }}
            </a-tag>
          </template>
          <template v-else-if="['cpu', 'memory', 'speed'].includes(String(column.key))">
            <span class="trend-num">{{ liveText(record, String(column.key)) }}</span>
          </template>
          <template v-else-if="column.key === 'node'">
            <a-tooltip :title="record.nodeName" placement="topLeft">
              <a-typography-text type="secondary">{{ record.nodeName }}</a-typography-text>
            </a-tooltip>
          </template>
          <template v-else-if="column.key === 'action'">
            <a-typography-link v-if="canOpen(record)">
              {{ t("TXT_CODE_instanceTrend.viewTrend") }} ›
            </a-typography-link>
            <a-typography-text v-else-if="!isDocker(record)" type="secondary">
              {{ t("TXT_CODE_instanceTrend.notSupported") }}
            </a-typography-text>
            <a-typography-text v-else type="warning">
              {{ t("TXT_CODE_instanceTrend.nodeOutdated") }}
            </a-typography-text>
          </template>
        </template>
      </a-table>
      <div class="trend-pager">
        <a-typography-text type="secondary">
          {{ t("TXT_CODE_instanceTrend.total", { n: result?.total ?? 0 }) }}
        </a-typography-text>
        <a-pagination
          v-model:current="query.page"
          v-model:page-size="query.pageSize"
          :total="result?.total ?? 0"
          :page-size-options="['10', '20', '50']"
          show-size-changer
          @change="load()"
        />
      </div>
    </template>
  </card-panel>
</template>

<style lang="scss" scoped>
.trend-hint {
  margin-left: 8px;
  font-size: 12px;
  font-weight: normal;
}
.trend-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
  margin-bottom: 12px;
}
.trend-search {
  max-width: 420px;
  flex: 1 1 280px;
}
.trend-node-select {
  min-width: 180px;
  max-width: 260px;
}
.trend-name {
  font-weight: 600;
}
.trend-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.trend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--color-gray-6);
  &.on {
    background: #0aac23;
  }
}
.trend-num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.trend-pager {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  margin-top: 12px;
}
:deep(.trend-row.clickable) {
  cursor: pointer;
}
:deep(.trend-row.disabled) {
  opacity: 0.55;
  cursor: default;
}
</style>
