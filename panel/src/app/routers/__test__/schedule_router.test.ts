import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import Koa from "koa";
import koaBody from "koa-body";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The schedule router is mounted in a real Koa app behind koa-body and the real
// response-protocol middleware, and driven over HTTP. Only the collaborators
// that reach outside the panel (daemon RPC, auth/session, operation log) are mocked.

const remote = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../../service/remote_command", () => ({
  default: class {
    request = remote.request;
  }
}));
vi.mock("../../service/remote_service", () => ({ default: { getInstance: vi.fn(() => ({})) } }));
vi.mock("../../middleware/permission", () => ({
  default: () => async (_ctx: unknown, next: () => Promise<void>) => next()
}));
vi.mock("../../service/passport_service", () => ({ getUserUuid: () => "user-1" }));
vi.mock("../../service/permission_service", () => ({ isHaveInstanceByUuid: () => true }));
vi.mock("../../service/operation_logger", () => ({
  operationLogger: { log: vi.fn() },
  getOperationLoggerOperator: () => ({})
}));
vi.mock("../../service/instance_name_service", () => ({ getInstanceNameSafely: async () => "inst" }));
vi.mock("../../service/visual_data", () => ({ default: { addRequestCount: vi.fn() } }));
vi.mock("../../setting", () => ({ systemConfig: {} }));
vi.mock("../../version", () => ({ getVersion: () => "test" }));

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const { middleware: protocol } = await import("../../middleware/protocol");
  const router = (await import("../schedule_router")).default;
  const app = new Koa();
  app.use(koaBody({ jsonLimit: "10mb" }));
  app.use(protocol);
  app.use(router.routes());
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  remote.request.mockReset();
  remote.request.mockResolvedValue(true);
});

const register = (body: Record<string, unknown>) =>
  fetch(`${baseUrl}/protected_schedule?daemonId=d1&uuid=i1`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "task", count: -1, actions: [], ...body })
  });

describe("POST /protected_schedule trigger validation", () => {
  it.each([
    ["daily cycle", 2, "8 19 14 * * 1,2,3"],
    ["specified time", 3, "5 4 13 25 12 *"],
    ["interval", 1, "3600"]
  ])("forwards a valid %s trigger to the daemon", async (_, type, time) => {
    const res = await register({ type, time });
    expect(res.status).toBe(200);
    expect(remote.request).toHaveBeenCalledTimes(1);
    expect(remote.request).toHaveBeenCalledWith("schedule/register", expect.objectContaining({ type, time }));
  });

  it.each([
    ["five fields", 2, "0 0 12 * *"],
    ["seven fields", 2, "0 0 12 * * * 2027"],
    ["letters", 2, "0 0 12 * * MON"],
    ["double space", 3, "5 4  13 25 12 *"],
    ["out-of-range value", 2, "0 61 12 * * 1"],
    ["wildcard seconds", 2, "* 0 12 * * 1"],
    ["interval above the timer limit", 1, "99999999"],
    ["unknown type", 9, "3600"]
  ])("rejects %s without forwarding", async (_, type, time) => {
    const res = await register({ type, time });
    expect(res.status).toBe(500);
    // The panel's error response: { status, data: <rendered message> }.
    const body = (await res.json()) as { status: number; data: unknown };
    expect(body.status).toBe(500);
    expect(typeof body.data).toBe("string");
    expect(body.data).not.toContain("TXT_CODE_"); // rendered through i18n
    expect(remote.request).not.toHaveBeenCalled();
  });

  it("rejects the cron-parser expansion attack (GHSA-r9w7-75q6-r884) without forwarding", async () => {
    const res = await register({ type: 2, time: `0 ${"*,".repeat(200_000)}* * * * *` });
    expect(res.status).toBe(500);
    expect(remote.request).not.toHaveBeenCalled();
  });
});
