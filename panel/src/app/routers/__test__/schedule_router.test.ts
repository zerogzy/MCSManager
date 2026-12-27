import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import Koa from "koa";
import koaBody from "koa-body";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The schedule router is mounted in a real Koa app behind koa-body and the real
// response-protocol middleware, and driven over HTTP. Only the collaborators
// that reach outside the panel (daemon RPC, auth/session, operation log) are mocked.

const remote = vi.hoisted(() => ({ request: vi.fn() }));
const state = vi.hoisted(() => ({
  user: { permission: 1 },
  config: { allowUserBackup: true },
  node: { available: true, supportsBackup: true }
}));
vi.mock("../../service/remote_command", () => ({
  default: class {
    request = remote.request;
  }
}));
vi.mock("../../service/remote_service", () => ({ default: { getInstance: () => state.node } }));
vi.mock("../../middleware/permission", () => ({
  default: () => async (_ctx: unknown, next: () => Promise<void>) => next()
}));
vi.mock("../../service/passport_service", () => ({
  getUserUuid: () => "user-1",
  getUserFromCtx: () => state.user
}));
vi.mock("../../service/permission_service", () => ({ isHaveInstanceByUuid: () => true }));
vi.mock("../../service/operation_logger", () => ({
  operationLogger: { log: vi.fn() },
  getOperationLoggerOperator: () => ({})
}));
vi.mock("../../service/instance_name_service", () => ({ getInstanceNameSafely: async () => "inst" }));
vi.mock("../../service/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../service/visual_data", () => ({ default: { addRequestCount: vi.fn() } }));
vi.mock("../../setting", () => ({ systemConfig: state.config }));
vi.mock("../../version", () => ({ getVersion: () => "test" }));

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const { middleware: protocol } = await import("../../middleware/protocol");
  const router = (await import("../schedule_router")).default;
  const app = new Koa();
  app.use(koaBody({ jsonLimit: "10mb", parsedMethods: ["POST", "PUT"] as any }));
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
  state.user.permission = 1;
  state.config.allowUserBackup = true;
  Object.assign(state.node, { available: true, supportsBackup: true, featuresUnknown: false });
});

const register = (body: Record<string, unknown>, method = "POST") =>
  fetch(`${baseUrl}/protected_schedule?daemonId=d1&uuid=i1`, {
    method,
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

describe("POST /protected_schedule actions", () => {
  const nightly = { type: 2, time: "0 0 4 * * 1", actions: [{ type: "backup", payload: "" }] };

  it("accepts a backup from a user who may use backups", async () => {
    expect((await register(nightly)).status).toBe(200);
    expect(remote.request).toHaveBeenCalledTimes(1);
  });

  it("refuses a backup from a user while the switch is off, but not from an administrator", async () => {
    state.config.allowUserBackup = false;
    expect((await register(nightly)).status).toBe(403);
    expect(remote.request).not.toHaveBeenCalled();
    state.user.permission = 10;
    expect((await register(nightly)).status).toBe(200);
  });

  it("other actions do not depend on the switch or the node", async () => {
    state.config.allowUserBackup = false;
    state.node.supportsBackup = false;
    const actions = [{ type: "start", payload: "" }];
    expect((await register({ ...nightly, actions })).status).toBe(200);
  });

  it.each([
    ["an unknown action", { ...nightly, actions: [{ type: "explode", payload: "" }] }],
    ["a backup every minute", { ...nightly, type: 1, time: "60" }]
  ])("rejects %s without forwarding", async (_, body) => {
    const res = await register(body);
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).data).not.toContain("TXT_CODE_");
    expect(remote.request).not.toHaveBeenCalled();
  });

  it.each([
    ["accepts", true, 200],
    ["rejects", false, 500]
  ])("%s a backup when the features could only be read now (%s)", async (_, supports, status) => {
    Object.assign(state.node, {
      supportsBackup: false,
      featuresUnknown: true,
      refreshFeatures: async () =>
        Object.assign(state.node, { supportsBackup: supports, featuresUnknown: false })
    });
    expect((await register(nightly)).status).toBe(status);
  });

  it("rejects a backup while it is unknown whether the node can do it", async () => {
    Object.assign(state.node, {
      supportsBackup: false,
      featuresUnknown: true,
      refreshFeatures: async () => {}
    });
    const res = await register(nightly);
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).data).not.toContain("TXT_CODE_");
    expect(remote.request).not.toHaveBeenCalled();
  });

  it("rejects a backup on a node that does not know the action", async () => {
    state.node.supportsBackup = false;
    const res = await register(nightly);
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).data).not.toContain("TXT_CODE_");
    expect(remote.request).not.toHaveBeenCalled();
  });
});

describe("PUT /protected_schedule", () => {
  const nightly = { type: 2, time: "0 0 4 * * 1", actions: [{ type: "backup", payload: "" }] };
  const previous = { ...nightly, instanceUuid: "i1", name: "task", count: -1 };
  /** The tasks of the node, which refuses what the daemon refuses. */
  let tasks: any[];
  let refuse: (task: any) => boolean;

  beforeEach(() => {
    tasks = [previous];
    refuse = () => false;
    remote.request.mockImplementation(async (event: string, data: any) => {
      if (event === "schedule/list") return tasks;
      if (event === "schedule/delete") {
        tasks = tasks.filter((v) => v.name !== data.name);
        return true;
      }
      if (refuse(data) || tasks.some((v) => v.name === data.name)) throw new Error("refused");
      tasks.push(data);
      return true;
    });
  });
  const edit = (body: Record<string, unknown>) => register(body, "PUT");

  it("replaces the task of the same name", async () => {
    expect((await edit({ ...nightly, time: "0 0 5 * * 1" })).status).toBe(200);
    expect(tasks.map((v) => v.time)).toEqual(["0 0 5 * * 1"]);
  });

  it("keeps the task when the user may not use backups any more", async () => {
    state.config.allowUserBackup = false;
    expect((await edit(nightly)).status).toBe(403);
    expect(remote.request).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid", { ...nightly, type: 1, time: "60" }],
    ["impossible on this node", nightly]
  ])("keeps the task when the new one is %s", async (reason, body) => {
    if (reason !== "invalid") state.node.supportsBackup = false;
    expect((await edit(body)).status).toBe(500);
    expect(remote.request).not.toHaveBeenCalled();
  });

  it("puts the task back when the node refuses the new one, whatever the user may do", async () => {
    state.config.allowUserBackup = false;
    refuse = (task) => task.actions[0].type === "command";
    const res = await edit({ ...nightly, actions: [{ type: "command", payload: "say" }] });
    expect(res.status).toBe(500);
    expect(((await res.json()) as any).data).toContain("refused");
    expect(tasks).toEqual([previous]);
  });

  it("creates a task that ended meanwhile", async () => {
    tasks = [];
    expect((await edit(nightly)).status).toBe(200);
    expect(tasks).toHaveLength(1);
  });
});
