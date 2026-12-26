import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import Koa from "koa";
import koaBody from "koa-body";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// The general settings route must neither reveal nor change the backup storage.

const config = vi.hoisted(() => ({}) as Record<string, any>);
vi.mock("../../setting", () => ({ systemConfig: config, saveSystemConfig: vi.fn() }));
vi.mock("../../middleware/permission", () => ({
  default: () => async (_ctx: unknown, next: () => Promise<void>) => next()
}));
vi.mock("../../service/operation_logger", () => ({
  operationLogger: { log: vi.fn(), runRetention: vi.fn() },
  getOperationLoggerOperator: () => ({})
}));
vi.mock("../../service/remote_service", () => ({ default: { services: new Map() } }));
vi.mock("../../service/sftp/sync", () => ({ syncSftpNow: vi.fn() }));
vi.mock("../../service/user_service", () => ({ default: { objects: new Map() } }));
vi.mock("../../service/visual_data", () => ({ default: { addRequestCount: vi.fn() } }));
vi.mock("../../version", () => ({ getVersion: () => "test", checkBusinessMode: vi.fn() }));

import SystemConfig from "../../entity/setting";

let server: Server;
let url: string;

beforeAll(async () => {
  Object.assign(config, new SystemConfig(), {
    backupS3Endpoint: "https://s3.example.com",
    backupS3Bucket: "bucket",
    backupS3AccessKey: "access",
    backupS3SecretKey: "stored-secret"
  });
  const app = new Koa();
  app.use(koaBody({}));
  app.use((await import("../../middleware/protocol")).middleware);
  app.use((await import("../settings_router")).default.routes());
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/overview/setting`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

it("reports that a secret key is stored without returning it", async () => {
  const text = await (await fetch(url)).text();
  expect(text).not.toContain("stored-secret");
  expect(JSON.parse(text).data).toMatchObject({ backupS3SecretKey: "", backupS3SecretSet: true });
});

it("saves the user switch and leaves the storage alone", async () => {
  const response = await fetch(url, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      allowUserBackup: true,
      backupS3Bucket: "",
      backupS3SecretKey: "",
      backupS3AccessKey: "other"
    })
  });
  expect(response.status).toBe(200);
  expect(config).toMatchObject({
    allowUserBackup: true,
    backupS3Bucket: "bucket",
    backupS3AccessKey: "access",
    backupS3SecretKey: "stored-secret"
  });
});
