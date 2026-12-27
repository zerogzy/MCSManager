<script setup lang="ts">
import ReasonButton from "@/components/ReasonButton.vue";
import { t } from "@/lang/i18n";
import { setSettingInfo } from "@/services/apis";
import {
  backupStorage,
  clearBackupStorage,
  saveBackupStorage,
  testBackupStorage,
  type BackupNodeResult,
  type BackupStorageForm
} from "@/services/apis/backup";
import { refusalText, storageProblem } from "@/tools/backupReasons";
import { reportErrorMsg } from "@/tools/validator";
import type { AntColumnsType } from "@/types/ant";
import { message, Modal } from "ant-design-vue";
import { computed, onMounted, ref } from "vue";

/** Shared with the form of the other tabs, which send it along when they save. */
const allowUserBackup = defineModel<boolean>("allowUserBackup", { required: true });

const EMPTY: BackupStorageForm = {
  endpoint: "",
  bucket: "",
  prefix: "",
  accessKey: "",
  secretKey: ""
};

const form = ref({ ...EMPTY });
/** The stored location, to notice that a change hides the existing backups. */
const stored = ref({ configured: false, bucket: "", prefix: "" });
const loading = ref(true);
const busy = ref<"" | "test" | "save" | "clear" | "switch">("");
const results = ref<BackupNodeResult[]>();
const resultIsSaved = ref(false);

const load = async () => {
  loading.value = true;
  try {
    const { value } = await backupStorage().execute({ forceRequest: true });
    const { secretSet, ...rest } = value!;
    form.value = { ...EMPTY, ...rest };
    stored.value = { configured: secretSet, bucket: rest.bucket, prefix: rest.prefix };
  } catch (err: any) {
    reportErrorMsg(err);
  } finally {
    loading.value = false;
  }
};

const incomplete = computed(() =>
  form.value.endpoint.trim() &&
  form.value.bucket.trim() &&
  form.value.accessKey.trim() &&
  (form.value.secretKey || stored.value.configured)
    ? ""
    : t("TXT_CODE_backupStorage.incomplete")
);

const run = async (action: "test" | "save" | "clear", send: () => Promise<void>) => {
  busy.value = action;
  results.value = undefined;
  try {
    await send();
  } catch (err: any) {
    reportErrorMsg(err);
  } finally {
    busy.value = "";
  }
};

const test = () =>
  run("test", async () => {
    const { value } = await testBackupStorage().execute({ data: { ...form.value }, forceRequest: true });
    resultIsSaved.value = false;
    results.value = value;
  });

const save = () =>
  run("save", async () => {
    const { value } = await saveBackupStorage().execute({ data: { ...form.value }, forceRequest: true });
    message.success(t("TXT_CODE_a7907771"));
    await load();
    resultIsSaved.value = true;
    results.value = value;
  });

const confirmSave = () => {
  const moved =
    stored.value.configured &&
    (form.value.bucket.trim() !== stored.value.bucket || form.value.prefix.trim() !== stored.value.prefix);
  if (!moved) return save();
  Modal.confirm({
    title: t("TXT_CODE_backupStorage.moveTitle"),
    content: t("TXT_CODE_backupStorage.moveContent"),
    okText: t("TXT_CODE_abfe9512"),
    cancelText: t("TXT_CODE_a0451c97"),
    onOk: () => void save()
  });
};

const confirmClear = () =>
  Modal.confirm({
    title: t("TXT_CODE_backupStorage.clearTitle"),
    content: t("TXT_CODE_backupStorage.clearContent"),
    okText: t("TXT_CODE_7333c7f7"),
    okType: "danger",
    cancelText: t("TXT_CODE_a0451c97"),
    onOk: () =>
      void run("clear", async () => {
        await clearBackupStorage().execute({ forceRequest: true });
        await load();
      })
  });

const saveSwitch = async (allowed: boolean) => {
  busy.value = "switch";
  try {
    await setSettingInfo().execute({ data: { allowUserBackup: allowed }, forceRequest: true });
    allowUserBackup.value = allowed;
    message.success(t("TXT_CODE_a7907771"));
  } catch (err: any) {
    reportErrorMsg(err);
  } finally {
    busy.value = "";
  }
};

const resultText = (result: BackupNodeResult["result"]) => {
  switch (result) {
    case "ok":
      return t("TXT_CODE_backupStorage.connected");
    case "offline":
      return refusalText("nodeOffline");
    case "outdated":
      return refusalText("nodeOutdated");
    case "failed":
      return t("TXT_CODE_backupStorage.failed");
    default:
      return storageProblem(result);
  }
};

const resultStatus = (result: BackupNodeResult["result"]) =>
  result === "ok" ? "success" : result === "offline" ? "default" : "error";

const resultColumns = computed<AntColumnsType[]>(() => [
  { title: t("TXT_CODE_e076d90b"), key: "name", width: "50%", align: "left" },
  {
    title: resultIsSaved.value
      ? t("TXT_CODE_backupStorage.savedResult")
      : t("TXT_CODE_backupStorage.testResult"),
    key: "result",
    align: "left"
  }
]);

onMounted(load);
</script>

<template>
  <a-form layout="vertical" class="backup-storage" :model="form">
    <a-form-item>
      <a-typography-title :level="5">
        {{ t("TXT_CODE_backupStorage.allowUsers") }}
      </a-typography-title>
      <a-switch
        data-testid="allow-user-backup"
        :checked="allowUserBackup"
        :loading="busy === 'switch'"
        @change="(checked: unknown) => saveSwitch(checked === true)"
      />
    </a-form-item>

    <a-typography-title :level="5">{{ t("TXT_CODE_backupStorage.title") }}</a-typography-title>
    <a-typography-paragraph>
      <a-typography-text type="secondary">
        {{ t("TXT_CODE_backupStorage.hint") }}
      </a-typography-text>
    </a-typography-paragraph>

    <a-spin :spinning="loading">
      <a-form-item :label="t('TXT_CODE_backupStorage.endpoint')">
        <a-input
          v-model:value="form.endpoint"
          data-testid="storage-endpoint"
          placeholder="https://s3.example.com"
        />
      </a-form-item>
      <a-form-item :label="t('TXT_CODE_backupStorage.bucket')">
        <a-input v-model:value="form.bucket" data-testid="storage-bucket" />
      </a-form-item>
      <a-form-item :label="t('TXT_CODE_backupStorage.prefix')">
        <a-input
          v-model:value="form.prefix"
          data-testid="storage-prefix"
          :placeholder="t('TXT_CODE_backupStorage.prefixHint')"
        />
      </a-form-item>
      <a-form-item label="Access Key">
        <a-input
          v-model:value="form.accessKey"
          autocomplete="off"
          data-testid="storage-access-key"
        />
      </a-form-item>
      <a-form-item label="Secret Key">
        <a-input-password
          v-model:value="form.secretKey"
          autocomplete="new-password"
          data-testid="storage-secret-key"
          :placeholder="stored.configured ? t('TXT_CODE_backupStorage.secretKept') : ''"
        />
      </a-form-item>
    </a-spin>

    <div class="storage-buttons">
      <ReasonButton
        type="primary"
        data-testid="storage-save"
        :loading="busy === 'save'"
        :reason="incomplete"
        @click="confirmSave"
      >
        {{ t("TXT_CODE_abfe9512") }}
      </ReasonButton>
      <ReasonButton
        data-testid="storage-test"
        :loading="busy === 'test'"
        :reason="incomplete"
        @click="test"
      >
        {{ t("TXT_CODE_backupStorage.test") }}
      </ReasonButton>
      <a-button
        v-if="stored.configured"
        class="storage-clear"
        danger
        data-testid="storage-clear"
        :loading="busy === 'clear'"
        @click="confirmClear"
      >
        {{ t("TXT_CODE_backupStorage.clear") }}
      </a-button>
    </div>

    <a-table
      v-if="results"
      class="mt-16"
      size="small"
      bordered
      row-key="daemonId"
      data-testid="storage-results"
      :data-source="results"
      :columns="resultColumns"
      :pagination="false"
      :locale="{ emptyText: t('TXT_CODE_backupStorage.noNodes') }"
    >
      <template #bodyCell="{ column, record }">
        <span v-if="column.key === 'name'" class="node-name">{{ record.name }}</span>
        <a-badge
          v-else
          :status="resultStatus((record as BackupNodeResult).result)"
          :text="resultText((record as BackupNodeResult).result)"
        />
      </template>
    </a-table>
  </a-form>
</template>

<style lang="scss" scoped>
.backup-storage {
  max-width: 480px;
}

.storage-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.storage-clear {
  margin-left: auto;
}

.node-name {
  word-break: break-all;
}
</style>
