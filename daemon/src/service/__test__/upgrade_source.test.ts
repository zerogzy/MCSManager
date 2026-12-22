import http from "http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Update-source resolution of the daemon update check with an empty backup
// source (the default): only the primary source is requested, and a missing
// manifest (HTTP 404, e.g. a release without mcsmanager_update_manifest.json)
// reports no update instead of reaching for any other (official) URL. The
// daemon default itself is pinned in entity/__test__/config.test.ts.

const state = vi.hoisted(() => ({
  config: { updateSourceUrl: "", updateSourceUrlFallback: "" } as Record<string, string>,
  sourceCalls: [] as Array<[string | undefined, string | undefined]>
}));

vi.mock("../../entity/config", () => ({ globalConfiguration: { config: state.config } }));
vi.mock("../version", () => ({ getVersion: () => "10.22.3" }));
vi.mock("../../i18n", () => ({ $t: (key: string) => key }));
vi.mock("../log", () => {
  const f: any = () => {};
  f.info = f;
  f.warn = f;
  f.error = f;
  return { default: f };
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
import { getUpgradeInfo } from "../upgrade_service";

const MANIFEST_PATH = "/zerogzy/MCSManager/releases/latest/download/mcsmanager_update_manifest.json";
const requests: string[] = [];
let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(String(req.url || ""));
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
  state.config.updateSourceUrl = `${base}${MANIFEST_PATH}`;
  state.config.updateSourceUrlFallback = DEFAULT_UPDATE_SOURCE_URL_FALLBACK;
});

function expectOnlyPrimaryRequested(primary: string) {
  expect(requests).toEqual([MANIFEST_PATH]);
  expect(state.sourceCalls).toEqual([[primary, ""]]);
  for (const [p, f] of state.sourceCalls) {
    expect(`${p} ${f}`).not.toContain("MCSManager/MCSManager");
    expect(`${p} ${f}`).not.toContain("mcsmanager.com");
  }
}

describe("daemon update check with an empty backup source", () => {
  it("requests only the local primary source when it is missing, and offers no update", async () => {
    const info = await getUpgradeInfo();
    expect(info.configured).toBe(true);
    expect(info.updateAvailable).toBe(false);
    expect(info.error).toContain("HTTP 404");
    expectOnlyPrimaryRequested(`${base}${MANIFEST_PATH}`);
  });

  it("panel-forwarded primary with no forwarded backup also requests only that primary", async () => {
    state.config.updateSourceUrl = "";
    const forwarded = `${base}${MANIFEST_PATH}`;
    // The panel forwards only non-empty fields, so an empty panel backup is absent here.
    const info = await getUpgradeInfo({ updateSourceUrl: forwarded });
    expect(info.updateAvailable).toBe(false);
    expect(info.error).toContain("HTTP 404");
    expectOnlyPrimaryRequested(forwarded);
  });
});
