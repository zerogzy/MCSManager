import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import Koa from "koa";
import koaBody from "koa-body";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// POST /java_manager/download in a real Koa app behind koa-body and the real
// response-protocol middleware; only the daemon RPC and auth collaborators are mocked.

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
vi.mock("../../middleware/limit", () => ({
  speedLimit: () => async (_ctx: unknown, next: () => Promise<void>) => next()
}));
vi.mock("../../service/passport_service", () => ({ getUserUuid: () => "user-1" }));
vi.mock("../../service/permission_service", () => ({ isHaveInstanceByUuid: () => true }));
vi.mock("../../service/visual_data", () => ({ default: { addRequestCount: vi.fn() } }));
vi.mock("../../setting", () => ({ systemConfig: {} }));
vi.mock("../../version", () => ({ getVersion: () => "test" }));

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const { middleware: protocol } = await import("../../middleware/protocol");
  const router = (await import("../java_manager_router")).default;
  const app = new Koa();
  app.use(koaBody());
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

const download = (body: Record<string, unknown>) =>
  fetch(`${baseUrl}/java_manager/download?daemonId=d1&instanceId=i1`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });

describe("POST /java_manager/download parameter validation", () => {
  it.each(["8", "11", "15", "17", "21", "25"])("forwards zulu %s", async (version) => {
    const res = await download({ name: "zulu", version });
    expect(res.status).toBe(200);
    expect(remote.request).toHaveBeenCalledWith("java_manager/download", { name: "zulu", version });
  });

  it.each([
    ["zulu", "../../evil"],
    ["zulu", ".."],
    ["zulu", "21/../../x"],
    ["zulu", "21\\..\\..\\x"],
    ["zulu", "/etc"],
    ["zulu", "21a"],
    ["../zulu", "21"],
    ["temurin", "21"]
  ])("rejects name %j version %j without forwarding", async (name, version) => {
    const res = await download({ name, version });
    // The route's validator middleware turns any error thrown downstream into a 400.
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain("TXT_CODE_"); // rendered through i18n
    expect(remote.request).not.toHaveBeenCalled();
  });
});
