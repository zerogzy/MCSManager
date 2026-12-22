import SystemConfig from "../entity/setting";
import { canViewInstanceTrend } from "./instance_trend_access";

export const TREND_BUCKET_MINUTES = [1, 5, 30, 120];

/** Error codes the frontend maps to messages (spec "Offline Nodes", "Node Capability"). */
export const TREND_NODE_OFFLINE = "TREND_NODE_OFFLINE";
export const TREND_NODE_OUTDATED = "TREND_NODE_OUTDATED";

export interface TrendHttpResult {
  status: number;
  body: unknown;
}

/** The node as far as the trend endpoint needs it. */
export interface TrendNode {
  available: boolean;
  supportsTrend: boolean;
  request(event: string, data: unknown): Promise<unknown>;
}

function toInteger(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

/**
 * Validates the panel-side query. The daemon validates the range bounds again
 * (30 days, clamping to now, bucket count), because it owns the clock of record.
 */
export function parseTrendQuery(query: Record<string, unknown>) {
  const from = toInteger(query.from);
  const to = toInteger(query.to);
  const bucket = toInteger(query.bucket);
  if (from === undefined || to === undefined || bucket === undefined) {
    return { error: "from, to and bucket must be integers" } as const;
  }
  if (!TREND_BUCKET_MINUTES.includes(bucket)) {
    return { error: "bucket must be one of 1, 5, 30 or 120" } as const;
  }
  if (from >= to) return { error: "from must be earlier than to" } as const;
  return { from, to, bucketMinutes: bucket } as const;
}

/**
 * GET /protected_instance/trend after the router's ownership middleware
 * (design.md §6). This is the only access check for history.
 */
export async function handleTrendRequest(opts: {
  user: { permission: number } | null | undefined;
  config: Pick<SystemConfig, "allowUserInstanceTrend"> | null | undefined;
  query: Record<string, unknown>;
  instanceUuid: string;
  node: TrendNode | undefined;
  forbiddenMessage: string;
}): Promise<TrendHttpResult> {
  if (!canViewInstanceTrend(opts.user, opts.config)) {
    return { status: 403, body: opts.forbiddenMessage };
  }
  const q = parseTrendQuery(opts.query);
  if ("error" in q) return { status: 400, body: q.error };
  const node = opts.node;
  if (!node || !node.available) return { status: 409, body: TREND_NODE_OFFLINE };
  if (!node.supportsTrend) return { status: 409, body: TREND_NODE_OUTDATED };
  const data = await node.request("instance_trend/query", {
    instanceUuid: opts.instanceUuid,
    from: q.from,
    to: q.to,
    bucketMinutes: q.bucketMinutes
  });
  return { status: 200, body: data };
}

// ---------------------------------------------------------------------------
// Merged instance trend list (design.md §6, spec "Merged Instance Trend List")

export const TREND_LIST_PAGE_SIZES = [10, 20, 50];

export interface TrendListCondition {
  instanceName?: string;
  status?: string;
}

/** One `instance/select` page as the daemon returns it. */
interface SelectPage {
  maxPage?: number;
  data?: any[];
}

/** A node as the list needs it, in node management page order. */
export interface TrendListNode {
  uuid: string;
  name: string;
  available: boolean;
  supportsTrend: boolean;
  select(page: number, pageSize: number, condition: TrendListCondition): Promise<SelectPage>;
}

export interface TrendListEntry {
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

export interface TrendListResult {
  page: number;
  pageSize: number;
  total: number;
  maxPage: number;
  data: TrendListEntry[];
}

function toEntry(node: TrendListNode, item: any): TrendListEntry {
  const config = item?.config ?? {};
  const info = item?.info ?? {};
  return {
    daemonId: node.uuid,
    nodeName: node.name,
    supportsTrend: node.supportsTrend,
    instanceUuid: String(item?.instanceUuid ?? ""),
    nickname: String(config.nickname ?? ""),
    status: Number(item?.status ?? 0),
    type: String(config.type ?? ""),
    processType: String(config.processType ?? ""),
    networkMode: String(config.docker?.networkMode ?? ""),
    cpuUsage: info.cpuUsage,
    memoryUsage: info.memoryUsage,
    memoryLimit: info.memoryLimit,
    memoryUsagePercent: info.memoryUsagePercent,
    rxRate: info.rxRate,
    txRate: info.txRate
  };
}

export function normalizeTrendListPage(pageValue: unknown, pageSizeValue: unknown) {
  const page = Math.max(1, Math.floor(Number(pageValue)) || 1);
  const size = Math.floor(Number(pageSizeValue));
  const pageSize = TREND_LIST_PAGE_SIZES.includes(size) ? size : TREND_LIST_PAGE_SIZES[0];
  return { page, pageSize };
}

/**
 * Lists instances of the given nodes as one list ordered by node, then by the
 * daemon's own order (status, then name), paginated globally. Offline nodes
 * and nodes that fail or time out are left out of entries and total.
 *
 * Step 1 asks each online node for its filtered count (`pageSize: 1` makes
 * `maxPage` the count). Step 2 maps the requested slice onto node order and
 * fetches at most two daemon pages of the requested size per node.
 */
export async function listInstanceTrends(
  nodes: TrendListNode[],
  opts: { page: number; pageSize: number; condition: TrendListCondition }
): Promise<TrendListResult> {
  const { page, pageSize, condition } = opts;
  const online = nodes.filter((n) => n.available);

  const counted = await Promise.all(
    online.map(async (node) => {
      try {
        const r = await node.select(1, 1, condition);
        return { node, count: Math.max(0, Number(r?.maxPage) || 0) };
      } catch {
        return null;
      }
    })
  );
  const reachable = counted.filter((c): c is { node: TrendListNode; count: number } => !!c);

  const start = (page - 1) * pageSize;
  const end = start + pageSize;
  let offset = 0;
  const slices: { node: TrendListNode; from: number; to: number }[] = [];
  for (const c of reachable) {
    const from = Math.max(start - offset, 0);
    const to = Math.min(end - offset, c.count);
    if (from < to) slices.push({ node: c.node, from, to });
    offset += c.count;
  }

  const failed = new Set<TrendListNode>();
  const fetched = await Promise.all(
    slices.map(async (s) => {
      try {
        const firstPage = Math.floor(s.from / pageSize) + 1;
        const lastPage = Math.floor((s.to - 1) / pageSize) + 1;
        const pages = await Promise.all(
          Array.from({ length: lastPage - firstPage + 1 }, (_, i) =>
            s.node.select(firstPage + i, pageSize, condition)
          )
        );
        const items = pages.flatMap((r) => r?.data ?? []);
        const skip = s.from - (firstPage - 1) * pageSize;
        return items.slice(skip, skip + (s.to - s.from)).map((item) => toEntry(s.node, item));
      } catch {
        failed.add(s.node);
        return [];
      }
    })
  );

  const total = reachable.filter((c) => !failed.has(c.node)).reduce((n, c) => n + c.count, 0);
  return {
    page,
    pageSize,
    total,
    maxPage: Math.max(1, Math.ceil(total / pageSize)),
    data: fetched.flat()
  };
}
