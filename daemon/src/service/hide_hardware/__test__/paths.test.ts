import { describe, expect, it } from "vitest";
import { DOCKER_MASKED_PATHS, isTaken, maskedPaths } from "../paths";

const TREE: Record<string, string[]> = {
  "/proc": [
    "1",
    "4711",
    "meminfo",
    "cpuinfo",
    "sys",
    "buddyinfo",
    "brand_new_driver",
    "bus",
    "acpi"
  ],
  "/proc/bus": ["pci", "input", "other"],
  "/proc/sys": ["fs", "kernel", "user", "vm"],
  "/sys": ["class", "devices", "fs", "kernel", "block", "bus", "module", "dev"],
  "/sys/bus": ["pci", "usb", "node"],
  "/sys/class": ["net", "tty", "block", "drm"],
  "/sys/devices": ["system", "virtual", "pci0000:00"],
  "/sys/devices/system": ["cpu", "clocksource", "memory", "node"],
  "/sys/kernel": ["mm", "debug", "cgroup", "new_in_7_0"],
  "/sys/kernel/debug": ["a", "b"],
  "/sys/module": ["nvidia_drm", "zram"]
};
const list = (folder: string) => TREE[folder] ?? [];
const masks = (mounted: string[] = [], withDevices = false) =>
  maskedPaths({ list, mounted, withDevices });

describe("masked paths", () => {
  it("masks everything that is not known to be needed", () => {
    const result = masks();
    for (const path of [
      "/proc/buddyinfo",
      "/proc/brand_new_driver",
      "/proc/partitions",
      "/sys/block",
      "/sys/class/block",
      "/sys/devices/pci0000:00",
      "/sys/devices/system/memory",
      "/sys/kernel/new_in_7_0",
      "/sys/fs/cgroup/memory.pressure"
    ])
      expect(result).toContain(path);
    for (const path of [
      "/proc/1",
      "/proc/meminfo",
      "/proc/sys",
      "/sys/devices/system/cpu",
      "/sys/kernel/mm"
    ])
      expect(result).not.toContain(path);
  });

  it("always contains what Docker masks itself", () => {
    expect(masks()).toEqual(expect.arrayContaining(DOCKER_MASKED_PATHS));
  });

  it("leaves device information readable for instances with devices, and only that", () => {
    const result = masks([], true);
    for (const path of [
      "/sys/devices/pci0000:00",
      "/sys/class/drm",
      "/sys/module/nvidia_drm",
      "/proc/bus/pci"
    ])
      expect(result).not.toContain(path);
    for (const path of [
      "/sys/module/zram",
      "/sys/bus/node",
      "/proc/bus/other",
      "/sys/block",
      "/sys/devices/system/node"
    ])
      expect(result).toContain(path);
  });

  it("gives way to the mounts of the administrator", () => {
    expect(masks(["/sys/fs/cgroup/"]).filter((v) => v.startsWith("/sys/fs/cgroup"))).toEqual([]);
    expect(masks(["/proc/buddyinfo"])).not.toContain("/proc/buddyinfo");
    // A mount below a masked folder: everything beside it stays masked.
    const below = masks(["/sys/kernel/debug/a"]);
    expect(below).not.toContain("/sys/kernel/debug");
    expect(below).not.toContain("/sys/kernel/debug/a");
    expect(below).toContain("/sys/kernel/debug/b");
  });

  it("knows when a place is taken", () => {
    expect(isTaken("/proc/meminfo", ["/data", "/proc/meminfo"])).toBe(true);
    expect(isTaken("/sys/fs/cgroup/memory.stat", ["/sys/fs/cgroup"])).toBe(true);
    expect(isTaken("/proc/meminfo", ["/proc/mem", "/data"])).toBe(false);
  });
});
