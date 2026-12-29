import { t } from "@/lang/i18n";

type Node = Pick<IPanelOverviewRemoteResponse, "available" | "version" | "hideHardware">;

/** Codes of the daemon, see UnsupportedReason in daemon/src/service/hide_hardware/support.ts */
const REASONS: Record<string, () => string> = {
  platform: () => t("TXT_CODE_hideHardware.platform"),
  root: () => t("TXT_CODE_hideHardware.root"),
  container: () => t("TXT_CODE_hideHardware.container"),
  docker: () => t("TXT_CODE_hideHardware.docker"),
  cgroup: () => t("TXT_CODE_hideHardware.cgroup"),
  component_downloading: () => t("TXT_CODE_hideHardware.downloading"),
  component_missing: () => t("TXT_CODE_hideHardware.missing"),
  lockdown: () => t("TXT_CODE_hideHardware.lockdown"),
  kernel: () => t("TXT_CODE_hideHardware.kernel")
};

/** Why the node cannot hide its hardware; undefined when it can. */
export function hidingObstacle(node: Node): string | undefined {
  // The panel got no answer from the node: every version tells its own.
  if (!node.version) return t("TXT_CODE_hideHardware.unread");
  if (!node.hideHardware) return t("TXT_CODE_hideHardware.outdated");
  const { reason } = node.hideHardware;
  return reason ? (REASONS[reason] ?? REASONS.kernel)() : undefined;
}

/** What the node card adds while hiding is switched on but not in effect everywhere. */
export function hidingProblem(node: Node): { text: string; reason: string } | undefined {
  if (!node.available || !node.hideHardware) return undefined;
  const { state, notHidden } = node.hideHardware;
  if (state === "unsupported") {
    return { text: t("TXT_CODE_hideHardware.notInEffect"), reason: hidingObstacle(node) ?? "" };
  }
  const { total, instances } = notHidden;
  if (!total) return undefined;
  const names = instances.map((v) => v.name).join(t("TXT_CODE_hideHardware.separator"));
  return {
    text: t("TXT_CODE_hideHardware.instances", { n: total }),
    reason:
      total > instances.length
        ? t("TXT_CODE_hideHardware.someInstances", { names, n: total })
        : t("TXT_CODE_hideHardware.allInstances", { names })
  };
}

/** Each of these was tried in a hidden container, see docs/hide-host-hardware.md. */
const BYPASSING = ["ALL", "SYS_ADMIN", "SYS_MODULE", "SYS_RAWIO", "SYSLOG", "DAC_READ_SEARCH"];

/** The granted capabilities an instance can get around the hiding with. */
export function bypassingCapabilities(capAdd: string[] = []): string[] {
  const granted = capAdd.map((v) => v.trim().toUpperCase().replace(/^CAP_/, ""));
  const found = BYPASSING.filter((v) => granted.includes(v));
  if (granted.includes("BPF") && granted.includes("PERFMON")) found.push("BPF + PERFMON");
  return found;
}
