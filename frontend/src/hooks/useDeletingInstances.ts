import { t } from "@/lang/i18n";
import { getInstanceInfo } from "@/services/apis/instance";
import { notification } from "ant-design-vue";
import { onUnmounted, watch } from "vue";

const POLL_MS = 5000;

interface Listed {
  daemonId: string;
  instanceUuid: string;
  name: string;
}

/**
 * Follows the instances of a list whose backups are being deleted, and calls
 * `refresh` once one of them is gone or was kept.
 */
export function useDeletingInstances(deleting: () => Listed[], refresh: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;

  /** Whether the deletion ended, one way or the other. */
  const hasEnded = async ({ daemonId, instanceUuid, name }: Listed) => {
    try {
      const { value } = await getInstanceInfo().execute({
        params: { daemonId, uuid: instanceUuid },
        forceRequest: true
      });
      if (value?.deleting) return false;
      if (value && active) {
        notification.error({ message: t("TXT_CODE_backupDelete.failed", { name }), duration: 10 });
      }
    } catch {
      // The instance no longer exists, or the node is offline. The list shows which.
    }
    return true;
  };

  const poll = async () => {
    const ended = await Promise.all(deleting().map(hasEnded));
    if (!active) return;
    if (ended.includes(true)) await refresh();
    schedule();
  };

  const schedule = () => {
    clearTimeout(timer);
    if (active && deleting().length) timer = setTimeout(poll, POLL_MS);
  };

  watch(() => deleting().length, schedule, { immediate: true });
  onUnmounted(() => {
    active = false;
    clearTimeout(timer);
  });
}
