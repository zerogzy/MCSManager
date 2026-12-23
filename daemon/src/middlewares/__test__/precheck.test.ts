import http from "node:http";
import type { AddressInfo } from "node:net";
import Koa from "koa";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// uploadFileCheckMiddleware is mounted in a real Koa app and driven with raw
// HTTP requests, so the Host and Origin headers can be chosen per request.
// The upload manager and mission passport are replaced by a set of live keys,
// and every key the middleware looks up is recorded.

const LIVE_KEY = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const lookups = vi.hoisted(() => ({ keys: [] as string[], live: new Set<string>() }));
vi.mock("../../service/upload_manager", () => ({
  default: {
    get: (key: string) => {
      lookups.keys.push(key);
      return lookups.live.has(key) ? {} : undefined;
    }
  }
}));
vi.mock("../../service/mission_passport", () => ({ missionPassport: { getMission: () => undefined } }));
vi.mock("../../service/log", () => ({ default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("../../entity/config", () => ({ globalConfiguration: { config: {} } }));
vi.mock("../../utils/speed_limit", () => ({ proxyIncomingMessage: (req: unknown) => req }));

let server: http.Server;
let port: number;

beforeAll(async () => {
  const { uploadFileCheckMiddleware } = await import("../precheck");
  const app = new Koa();
  app.use(async (ctx, next) => {
    try {
      await next();
    } catch {
      ctx.status = 403;
      ctx.body = "refused";
    }
  });
  app.use(uploadFileCheckMiddleware);
  app.use((ctx) => {
    ctx.body = "passed";
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  lookups.keys = [];
  lookups.live = new Set([LIVE_KEY, "ab%20cd", "%E4%B8%AD"]);
});

function post(path: string, headers: Record<string, string> = {}) {
  return new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=x", Host: "daemon.example:24444", ...headers }
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

// The computation this middleware used before (new URL(ctx.origin + ctx.url)),
// evaluated with a well-formed origin, as the reference for unchanged results.
function previousKey(url: string) {
  const segments = new URL("http://daemon.example:24444" + url).pathname.trim().split("/").filter(Boolean);
  return segments[segments.length - 1] || "";
}

describe("multipart gate path tail", () => {
  it.each([
    ["plain", `/upload/${LIVE_KEY}`],
    ["query string", `/upload/${LIVE_KEY}?overwrite=true&unzip=0`],
    ["trailing slash", `/upload/${LIVE_KEY}/`],
    ["chunk route", `/upload-piece/${LIVE_KEY}`],
    ["encoded space", "/upload/ab%20cd"],
    ["encoded UTF-8", "/upload/%E4%B8%AD?x=%2F"],
    ["encoded slash in query only", `/upload/${LIVE_KEY}?path=%2Fa%2Fb`],
    ["double slash", `//upload//${LIVE_KEY}`]
  ])("same key as before and passes: %s", async (_, url) => {
    expect(await post(url)).toBe(200);
    expect(lookups.keys).toEqual([previousKey(url)]);
  });

  it.each([
    ["no Origin header", {}],
    ["an Origin header", { Origin: "https://panel.example" }],
    ["a Host with path characters", { Host: "evil.example/x?" }],
    ["a Host with a fragment", { Host: "evil.example#" }]
  ])("ignores headers: %s", async (_, headers) => {
    expect(await post(`/upload/${LIVE_KEY}`, headers)).toBe(200);
    expect(lookups.keys).toEqual([LIVE_KEY]);
  });

  it("refuses an unknown key", async () => {
    expect(await post("/upload/not-a-live-key")).toBe(403);
    expect(lookups.keys).toEqual(["not-a-live-key"]);
  });

  it.each([`/upload/${LIVE_KEY}/.`, `/upload/${LIVE_KEY}/..`])(
    "does not resolve dot segments, so %s is refused",
    async (url) => {
      expect(await post(url)).toBe(403);
    }
  );

  it("does not gate non-multipart requests", async () => {
    expect(await post("/upload/anything", { "content-type": "application/json" })).toBe(200);
    expect(lookups.keys).toEqual([]);
  });
});
