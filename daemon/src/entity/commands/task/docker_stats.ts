import Dockerode from "dockerode";
import { convertGBToBytes } from "../../../service/disk_limit_service";
import { DefaultDocker } from "../../../service/docker_service";
import { hideHardwareService } from "../../../service/hide_hardware";
import { instanceTrendService } from "../../../service/instance_trend";
import Instance from "../../instance/instance";
import { ILifeCycleTask } from "../../instance/life_cycle";

export default class DockerStatsTask implements ILifeCycleTask {
  private static defaultDocker = new DefaultDocker();

  public status: number = 0;
  public name: string = "DockerStats";
  private task: NodeJS.Timeout | null = null;
  private isUpdating = false;
  private lastStatsMap: Map<string, { [key: string]: number | undefined; timestamp: number }> =
    new Map();

  private calculateRealTimeRate<T extends Record<string, number | undefined>>(
    currentValues: T,
    statsName: string
  ): T {
    const currentTimestamp = Date.now();
    const result = {} as T;
    const lastStats = this.lastStatsMap.get(statsName);

    if (lastStats) {
      const timeDelta = (currentTimestamp - lastStats.timestamp) / 1000;

      if (timeDelta > 0) {
        for (const key in currentValues) {
          const currentValue = currentValues[key];
          const lastValue = lastStats[key];

          if (currentValue !== undefined && lastValue !== undefined) {
            result[key] = Math.max(0, (currentValue - lastValue) / timeDelta) as T[Extract<
              keyof T,
              string
            >];
          }
        }
      }
    }

    this.lastStatsMap.set(statsName, {
      ...currentValues,
      timestamp: currentTimestamp
    });

    return result;
  }

  private getDockerNetworkCumulative(networks?: Dockerode.NetworkStats) {
    if (!networks || typeof networks !== "object") {
      return {
        rxBytes: undefined,
        txBytes: undefined,
        interfaceNames: undefined,
        source: "docker" as const
      };
    }

    let rxBytes = 0;
    let txBytes = 0;
    let hasNetworkData = false;
    const interfaceNames: string[] = [];
    for (const [interfaceName, networkInterface] of Object.entries(networks)) {
      if (interfaceName.startsWith("lo")) continue;
      interfaceNames.push(interfaceName);
      const interfaceRxBytes = networkInterface?.rx_bytes;
      const interfaceTxBytes = networkInterface?.tx_bytes;
      if (typeof interfaceRxBytes === "number" && Number.isFinite(interfaceRxBytes)) {
        rxBytes += interfaceRxBytes;
        hasNetworkData = true;
      }
      if (typeof interfaceTxBytes === "number" && Number.isFinite(interfaceTxBytes)) {
        txBytes += interfaceTxBytes;
        hasNetworkData = true;
      }
    }

    if (!hasNetworkData) {
      return {
        rxBytes: undefined,
        txBytes: undefined,
        interfaceNames: undefined,
        source: "docker" as const
      };
    }

    return {
      rxBytes,
      txBytes,
      interfaceNames: interfaceNames.sort(),
      source: "docker" as const
    };
  }

  private getCpuUsage(stats: Dockerode.ContainerStats) {
    if (!stats?.cpu_stats?.cpu_usage) return undefined;
    const cpuDelta =
      stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage;
    const systemCpuDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage;
    let numberCpus = 1;
    if (Array.isArray(stats.cpu_stats.cpu_usage.percpu_usage)) {
      numberCpus = stats.cpu_stats.cpu_usage.percpu_usage.length;
    } else if (typeof stats.cpu_stats.online_cpus === "number") {
      numberCpus = stats.cpu_stats.online_cpus;
    }
    if (systemCpuDelta > 0 && cpuDelta > 0) {
      return Math.ceil((cpuDelta / systemCpuDelta) * numberCpus * 100.0);
    }
    return 0;
  }

  /**
   * What the programs of the instance hold, without the file cache the kernel can
   * drop at any time, like "docker stats". A hidden instance is shown the memory
   * that was moved to swap as used, so the panel counts it too.
   */
  private getMemory(containerId: string, instance: Instance, stats: Dockerode.ContainerStats) {
    const { usage, limit: reportedLimit, stats: details } = stats.memory_stats as any;
    const inactiveFile = details?.total_inactive_file ?? details?.inactive_file ?? 0;
    const shown = hideHardwareService.memoryOf(containerId) ?? { used: usage, inactiveFile };
    // Docker reports the size of the machine when the limit is larger than that.
    const configured = Number(instance.config?.docker?.memory) || 0;
    const limit = configured > 0 ? configured * 1024 * 1024 : reportedLimit;
    const memoryUsage = Math.max(0, shown.used - shown.inactiveFile);
    return { memoryUsage, limit, percent: Math.ceil((memoryUsage / limit) * 100) };
  }

  async updateStats(containerId: string, instance: Instance) {
    if (this.isUpdating) {
      return;
    }
    this.isUpdating = true;

    try {
      const container = DockerStatsTask.defaultDocker.getContainer(containerId);
      const stats = await container.stats({ stream: false });
      // The container ended while Docker measured it: not a sample of 0.
      if (typeof stats.memory_stats?.usage !== "number") return;

      let rxBytes: number | undefined = undefined;
      let txBytes: number | undefined = undefined;
      let rxRate: number | undefined = undefined;
      let txRate: number | undefined = undefined;
      let networkInterfaces: string[] | undefined = undefined;
      let networkStatsSource: "docker" | undefined = undefined;

      const networkStats = this.getDockerNetworkCumulative(stats.networks);
      rxBytes = networkStats.rxBytes;
      txBytes = networkStats.txBytes;
      networkInterfaces = networkStats.interfaceNames;
      networkStatsSource = networkStats.source;

      const networkRates = this.calculateRealTimeRate({ rxBytes, txBytes }, "network");
      rxRate = networkRates.rxBytes;
      txRate = networkRates.txBytes;

      const memory = this.getMemory(containerId, instance, stats);
      const { memoryUsage } = memory;

      const result = {
        cpuUsage: this.getCpuUsage(stats),
        rxBytes,
        txBytes,
        rxRate,
        txRate,
        networkInterfaces,
        networkStatsSource,
        memoryUsagePercent: memory.percent,
        memoryUsage,
        memoryLimit: memory.limit
      };

      instance.info = { ...instance.info, ...result };

      instanceTrendService.record(instance.instanceUuid, {
        containerId,
        cpu: result.cpuUsage,
        memBytes: memoryUsage,
        memLimit: memory.limit,
        rxTotal: rxBytes,
        txTotal: txBytes,
        startedAt: instance.startTimestamp
      });
    } catch {
      // ignore error
    } finally {
      this.isUpdating = false;
    }
  }

  async start(instance: Instance) {
    const containerId = String(instance.process?.pid ?? "");
    if (!containerId) return;
    if (!instance.config.docker?.image || instance.config.processType !== "docker") return;
    this.task = setInterval(() => {
      this.updateStats(containerId, instance);
    }, 4000);
  }

  async stop(instance: Instance) {
    if (this.task) {
      clearInterval(this.task);
      this.task = null;
    }
    this.isUpdating = false;
    this.lastStatsMap.clear();
    instance.info = {
      ...instance.info,
      cpuUsage: undefined,
      rxBytes: undefined,
      txBytes: undefined,
      rxRate: undefined,
      txRate: undefined,
      networkInterfaces: undefined,
      networkStatsSource: undefined,
      memoryUsagePercent: undefined,
      readBytes: undefined,
      writeBytes: undefined,
      storageUsage: 0,
      // Bytes, like the measured value (it held the GB count before).
      storageLimit: convertGBToBytes(Number(instance.config.docker?.maxSpace) || 0)
    };
  }
}
