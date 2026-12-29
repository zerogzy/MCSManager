import { afterEach, describe, expect, it, vi } from "vitest";
import { instanceTrendService } from "../../../../service/instance_trend";
import DockerStatsTask from "../docker_stats";

function fakeStats(networks: Record<string, { rx_bytes: number; tx_bytes: number }> | undefined) {
  return {
    networks,
    cpu_stats: {
      cpu_usage: { total_usage: 2_000, percpu_usage: [1, 1] },
      system_cpu_usage: 10_000,
      online_cpus: 2
    },
    precpu_stats: { cpu_usage: { total_usage: 1_000 }, system_cpu_usage: 8_000 },
    memory_stats: { usage: 1_500, limit: 4_000, stats: { inactive_file: 500 } }
  };
}

function useFakeDocker(stats: unknown) {
  (DockerStatsTask as any).defaultDocker = {
    getContainer: () => ({ stats: async () => stats })
  };
}

describe("DockerStatsTask feeds the trend collector", () => {
  afterEach(() => vi.restoreAllMocks());

  it("passes container id, CPU, memory and cumulative counters", async () => {
    const record = vi.spyOn(instanceTrendService, "record").mockImplementation(() => {});
    useFakeDocker(
      fakeStats({
        lo: { rx_bytes: 9, tx_bytes: 9 },
        eth0: { rx_bytes: 100, tx_bytes: 200 }
      })
    );
    const instance: any = { instanceUuid: "u1", startTimestamp: 42, info: {} };
    await new DockerStatsTask().updateStats("container-1", instance);

    expect(record).toHaveBeenCalledWith("u1", {
      containerId: "container-1",
      cpu: 100,
      memBytes: 1_000,
      memLimit: 4_000,
      rxTotal: 100,
      txTotal: 200,
      startedAt: 42
    });
    // Live stats are unchanged.
    expect(instance.info.cpuUsage).toBe(100);
    expect(instance.info.memoryUsagePercent).toBe(25);
    expect(instance.info.rxBytes).toBe(100);
  });

  it("passes undefined counters when Docker reports no network block", async () => {
    const record = vi.spyOn(instanceTrendService, "record").mockImplementation(() => {});
    useFakeDocker(fakeStats(undefined));
    const instance: any = { instanceUuid: "u2", startTimestamp: 0, info: {} };
    await new DockerStatsTask().updateStats("container-2", instance);
    expect(record.mock.calls[0][1]).toMatchObject({ rxTotal: undefined, txTotal: undefined });
  });
});
