import { describe, expect, it, vi } from "vitest";
import { ConfinementDiagnostics, confinementWarnings } from "../diagnostics";

// Warnings about weakened confinement (harden-sftp-server design D14).

const linux = (procFd: boolean, hardlinks: string | undefined) => ({
  platform: "linux" as NodeJS.Platform,
  procFd: () => procFd,
  protectedHardlinks: () => hardlinks
});

describe("confinementWarnings", () => {
  it("is silent on a normal Linux host and on other platforms", () => {
    expect(confinementWarnings(linux(true, "1\n"))).toEqual([]);
    expect(confinementWarnings({ ...linux(false, "0\n"), platform: "win32" })).toEqual([]);
  });

  it("warns when /proc/self/fd is unavailable", () => {
    const warnings = confinementWarnings(linux(false, "1\n"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("/proc/self/fd");
  });

  it("warns when fs.protected_hardlinks is off", () => {
    const warnings = confinementWarnings(linux(true, "0\n"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("protected_hardlinks");
    expect(confinementWarnings(linux(true, undefined))).toEqual([]);
  });

  it("reports only once", () => {
    const warn = vi.fn();
    const diagnostics = new ConfinementDiagnostics(linux(false, "0\n"));
    diagnostics.report(warn);
    diagnostics.report(warn);
    expect(warn).toHaveBeenCalledTimes(2); // two warnings, logged by the first report only
  });
});
