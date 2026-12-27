<script setup lang="ts">
import { t } from "@/lang/i18n";
import { convertFileSize } from "@/tools/fileSize";
import { deselect, isCovered, isPartial, select } from "@/tools/pathSelection";
import { getValidatorErrorMsg } from "@/tools/validator";
import { parseTimestamp } from "@/tools/time";
import type { AntColumnsType } from "@/types/ant";
import { useScreen } from "@/hooks/useScreen";
import { FileOutlined, FolderOutlined } from "@ant-design/icons-vue";
import { computed, onMounted, ref } from "vue";

export interface PickerItem {
  name: string;
  isFolder: boolean;
  size: number;
  /** Milliseconds or a text that is shown as it is. */
  time: number | string;
}

export interface PickerPage {
  items: PickerItem[];
  total: number;
  pageSize: number;
}

const props = defineProps<{
  /** Reads one page of a folder; pages start at 1 and the root folder is "". */
  load: (folder: string, page: number) => Promise<PickerPage>;
}>();

const selection = defineModel<string[]>("selection", { required: true });

const { isPhone } = useScreen();
/** Fewer rows fit without scrolling; a scroll area would leave a gap at the right. */
const ROWS_WITHOUT_SCROLL = 6;
const folder = ref("");
const page = ref(1);
const data = ref<PickerPage>({ items: [], total: 0, pageSize: 100 });
const loading = ref(false);
const error = ref("");
const onlySelected = ref(false);
/** Which of the seen paths are folders, for the list of selected items. */
const folders = ref(new Set<string>());

interface Row extends PickerItem {
  path: string;
}

const join = (name: string) => (folder.value ? `${folder.value}/${name}` : name);

const rows = computed<Row[]>(() => {
  if (!onlySelected.value) {
    return data.value.items.map((item) => ({ ...item, path: join(item.name) }));
  }
  return [...selection.value].sort().map((path) => ({
    path,
    name: path,
    isFolder: folders.value.has(path),
    size: 0,
    time: ""
  }));
});

const crumbs = computed(() => {
  const parts = folder.value ? folder.value.split("/") : [];
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }));
});

const columns = computed<AntColumnsType[]>(() => {
  const name = { title: t("TXT_CODE_94c193de"), key: "name" } as AntColumnsType;
  if (onlySelected.value) return [name];
  const size = { title: t("TXT_CODE_94bb113a"), key: "size", width: 110 } as AntColumnsType;
  const time = { title: t("TXT_CODE_d3b29478"), key: "time", width: 180 } as AntColumnsType;
  return isPhone.value ? [name, size] : [name, size, time];
});

let request = 0;
/** Opens a folder. A slower answer for a folder that was left again is dropped. */
const open = async (nextFolder: string, nextPage = 1) => {
  const current = ++request;
  loading.value = true;
  error.value = "";
  onlySelected.value = false;
  try {
    const result = await props.load(nextFolder, nextPage);
    if (current !== request) return;
    folder.value = nextFolder;
    page.value = nextPage;
    data.value = result;
    for (const item of result.items) if (item.isFolder) folders.value.add(join(item.name));
  } catch (err: any) {
    if (current === request) error.value = getValidatorErrorMsg(err);
  } finally {
    if (current === request) loading.value = false;
  }
};

const rowSelection = computed(() => ({
  columnWidth: 44,
  selectedRowKeys: rows.value
    .map((row) => row.path)
    .filter((path) => selection.value.includes(path) || isCovered(selection.value, path)),
  getCheckboxProps: (row: Row) => ({
    // A selected parent folder includes it; it cannot be taken out on its own.
    disabled: isCovered(selection.value, row.path),
    indeterminate: isPartial(selection.value, row.path)
  }),
  onSelect: (row: Row, on: boolean) => change([row.path], on),
  onSelectAll: (on: boolean) =>
    change(
      rows.value.map((row) => row.path),
      on
    )
}));

const change = (paths: string[], on: boolean) => {
  selection.value = on ? select(selection.value, paths) : deselect(selection.value, paths);
};

const formatTime = (time: number | string) =>
  typeof time === "number" ? parseTimestamp(time) : time;

onMounted(() => open(""));

defineExpose({ isFolder: (path: string) => folders.value.has(path) });
</script>

<template>
  <div class="file-picker">
    <div class="picker-bar">
      <div class="picker-crumbs">
        <a data-testid="picker-root" @click="open('')">/</a>
        <template v-for="crumb in crumbs" :key="crumb.path">
          <span class="picker-separator">&gt;</span>
          <a @click="open(crumb.path)">{{ crumb.name }}</a>
        </template>
      </div>
      <a-typography-text type="secondary" data-testid="picker-count">
        {{ t("TXT_CODE_filePicker.count", { n: selection.length }) }}
      </a-typography-text>
      <a data-testid="picker-only-selected" @click="onlySelected = !onlySelected">
        {{
          onlySelected ? t("TXT_CODE_filePicker.showAll") : t("TXT_CODE_filePicker.onlySelected")
        }}
      </a>
    </div>
    <a-alert v-if="error" class="mb-8" type="error" show-icon :message="error" />
    <a-table
      size="small"
      row-key="path"
      :columns="columns"
      :data-source="rows"
      :loading="loading"
      :row-selection="rowSelection"
      :scroll="rows.length > ROWS_WITHOUT_SCROLL ? { y: 'min(320px, 40vh)' } : undefined"
      :pagination="
        !onlySelected && data.total > data.pageSize
          ? {
            current: page,
            pageSize: data.pageSize,
            total: data.total,
            showSizeChanger: false,
            size: 'small'
          }
          : false
      "
      @change="(p: { current?: number }) => open(folder, p.current ?? 1)"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'">
          <FolderOutlined v-if="record.isFolder" class="mr-8" />
          <FileOutlined v-else class="mr-8" />
          <a v-if="record.isFolder && !onlySelected" @click="open(record.path)">
            {{ record.name }}
          </a>
          <span v-else>{{ record.name }}</span>
        </template>
        <template v-else-if="column.key === 'size'">
          {{ record.isFolder ? "--" : convertFileSize(String(record.size)) }}
        </template>
        <template v-else-if="column.key === 'time'">{{ formatTime(record.time) }}</template>
      </template>
    </a-table>
  </div>
</template>

<style lang="scss" scoped>
.picker-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-bottom: 8px;
}

.picker-crumbs {
  flex: 1;
  min-width: 120px;
  word-break: break-all;
}

.picker-separator {
  margin: 0 6px;
  opacity: 0.5;
}

.file-picker :deep(.ant-table-cell) {
  word-break: break-all;
}
</style>
