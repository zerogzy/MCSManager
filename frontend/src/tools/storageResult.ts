import { t } from "@/lang/i18n";
import type { BackupNodeResult } from "@/services/apis/backup";
import { refusalText, storageProblem } from "@/tools/backupReasons";

/** More nodes than this are only counted. */
const MAX_NAMED = 3;

export interface StorageMessage {
  type: "success" | "warning" | "error";
  content: string;
}

const reasonOf = ({ result }: BackupNodeResult) => {
  switch (result) {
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

const list = (nodes: BackupNodeResult[], text: (node: BackupNodeResult) => string) => {
  const named = nodes.slice(0, MAX_NAMED).map(text).join("、");
  return nodes.length > MAX_NAMED
    ? t("TXT_CODE_backupStorage.moreNodes", { nodes: named, n: nodes.length })
    : named;
};

const nameAndReason = (node: BackupNodeResult) =>
  t("TXT_CODE_backupStorage.nodeReason", { name: node.name, reason: reasonOf(node) });

/** One sentence about the connection of all nodes, after a test or after saving. */
export function storageMessage(results: BackupNodeResult[], saved: boolean): StorageMessage {
  const offline = results.filter((v) => v.result === "offline");
  const failed = results.filter((v) => v.result !== "ok" && v.result !== "offline");

  if (failed.length) {
    // The offline ones too: otherwise nobody learns that they were not tested.
    const problems = [...failed, ...offline];
    if (!saved) {
      const nodes = list(problems, nameAndReason);
      return { type: "error", content: t("TXT_CODE_backupStorage.failedNodes", { nodes }) };
    }
    const [first] = problems;
    const problem =
      problems.length === 1
        ? t("TXT_CODE_backupStorage.cannotConnectOne", {
          name: first.name,
          reason: reasonOf(first)
        })
        : t("TXT_CODE_backupStorage.cannotConnect", { nodes: list(problems, nameAndReason) });
    return { type: "warning", content: t("TXT_CODE_backupStorage.savedBut", { problem }) };
  }

  if (offline.length === results.length) {
    const problem = results.length
      ? t("TXT_CODE_backupStorage.allOffline")
      : t("TXT_CODE_backupStorage.noNodes");
    return {
      type: "warning",
      content: saved ? t("TXT_CODE_backupStorage.savedBut", { problem }) : problem
    };
  }

  if (offline.length) {
    const problem = t("TXT_CODE_backupStorage.offlineNodes", {
      nodes: list(offline, (v) => v.name)
    });
    return {
      type: "warning",
      content: saved
        ? t("TXT_CODE_backupStorage.savedBut", { problem })
        : t("TXT_CODE_backupStorage.connectedBut", { problem })
    };
  }

  return {
    type: "success",
    content: saved ? t("TXT_CODE_a7907771") : t("TXT_CODE_backupStorage.connected")
  };
}
