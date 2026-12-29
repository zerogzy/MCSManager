import { afterEach, expect, it, vi } from "vitest";
import { hideHardwareService } from "../../../../service/hide_hardware";
import { instanceTrendService } from "../../../../service/instance_trend";
import DockerStatsTask from "../docker_stats";

const MB = 1024 * 1024;
const HOST = 6000 * MB;

// Shortened answers of a real Docker: 800 MB in total, of which 300 MB are droppable file cache.
const V2 = { usage: 800 * MB, limit: HOST, stats: { file: 350 * MB, inactive_file: 300 * MB } };
const V1 = {
  usage: 800 * MB,
  limit: HOST,
  stats: { cache: 350 * MB, inactive_file: 1, total_inactive_file: 300 * MB }
};

async function measure(memory_stats: any, memory?: number) {
  const record = vi.spyOn(instanceTrendService, "record").mockImplementation(() => {});
  record.mockClear();
  (DockerStatsTask as any).defaultDocker = {
    getContainer: () => ({ stats: async () => ({ memory_stats }) })
  };
  const instance: any = { instanceUuid: "u", info: {}, config: { docker: { memory } } };
  await new DockerStatsTask().updateStats("c", instance);
  const recorded: any = record.mock.calls[0][1];
  expect(recorded).toMatchObject({
    memBytes: instance.info.memoryUsage,
    memLimit: instance.info.memoryLimit
  });
  const { memoryUsage, memoryLimit, memoryUsagePercent } = instance.info;
  return [memoryUsage / MB, memoryLimit / MB, memoryUsagePercent];
}

afterEach(() => vi.restoreAllMocks());

it.each([
  ["cgroup v2", V2],
  ["cgroup v1", V1]
])("%s: does not count the file cache", async (_, stats) => {
  expect(await measure(stats)).toEqual([500, 6000, 9]);
});

it("records nothing for a container that ended meanwhile", async () => {
  await expect(measure({}, 1000)).rejects.toThrow();
  expect(instanceTrendService.record).not.toHaveBeenCalled();
});

it("uses the configured limit, also when it is larger than the machine", async () => {
  expect(await measure(V2, 1000)).toEqual([500, 1000, 50]);
  expect(await measure(V2, 12000)).toEqual([500, 12000, 5]);
});

it("counts memory in swap for a hidden instance", async () => {
  vi.spyOn(hideHardwareService, "memoryOf").mockReturnValue({
    used: 1000 * MB,
    inactiveFile: 300 * MB
  });
  expect(await measure(V2, 1000)).toEqual([700, 1000, 70]);
});
