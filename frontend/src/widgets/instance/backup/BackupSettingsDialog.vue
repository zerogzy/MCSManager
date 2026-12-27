<script setup lang="ts">
import FilePicker, { type PickerPage } from "@/components/FilePicker.vue";
import ReasonButton from "@/components/ReasonButton.vue";
import { t } from "@/lang/i18n";
import { clearBackups, saveInstanceBackupSettings } from "@/services/apis/backup";
import { fileList } from "@/services/apis/fileManager";
import { refusalText } from "@/tools/backupReasons";
import { message, Modal } from "ant-design-vue";
import { computed, reactive, ref } from "vue";

const props = defineProps<{
  daemonId: string;
  instanceId: string;
  instanceName: string;
  status: IBackupStatus;
  isAdmin: boolean;
  canPickFiles: boolean;
  /** Why the backups cannot be cleared now. */
  clearReason: string;
  run: (send: () => Promise<{ value?: unknown }>, kind?: IBackupTask["kind"]) => Promise<boolean>;
}>();

const PAGE_SIZE = 100;
const FOLDER_TYPE = 0;

const isOpen = ref(false);
const saving = ref(false);
const scopeMode = ref<IBackupScope["mode"]>("all");
/** Separate, because the two selections mean the opposite of each other. */
const items = reactive<Record<"exclude" | "include", string[]>>({ exclude: [], include: [] });
const keep = ref(7);
const limitGb = ref(50);

const params = { daemonId: props.daemonId, uuid: props.instanceId };

const open = () => {
  const { scope, ...rest } = props.status.settings;
  scopeMode.value = scope.mode;
  items.exclude = scope.mode === "exclude" ? [...scope.items] : [];
  items.include = scope.mode === "include" ? [...scope.items] : [];
  keep.value = rest.keep;
  limitGb.value = rest.limitGb;
  isOpen.value = true;
};

const load = async (folder: string, page: number): Promise<PickerPage> => {
  const { value } = await fileList().execute({
    params: {
      ...params,
      target: `/${folder}`,
      page: page - 1,
      page_size: PAGE_SIZE,
      file_name: ""
    }
  });
  return {
    total: value?.total ?? 0,
    pageSize: PAGE_SIZE,
    items: (value?.items ?? []).map(({ name, size, time, type }) => ({
      name,
      size,
      isFolder: type === FOLDER_TYPE,
      time: new Date(time).getTime() || time
    }))
  };
};

/** Backups beyond the kept number go after the next one succeeded. */
const surplus = computed(() => {
  const { backups } = props.status;
  return keep.value && backups.length > keep.value ? backups.length + 1 - keep.value : 0;
});

const save = async () => {
  const mode = scopeMode.value;
  const selected = mode === "all" ? [] : items[mode];
  if (mode !== "all" && !selected.length) return message.error(refusalText("noItems"));
  saving.value = true;
  try {
    const accepted = await props.run(() =>
      saveInstanceBackupSettings().execute({
        params,
        data: {
          keep: keep.value,
          ...(props.canPickFiles && { scope: { mode, items: [...selected] } }),
          ...(props.isAdmin && { limitGb: limitGb.value })
        },
        forceRequest: true
      })
    );
    if (!accepted) return;
    message.success(t("TXT_CODE_a7907771"));
    isOpen.value = false;
  } finally {
    saving.value = false;
  }
};

const confirmClear = () =>
  Modal.confirm({
    title: t("TXT_CODE_backupSettings.clearTitle"),
    content: t("TXT_CODE_backupSettings.clearContent", {
      name: props.instanceName,
      n: props.status.backups.length
    }),
    okText: t("TXT_CODE_7333c7f7"),
    okType: "danger",
    cancelText: t("TXT_CODE_a0451c97"),
    onOk: async () => {
      isOpen.value = false;
      void props.run(() => clearBackups().execute({ params, forceRequest: true }), "clear");
    }
  });

defineExpose({ open });
</script>

<template>
  <a-modal
    v-model:open="isOpen"
    centered
    destroy-on-close
    width="800px"
    :title="t('TXT_CODE_backupPage.settings')"
  >
    <a-form layout="vertical">
      <a-form-item :label="t('TXT_CODE_backupSettings.scope')">
        <a-radio-group
          v-model:value="scopeMode"
          class="scope-options"
          data-testid="backup-scope"
          :disabled="!canPickFiles"
        >
          <a-radio value="all">{{ t("TXT_CODE_backupSettings.scopeAll") }}</a-radio>
          <a-radio value="exclude">{{ t("TXT_CODE_backupSettings.scopeExclude") }}</a-radio>
          <a-radio value="include">{{ t("TXT_CODE_backupSettings.scopeInclude") }}</a-radio>
        </a-radio-group>
        <a-typography-text v-if="!canPickFiles" type="secondary" data-testid="backup-scope-locked">
          {{ t("TXT_CODE_backupSettings.scopeLocked") }}
        </a-typography-text>
        <FilePicker
          v-else-if="scopeMode !== 'all'"
          :key="scopeMode"
          v-model:selection="items[scopeMode]"
          class="mt-8"
          :load="load"
        />
      </a-form-item>

      <div class="number-row">
        <a-form-item class="mb-0" :label="t('TXT_CODE_backupSettings.keep')">
          <a-input-number
            v-model:value="keep"
            class="w-100"
            data-testid="backup-keep"
            :addon-after="t('TXT_CODE_backupSettings.keepUnit')"
            :min="1"
            :max="100"
            :precision="0"
          />
          <div v-if="surplus" data-testid="backup-surplus">
            <a-typography-text type="warning">
              {{ t("TXT_CODE_backupSettings.surplus", { n: surplus }) }}
            </a-typography-text>
          </div>
        </a-form-item>

        <a-form-item class="mb-0" :label="t('TXT_CODE_backupSettings.limit')">
          <a-tooltip :title="isAdmin ? undefined : t('TXT_CODE_backupSettings.limitLocked')">
            <a-input-number
              v-model:value="limitGb"
              class="w-100"
              data-testid="backup-limit"
              addon-after="GB"
              :disabled="!isAdmin"
              :min="1"
              :precision="0"
            />
          </a-tooltip>
        </a-form-item>
      </div>
    </a-form>

    <template #footer>
      <div class="dialog-footer">
        <ReasonButton
          v-if="isAdmin"
          danger
          data-testid="backup-clear"
          :reason="clearReason"
          @click="confirmClear"
        >
          {{ t("TXT_CODE_backupSettings.clearTitle") }}
        </ReasonButton>
        <div class="footer-main">
          <a-button @click="isOpen = false">{{ t("TXT_CODE_a0451c97") }}</a-button>
          <a-button
            type="primary"
            data-testid="backup-settings-save"
            :loading="saving"
            :disabled="!keep || !limitGb"
            @click="save"
          >
            {{ t("TXT_CODE_abfe9512") }}
          </a-button>
        </div>
      </div>
    </template>
  </a-modal>
</template>

<style lang="scss" scoped>
.scope-options {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.number-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

.dialog-footer {
  display: flex;
  margin-top: 24px;
  align-items: center;
}

.footer-main {
  margin-left: auto;
}
</style>
