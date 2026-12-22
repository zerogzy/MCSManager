import { describe, expect, it } from "vitest";
import {
  cpuAxisMax,
  formatBytes,
  formatBytesTick,
  formatMemory,
  formatPercent,
  formatRate,
  formatRateTick
} from "../trendFormat";

describe("trendFormat", () => {
  it("formats the spec's speed examples", () => {
    expect(formatRate(500)).toBe("500 B/s");
    expect(formatRate(1_500)).toBe("1.50 KB/s");
    expect(formatRate(2_500_000)).toBe("2.50 MB/s");
    expect(formatRate(3_200_000_000)).toBe("3.20 GB/s");
  });

  it("switches units at decimal boundaries", () => {
    expect(formatRate(999)).toBe("999 B/s");
    expect(formatRate(1_000)).toBe("1.00 KB/s");
    expect(formatRate(999_999)).toBe("1.00 MB/s");
    expect(formatRate(999.6)).toBe("1.00 KB/s");
    expect(formatRate(999_994)).toBe("999.99 KB/s");
    expect(formatRate(1_000_000)).toBe("1.00 MB/s");
    expect(formatRate(1_000_000_000)).toBe("1.00 GB/s");
    expect(formatRate(5_000_000_000_000)).toBe("5000.00 GB/s");
  });

  it("treats missing or negative values as zero", () => {
    expect(formatRate(NaN)).toBe("0 B/s");
    expect(formatRate(-5)).toBe("0 B/s");
    expect(formatBytes(undefined as unknown as number)).toBe("0 B");
  });

  it("formats byte totals up to TB", () => {
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(12_340_000)).toBe("12.34 MB");
    expect(formatBytes(1_200_000_000_000)).toBe("1.20 TB");
  });

  it("puts each tick's own unit on axis labels", () => {
    expect([0, 500_000, 1_000_000, 1_500_000].map(formatRateTick)).toEqual([
      "0 B/s",
      "500 KB/s",
      "1 MB/s",
      "1.5 MB/s"
    ]);
    expect([0, 750_000_000, 1_250_000_000].map(formatBytesTick)).toEqual([
      "0 B",
      "750 MB",
      "1.25 GB"
    ]);
  });

  it("formats memory amounts in 1024-based units without trailing zeros", () => {
    const MIB = 1024 ** 2;
    const GIB = 1024 ** 3;
    expect(formatMemory(4 * GIB)).toBe("4 GB");
    expect(formatMemory(2.04 * GIB)).toBe("2.04 GB");
    expect(formatMemory(506 * MIB)).toBe("506 MB");
    expect(formatMemory(1.5 * 1024 * GIB)).toBe("1.5 TB");
    expect(formatMemory(GIB - 1)).toBe("1 GB");
    expect(formatMemory(0)).toBe("0 B");
    expect(formatMemory(1023.4)).toBe("1023 B");
    expect(formatMemory(NaN)).toBe("0 B");
  });

  it("formats percentages", () => {
    expect(formatPercent(230)).toBe("230%");
    expect(formatPercent(12.54)).toBe("12.5%");
    expect(formatPercent(NaN)).toBe("-");
  });

  it("CPU axis: the limit, or the visible maximum rounded up to a multiple of 100", () => {
    expect(cpuAxisMax(400, 50)).toBe(400);
    expect(cpuAxisMax(0, 230)).toBe(300);
    expect(cpuAxisMax(0, 300)).toBe(300);
    expect(cpuAxisMax(0, 0)).toBe(100);
    expect(cpuAxisMax(0, 12)).toBe(100);
  });
});
