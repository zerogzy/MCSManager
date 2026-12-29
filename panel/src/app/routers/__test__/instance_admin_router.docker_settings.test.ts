import Koa from "koa";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// GET /instance: administrators get every Docker setting, regular users six.

const DOCKER = { image: "a", memory: 512, cpusetCpus: "2,3", extraVolumes: ["/host|/data"] };
const state = vi.hoisted(() => ({ isAdministrator: false }));
vi.mock("../../service/remote_command", () => ({
  default: class {
    request = async () => ({ config: { nickname: "n", docker: { ...DOCKER } } });
  }
}));
vi.mock("../../service/remote_service", () => ({ default: { getInstance: () => ({}) } }));
vi.mock("../../middleware/permission", () => ({
  default: () => async (_ctx: unknown, next: () => Promise<void>) => next()
}));
vi.mock("../../service/passport_service", () => ({ getUserUuid: () => "user" }));
vi.mock("../../service/permission_service", () => ({
  isHaveInstanceByUuid: () => true,
  isTopPermissionByUuid: () => state.isAdministrator
}));
vi.mock("../../service/backup/instance_deletion", () => ({ deleteInstances: vi.fn() }));
vi.mock("../../service/instance_config_audit", () => ({ updateInstanceWithAudit: vi.fn() }));
vi.mock("../../service/instance_service", () => ({ multiOperationForwarding: vi.fn() }));
vi.mock("../../service/operation_logger", () => ({
  operationLogger: {},
  getOperationLoggerOperator: vi.fn()
}));
vi.mock("../../service/gateway_token", () => ({ default: {} }));
vi.mock("../../service/proxy_addr", () => ({ browserFacingAddr: vi.fn() }));
vi.mock("../../service/log", () => ({ logger: {} }));
vi.mock("../../setting", () => ({ systemConfig: {} }));

let server: Server;
beforeAll(async () => {
  const app = new Koa().use((await import("../instance_admin_router")).default.routes());
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

async function detail() {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/instance/?daemonId=d&uuid=i`);
  return (await response.json()) as any;
}

it("reduces the Docker settings for a regular user only", async () => {
  state.isAdministrator = false;
  expect((await detail()).config).toEqual({
    nickname: "n",
    docker: { image: "a", memory: 512 }
  });
  state.isAdministrator = true;
  expect((await detail()).config.docker).toEqual(DOCKER);
});
