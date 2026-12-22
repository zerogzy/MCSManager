import fs from "fs";
import { procFdAvailable } from "../../tools/fd_path";

// Warnings about conditions that weaken SFTP workspace confinement on Linux
// (harden-sftp-server design D14), logged once when the SFTP listener starts.

export interface ConfinementProbes {
  platform: NodeJS.Platform;
  procFd: () => boolean;
  // Contents of /proc/sys/fs/protected_hardlinks, undefined when unreadable.
  protectedHardlinks: () => string | undefined;
}

const defaultProbes: ConfinementProbes = {
  platform: process.platform,
  procFd: procFdAvailable,
  protectedHardlinks: () => {
    try {
      return fs.readFileSync("/proc/sys/fs/protected_hardlinks", "utf8");
    } catch {
      return undefined;
    }
  }
};

export function confinementWarnings(probes: ConfinementProbes = defaultProbes): string[] {
  if (probes.platform !== "linux") return [];
  const warnings: string[] = [];
  if (!probes.procFd()) {
    warnings.push(
      "SFTP: /proc/self/fd is not available, so workspace confinement falls back to " +
        "path checks that leave a narrow race for directory entries; mount /proc for the daemon"
    );
  }
  if (probes.protectedHardlinks()?.trim() === "0") {
    warnings.push(
      "SFTP: fs.protected_hardlinks is 0, so an instance user can hard-link files it cannot " +
        "read into its workspace and download them over SFTP; set fs.protected_hardlinks=1"
    );
  }
  return warnings;
}

/** Logs the confinement warnings the first time report() is called. */
export class ConfinementDiagnostics {
  private reported = false;

  constructor(private readonly probes: ConfinementProbes = defaultProbes) {}

  report(warn: (message: string) => void) {
    if (this.reported) return;
    this.reported = true;
    for (const warning of confinementWarnings(this.probes)) warn(warning);
  }
}
