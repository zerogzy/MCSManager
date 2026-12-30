import Koa from "koa";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// POST /exchange/request_buy_instance needs a redeem code and no login.

vi.mock("../../service/exchange_service", () => ({
  RequestAction: { BUY: "buy", RENEW: "renew" },
  requestUseRedeem: async () => ({ hours: 1, payload: JSON.stringify({ config: {} }) }),
  buyOrRenewInstance: async () => ({
    instance_id: "i",
    instance_config: { nickname: "n", docker: { image: "a", extraVolumes: ["/host|/data"] } }
  })
}));
vi.mock("../../middleware/permission", () => ({
  default: () => async (_ctx: unknown, next: () => Promise<void>) => next()
}));
vi.mock("../../middleware/validator", () => ({
  default: () => async (ctx: any, next: () => Promise<void>) => {
    ctx.request.body = { productId: 1, daemonId: "d", code: "c" };
    await next();
  }
}));
vi.mock("../../service/log", () => ({ logger: { info: vi.fn(), error: vi.fn() } }));
vi.mock("../../service/passport_service", () => ({ loginSuccess: vi.fn() }));
vi.mock("../../service/user_sso_service", () => ({ default: {} }));
vi.mock("../../setting", () => ({ systemConfig: {} }));

let server: Server;
beforeAll(async () => {
  const app = new Koa().use((await import("../instance_exchange_router")).default.routes());
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

it("answers a purchase with the public Docker settings only", async () => {
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/exchange/request_buy_instance`;
  const response = await fetch(url, { method: "POST" });
  expect(await response.json()).toEqual({
    instance_id: "i",
    instance_config: { nickname: "n", docker: { image: "a" } }
  });
});
