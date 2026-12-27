import { t } from "@/lang/i18n";
import { remoteNodeList } from "@/services/apis";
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
 * `refresh` once one of them is gone or was kept. `refresh` tells whether the
 * list is up to date; it repeats by itself, so it should not report a failure.
 */
export function useDeletingInstances(
  deleting: () => Listed[],
  refresh: () => Promise<boolean | undefined>
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  /** Kept instances the user knows about, while the list still shows them as before. */
  const reported = new Set<string>();

  const isReachable = async (daemonId: string) => {
    try {
      const { value } = await remoteNodeList().execute({ forceRequest: true });
      return !!value?.find((node) => node.uuid === daemonId)?.available;
    } catch {
      return false;
    }
  };

  /** Whether the deletion ended, one way or the other. */
  const hasEnded = async ({ daemonId, instanceUuid, name }: Listed) => {
    try {
      const { value } = await getInstanceInfo().execute({
        params: { daemonId, uuid: instanceUuid },
        forceRequest: true
      });
      if (value?.deleting) return false;
      if (value && active && !reported.has(instanceUuid)) {
        reported.add(instanceUuid);
        notification.error({ message: t("TXT_CODE_backupDelete.failed", { name }), duration: 10 });
      }
      return true;
    } catch {
      // The instance no longer exists, or the node cannot be asked at the moment.
      return isReachable(daemonId);
    }
  };

  const poll = async () => {
    const ended = await Promise.all(deleting().map(hasEnded));
    if (!active) return;
    if (ended.includes(true) && (await refresh())) reported.clear();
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
