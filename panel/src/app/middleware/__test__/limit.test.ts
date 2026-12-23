import http from "node:http";
import type { AddressInfo } from "node:net";
import Koa from "koa";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// speedLimit is mounted in a real Koa app and driven with raw HTTP requests,
// because the Host header is the input under test (fetch does not let a caller set it).

const currentUser = vi.hoisted(() => ({ uuid: "user-1", permission: 1 }));
vi.mock("../../service/passport_service", () => ({
  getUserFromCtx: () => currentUser,
  getUserUuid: () => currentUser.uuid
}));

let server: http.Server;
let port: number;

beforeAll(async () => {
  const { speedLimit } = await import("../limit");
  const app = new Koa();
  app.use(speedLimit(60));
  app.use((ctx) => {
    ctx.body = "ok";
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

function get(path: string, host: string) {
  return new Promise<number>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers: { Host: host } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("speedLimit cooldown key", () => {
  it("rejects a repeat with a different Host header", async () => {
    expect(await get("/api/files/a", "panel.example")).toBe(200);
    expect(await get("/api/files/a", "other.example")).toBe(500);
  });

  it.each(["evil.com/x?", "evil.com/y#", "a.com/1?", "a.com/2?"])(
    "rejects a repeat whose Host contains path characters (%s)",
    async (host) => {
      const path = `/api/files/b/${encodeURIComponent(host)}`;
      expect(await get(path, "panel.example")).toBe(200);
      expect(await get(path, host)).toBe(500);
      // A different path is still counted separately.
      expect(await get(`${path}/other`, host)).toBe(200);
    }
  );

  it("ignores the query string, as before", async () => {
    expect(await get("/api/files/c?x=1", "panel.example")).toBe(200);
    expect(await get("/api/files/c?x=2", "panel.example")).toBe(500);
  });

  it("keeps separate cooldowns for different paths", async () => {
    expect(await get("/api/files/d1", "panel.example")).toBe(200);
    expect(await get("/api/files/d2", "panel.example")).toBe(200);
  });
});
