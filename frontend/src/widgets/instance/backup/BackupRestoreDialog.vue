<script setup lang="ts">
import FilePicker, { type PickerPage } from "@/components/FilePicker.vue";
import ReasonButton from "@/components/ReasonButton.vue";
import { t } from "@/lang/i18n";
import { backupFiles, isBackupRefusal, restoreBackup } from "@/services/apis/backup";
import { refusalText } from "@/tools/backupReasons";
import { convertFileSize } from "@/tools/fileSize";
import { parseTimestamp } from "@/tools/time";
import { computed, ref } from "vue";

const props = defineProps<{
  daemonId: string;
  instanceId: string;
  /** 0 for no limit. */
  diskLimitBytes: number;
  /** Why nothing can be restored now; browsing stays possible. */
  reason: string;
  run: (send: () => Promise<{ value?: unknown }>, kind: "restore") => Promise<boolean>;
}>();

type Mode = "exact" | "keep";

const isOpen = ref(false);
const step = ref<"browse" | "confirm">("browse");
const backup = ref<IBackupEntry>();
const picked = ref<string[]>([]);
/** What will be restored. Empty means the whole backup. */
const items = ref<string[]>([]);
const mode = ref<Mode>("exact");
const canGoBack = ref(false);
const picker = ref<InstanceType<typeof FilePicker>>();
const submitting = ref(false);

const params = { daemonId: props.daemonId, uuid: props.instanceId };

const load = async (folder: string, page: number): Promise<PickerPage> => {
  const { value } = await backupFiles().execute({
    params: { ...params, backupId: backup.value!.id, folder, page }
  });
  if (!value || isBackupRefusal(value)) {
    throw new Error(refusalText(value?.code ?? "", value?.detail));
  }
  return {
    total: value.total,
    pageSize: value.pageSize,
    items: value.items.map(({ name, type, size, time }) => ({
      name,
      isFolder: type === "dir",
      size,
      time
    }))
  };
};

const MAX_NAMES = 5;
const whatText = computed(() => {
  const count = items.value.length;
  if (!count) return t("TXT_CODE_backupRestore.whole");
  const names = items.value
    .slice(0, MAX_NAMES)
    .map((item) => (picker.value?.isFolder(item) ? `${item}/` : item))
    .join("、");
  return count > MAX_NAMES
    ? t("TXT_CODE_backupRestore.more", { names, n: count })
    : t("TXT_CODE_backupRestore.some", { names });
});

/** Only for the whole backup, because the size of a selection is not known. */
const overDiskLimit = computed(
  () =>
    !items.value.length &&
    props.diskLimitBytes > 0 &&
    (backup.value?.size ?? 0) > props.diskLimitBytes
);

const openBrowser = (entry: IBackupEntry) => {
  backup.value = entry;
  picked.value = [];
  step.value = "browse";
  canGoBack.value = true;
  isOpen.value = true;
};

/** Goes straight to the confirmation, for the whole backup or for given items. */
const openConfirm = (entry: IBackupEntry, preset?: { mode: Mode; items: string[] }) => {
  backup.value = entry;
  canGoBack.value = false;
  confirm(preset?.items ?? [], preset?.mode);
  isOpen.value = true;
};

const confirm = (chosen: string[], chosenMode: Mode = "exact") => {
  items.value = [...chosen];
  mode.value = chosenMode;
  step.value = "confirm";
};

const submit = async () => {
  submitting.value = true;
  try {
    const accepted = await props.run(
      () =>
        restoreBackup().execute({
          params,
          data: { backupId: backup.value!.id, mode: mode.value, items: items.value },
          forceRequest: true
        }),
      "restore"
    );
    if (accepted) isOpen.value = false;
  } finally {
    submitting.value = false;
  }
};

defineExpose({ openBrowser, openConfirm });
</script>

<template>
  <a-modal
    v-model:open="isOpen"
    centered
    destroy-on-close
    :width="step === 'browse' ? 800 : 520"
    :title="
      step === 'browse'
        ? t('TXT_CODE_backupRestore.browseTitle', { time: parseTimestamp(backup?.time ?? 0) })
        : t('TXT_CODE_backupRestore.title')
    "
  >
    <!-- Kept while confirming, so going back shows the same folder. -->
    <FilePicker
      v-show="step === 'browse'"
      v-if="canGoBack"
      ref="picker"
      v-model:selection="picked"
      :load="load"
    />

    <div v-if="step === 'confirm'" data-testid="restore-confirm">
      <p class="mb-8">
        {{ t("TXT_CODE_backupRestore.from", { time: parseTimestamp(backup?.time ?? 0) }) }}
      </p>
      <p class="mb-16 restore-what" data-testid="restore-what">{{ whatText }}</p>
      <a-radio-group v-model:value="mode" class="mb-16">
        <a-radio value="exact" class="mode-option">
          {{ t("TXT_CODE_backup.modeExact") }}
          <br />
          <a-typography-text type="secondary">
            {{ t("TXT_CODE_backupRestore.exactHint") }}
          </a-typography-text>
        </a-radio>
        <a-radio value="keep" class="mode-option">
          {{ t("TXT_CODE_backup.modeKeep") }}
          <br />
          <a-typography-text type="secondary">
            {{ t("TXT_CODE_backupRestore.keepHint") }}
          </a-typography-text>
        </a-radio>
      </a-radio-group>
      <a-alert
        v-if="overDiskLimit"
        class="mb-8"
        type="warning"
        show-icon
        data-testid="restore-disk-limit"
        :message="
          t('TXT_CODE_backupRestore.diskLimit', {
            size: convertFileSize(String(backup?.size ?? 0)),
            limit: convertFileSize(String(diskLimitBytes))
          })
        "
      />
      <a-alert type="warning" show-icon :message="t('TXT_CODE_backupRestore.notSaved')" />
    </div>

    <template #footer>
      <template v-if="step === 'browse'">
        <a-button @click="isOpen = false">{{ t("TXT_CODE_backupRestore.close") }}</a-button>
        <ReasonButton
          data-testid="restore-picked"
          :reason="reason || (picked.length ? '' : t('TXT_CODE_backupReason.noItems'))"
          @click="confirm(picked)"
        >
          {{ t("TXT_CODE_backupRestore.picked", { n: picked.length }) }}
        </ReasonButton>
        <ReasonButton
          type="primary"
          data-testid="restore-all"
          :reason="reason"
          @click="confirm([])"
        >
          {{ t("TXT_CODE_backupRestore.all") }}
        </ReasonButton>
      </template>
      <template v-else>
        <a-button v-if="canGoBack" data-testid="restore-back" @click="step = 'browse'">
          {{ t("TXT_CODE_c14b2ea3") }}
        </a-button>
        <a-button v-else @click="isOpen = false">{{ t("TXT_CODE_a0451c97") }}</a-button>
        <ReasonButton
          type="primary"
          danger
          data-testid="restore-start"
          :loading="submitting"
          :reason="reason"
          @click="submit"
        >
          {{ t("TXT_CODE_backupRestore.start") }}
        </ReasonButton>
      </template>
    </template>
  </a-modal>
</template>

<style lang="scss" scoped>
.restore-what {
  overflow-wrap: anywhere;
}

.mode-option {
  display: flex;
  margin-bottom: 8px;
}
</style>
