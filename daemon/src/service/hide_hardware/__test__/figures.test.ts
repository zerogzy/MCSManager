import { describe, expect, it } from "vitest";
import {
  advance,
  formatCoreList,
  NO_COUNTERS,
  NO_USAGE,
  parseCoreList,
  parseUsage,
  shownLimits,
  usedMemory
} from "../figures";
import { cgroupFiles } from "./host_sample";

const GB = 1024 ** 3;
const online = [0, 1, 2, 3, 4, 5, 6, 7];

describe("shown limits", () => {
  it.each([
    [150, "", [0, 1]],
    [100, "", [0]],
    [1, "", [0]],
    [0, "", online],
    [99999, "", online],
    [0, "2,3", [2, 3]],
    [100, "3,2", [2]],
    [400, "2,3", [2, 3]],
    [0, "6,7,8,9", [6, 7]]
  ])("cpu %s%% pinned to '%s' shows %j", (cpuUsage, cpusetCpus, cores) => {
    expect(shownLimits({ cpuUsage, cpusetCpus }, online).cores).toEqual(cores);
  });

  it("follows the memory setting, also above the size of the machine", () => {
    expect(shownLimits({ memory: 12288 }, online).limit).toBe(12 * GB);
    expect(shownLimits({ memory: 0 }, online).limit).toBe(0);
    expect(shownLimits({}, online)).toEqual({ limit: 0, cores: online });
  });

  it("refuses pinned cores that do not exist", () => {
    expect(() => shownLimits({ cpusetCpus: "40" }, online)).toThrow();
  });

  it("reads and writes core lists", () => {
    expect(parseCoreList("0-3,8\n")).toEqual([0, 1, 2, 3, 8]);
    expect(formatCoreList([0, 1, 2, 3, 8, 10, 11])).toBe("0-3,8,10-11");
    expect(formatCoreList([5])).toBe("5");
  });
});

describe("used memory", () => {
  const usage = (current: number, swap: number, swapcached = 0) => ({
    ...NO_USAGE,
    current,
    swap,
    stat: { swapcached }
  });

  it("adds what is in swap, without counting pages twice, up to the limit", () => {
    expect(usedMemory(usage(1000, 500), 0)).toBe(1500);
    expect(usedMemory(usage(1000, 500, 200), 0)).toBe(1300);
    expect(usedMemory(usage(1000, 100, 200), 0)).toBe(1000);
    expect(usedMemory(usage(1000, 500), 1200)).toBe(1200);
  });

  it("reads a control group whose limits still say max", () => {
    const files: Record<string, string> = cgroupFiles({ current: 5000, swap: 70, user: 9 });
    const parsed = parseUsage((name) => files[name]);
    expect(parsed).toMatchObject({ current: 5000, swap: 70, user: 9, system: 0, processes: 3 });
    expect(parsed.stat.inactive_file).toBe(4096);
    expect(parseUsage(() => undefined)).toEqual(NO_USAGE);
  });
});

describe("counters", () => {
  const limits = { limit: 0, cores: [0, 1] };

  it("never run backwards, whatever the clock and the control group say", () => {
    let counters = NO_COUNTERS;
    let now = 1e12;
    let user = 0;
    for (let i = 0; i < 1000; i++) {
      now += Math.random() < 0.05 ? -5000 : Math.random() * 3000;
      user = Math.random() < 0.05 ? 0 : user + Math.random() * 4e6;
      const next = advance(counters, { ...NO_USAGE, user, current: user }, limits, now);
      for (const name of ["user", "system", "idle", "peak"] as const) {
        expect(next[name]).toBeGreaterThanOrEqual(counters[name]);
      }
      counters = next;
    }
  });

  it("show 75% of two cores when 1.5 cores are used, and a load of 1.5 in the end", () => {
    let counters = NO_COUNTERS;
    for (let second = 0; second <= 3600; second++) {
      const user = second * 1.5e6;
      counters = advance(counters, { ...NO_USAGE, user }, limits, 1e12 + second * 1000);
    }
    expect(counters.user / (counters.user + counters.idle)).toBeCloseTo(0.75, 3);
    expect(counters.load[0]).toBeCloseTo(1.5, 2);
  });
});
