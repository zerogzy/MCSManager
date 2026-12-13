import { t } from "@/lang/i18n";
import { getSftpDetails, type SftpDetails } from "@/services/apis/fileManager";
import { disableSftpPassword, generateSftpPassword } from "@/services/apis/user";
import { reportErrorMsg } from "@/tools/validator";
import { message, Modal } from "ant-design-vue";
import { reactive } from "vue";

// Must match the panel's SFTP_ADDRESS_NOT_SET error prefix.
const SFTP_ADDRESS_NOT_SET = "SFTP_ADDRESS_NOT_SET";
const GLOBAL_INSTANCE_UUID = "global0001";

function errorText(error: any) {
  return String(error?.message ?? error ?? "");
}

/** Whether the "SFTP connection" button is shown (spec: SFTP Entry in File Manager). */
export function canShowSftpButton(
  isAdmin: boolean,
  settings: { canFileManager?: boolean; canSftp?: boolean },
  instanceId?: string
) {
  if (!instanceId || instanceId === GLOBAL_INSTANCE_UUID) return false;
  if (isAdmin) return true;
  return settings.canFileManager === true && settings.canSftp === true;
}

/**
 * Position a confirmation over the SFTP dialog: its top at the top of the dialog
 * body (design D3). Both are horizontally centered, so only `top` is set. Without
 * the element the confirmation keeps its default position.
 */
export function confirmOverDialog(anchor?: HTMLElement | null) {
  if (!anchor) return {};
  const top = Math.max(0, Math.round(anchor.getBoundingClientRect().top));
  return { style: { top: `${top}px` } };
}

/** SFTP dialog state and actions for one instance; the password belongs to the user. */
export function useSftp(instanceId: string, daemonId: string) {
  const params = { daemonId, uuid: instanceId };
  const state = reactive({
    open: false,
    loading: false,
    details: undefined as SftpDetails | undefined,
    // Plain password, kept only while the dialog stays open (shown once).
    password: ""
  });

  const loadDetails = async () => {
    const result = await getSftpDetails().execute({ params, forceRequest: true });
    if (result.value) state.details = result.value;
    return result.value;
  };

  /** The node's listener could not bind its port (spec: Port in use is reported). */
  const reportListenError = () => {
    if (state.details?.listenError) {
      message.error(t("TXT_CODE_sftp.listenError", { port: state.details.port }));
    }
  };

  /** Load details first; a node without SFTP address shows a warning toast, no dialog. */
  const openDialog = async () => {
    state.loading = true;
    try {
      await loadDetails();
      state.password = "";
      state.open = true;
      reportListenError();
    } catch (error: any) {
      const text = errorText(error);
      if (text.startsWith(SFTP_ADDRESS_NOT_SET)) {
        message.warning(t("TXT_CODE_sftp.addressNotSet"));
      } else {
        reportErrorMsg(text);
      }
    } finally {
      state.loading = false;
    }
  };

  const closeDialog = () => {
    state.open = false;
    state.password = "";
  };

  // Nodes the change could not be pushed to yet (harden-sftp-server design D7).
  const reportUnsyncedNodes = (nodes?: string[]) => {
    if (!Array.isArray(nodes) || nodes.length === 0) return;
    message.warning(t("TXT_CODE_sftp.unsyncedNodes", { nodes: nodes.join(", ") }), 8);
  };

  const generate = async (successText: string) => {
    state.loading = true;
    try {
      const result = await generateSftpPassword().execute({ forceRequest: true });
      if (!result.value) return;
      state.password = result.value.password;
      if (state.details) {
        state.details.password = { active: true, createdAt: result.value.createdAt };
      }
      message.success(t(successText));
      reportUnsyncedNodes(result.value.unsyncedNodes);
      // A first password opens the node's listener: report a bind failure at once.
      try {
        await loadDetails();
        reportListenError();
      } catch {
        // the password is already shown; details stay as they were
      }
    } catch (error: any) {
      reportErrorMsg(errorText(error));
    } finally {
      state.loading = false;
    }
  };

  const generatePassword = () => generate("TXT_CODE_sftp.passwordGenerated");

  const resetPassword = (anchor?: HTMLElement | null) =>
    Modal.confirm({
      ...confirmOverDialog(anchor),
      title: t("TXT_CODE_sftp.resetTitle"),
      content: t("TXT_CODE_sftp.resetContent"),
      okText: t("TXT_CODE_sftp.reset"),
      cancelText: t("TXT_CODE_a0451c97"),
      onOk: () => generate("TXT_CODE_sftp.passwordReset")
    });

  const disablePassword = (anchor?: HTMLElement | null) =>
    Modal.confirm({
      ...confirmOverDialog(anchor),
      title: t("TXT_CODE_sftp.disableTitle"),
      content: t("TXT_CODE_sftp.disableContent"),
      okText: t("TXT_CODE_sftp.disable"),
      okType: "danger",
      cancelText: t("TXT_CODE_a0451c97"),
      onOk: async () => {
        try {
          const result = await disableSftpPassword().execute({ forceRequest: true });
          state.password = "";
          if (state.details) state.details.password = { active: false, createdAt: 0 };
          message.success(t("TXT_CODE_sftp.passwordDisabled"));
          reportUnsyncedNodes(result.value?.unsyncedNodes);
        } catch (error: any) {
          reportErrorMsg(errorText(error));
        }
      }
    });

  return {
    state,
    openDialog,
    closeDialog,
    generatePassword,
    resetPassword,
    disablePassword
  };
}
