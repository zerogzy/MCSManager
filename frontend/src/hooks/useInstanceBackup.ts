import { t } from "@/lang/i18n";
import { backupStatus, cancelBackup, isBackupRefusal } from "@/services/apis/backup";
import { failureText, refusalText } from "@/tools/backupReasons";
import { getValidatorErrorMsg, reportErrorMsg } from "@/tools/validator";
import { message } from "ant-design-vue";
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";

const BACKUP_POLL_MS = 3000;

/** Shows a refusal and returns whether the request was accepted. */
function reportBackupAnswer(answer: unknown): boolean {
  if (!isBackupRefusal(answer)) return true;
  message.error(refusalText(answer.code, answer.detail));
  return false;
}

/** What a task started here changes, to tell how it ended once it is gone. */
interface Watched {
  kind: IBackupTask["kind"];
  newestBackup: string | undefined;
  lastFailure: number | undefined;
  taskError: number | undefined;
}

/** State of the backup page: polls the node and reports how tasks end. */
export function useInstanceBackup(daemonId: string, uuid: string) {
  const status = shallowRef<IBackupStatus>();
  /** The task the user just asked for, shown until the node reports it. */
  const requested = shallowRef<IBackupTask>();
  const shownStatus = computed(
    () => status.value && { ...status.value, task: status.value.task ?? requested.value }
  );
  /** Code of the panel or node when there is no status at all. */
  const refusal = ref("");
  const error = ref("");
  const params = { daemonId, uuid };

  let watched: Watched | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  let request = 0;
  /** The user ended the task, so there is no result to report. */
  let cancelled = false;

  const watch = (kind: IBackupTask["kind"], from: IBackupStatus | undefined) => {
    watched = {
      kind,
      newestBackup: from?.backups[0]?.id,
      lastFailure: from?.lastFailure?.time,
      taskError: from?.taskError?.time
    };
  };

  const reportEnd = (from: Watched, now: IBackupStatus) => {
    if (from.kind === "backup") {
      if (now.lastFailure && now.lastFailure.time !== from.lastFailure) {
        const { reason, file } = now.lastFailure;
        message.error(
          t("TXT_CODE_backupPage.backupFailed", { reason: failureText(reason, file) }),
          6
        );
      } else if (now.backups[0] && now.backups[0].id !== from.newestBackup) {
        message.success(t("TXT_CODE_backupPage.backupDone"));
      }
      return;
    }
    // A failure stays visible on the page, see taskError.
    if (now.taskError && now.taskError.time !== from.taskError) return;
    if (from.kind === "restore") {
      if (!now.unfinished) message.success(t("TXT_CODE_backupPage.restoreDone"));
    } else {
      message.success(t("TXT_CODE_28190dbc"));
    }
  };

  /** The task was done just before the request to cancel it arrived. */
  const hasFinished = (before: IBackupStatus | undefined, now: IBackupStatus) => {
    const task = before?.task;
    // The last step of a backup starts when the backup is made and in the list.
    if (task?.kind === "backup" && task.phase === "cleanup") return true;
    if (task?.kind === "backup") return now.backups[0]?.id !== before?.backups[0]?.id;
    return task?.kind === "restore" && !task.queued && !now.unfinished;
  };

  const accept = (next: IBackupStatus) => {
    const previous = status.value;
    status.value = next;
    if (next.task) {
      if (!watched && next.task.trigger === "manual") {
        // Opened during the last step of a backup: the new one is already in the list.
        const isListed = !previous && next.task.phase === "cleanup";
        watch(next.task.kind, isListed ? { ...next, backups: [] } : (previous ?? next));
      }
      return;
    }
    const ended = watched;
    watched = undefined;
    if (cancelled && !hasFinished(previous, next)) message.info(t("TXT_CODE_backupPage.cancelled"));
    else if (ended) reportEnd(ended, next);
    cancelled = false;
  };

  const refresh = async (full = false) => {
    const current = ++request;
    clearTimeout(timer);
    try {
      const { value } = await backupStatus().execute({
        params: full ? { ...params, refresh: true } : params,
        forceRequest: true
      });
      if (current !== request || !active) return;
      error.value = "";
      if (isBackupRefusal(value)) {
        refusal.value = value.code;
        status.value = undefined;
      } else if (value) {
        refusal.value = "";
        accept(value);
      }
    } catch (err: any) {
      if (current !== request || !active) return;
      // One lost poll does not hide what is known.
      if (!status.value || full) error.value = getValidatorErrorMsg(err);
    } finally {
      if (current === request && active) timer = setTimeout(refresh, BACKUP_POLL_MS);
    }
  };

  /**
   * Sends a request and refreshes. With a kind, that task is shown at once and
   * its end is reported.
   */
  const run = async (
    send: () => Promise<{ value?: unknown }>,
    kind?: IBackupTask["kind"],
    backupId?: string
  ) => {
    const before = status.value;
    if (kind) {
      requested.value = {
        kind,
        backupId,
        trigger: "manual",
        queued: false,
        ahead: 0,
        phase: "preparing",
        cancellable: false
      };
    }
    try {
      if (!reportBackupAnswer((await send()).value)) {
        void refresh();
        return false;
      }
      if (kind) {
        cancelled = false;
        watch(kind, before);
      }
      await refresh();
      return true;
    } catch (err: any) {
      reportErrorMsg(err);
      return false;
    } finally {
      if (kind) requested.value = undefined;
    }
  };

  const cancel = async () => {
    if (!status.value?.task) return;
    // Before the request: its refresh can already find that the task is gone.
    cancelled = true;
    const accepted = await run(() => cancelBackup().execute({ params, forceRequest: true }));
    if (!accepted) cancelled = false;
  };

  onMounted(() => refresh());
  onUnmounted(() => {
    active = false;
    clearTimeout(timer);
  });

  return { status: shownStatus, refusal, error, refresh, run, cancel };
}
