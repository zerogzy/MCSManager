import { useDefineApi } from "@/stores/useDefineApi";

export interface TrendBucket {
  /** Bucket start (UTC epoch ms). */
  t: number;
  /** Minutes with data in the bucket. */
  minutes: number;
  /** Bytes received / sent; null when the bucket has no countable network statistics. */
  rx: number | null;
  tx: number | null;
  /** Seconds covered by the minutes with traffic, for the average speed. */
  seconds: number;
  /** Average CPU, 100 = one core. */
  cpu: number;
  /** Average memory usage in percent. */
  mem: number;
  /** Average memory amount and the memory limit, in bytes. */
  memBytes: number;
  memLimit: number;
}

export interface TrendPeriod {
  from: number;
  to: number;
}

export interface InstanceTrendResponse {
  from: number;
  to: number;
  bucketMinutes: number;
  buckets: TrendBucket[];
  stoppedPeriods: TrendPeriod[];
  recordingSince: number;
  instanceUuid: string;
  nickname: string;
  status: number;
  processType: string;
  networkMode: string;
  /** Configured CPU limit (100 = one core), 0 when unlimited. */
  cpuLimit: number;
}

export interface InstanceTrendListEntry {
  daemonId: string;
  nodeName: string;
  supportsTrend: boolean;
  instanceUuid: string;
  nickname: string;
  status: number;
  type: string;
  processType: string;
  networkMode: string;
  cpuUsage?: number;
  memoryUsage?: number;
  memoryLimit?: number;
  memoryUsagePercent?: number;
  rxRate?: number;
  txRate?: number;
}

export interface InstanceTrendListResponse {
  page: number;
  pageSize: number;
  total: number;
  maxPage: number;
  data: InstanceTrendListEntry[];
}

/** Error messages the panel returns for nodes that cannot answer (see the panel trend service). */
export const TREND_NODE_OFFLINE = "TREND_NODE_OFFLINE";
export const TREND_NODE_OUTDATED = "TREND_NODE_OUTDATED";

export const instanceTrendHistory = useDefineApi<
  {
    params: { daemonId: string; uuid: string; from: number; to: number; bucket: number };
  },
  InstanceTrendResponse
>({
  url: "/api/protected_instance/trend",
  method: "GET"
});

export const instanceTrendList = useDefineApi<
  {
    params: {
      daemonId: string;
      page: number;
      page_size: number;
      status?: string;
      instance_name?: string;
    };
  },
  InstanceTrendListResponse
>({
  url: "/api/service/instance_trend_list",
  method: "GET"
});
