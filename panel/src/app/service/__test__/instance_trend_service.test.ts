import { describe, expect, it, vi } from "vitest";
import { ROLE } from "../../entity/user";
import {
  handleTrendRequest,
  parseTrendQuery,
  TREND_NODE_OFFLINE,
  TREND_NODE_OUTDATED,
  TrendNode
} from "../instance_trend_service";

const admin = { permission: ROLE.ADMIN };
const user = { permission: ROLE.USER };
const query = { from: "1000", to: "61000", bucket: "1" };

function node(partial: Partial<TrendNode> = {}): TrendNode & { request: any } {
  return {
    available: true,
    supportsTrend: true,
    request: vi.fn(async () => ({ buckets: [] })),
    ...partial
  };
}

function call(opts: Partial<Parameters<typeof handleTrendRequest>[0]>) {
  return handleTrendRequest({
    user: admin,
    config: { allowUserInstanceTrend: false },
    query,
    instanceUuid: "uuid-1",
    node: node(),
    forbiddenMessage: "forbidden",
    ...opts
  });
}

describe("parseTrendQuery", () => {
  it("parses integers and the bucket", () => {
    expect(parseTrendQuery(query)).toEqual({ from: 1000, to: 61000, bucketMinutes: 1 });
  });
  it.each([
    [{ ...query, from: "abc" }, /integers/],
    [{ ...query, to: "1.5" }, /integers/],
    [{ ...query, bucket: undefined }, /integers/],
    [{ ...query, from: ["1", "2"] }, /integers/],
    [{ ...query, bucket: "10" }, /one of/],
    [{ ...query, from: "61000" }, /earlier/]
  ])("rejects %o", (q, message) => {
    const r = parseTrendQuery(q as any);
    expect("error" in r && r.error).toMatch(message);
  });
});

describe("handleTrendRequest", () => {
  it("forwards an administrator's request to the node", async () => {
    const n = node();
    const r = await call({ node: n });
    expect(r).toEqual({ status: 200, body: { buckets: [] } });
    expect(n.request).toHaveBeenCalledWith("instance_trend/query", {
      instanceUuid: "uuid-1",
      from: 1000,
      to: 61000,
      bucketMinutes: 1
    });
  });

  it("refuses a regular user with 403 while the setting is off", async () => {
    const n = node();
    const r = await call({ user, node: n });
    expect(r).toEqual({ status: 403, body: "forbidden" });
    expect(n.request).not.toHaveBeenCalled();
  });

  it("allows a regular user while the setting is on", async () => {
    const r = await call({ user, config: { allowUserInstanceTrend: true } });
    expect(r.status).toBe(200);
  });

  it("refuses a missing user with 403", async () => {
    expect((await call({ user: undefined })).status).toBe(403);
  });

  it("checks access before validating input", async () => {
    expect((await call({ user, query: { from: "x" } })).status).toBe(403);
  });

  it("answers 400 on invalid input without contacting the node", async () => {
    const n = node();
    const r = await call({ query: { ...query, bucket: "7" }, node: n });
    expect(r.status).toBe(400);
    expect(n.request).not.toHaveBeenCalled();
  });

  it("refuses offline and outdated nodes", async () => {
    expect(await call({ node: undefined })).toEqual({ status: 409, body: TREND_NODE_OFFLINE });
    expect(await call({ node: node({ available: false }) })).toEqual({
      status: 409,
      body: TREND_NODE_OFFLINE
    });
    const old = node({ supportsTrend: false });
    expect(await call({ node: old })).toEqual({ status: 409, body: TREND_NODE_OUTDATED });
    expect(old.request).not.toHaveBeenCalled();
  });
});
