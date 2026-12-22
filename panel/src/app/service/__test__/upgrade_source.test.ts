import http from "http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Update-source resolution of the panel update check with the default empty
// backup source: only the primary source is requested, and a missing manifest
// (HTTP 404, e.g. a release without mcsmanager_update_manifest.json) reports
// no update instead of reaching for any other (official) URL.

const state = vi.hoisted(() => ({
  config: { updateSourceUrl: "", updateSourceUrlFallback: "" } as Record<string, string>,
  sourceCalls: [] as Array<[string | undefined, string | undefined]>
}));

vi.mock("../../setting", () => ({ systemConfig: state.config }));
vi.mock("../../version", () => ({ getVersion: () => "10.22.3" }));
vi.mock("../../i18n", () => ({ $t: (key: string) => key }));
vi.mock("../log", () => {
  const f: any = () => {};
  f.info = f;
  f.warn = f;
  f.error = f;
  return { logger: f };
});
vi.mock("mcsmanager-common", async (importOriginal) => {
  const actual = await importOriginal<typeof import("mcsmanager-common")>();
  return {
    ...actual,
    fetchJsonFromSources: (primary?: string, fallback?: string, timeoutMs?: number) => {
      state.sourceCalls.push([primary, fallback]);
      return actual.fetchJsonFromSources(primary, fallback, timeoutMs);
    }
  };
});

import { DEFAULT_UPDATE_SOURCE_URL_FALLBACK } from "mcsmanager-common";
import SystemConfig from "../../entity/setting";
import { getUpgradeInfo } from "../upgrade_service";

const MANIFEST_PATH = "/zerogzy/MCSManager/releases/latest/download/mcsmanager_update_manifest.json";
const requests: string[] = [];
let server: http.Server;
let base = "";
let manifestBody: string | null = null;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(String(req.url || ""));
    if (req.url === MANIFEST_PATH && manifestBody !== null) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(manifestBody);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (typeof addr === "object" && addr) base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests.length = 0;
  state.sourceCalls.length = 0;
  manifestBody = null;
  state.config.updateSourceUrl = `${base}${MANIFEST_PATH}`;
  state.config.updateSourceUrlFallback = new SystemConfig().updateSourceUrlFallback;
});

describe("panel update check with the default empty backup source", () => {
  it("uses the empty class default as the backup source", () => {
    expect(state.config.updateSourceUrlFallback).toBe(DEFAULT_UPDATE_SOURCE_URL_FALLBACK);
    expect(state.config.updateSourceUrlFallback).toBe("");
  });

  it("requests only the primary source when it is missing, and offers no update", async () => {
    const info = await getUpgradeInfo();
    expect(info.configured).toBe(true);
    expect(info.updateAvailable).toBe(false);
    expect(info.onlineVersion).toBeUndefined();
    expect(info.error).toContain("HTTP 404");
    expect(info.updateSourceUrl).toBe(`${base}${MANIFEST_PATH}`);
    // Exactly one HTTP request, to the primary manifest path.
    expect(requests).toEqual([MANIFEST_PATH]);
    // The only candidates handed to the fetch layer: the primary and "".
    expect(state.sourceCalls).toEqual([[`${base}${MANIFEST_PATH}`, ""]]);
    for (const [primary, fallback] of state.sourceCalls) {
      expect(`${primary} ${fallback}`).not.toContain("MCSManager/MCSManager");
      expect(`${primary} ${fallback}`).not.toContain("mcsmanager.com");
    }
  });

  it("offers an update once the primary serves a manifest with a newer version", async () => {
    manifestBody = JSON.stringify({ web: { version: "10.22.4", url: `${base}/web.tar.gz` } });
    const info = await getUpgradeInfo();
    expect(info.updateAvailable).toBe(true);
    expect(info.onlineVersion).toBe("10.22.4");
    expect(requests).toEqual([MANIFEST_PATH]);
  });

  it("offers no update while the published version is not newer than the running one", async () => {
    manifestBody = JSON.stringify({ web: { version: "10.16.7", url: `${base}/web.tar.gz` } });
    const info = await getUpgradeInfo();
    expect(info.updateAvailable).toBe(false);
    expect(info.onlineVersion).toBe("10.16.7");
  });
});
