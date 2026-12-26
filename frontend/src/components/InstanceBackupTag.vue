<script setup lang="ts">
import { t } from "@/lang/i18n";
import { computed } from "vue";

const props = defineProps<{
  instance?: Partial<IInstanceBackupFlags> | null;
}>();

const tag = computed(() => {
  if (props.instance?.restoring) {
    return { color: "blue", text: t("TXT_CODE_backupState.restoring") };
  }
  if (props.instance?.deleting) return { color: "red", text: t("TXT_CODE_backupState.deleting") };
  if (props.instance?.restoreUnfinished) {
    return { color: "orange", text: t("TXT_CODE_backupState.unfinished") };
  }
  return undefined;
});
</script>

<template>
  <a-tag v-if="tag" class="m-0" :color="tag.color" data-testid="backup-tag">{{ tag.text }}</a-tag>
</template>
