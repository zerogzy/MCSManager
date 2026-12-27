import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import Koa from "koa";
import koaBody from "koa-body";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Both backup routers in a real Koa app, driven over HTTP. Mocked: the daemon
// RPC, the session, and the stores.

const m = vi.hoisted(() => ({
  request: vi.fn(),
  log: vi.fn(),
  save: vi.fn(),
  users: {} as Record<string, any>,
  services: new Map<string, any>(),
  config: {} as Record<string, any>
}));

vi.mock("../../service/remote_command", () => ({
  default: class {
    constructor(service: any) {
      if (!service) throw new Error("no node");
    }
    request = m.request;
  }
}));
vi.mock("../../service/remote_service", () => ({
  default: { services: m.services, getInstance: (id: string) => m.services.get(id) }
}));
vi.mock("../../entity/remote_service", () => ({ default: { events: { on: vi.fn() } } }));
vi.mock("../../middleware/permission", () => ({
  default:
    ({ level }: { level: number }) =>
    async (ctx: any, next: () => Promise<void>) => {
      if ((m.users[ctx.get("x-user")]?.permission ?? 0) >= level) return next();
      ctx.status = 403;
      ctx.body = "forbidden";
    }
}));
vi.mock("../../middleware/limit", () => ({
  speedLimit: () => async (_ctx: unknown, next: () => Promise<void>) => next()
}));
vi.mock("../../service/passport_service", () => ({
  getUserUuid: (ctx: any) => ctx.get("x-user"),
  getUserFromCtx: (ctx: any) => m.users[ctx.get("x-user")]
}));
vi.mock("../../service/user_service", () => ({
  default: { getInstance: (id: string) => m.users[id] }
}));
vi.mock("../../service/operation_logger", () => ({
  operationLogger: { log: m.log },
  getOperationLoggerOperator: (ctx: any) => ({
    operator_ip: "1.2.3.4",
    operator_name: ctx.get("x-user")
  })
}));
vi.mock("../../service/instance_name_service", () => ({
  getInstanceNameSafely: async () => "inst"
}));
vi.mock("../../service/visual_data", () => ({ default: { addRequestCount: vi.fn() } }));
vi.mock("../../service/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../setting", () => ({ systemConfig: m.config, saveSystemConfig: m.save }));
vi.mock("../../version", () => ({ getVersion: () => "test" }));

let server: Server;

beforeAll(async () => {
  const { middleware: protocol } = await import("../../middleware/protocol");
  const app = new Koa();
  app.use(koaBody({ parsedMethods: ["POST", "PUT", "DELETE"] as any }));
  app.use(protocol);
  app.use((await import("../backup_router")).default.routes());
  app.use((await import("../backup_settings_router")).default.routes());
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  vi.clearAllMocks();
  m.request.mockImplementation(async (event: string) => {
    if (event === "backup/storage_test") return { result: "ok" };
    if (event === "backup/settings") {
      return { accepted: true, before: { keep: 5 }, after: { keep: 3 } };
    }
    return { accepted: true, backupTime: 1700000000000 };
  });
  Object.assign(m.users, {
    admin: { uuid: "admin", permission: 10, instances: [] },
    user: { uuid: "user", permission: 1, instances: [{ daemonId: "n1", instanceUuid: "i1" }] },
    banned: { uuid: "banned", permission: -1, instances: [{ daemonId: "n1", instanceUuid: "i1" }] }
  });
  m.services.clear();
  m.services.set("n1", {
    uuid: "n1",
    available: true,
    supportsBackup: true,
    config: { remarks: "Node 1" }
  });
  Object.assign(m.config, {
    allowUserBackup: true,
    canFileManager: true,
    backupS3Endpoint: "https://s3.example.com",
    backupS3Bucket: "bucket",
    backupS3Prefix: "mc",
    backupS3AccessKey: "stored-access",
    backupS3SecretKey: "stored-secret"
  });
});

async function call(as: string, method: string, path: string, body?: unknown) {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "x-user": as, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, data: ((await response.json()) as any).data };
}

const on = (path = "", query = "", instance = "i1") =>
  `/protected_backup${path}?daemonId=n1&uuid=${instance}${query}`;

const PICK_REQUESTS: [string, string, string, unknown?][] = [
  ["browse", "GET", on("/files", "&backupId=b1")],
  [
    "restore selected files",
    "POST",
    on("/restore"),
    { backupId: "b1", mode: "keep", items: ["a"] }
  ],
  ["change the scope", "PUT", on("/settings"), { scope: { mode: "all", items: [] } }]
];
const PLAIN_REQUESTS: [string, string, string, unknown?][] = [
  ["read the status", "GET", on("/status")],
  ["back up", "POST", on()],
  ["cancel", "POST", on("/cancel")],
  ["restore everything", "POST", on("/restore"), { backupId: "b1", mode: "exact" }],
  ["change the number", "PUT", on("/settings"), { keep: 3 }],
  ["dismiss", "POST", on("/dismiss")],
  ["delete a backup", "DELETE", on("", "&backupId=b1")]
];
const ADMIN_REQUESTS: [string, string, string, unknown?][] = [
  ["clear", "DELETE", on("/all")],
  ["download the component", "POST", on("/component")],
  ["change the limit", "PUT", on("/settings"), { limitGb: 5 }]
];

describe("access", () => {
  it.each([...PLAIN_REQUESTS, ...PICK_REQUESTS])(
    "an assigned user may %s while the switch is on, an administrator always",
    async (_, method, path, body) => {
      expect((await call("user", method, path, body)).status).toBe(200);
      m.config.allowUserBackup = false;
      m.config.canFileManager = false;
      m.request.mockClear();
      expect((await call("user", method, path, body)).status).toBe(403);
      expect(m.request).not.toHaveBeenCalled();
      expect((await call("admin", method, path, body)).status).toBe(200);
    }
  );

  it.each(PLAIN_REQUESTS)("without file management a user may still %s", async (...request) => {
    m.config.canFileManager = false;
    expect((await call("user", request[1], request[2], request[3])).status).toBe(200);
  });

  it.each(PICK_REQUESTS)("without file management a user may not %s", async (...request) => {
    m.config.canFileManager = false;
    expect((await call("user", request[1], request[2], request[3])).status).toBe(403);
    expect(m.request).not.toHaveBeenCalled();
  });

  it.each(ADMIN_REQUESTS)("only administrators may %s", async (_, method, path, body) => {
    expect((await call("user", method, path, body)).status).toBe(403);
    expect(m.request).not.toHaveBeenCalled();
    expect((await call("admin", method, path, body)).status).toBe(200);
  });

  it.each(["user", "banned", "nobody"])("refuses %s on a foreign instance", async (as) => {
    expect((await call(as, "GET", on("/status", "", "i2"))).status).toBe(403);
    expect((await call(as, "POST", on("", "", "i2"))).status).toBe(403);
    expect(m.request).not.toHaveBeenCalled();
  });

  it("refuses a banned user on an assigned instance", async () => {
    expect((await call("banned", "GET", on("/status"))).status).toBe(403);
  });

  it.each([...PLAIN_REQUESTS, ...PICK_REQUESTS, ...ADMIN_REQUESTS])(
    "refuses to %s on the global node instance",
    async (_, method, path, body) => {
      const answer = await call("admin", method, path.replace("=i1", "=global0001"), body);
      expect(answer.data).toEqual({ accepted: false, code: "unsupportedInstance" });
      expect(m.request).not.toHaveBeenCalled();
      expect(m.log).not.toHaveBeenCalled();
    }
  );
});

describe("nodes", () => {
  it.each([
    ["nodeOffline", { available: false, supportsBackup: false }],
    ["nodeOutdated", { available: true, supportsBackup: false }]
  ])("answers %s without asking the node", async (code, service) => {
    m.services.set("n1", service);
    expect(await call("user", "GET", on("/status"))).toEqual({
      status: 200,
      data: { accepted: false, code }
    });
    expect(m.request).not.toHaveBeenCalled();
  });

  it.each([
    ["answers when the features were read by then", { supportsBackup: true }, { accepted: true }],
    ["asks the node when they stay unknown", { featuresUnknown: true }, { accepted: true }],
    ["refuses an old node", {}, { accepted: false, code: "nodeOutdated" }]
  ])("features that could not be read: %s", async (_, features, answer) => {
    const service: any = { available: true, supportsBackup: false, featuresUnknown: true };
    service.refreshFeatures = vi.fn(async () =>
      Object.assign(service, { featuresUnknown: false }, features)
    );
    m.services.set("n1", service);
    expect((await call("user", "GET", on("/status"))).data).toMatchObject(answer);
    expect(service.refreshFeatures).toHaveBeenCalledTimes(1);
  });

  it("passes the query on and cannot be pointed at another instance by the body", async () => {
    await call("user", "GET", on("/files", "&backupId=b1&folder=world%2Fregion&page=2"));
    expect(m.request).toHaveBeenLastCalledWith(
      "backup/list_files",
      { instanceUuid: "i1", backupId: "b1", folder: "world/region", page: 2 },
      expect.any(Number)
    );
    await call("user", "POST", on("/restore"), {
      backupId: "b1",
      mode: "exact",
      instanceUuid: "i2"
    });
    expect(m.request.mock.lastCall![1].instanceUuid).toBe("i1");
  });
});

describe("operation log", () => {
  const COMMON = {
    operator_ip: "1.2.3.4",
    operator_name: "user",
    daemon_id: "n1",
    instance_id: "i1",
    instance_name: "inst"
  };

  it("names the backup, the mode and whether a restore was partial", async () => {
    const body = { backupId: "b1", mode: "keep" };
    await call("user", "POST", on("/restore"), { ...body, items: ["world"] });
    const entry = { ...COMMON, backup_time: 1700000000000, mode: "keep" };
    expect(m.log).toHaveBeenLastCalledWith(
      "instance_backup_restore",
      { ...entry, partial: true },
      "warning"
    );
    await call("user", "POST", on("/restore"), body);
    expect(m.log.mock.lastCall![1]).toEqual({ ...entry, partial: false });
  });

  it.each([
    ["instance_backup_create", "POST", on(), {}],
    ["instance_backup_dismiss", "POST", on("/dismiss"), {}],
    ["instance_backup_delete", "DELETE", on("", "&backupId=b1"), { backup_time: 1700000000000 }]
  ])("records %s", async (type, method, path, extra) => {
    await call("user", method, path);
    expect(m.log.mock.calls.map((v) => v.slice(0, 2))).toEqual([[type, { ...COMMON, ...extra }]]);
  });

  it("records clearing and changed settings", async () => {
    await call("admin", "DELETE", on("/all"));
    expect(m.log.mock.lastCall![0]).toBe("instance_backup_clear");
    await call("user", "PUT", on("/settings"), { keep: 3 });
    expect(m.log.mock.lastCall![1]).toEqual({
      ...COMMON,
      config_before: { keep: 5 },
      config_after: { keep: 3 }
    });
  });

  it("records nothing that was refused, only read, or cancelled", async () => {
    await call("user", "GET", on("/status"));
    await call("user", "POST", on("/cancel"));
    m.request.mockResolvedValue({ accepted: false, code: "taskActive" });
    for (const [, method, path, body] of [...PLAIN_REQUESTS, ...ADMIN_REQUESTS]) {
      expect((await call("admin", method, path, body)).data.code).toBe("taskActive");
    }
    expect(m.log).not.toHaveBeenCalled();
  });
});

describe("storage settings", () => {
  const FORM = {
    endpoint: " http://192.168.1.10:9000/ ",
    bucket: "new-bucket",
    prefix: "/mc/",
    accessKey: "new-access",
    secretKey: "new-secret"
  };

  it("are for administrators only", async () => {
    for (const [method, path, body] of [
      ["GET", "/backup/storage"],
      ["PUT", "/backup/storage", FORM],
      ["DELETE", "/backup/storage"],
      ["POST", "/backup/storage/test", FORM],
      ["POST", "/backup/summary?daemonId=n1", { uuids: ["i1"] }]
    ] as [string, string, unknown?][]) {
      expect((await call("user", method, path, body)).status).toBe(403);
    }
    expect(m.save).not.toHaveBeenCalled();
    expect(m.request).not.toHaveBeenCalled();
  });

  it("never return the secret key", async () => {
    const { data } = await call("admin", "GET", "/backup/storage");
    expect(data).toEqual({
      endpoint: "https://s3.example.com",
      bucket: "bucket",
      prefix: "mc",
      accessKey: "stored-access",
      secretSet: true
    });
  });

  it("are saved normalized, sent to the nodes, tested and logged without keys", async () => {
    const { data } = await call("admin", "PUT", "/backup/storage", FORM);
    expect(data).toEqual([{ daemonId: "n1", name: "Node 1", result: "ok" }]);
    expect(m.config).toMatchObject({
      backupS3Endpoint: "http://192.168.1.10:9000",
      backupS3Bucket: "new-bucket",
      backupS3Prefix: "mc",
      backupS3SecretKey: "new-secret"
    });
    expect(m.save).toHaveBeenCalledTimes(1);
    expect(m.request.mock.calls[0][0]).toBe("backup/storage");
    expect(m.request.mock.calls[0][1].secretKey).toBe("new-secret");
    const logged = JSON.stringify(m.log.mock.calls);
    expect(logged).toContain("new-bucket");
    for (const key of ["stored-access", "stored-secret", "new-access", "new-secret"]) {
      expect(logged).not.toContain(key);
    }
  });

  it("keep the stored secret when the field is empty", async () => {
    await call("admin", "PUT", "/backup/storage", { ...FORM, secretKey: "" });
    expect(m.config.backupS3SecretKey).toBe("stored-secret");
    expect(m.config.backupS3AccessKey).toBe("new-access");
  });

  it.each([
    ["no bucket", { ...FORM, bucket: "" }],
    ["another protocol", { ...FORM, endpoint: "ftp://host" }],
    ["nothing", {}]
  ])("are unchanged when saved with %s", async (_, body) => {
    const before = { ...m.config };
    const answer = await call("admin", "PUT", "/backup/storage", body);
    expect(answer.status).toBe(500);
    expect(answer.data).not.toContain("TXT_CODE_");
    expect(m.config).toEqual(before);
    expect(m.save).not.toHaveBeenCalled();
  });

  it("can be cleared, which the nodes learn", async () => {
    expect((await call("admin", "DELETE", "/backup/storage")).status).toBe(200);
    expect(m.config.backupS3SecretKey).toBe("");
    expect(m.request.mock.calls[0].slice(0, 2)).toEqual([
      "backup/storage",
      { endpoint: "", bucket: "", prefix: "", accessKey: "", secretKey: "" }
    ]);
  });

  it("can be tested unsaved, with the stored secret", async () => {
    await call("admin", "POST", "/backup/storage/test", { ...FORM, secretKey: "" });
    expect(m.request.mock.calls.map((v) => v[0])).toEqual(["backup/storage_test"]);
    expect(m.request.mock.calls[0][1].settings).toMatchObject({
      bucket: "new-bucket",
      secretKey: "stored-secret"
    });
    expect(m.save).not.toHaveBeenCalled();
  });

  it("a node whose features are unknown is asked for its backups", async () => {
    Object.assign(m.services.get("n1"), {
      supportsBackup: false,
      featuresUnknown: true,
      refreshFeatures: async () => {}
    });
    await call("admin", "POST", "/backup/summary?daemonId=n1", { uuids: ["i1"] });
    expect(m.request).toHaveBeenCalledWith("backup/summary", { instanceUuids: ["i1"] });
  });

  it("a node without backup support has nothing to summarize", async () => {
    m.services.get("n1").supportsBackup = false;
    const { data } = await call("admin", "POST", "/backup/summary?daemonId=n1", { uuids: ["i1"] });
    expect(data).toEqual({ storage: "notConfigured", instances: [] });
    expect(m.request).not.toHaveBeenCalled();
  });
});
