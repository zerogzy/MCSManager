import { beforeEach, describe, expect, it, vi } from "vitest";

const responses = vi.hoisted(() => ({ overview: undefined as unknown, overviewError: false }));

vi.mock("../log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("../remote_command", () => ({
  default: class RemoteRequest {
    async request(event: string) {
      if (event === "auth") return true;
      if (event === "info/overview") {
        if (responses.overviewError) throw new Error("timeout");
        return responses.overview;
      }
      return true;
    }
  }
}));

import RemoteService from "../../entity/remote_service";

function makeService() {
  return new RemoteService("daemon-1", {
    ip: "127.0.0.1",
    port: 24444,
    prefix: "",
    remarks: "test",
    apiKey: "key"
  } as any);
}

describe("RemoteService.supportsTrend", () => {
  beforeEach(() => {
    responses.overview = undefined;
    responses.overviewError = false;
  });

  it("is set after auth when the node reports the feature", async () => {
    responses.overview = { version: "x", features: ["instance-trend"] };
    const svc = makeService();
    expect(svc.supportsTrend).toBe(false);
    expect(await svc.auth()).toBe(true);
    expect(svc.supportsTrend).toBe(true);
  });

  it("stays false for an old node without features", async () => {
    responses.overview = { version: "old" };
    const svc = makeService();
    await svc.auth();
    expect(svc.available).toBe(true);
    expect(svc.supportsTrend).toBe(false);
  });

  it("stays false when the overview request fails, without failing auth", async () => {
    responses.overviewError = true;
    const svc = makeService();
    expect(await svc.auth()).toBe(true);
    expect(svc.supportsTrend).toBe(false);
  });

  it("is cleared on disconnect", async () => {
    responses.overview = { features: ["instance-trend"] };
    const svc = makeService();
    await svc.auth();
    await (svc as any).onDisconnect();
    expect(svc.supportsTrend).toBe(false);

    await svc.auth();
    expect(svc.supportsTrend).toBe(true);
    svc.disconnect();
    expect(svc.supportsTrend).toBe(false);
  });
});

describe("RemoteService.supportsBackup", () => {
  it("follows the reported feature, separately from the trend feature", async () => {
    responses.overviewError = false;
    responses.overview = { features: ["instance-backup"] };
    const svc = makeService();
    await svc.auth();
    expect([svc.supportsBackup, svc.supportsTrend]).toEqual([true, false]);
    await (svc as any).onDisconnect();
    expect(svc.supportsBackup).toBe(false);
    await svc.auth();
    svc.disconnect();
    expect(svc.supportsBackup).toBe(false);
  });
});
