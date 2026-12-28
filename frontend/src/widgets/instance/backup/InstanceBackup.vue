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
import { message, Modal } from "ant-design-vue";
import { computed, ref, watch } from "vue";
import BackupRestoreDialog from "./BackupRestoreDialog.vue";
import BackupSettingsDialog from "./BackupSettingsDialog.vue";
import BackupTaskProgress from "./BackupTaskProgress.vue";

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

/** A running deletion is shown at the backup it deletes instead. */
const taskRow = computed(() => {
  const current = task.value;
  if (!current) return undefined;
  return current.queued || ["backup", "restore"].includes(current.kind) ? current : undefined;
});

const taskTitle = ({ kind, queued }: IBackupTask) => {
  switch (kind) {
    case "backup":
      return queued ? t("TXT_CODE_backupPage.backup") : t("TXT_CODE_backupPage.backingUp");
    case "restore":
      return queued ? t("TXT_CODE_backupPage.restore") : t("TXT_CODE_backupPage.restoring");
    default:
      return t("TXT_CODE_ecbd7449");
  }
};

const isBeingDeleted = (backup: IBackupEntry) => {
  const current = task.value;
  if (!current || current.queued) return false;
  if (current.kind === "delete") return current.backupId === backup.id;
  return current.kind === "clear" || current.kind === "purge";
};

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

const PAGE_SIZE = 8;
const selectedPage = ref(1);
const total = computed(() => status.value?.backups.length ?? 0);
/** The last page can disappear when backups are deleted. */
const page = computed(() =>
  Math.min(selectedPage.value, Math.max(1, Math.ceil(total.value / PAGE_SIZE)))
);
const shownBackups = computed(
  () => status.value?.backups.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE) ?? []
);

type Row = { id: string; task?: IBackupTask; backup?: IBackupEntry };
/** The task is not a backup yet: it is on top of every page and does not count. */
const rows = computed<Row[]>(() => [
  ...(taskRow.value ? [{ id: "task", task: taskRow.value }] : []),
  ...shownBackups.value.map((backup) => ({ id: backup.id, backup }))
]);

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
    width: "20%",
    customCell: (row: Row) => ({ colSpan: row.task ? 2 : 1 })
  },
  {
    title: t("TXT_CODE_94bb113a"),
    dataIndex: "size",
    key: "size",
    align: "center",
    width: "20%",
    customCell: (row: Row) => ({ colSpan: row.task ? 0 : 1 })
  },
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
        "delete",
        backup.id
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

/** Only a running restore has already changed files. */
const cancelTask = ({ kind, queued }: IBackupTask) => {
  if (kind !== "restore" || queued) return void cancel();
  Modal.confirm({
    title: t("TXT_CODE_backupPage.cancelRestoreTitle"),
    content: t("TXT_CODE_backupPage.cancelRestoreContent"),
    okText: t("TXT_CODE_d507abff"),
    okType: "danger",
    cancelText: t("TXT_CODE_a0451c97"),
    onOk: () => {
      if (task.value?.kind === "restore") void cancel();
    }
  });
};

const refreshNow = async () => {
  await refresh(true);
  const problem = error.value || (status.value && storageProblem(status.value.storage));
  if (problem) message.error(problem);
  else if (status.value) message.success(t("TXT_CODE_fbde647e"));
};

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
          <a-button data-testid="backup-refresh" @click="refreshNow">{{ t("TXT_CODE_b76d94e0") }}</a-button>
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
        v-if="status.storage !== 'ok' && !taskRow"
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
            <span data-testid="backup-usage">
              <b class="usage-used">{{ usage.used }}</b> / {{ usage.limit }}
            </span>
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
          <a-table
            class="backup-table"
            row-key="id"
            :data-source="rows"
            :columns="columns"
            :pagination="false"
          >
            <template #emptyText>
              <div v-if="status.reading" data-testid="backup-reading-empty">
                <a-spin />
                <div class="mt-8">{{ t("TXT_CODE_backupPage.reading") }}</div>
              </div>
              <a-empty v-else :description="t('TXT_CODE_backupPage.empty')" />
            </template>
            <template #bodyCell="{ column, record: { task: rowTask, backup } }">
              <template v-if="rowTask">
                <template v-if="column.key === 'time'">
                  <div data-testid="backup-task">{{ taskTitle(rowTask) }}</div>
                  <BackupTaskProgress
                    v-if="isPhone"
                    class="mt-8"
                    :task="rowTask"
                    :storage="status.storage"
                  />
                </template>
                <BackupTaskProgress
                  v-else-if="column.key === 'trigger'"
                  :task="rowTask"
                  :storage="status.storage"
                />
                <a-button
                  v-else-if="column.key === 'actions' && rowTask.cancellable"
                  data-testid="backup-cancel"
                  @click="cancelTask(rowTask)"
                >
                  {{ t("TXT_CODE_a0451c97") }}
                </a-button>
              </template>
              <template v-else-if="column.key === 'time'">
                {{ parseTimestamp(backup.time) }}
                <div v-if="isPhone">
                  <a-typography-text type="secondary">
                    {{ triggerText(backup) }} · {{ sizeText(backup) }}
                  </a-typography-text>
                </div>
              </template>
              <template v-else-if="column.key === 'trigger'">{{ triggerText(backup) }}</template>
              <template v-else-if="column.key === 'size'">{{ sizeText(backup) }}</template>
              <template v-else-if="column.key === 'actions'">
                <ReasonButton
                  v-if="canPickFiles"
                  :class="isPhone ? 'mr-4' : 'mr-8'"
                  data-testid="backup-browse"
                  :reason="reasonOf('browse')"
                  @click="restoreDialog?.openBrowser(backup)"
                >
                  {{ t("TXT_CODE_backupPage.browse") }}
                </ReasonButton>
                <ReasonButton
                  v-else
                  :class="isPhone ? 'mr-4' : 'mr-8'"
                  data-testid="backup-restore"
                  :reason="reasonOf('restore')"
                  @click="restoreDialog?.openConfirm(backup)"
                >
                  {{ t("TXT_CODE_backupPage.restore") }}
                </ReasonButton>
                <ReasonButton
                  danger
                  data-testid="backup-delete"
                  :reason="reasonOf('delete')"
                  @click="confirmDelete(backup)"
                >
                  {{
                    isBeingDeleted(backup)
                      ? t("TXT_CODE_backupPage.deleting")
                      : t("TXT_CODE_ecbd7449")
                  }}
                </ReasonButton>
              </template>
            </template>
          </a-table>
          <div class="backup-pages">
            <a-typography-text
              v-if="status.reading && rows.length"
              type="secondary"
              data-testid="backup-reading"
            >
              {{ t("TXT_CODE_backupPage.reading") }}
            </a-typography-text>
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
        :instance-name="instanceInfo?.config.nickname ?? ''"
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

/* Always as high as a full page, so the card keeps its size. */
.backup-table {
  min-height: 639px;
}

.backup-table :deep(.ant-table-thead > tr > th::before) {
  display: none;
}

.backup-table :deep(.ant-table-placeholder > td) {
  height: 584px;
  border-bottom: none;
}

.backup-table :deep(.ant-table-placeholder:hover > td) {
  background: transparent;
}

.backup-pages {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 16px;
}

.backup-pages > :last-child {
  margin-left: auto;
}

.usage-line {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.usage-used {
  font-size: 18px;
}
</style>
