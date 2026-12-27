<script setup lang="ts">
import BetweenMenus from "@/components/BetweenMenus.vue";
import CardPanel from "@/components/CardPanel.vue";
import InstanceBackupTag from "@/components/InstanceBackupTag.vue";
import ReasonButton from "@/components/ReasonButton.vue";
import { useAppRouters } from "@/hooks/useAppRouters";
import { useLayoutCardTools } from "@/hooks/useCardTools";
import { useInstanceInfo } from "@/hooks/useInstance";
import { useInstanceBackup } from "@/hooks/useInstanceBackup";
import { useScreen } from "@/hooks/useScreen";
import { t } from "@/lang/i18n";
import {
  createBackup,
  deleteBackup,
  dismissRestore,
  downloadBackupComponent
} from "@/services/apis/backup";
import { useAppStateStore } from "@/stores/useAppStateStore";
import { backupActionReason, GB, type BackupAction } from "@/tools/backupActions";
import { failureText, refusalText, storageProblem } from "@/tools/backupReasons";
import { convertFileSize } from "@/tools/fileSize";
import { parseTimestamp } from "@/tools/time";
import type { LayoutCard } from "@/types";
import type { AntColumnsType } from "@/types/ant";
import { CloudUploadOutlined } from "@ant-design/icons-vue";
import { Modal } from "ant-design-vue";
import { computed, ref, watch } from "vue";
import BackupRestoreDialog from "./BackupRestoreDialog.vue";
import BackupSettingsDialog from "./BackupSettingsDialog.vue";

const props = defineProps<{
  card: LayoutCard;
}>();

const { getMetaOrRouteValue } = useLayoutCardTools(props.card);
const instanceId = getMetaOrRouteValue("instanceId") ?? "";
const daemonId = getMetaOrRouteValue("daemonId") ?? "";
const params = { daemonId, uuid: instanceId };

const { isPhone } = useScreen();
const { toPage } = useAppRouters();
const { isAdmin, state } = useAppStateStore();
const canPickFiles = computed(() => isAdmin.value || state.settings.canFileManager === true);

const { status, refusal, error, refresh, run, cancel } = useInstanceBackup(daemonId, instanceId);

const {
  instanceInfo,
  statusText,
  isRunning,
  isUnknown,
  execute: loadInstance
} = useInstanceInfo({ instanceId, daemonId });
// Together with every poll, so it also recovers when an offline node returns.
watch(status, (now) => {
  if (now) loadInstance({ params, forceRequest: true }).catch(() => undefined);
});

const restoreDialog = ref<InstanceType<typeof BackupRestoreDialog>>();
const settingsDialog = ref<InstanceType<typeof BackupSettingsDialog>>();

const reasonOf = (action: BackupAction) =>
  status.value ? backupActionReason(action, status.value, instanceInfo.value?.status) : "";

const task = computed(() => status.value?.task);
const notConfigured = computed(() => status.value?.storage === "notConfigured");

const taskText = computed(() => {
  const current = task.value;
  if (!current) return "";
  if (current.queued) {
    return current.ahead
      ? t("TXT_CODE_backupPage.queuedBehind", { n: current.ahead })
      : t("TXT_CODE_backupPage.queued");
  }
  const problem = storageProblem(status.value!.storage);
  if (problem) return t("TXT_CODE_backupPage.retrying", { reason: problem });
  if (current.kind === "backup" && current.phase === "cleanup") {
    return t("TXT_CODE_backupPage.cleaning");
  }
  if (current.phase === "running" && current.totalBytes) {
    return t("TXT_CODE_backupPage.progress", {
      done: convertFileSize(String(current.bytesDone ?? 0)),
      total: convertFileSize(String(current.totalBytes))
    });
  }
  return current.kind === "backup" || current.kind === "restore"
    ? t("TXT_CODE_backupPage.preparing")
    : "";
});

const taskTitle = computed(() => {
  switch (task.value?.kind) {
    case "backup":
      return t("TXT_CODE_backupPage.taskBackup");
    case "restore":
      return t("TXT_CODE_backupPage.taskRestore");
    default:
      return t("TXT_CODE_backupPage.taskDelete");
  }
});

const taskPercent = computed(() => Math.floor((task.value?.percent ?? 0) * 100));

const taskErrorText = computed(() => {
  const failed = status.value?.taskError;
  if (!failed) return "";
  const reason = failureText(failed.reason, failed.file);
  return failed.kind === "restore"
    ? t("TXT_CODE_backupPage.restoreFailed", { reason })
    : t("TXT_CODE_backupPage.deleteFailed", { reason });
});

const usage = computed(() => {
  const { usedBytes, settings } = status.value!;
  const percent = Math.min(100, (usedBytes / (settings.limitGb * GB)) * 100);
  return { used: convertFileSize(String(usedBytes)), limit: `${settings.limitGb} GB`, percent };
});

/** The backup a second attempt would use; it may have been deleted since. */
const retryBackup = computed(
  () => status.value?.backups.find((v) => v.id === status.value?.unfinished?.backupId)
);
const retryReason = computed(
  () => reasonOf("restore") || (retryBackup.value ? "" : t("TXT_CODE_backupPage.retryGone"))
);

const triggerText = (backup: IBackupEntry) =>
  backup.trigger === "schedule" ? t("TXT_CODE_b7d026f8") : t("TXT_CODE_backupPage.manual");
const sizeText = (backup: IBackupEntry) => convertFileSize(String(backup.size));

const PAGE_SIZE = 10;
const selectedPage = ref(1);
const total = computed(() => status.value?.backups.length ?? 0);
/** The last page can disappear when backups are deleted. */
const page = computed(() =>
  Math.min(selectedPage.value, Math.max(1, Math.ceil(total.value / PAGE_SIZE)))
);
const shownBackups = computed(
  () => status.value?.backups.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE) ?? []
);

const allColumns: AntColumnsType[] = [
  {
    title: t("TXT_CODE_backupPage.colTime"),
    dataIndex: "time",
    key: "time",
    align: "center",
    width: "30%"
  },
  {
    title: t("TXT_CODE_backupPage.colTrigger"),
    dataIndex: "trigger",
    key: "trigger",
    align: "center",
    width: "20%"
  },
  { title: t("TXT_CODE_94bb113a"), dataIndex: "size", key: "size", align: "center", width: "20%" },
  { title: t("TXT_CODE_fe731dfc"), key: "actions", align: "center" }
];
/** On a phone the first column holds the details, so the buttons are in view. */
const columns = computed(() =>
  isPhone.value
    ? allColumns
      .filter((v) => v.key === "time" || v.key === "actions")
      .map((v) => ({ ...v, width: "50%" }))
    : allColumns
);

const startBackup = () =>
  run(() => createBackup().execute({ params, forceRequest: true }), "backup");

const confirmDelete = (backup: IBackupEntry) =>
  Modal.confirm({
    title: t("TXT_CODE_backupPage.deleteTitle"),
    content: t("TXT_CODE_backupPage.deleteContent", { time: parseTimestamp(backup.time) }),
    okText: t("TXT_CODE_ecbd7449"),
    okType: "danger",
    cancelText: t("TXT_CODE_a0451c97"),
    onOk: () =>
      void run(
        () =>
          deleteBackup().execute({
            params: { ...params, backupId: backup.id },
            forceRequest: true
          }),
        "delete"
      )
  });

const confirmDismiss = () =>
  Modal.confirm({
    title: t("TXT_CODE_backupPage.dismissTitle"),
    content: t("TXT_CODE_backupPage.dismissContent"),
    okText: t("TXT_CODE_backupPage.dismiss"),
    okType: "danger",
    cancelText: t("TXT_CODE_a0451c97"),
    onOk: () => void run(() => dismissRestore().execute({ params, forceRequest: true }))
  });

const retryRestore = () => {
  const { mode, items } = status.value!.unfinished!;
  restoreDialog.value?.openConfirm(retryBackup.value!, { mode, items });
};

const retryDownload = () =>
  run(() => downloadBackupComponent().execute({ params, forceRequest: true }));

const toConsole = () => toPage({ path: "/instances/terminal", query: { daemonId, instanceId } });
const toSettings = () => toPage({ path: "/settings", query: { tab: "backup" } });
</script>

<template>
  <div class="backup-page">
    <div class="mb-24 backup-head">
      <BetweenMenus>
        <template #left>
          <a-typography-title class="mb-0 backup-title" :level="4">
            <CloudUploadOutlined />
            {{ card.title }}
            <a-typography-text type="secondary" class="backup-instance">
              {{ instanceInfo?.config.nickname }}
            </a-typography-text>
          </a-typography-title>
          <InstanceBackupTag v-if="instanceInfo?.restoring" :instance="instanceInfo" />
          <a-tag
            v-else-if="instanceInfo"
            class="m-0"
            :color="isRunning ? 'green' : isUnknown ? 'red' : ''"
          >
            {{ statusText }}
          </a-tag>
        </template>
        <template #right>
          <a-button @click="toConsole">{{ t("TXT_CODE_c14b2ea3") }}</a-button>
          <a-button @click="refresh(true)">{{ t("TXT_CODE_b76d94e0") }}</a-button>
          <template v-if="status && !notConfigured">
            <a-button data-testid="backup-settings" @click="settingsDialog?.open()">
              {{ t("TXT_CODE_backupPage.settings") }}
            </a-button>
            <ReasonButton
              type="primary"
              data-testid="backup-now"
              :reason="reasonOf('backup')"
              @click="startBackup"
            >
              {{ t("TXT_CODE_backupPage.backupNow") }}
            </ReasonButton>
          </template>
        </template>
      </BetweenMenus>
    </div>

    <a-alert
      v-if="status?.unfinished && task?.kind !== 'restore'"
      class="mb-16"
      type="error"
      show-icon
      data-testid="backup-unfinished"
      :message="t('TXT_CODE_backupPage.unfinished')"
      :description="taskErrorText || undefined"
    >
      <template #action>
        <div class="alert-actions">
          <ReasonButton
            v-if="!notConfigured"
            size="small"
            data-testid="backup-retry"
            :reason="retryReason"
            @click="retryRestore"
          >
            {{ t("TXT_CODE_backupPage.restoreAgain") }}
          </ReasonButton>
          <a-button
            size="small"
            :disabled="!!task"
            data-testid="backup-dismiss"
            @click="confirmDismiss"
          >
            {{ t("TXT_CODE_backupPage.dismiss") }}
          </a-button>
        </div>
      </template>
    </a-alert>

    <CardPanel v-if="!status || notConfigured" :full-height="false">
      <template #body>
        <a-result v-if="refusal" status="warning" :title="refusalText(refusal)" />
        <a-result
          v-else-if="notConfigured"
          status="warning"
          :title="storageProblem('notConfigured')"
          :sub-title="isAdmin ? undefined : t('TXT_CODE_backupPage.askAdmin')"
        >
          <template v-if="isAdmin" #extra>
            <a-button type="primary" data-testid="backup-to-settings" @click="toSettings">
              {{ t("TXT_CODE_backupPage.toSettings") }}
            </a-button>
          </template>
        </a-result>
        <a-result v-else-if="error" status="error" :title="error" />
        <div v-else class="flex-center backup-loading"><a-spin /></div>
      </template>
    </CardPanel>

    <template v-else>
      <a-alert
        v-if="status.component !== 'ok'"
        class="mb-16"
        show-icon
        data-testid="backup-component"
        :type="status.component === 'downloading' ? 'info' : 'error'"
        :message="
          status.component === 'downloading'
            ? t('TXT_CODE_backupPage.downloading')
            : isAdmin
              ? refusalText('componentMissing')
              : t('TXT_CODE_backupPage.componentAskAdmin')
        "
      >
        <template v-if="isAdmin && status.component !== 'downloading'" #action>
          <a-button size="small" data-testid="backup-download" @click="retryDownload">
            {{ t("TXT_CODE_backupPage.downloadAgain") }}
          </a-button>
        </template>
      </a-alert>

      <a-alert
        v-if="status.storage !== 'ok' && !task"
        class="mb-16"
        type="error"
        show-icon
        data-testid="backup-storage-problem"
        :message="storageProblem(status.storage)"
      />

      <a-alert
        v-if="taskErrorText && !status.unfinished"
        class="mb-16"
        type="error"
        show-icon
        data-testid="backup-task-error"
        :message="taskErrorText"
      />

      <a-alert
        v-if="status.lastFailure && task?.kind !== 'backup'"
        class="mb-16"
        type="warning"
        show-icon
        data-testid="backup-last-failure"
        :message="
          t('TXT_CODE_backupPage.lastFailure', {
            time: parseTimestamp(status.lastFailure.time),
            reason: failureText(status.lastFailure.reason, status.lastFailure.file)
          })
        "
      />

      <CardPanel class="mb-16" :full-height="false">
        <template #body>
          <div class="usage-line">
            <span>{{ t("TXT_CODE_backupPage.usage") }}</span>
            <span data-testid="backup-usage">{{ usage.used }} / {{ usage.limit }}</span>
          </div>
          <a-progress
            class="mb-0"
            :percent="usage.percent"
            :show-info="false"
            :status="usage.percent >= 95 ? 'exception' : 'normal'"
          />
        </template>
      </CardPanel>

      <CardPanel :full-height="false">
        <template #body>
          <div v-if="task" class="task-line" data-testid="backup-task">
            <span class="task-title">{{ taskTitle }}</span>
            <div class="task-progress">
              <a-progress
                v-if="!task.queued && task.phase !== 'cleanup' && task.percent !== undefined"
                :percent="taskPercent"
                status="active"
              />
              <a-typography-text type="secondary" data-testid="backup-task-text">
                {{ taskText }}
              </a-typography-text>
            </div>
            <a-button v-if="task.cancellable" data-testid="backup-cancel" @click="cancel">
              {{ t("TXT_CODE_a0451c97") }}
            </a-button>
          </div>

          <a-table
            class="backup-table"
            row-key="id"
            size="small"
            :data-source="shownBackups"
            :columns="columns"
            :pagination="false"
          >
            <template #emptyText>
              <a-empty :description="t('TXT_CODE_backupPage.empty')" />
            </template>
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'time'">
                {{ parseTimestamp(record.time) }}
                <div v-if="isPhone">
                  <a-typography-text type="secondary">
                    {{ triggerText(record as IBackupEntry) }} ·
                    {{ sizeText(record as IBackupEntry) }}
                  </a-typography-text>
                </div>
              </template>
              <template v-else-if="column.key === 'trigger'">
                {{ triggerText(record as IBackupEntry) }}
              </template>
              <template v-else-if="column.key === 'size'">
                {{ sizeText(record as IBackupEntry) }}
              </template>
              <template v-else-if="column.key === 'actions'">
                <ReasonButton
                  v-if="canPickFiles"
                  size="middle"
                  :class="isPhone ? 'mr-4' : 'mr-8'"
                  data-testid="backup-browse"
                  :reason="reasonOf('browse')"
                  @click="restoreDialog?.openBrowser(record as IBackupEntry)"
                >
                  {{ t("TXT_CODE_backupPage.browse") }}
                </ReasonButton>
                <ReasonButton
                  v-else
                  size="middle"
                  :class="isPhone ? 'mr-4' : 'mr-8'"
                  data-testid="backup-restore"
                  :reason="reasonOf('restore')"
                  @click="restoreDialog?.openConfirm(record as IBackupEntry)"
                >
                  {{ t("TXT_CODE_backupPage.restore") }}
                </ReasonButton>
                <ReasonButton
                  danger
                  size="middle"
                  data-testid="backup-delete"
                  :reason="reasonOf('delete')"
                  @click="confirmDelete(record as IBackupEntry)"
                >
                  {{ t("TXT_CODE_ecbd7449") }}
                </ReasonButton>
              </template>
            </template>
          </a-table>
          <div class="backup-pages">
            <a-pagination
              data-testid="backup-pages"
              :current="page"
              :page-size="PAGE_SIZE"
              :total="total"
              :show-size-changer="false"
              :show-total="(n: number) => t('TXT_CODE_backupPage.total', { n })"
              @change="(n: number) => (selectedPage = n)"
            />
          </div>
        </template>
      </CardPanel>
    </template>

    <template v-if="status">
      <BackupRestoreDialog
        ref="restoreDialog"
        :daemon-id="daemonId"
        :instance-id="instanceId"
        :disk-limit-bytes="status.diskLimitBytes"
        :reason="reasonOf('restore')"
        :run="run"
      />
      <BackupSettingsDialog
        ref="settingsDialog"
        :daemon-id="daemonId"
        :instance-id="instanceId"
        :status="status"
        :is-admin="isAdmin"
        :can-pick-files="canPickFiles"
        :clear-reason="reasonOf('clear')"
        :run="run"
      />
    </template>
  </div>
</template>

<style lang="scss" scoped>
.backup-title {
  overflow-wrap: anywhere;
}

@media (max-width: 585px) {
  .backup-head :deep(.menus-item-left),
  .backup-head :deep(.menus-item-right) {
    flex: 1 0 100%;
  }

  .backup-page :deep(.ant-table-cell) {
    padding: 12px 4px !important;
  }

  .backup-page :deep(.ant-table-cell .ant-btn) {
    padding: 4px 8px;
  }
}

.backup-instance {
  margin-left: 8px;
  font-size: 14px;
  font-weight: normal;
}

.backup-loading {
  min-height: 200px;
}

.alert-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* Always as high as a full page of ten rows, so the card keeps its size. */
.backup-table {
  min-height: 530px;
}

.backup-table :deep(.ant-table-placeholder > td) {
  height: 490px;
  border-bottom: none;
}

.backup-table :deep(.ant-table-placeholder:hover > td) {
  background: transparent;
}

.backup-pages {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.usage-line {
  display: flex;
  justify-content: space-between;
}

.task-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-bottom: 16px;
}

.task-title {
  white-space: nowrap;
}

.task-progress {
  flex: 1;
  min-width: 200px;
}
</style>
