import { describe, expect, it } from "vitest";
import { advance, NO_COUNTERS, NO_USAGE } from "../figures";
import {
  coreMask,
  cpuFolder,
  cpuinfoText,
  diskstatsText,
  loadavgText,
  memoryStatText,
  meminfoText,
  statText
} from "../texts";
import { CPUINFO, DISKSTATS, MEMINFO, STAT, SWAPS } from "./host_sample";

const GB = 1024 ** 3;
const value = (text: string, name: string) =>
  Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1]);

describe("meminfo", () => {
  const usage = {
    ...NO_USAGE,
    current: GB,
    swap: GB,
    stat: { swapcached: 0, inactive_file: 0.5 * GB, anon: 0.25 * GB, inactive_anon: 0 }
  };

  it("shows the instance and nothing of the machine", () => {
    const text = meminfoText(MEMINFO, usage, 4 * GB);
    expect(value(text, "MemTotal")).toBe(4 * 1024 * 1024);
    expect(value(text, "MemFree")).toBe(2 * 1024 * 1024);
    expect(value(text, "MemAvailable")).toBe(2.5 * 1024 * 1024);
    expect(value(text, "AnonPages")).toBe(1.25 * 1024 * 1024);
    for (const name of [
      "SwapTotal",
      "SwapFree",
      "SwapCached",
      "Zswap",
      "CommitLimit",
      "DirectMap4k"
    ])
      expect(value(text, name)).toBe(0);
    expect(value(text, "Hugepagesize")).toBe(2048);
    // Same lines in the same order as the kernel.
    const names = (v: string) => v.match(/^[^:]+:/gm);
    expect(names(text)).toEqual(names(MEMINFO));
  });

  it("shows the real total without a limit, and at most the limit as used", () => {
    expect(value(meminfoText(MEMINFO, usage, 0), "MemTotal")).toBe(65536000);
    const full = meminfoText(MEMINFO, usage, GB);
    expect(value(full, "MemFree")).toBe(0);
    expect(value(full, "AnonPages")).toBeLessThanOrEqual(value(full, "MemTotal"));
  });
});

it("keeps the length of every text over 1000 random refreshes", () => {
  const cores = [0, 1, 2];
  let counters = NO_COUNTERS;
  const lengths = new Map<string, number>();
  const random = (max: number) => Math.floor(Math.random() ** 4 * max);
  let user = 0;
  for (let i = 0; i < 1000; i++) {
    const usage = {
      current: random(64 * GB),
      swap: random(GB),
      stat: {
        anon: random(8 * GB),
        file: random(GB),
        swapcached: random(1000),
        pgfault: random(1e9)
      },
      user: (user += random(1e10)),
      system: i,
      processes: random(16384)
    };
    counters = advance(counters, usage, { limit: 8 * GB, cores }, 1e12 + i * 1000);
    const texts = {
      meminfo: meminfoText(MEMINFO, usage, 8 * GB),
      stat: statText(STAT, counters, usage, cores),
      loadavg: loadavgText(counters, usage),
      memoryStat: memoryStatText(usage, 8 * GB),
      diskstats: diskstatsText(DISKSTATS.replace("100", String(random(1e12))), SWAPS)
    };
    for (const [name, text] of Object.entries(texts)) {
      expect(text.length, name).toBe(lengths.get(name) ?? text.length);
      lengths.set(name, text.length);
    }
  }
});

it("removes swap devices from diskstats", () => {
  const text = diskstatsText(DISKSTATS, SWAPS);
  expect(text).toMatch(/ sda /);
  expect(text).not.toMatch(/zram|sda2/);
});

it("shows only the chosen cores in stat and cpuinfo, with their numbers", () => {
  const stat = statText(STAT, NO_COUNTERS, NO_USAGE, [2, 3]);
  expect(stat.match(/^cpu\S*/gm)).toEqual(["cpu", "cpu2", "cpu3"]);
  expect(stat).toContain("btime 1766000000\n");
  expect(stat).not.toMatch(/123456|999999|54321/);
  const info = cpuinfoText(CPUINFO, [2, 3]);
  expect(info.match(/^processor.*$/gm)).toEqual(["processor\t: 2", "processor\t: 3"]);
  expect(info.match(/^(siblings|cpu cores).*$/gm)).toEqual([
    "siblings\t: 2",
    "cpu cores\t: 2",
    "siblings\t: 2",
    "cpu cores\t: 2"
  ]);
  expect(info).toContain("Example CPU");
});

it("hides swapping in memory.stat", () => {
  const usage = {
    ...NO_USAGE,
    swap: 500,
    stat: {
      anon: 100,
      active_anon: 90,
      inactive_anon: 10,
      swapcached: 0,
      zswpin: 9,
      percpu: 2136,
      pgmajfault: 7,
      pgscan_kswapd: 5,
      workingset_refault_file: 4
    }
  };
  const text = memoryStatText(usage, 0);
  expect(text).toMatch(/^anon 600 *$/m);
  expect(text).toMatch(/^inactive_anon 510 *$/m);
  for (const name of ["percpu", "zswpin", "pgmajfault", "pgscan_kswapd", "workingset_refault_file"])
    expect(text).toMatch(new RegExp(`^${name} 0 *$`, "m"));
  // More than the limit would tell that some of it is in swap.
  const limited = memoryStatText(usage, 400);
  expect(limited).toMatch(/^anon 400 *$/m);
  expect(limited).toMatch(/^inactive_anon 310 *$/m);
});

describe("the CPU folder", () => {
  it("keeps real numbers and tells nothing about the machine", () => {
    const files = cpuFolder([2, 3], 16);
    expect(files.online).toBe("2-3\n");
    expect(files.present).toBe("0-3\n");
    expect(files.possible).toBe("0-127\n");
    expect(files).toHaveProperty("cpu0/", "");
    expect(files).not.toHaveProperty("cpu4/");
    expect(files["cpu3/topology/thread_siblings"]).toBe("8\n");
    expect(files["cpu3/topology/core_siblings"]).toBe("c\n");
    expect(cpuFolder([0], 16).present).toBe("0\n");
    expect(cpuFolder([0], 200).possible).toBe("0-255\n");
  });

  it("writes masks like the kernel", () => {
    expect(coreMask([0, 1])).toBe("3");
    expect(coreMask([0, 32])).toBe("1,00000001");
    expect(coreMask([64])).toBe("1,00000000,00000000");
  });
});
