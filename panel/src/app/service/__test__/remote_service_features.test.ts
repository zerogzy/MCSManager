import { beforeEach, describe, expect, it, vi } from "vitest";

const responses = vi.hoisted(() => ({
  overview: undefined as unknown,
  overviewError: false,
  /** Answers that arrive later, in the order of the requests. */
  late: [] as Promise<unknown>[]
}));

vi.mock("../log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("../remote_command", () => ({
  default: class RemoteRequest {
    async request(event: string) {
      if (event === "auth") return true;
      if (event === "info/overview") {
        const late = responses.late.shift();
        if (late) return late;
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

describe("RemoteService.featuresUnknown", () => {
  beforeEach(() => {
    responses.overview = { features: ["instance-backup"] };
    responses.overviewError = false;
  });

  it("tells a failed request from a node without the feature, and can be repeated", async () => {
    responses.overviewError = true;
    const svc = makeService();
    await svc.auth();
    expect([svc.supportsBackup, svc.featuresUnknown]).toEqual([false, true]);
    responses.overviewError = false;
    await svc.refreshFeatures();
    expect([svc.supportsBackup, svc.featuresUnknown]).toEqual([true, false]);

    responses.overview = { version: "old" };
    const old = makeService();
    await old.auth();
    expect([old.supportsBackup, old.featuresUnknown]).toEqual([false, false]);
  });

  it("asks the node once for questions at the same time", async () => {
    const answer = Promise.withResolvers<unknown>();
    responses.late = [answer.promise];
    const svc = makeService();
    const first = svc.refreshFeatures();
    expect(svc.refreshFeatures()).toBe(first);
    answer.resolve(responses.overview);
    await first;
    expect(svc.supportsBackup).toBe(true);
  });

  it.each(["fails", "answers"])(
    "ignores a request of the previous connection that %s later",
    async (end) => {
      const lost = Promise.withResolvers<unknown>();
      responses.late = [lost.promise];
      const svc = makeService();
      const first = svc.auth();
      await vi.waitFor(() => expect(responses.late).toHaveLength(0));
      await (svc as any).onDisconnect();
      await svc.auth();
      expect(svc.supportsBackup).toBe(true);
      if (end === "fails") lost.reject(new Error("timeout"));
      else lost.resolve({ features: [] });
      await first;
      expect([svc.supportsBackup, svc.featuresUnknown]).toEqual([true, false]);
    }
  );
});
