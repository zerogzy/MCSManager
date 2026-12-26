<script setup lang="ts">
import { t } from "@/lang/i18n";
import { backupSummary } from "@/services/apis/backup";
import { storageProblem } from "@/tools/backupReasons";
import { computed, onMounted, ref } from "vue";

// What happens to the backups of instances that are about to be deleted.

const props = defineProps<{
  daemonId: string;
  instances: { instanceUuid: string; name: string }[];
}>();

const emit = defineEmits<{
  /** The answer is there: why nothing can be deleted, or an empty text. */
  ready: [blockedReason: string];
}>();

const summary = ref<IBackupSummary>();
const loading = ref(true);

const problem = computed(() => (summary.value ? storageProblem(summary.value.storage) : ""));

/** The node keeps instances whose backups it cannot delete. */
const kept = computed(() =>
  problem.value && summary.value?.storage !== "notConfigured"
    ? summary.value!.instances.filter((v) => v.inStorage)
    : []
);
const keptNames = computed(() =>
  props.instances
    .filter((v) => kept.value.some((k) => k.instanceUuid === v.instanceUuid))
    .map((v) => v.name)
    .join("、")
);
const count = computed(() =>
  problem.value ? 0 : (summary.value?.instances ?? []).reduce((sum, v) => sum + v.backups, 0)
);
const elsewhere = computed(() => summary.value?.instances.some((v) => v.elsewhere));

onMounted(async () => {
  try {
    const { value } = await backupSummary().execute({
      params: { daemonId: props.daemonId },
      data: { uuids: props.instances.map((v) => v.instanceUuid) },
      forceRequest: true
    });
    summary.value = value;
  } catch (err: any) {
    // The node checks everything again, so a missing answer blocks nothing.
    console.error(err);
  } finally {
    loading.value = false;
    const all = props.instances.length > 0 && kept.value.length === props.instances.length;
    emit("ready", all ? problem.value : "");
  }
});
</script>

<template>
  <a-spin v-if="loading" size="small" />
  <div v-else class="backup-notice" data-testid="delete-backup-notice">
    <a-alert
      v-if="count"
      type="warning"
      show-icon
      :message="t('TXT_CODE_backupDelete.count', { n: count })"
    />
    <a-alert
      v-if="kept.length"
      type="error"
      show-icon
      :message="
        instances.length > 1
          ? t('TXT_CODE_backupDelete.keptNames', { reason: problem, names: keptNames })
          : t('TXT_CODE_backupDelete.kept', { reason: problem })
      "
    />
    <a-alert v-if="elsewhere" type="info" show-icon :message="t('TXT_CODE_backupDelete.elsewhere')" />
  </div>
</template>

<style lang="scss" scoped>
.backup-notice {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
