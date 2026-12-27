<script setup lang="ts">
import { t } from "@/lang/i18n";
import { storageProblem } from "@/tools/backupReasons";
import { convertFileSize } from "@/tools/fileSize";
import { computed } from "vue";

// What a queued or running task is doing, for the first row of the backup table.

const props = defineProps<{
  task: IBackupTask;
  storage: IBackupStatus["storage"];
}>();

const cleaning = computed(() => props.task.kind === "backup" && props.task.phase === "cleanup");

const percent = computed(() => {
  if (cleaning.value) return 100;
  // Without a total the percentage belongs to something else, for example an unlock.
  return props.task.totalBytes ? (props.task.percent ?? 0) * 100 : 0;
});

/** Like "6.3 GB": without the zeros at the end. */
const size = (bytes: number) =>
  convertFileSize(String(bytes))
    .replace(/(\.\d*?)0+ /, "$1 ")
    .replace(". ", " ");

const text = computed(() => {
  const { kind, queued, ahead, bytesDone = 0, totalBytes, filesDone = 0, totalFiles } = props.task;
  if (queued) {
    return ahead
      ? t("TXT_CODE_backupPage.queuedBehind", { n: ahead })
      : t("TXT_CODE_backupPage.queued");
  }
  const problem = storageProblem(props.storage);
  if (problem) return t("TXT_CODE_backupPage.retrying", { reason: problem });
  if (cleaning.value) return t("TXT_CODE_backupPage.cleaning");
  if (!totalBytes) return t("TXT_CODE_backupPage.checking");
  const bytes = { done: size(bytesDone), total: size(totalBytes) };
  if (kind === "restore") return t("TXT_CODE_backupPage.restoredBytes", bytes);
  return t("TXT_CODE_backupPage.checkedFiles", {
    ...bytes,
    files: filesDone.toLocaleString("en-US"),
    totalFiles: (totalFiles ?? 0).toLocaleString("en-US")
  });
});
</script>

<template>
  <span v-if="task.queued" data-testid="backup-task-text">{{ text }}</span>
  <div v-else class="task-progress">
    <a-progress
      class="task-bar"
      data-testid="backup-task-bar"
      :percent="percent"
      :show-info="false"
      status="normal"
    />
    <a-typography-text type="secondary" data-testid="backup-task-text">{{ text }}</a-typography-text>
  </div>
</template>

<style lang="scss" scoped>
.task-progress {
  text-align: left;
}

.task-bar {
  display: block;
  margin: 0 0 6px;
  font-size: 0;
  line-height: 0;
}
</style>
