import { t } from "@/lang/i18n";
import type { InstanceDeletionResult } from "@/services/apis/instance";
import { refusalText } from "@/tools/backupReasons";
import { message, notification } from "ant-design-vue";
import { h } from "vue";

/** Tells what was deleted, what follows later and what was kept. */
export function reportDeletion({ instances, purging, refused }: InstanceDeletionResult) {
  if (instances.length) message.success(t("TXT_CODE_f486dbb4"));
  if (purging.length) message.info(t("TXT_CODE_backupDelete.purging"), 6);
  if (refused.length) {
    notification.error({
      message: t("TXT_CODE_backupDelete.refused"),
      description: h(
        "div",
        refused.map(({ nickname, reason }) => h("div", `${nickname}：${refusalText(reason)}`))
      ),
      duration: 10
    });
  }
}
