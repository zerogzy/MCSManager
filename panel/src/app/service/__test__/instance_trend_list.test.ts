import { describe, expect, it, vi } from "vitest";
import {
  listInstanceTrends,
  normalizeTrendListPage,
  TrendListCondition,
  TrendListNode
} from "../instance_trend_service";

interface FakeInstance {
  name: string;
  status: number;
}

/** A node whose `select` behaves like the daemon's `instance/select`. */
function fakeNode(
  uuid: string,
  instances: FakeInstance[],
  opts: Partial<TrendListNode> & { failOn?: "count" | "page" } = {}
) {
  const sorted = [...instances].sort((a, b) =>
    a.status !== b.status ? b.status - a.status : a.name >= b.name ? 1 : -1
  );
  const select = vi.fn(async (page: number, pageSize: number, condition: TrendListCondition) => {
    if (opts.failOn === "count" || (opts.failOn === "page" && pageSize > 1)) {
      throw new Error("timeout");
    }
    const filtered = sorted.filter(
      (i) =>
        (!condition.instanceName ||
          i.name.toLowerCase().includes(condition.instanceName.toLowerCase())) &&
        (!condition.status || i.status === Number(condition.status))
    );
    const data = filtered.slice((page - 1) * pageSize, page * pageSize).map((i) => ({
      instanceUuid: `${uuid}-${i.name}`,
      status: i.status,
      config: { nickname: i.name, type: "universal", processType: "docker", docker: {} },
      info: { cpuUsage: 1 }
    }));
    return { maxPage: Math.ceil(filtered.length / pageSize), data };
  });
  return {
    uuid,
    name: `node-${uuid}`,
    available: true,
    supportsTrend: true,
    select,
    ...opts
  } as TrendListNode & { select: typeof select };
}

const many = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `${prefix}${String(i).padStart(2, "0")}`, status: 0 }));
const names = (r: { data: { nickname: string }[] }) => r.data.map((e) => e.nickname);
const all = { instanceName: undefined, status: undefined };

describe("listInstanceTrends", () => {
  it("orders by node, then running first, then name", async () => {
    const a = fakeNode("A", [
      { name: "b", status: 0 },
      { name: "a", status: 0 },
      { name: "c", status: 3 }
    ]);
    const b = fakeNode("B", [
      { name: "y", status: 0 },
      { name: "x", status: 3 }
    ]);
    const r = await listInstanceTrends([a, b], { page: 1, pageSize: 10, condition: all });
    expect(names(r)).toEqual(["c", "a", "b", "x", "y"]);
    expect(r.data.map((e) => e.daemonId)).toEqual(["A", "A", "A", "B", "B"]);
    expect(r.data[0]).toMatchObject({ nodeName: "node-A", supportsTrend: true, status: 3 });
    expect(r.total).toBe(5);
  });

  it("page 2 of 10 with 12 + 5 instances holds A's last 2 and B's 5", async () => {
    const a = fakeNode("A", many("a", 12));
    const b = fakeNode("B", many("b", 5));
    const r = await listInstanceTrends([a, b], { page: 2, pageSize: 10, condition: all });
    expect(names(r)).toEqual(["a10", "a11", "b00", "b01", "b02", "b03", "b04"]);
    expect(r).toMatchObject({ page: 2, pageSize: 10, total: 17, maxPage: 2 });
    // One count call plus at most two page fetches per node.
    expect(a.select.mock.calls.length).toBeLessThanOrEqual(3);
    expect(b.select.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("fetches two daemon pages when a slice spans them", async () => {
    const a = fakeNode("A", many("a", 3));
    const b = fakeNode("B", many("b", 25));
    const r = await listInstanceTrends([a, b], { page: 2, pageSize: 10, condition: all });
    // Global 10..19 = B's local 7..16, i.e. B pages 1 and 2.
    expect(names(r)).toEqual(["b07", "b08", "b09", "b10", "b11", "b12", "b13", "b14", "b15", "b16"]);
    const pageCalls = b.select.mock.calls.filter((c) => c[1] === 10).map((c) => c[0]);
    expect(pageCalls.sort()).toEqual([1, 2]);
    expect(a.select.mock.calls.filter((c) => c[1] === 10)).toHaveLength(0);
  });

  it("follows the given node order", async () => {
    const a = fakeNode("A", many("a", 1));
    const b = fakeNode("B", many("b", 1));
    const r = await listInstanceTrends([b, a], { page: 1, pageSize: 10, condition: all });
    expect(r.data.map((e) => e.daemonId)).toEqual(["B", "A"]);
  });

  it("leaves an offline node out of entries and total", async () => {
    const a = fakeNode("A", many("a", 3));
    const b = fakeNode("B", many("b", 2), { available: false });
    const r = await listInstanceTrends([a, b], { page: 1, pageSize: 10, condition: all });
    expect(names(r)).toEqual(["a00", "a01", "a02"]);
    expect(r.total).toBe(3);
    expect(b.select).not.toHaveBeenCalled();
  });

  it("leaves a node that times out out of entries and total", async () => {
    const a = fakeNode("A", many("a", 3), { failOn: "count" });
    const b = fakeNode("B", many("b", 2));
    const r = await listInstanceTrends([a, b], { page: 1, pageSize: 10, condition: all });
    expect(names(r)).toEqual(["b00", "b01"]);
    expect(r.total).toBe(2);

    const c = fakeNode("C", many("c", 4), { failOn: "page" });
    const r2 = await listInstanceTrends([c, b], { page: 1, pageSize: 10, condition: all });
    expect(names(r2)).toEqual(["b00", "b01"]);
    expect(r2.total).toBe(2);
  });

  it("passes the status and name filters to every node", async () => {
    const a = fakeNode("A", [
      { name: "Lobby", status: 3 },
      { name: "survival", status: 0 },
      { name: "SURV-2", status: 3 }
    ]);
    const b = fakeNode("B", [{ name: "surv-b", status: 3 }]);
    const r = await listInstanceTrends([a, b], {
      page: 1,
      pageSize: 10,
      condition: { instanceName: "surv", status: "3" }
    });
    expect(names(r)).toEqual(["SURV-2", "surv-b"]);
    expect(r.total).toBe(2);
  });

  it("reports one empty page when nothing matches", async () => {
    const r = await listInstanceTrends([fakeNode("A", [])], { page: 1, pageSize: 10, condition: all });
    expect(r).toEqual({ page: 1, pageSize: 10, total: 0, maxPage: 1, data: [] });
  });

  it("marks entries of an outdated node", async () => {
    const r = await listInstanceTrends([fakeNode("A", many("a", 1), { supportsTrend: false })], {
      page: 1,
      pageSize: 10,
      condition: all
    });
    expect(r.data[0].supportsTrend).toBe(false);
  });
});

describe("normalizeTrendListPage", () => {
  it("defaults to page 1 and 10 per page and allows 20 and 50", () => {
    expect(normalizeTrendListPage(undefined, undefined)).toEqual({ page: 1, pageSize: 10 });
    expect(normalizeTrendListPage("3", "20")).toEqual({ page: 3, pageSize: 20 });
    expect(normalizeTrendListPage("1", "50")).toEqual({ page: 1, pageSize: 50 });
    expect(normalizeTrendListPage("0", "1000")).toEqual({ page: 1, pageSize: 10 });
    expect(normalizeTrendListPage("x", "15")).toEqual({ page: 1, pageSize: 10 });
  });
});
