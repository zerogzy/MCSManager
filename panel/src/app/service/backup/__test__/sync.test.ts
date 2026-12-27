import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { services, requests, config, events } = vi.hoisted(() => ({
  services: new Map<string, any>(),
  requests: [] as { daemonId: string; event: string; data: any }[],
  config: {} as Record<string, any>,
  events: new Map<string, (service: any) => void>()
}));

vi.mock("../../../entity/remote_service", () => ({
  default: { events: { on: (name: string, fn: any) => void events.set(name, fn) } }
}));
vi.mock("../../remote_service", () => ({
  default: { services, getInstance: (id: string) => services.get(id) }
}));
vi.mock("../../remote_command", () => ({
  default: class {
    constructor(private service: any) {}
    async request(event: string, data: any) {
      requests.push({ daemonId: this.service.uuid, event, data });
      if (this.service.fail) throw new Error("timeout");
      return event === "backup/storage_test" ? { result: this.service.result ?? "ok" } : true;
    }
  }
}));
vi.mock("../../log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../../setting", () => ({ systemConfig: config, saveSystemConfig: vi.fn() }));

import { logger } from "../../log";
import {
  cancelBackupRetries,
  installBackupSync,
  pushBackupStorage,
  pushBackupStorageToAll,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  testBackupStorage
} from "../sync";

const STORED = {
  endpoint: "http://192.168.1.10:9000",
  bucket: "backups",
  prefix: "",
  accessKey: "access",
  secretKey: "secret-value"
};

const node = (uuid: string, extra = {}): Record<string, any> => ({
  uuid,
  available: true,
  supportsBackup: true,
  config: { remarks: uuid.toUpperCase(), ip: "10.0.0.1", port: 24444 },
  ...extra
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(logger.warn).mockClear();
  requests.length = 0;
  services.clear();
  Object.assign(config, {
    backupS3Endpoint: STORED.endpoint,
    backupS3Bucket: STORED.bucket,
    backupS3Prefix: STORED.prefix,
    backupS3AccessKey: STORED.accessKey,
    backupS3SecretKey: STORED.secretKey
  });
});

afterEach(() => {
  cancelBackupRetries();
  vi.useRealTimers();
});

it("sends the complete settings when a node authenticates", async () => {
  installBackupSync();
  const n1 = node("n1");
  services.set("n1", n1);
  events.get("authenticated")!(n1);
  await vi.advanceTimersByTimeAsync(0);
  expect(requests).toEqual([{ daemonId: "n1", event: "backup/storage", data: STORED }]);
});

it("sends to connected nodes only", async () => {
  services.set("n1", node("n1"));
  services.set("n2", node("n2", { available: false }));
  await pushBackupStorageToAll();
  expect(requests.map((r) => r.daemonId)).toEqual(["n1"]);
});

it("repeats a failed push with growing delays, and logs it once without a key", async () => {
  const n1 = node("n1", { fail: true });
  services.set("n1", n1);
  expect(await pushBackupStorage(n1 as any)).toBe(false);
  for (let delay = RETRY_FIRST_MS, count = 1; delay <= 40_000; delay *= 2, count++) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(requests).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(count + 1);
  }
  // The delay is capped, and a change made meanwhile is what gets sent.
  config.backupS3Bucket = "other";
  n1.fail = false;
  await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
  expect(requests.at(-1)!.data.bucket).toBe("other");

  const count = requests.length;
  await vi.advanceTimersByTimeAsync(RETRY_MAX_MS * 3);
  expect(requests).toHaveLength(count);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(STORED.secretKey);
});

it("stops repeating when the node disconnects", async () => {
  const n1 = node("n1", { fail: true });
  services.set("n1", n1);
  await pushBackupStorage(n1 as any);
  n1.available = false;
  await vi.advanceTimersByTimeAsync(RETRY_MAX_MS * 3);
  expect(requests).toHaveLength(1);
});

it("tests form values without storing them on a node", async () => {
  services.set("n1", node("n1"));
  const form = { ...STORED, bucket: "new" };
  await testBackupStorage(form);
  expect(requests).toEqual([
    { daemonId: "n1", event: "backup/storage_test", data: { settings: form } }
  ]);
});

it("reports a result for every node, sending the saved settings first", async () => {
  services.set("a", node("a"));
  services.set("b", node("b", { result: "denied" }));
  services.set("c", node("c", { available: false }));
  services.set("d", node("d", { supportsBackup: false, config: { ip: "10.0.0.4", port: 1 } }));
  services.set("e", node("e", { fail: true }));
  expect(await testBackupStorage()).toEqual([
    { daemonId: "a", name: "A", result: "ok" },
    { daemonId: "b", name: "B", result: "denied" },
    { daemonId: "c", name: "C", result: "offline" },
    { daemonId: "d", name: "10.0.0.4:1", result: "outdated" },
    { daemonId: "e", name: "E", result: "failed" }
  ]);
  expect(requests.filter((r) => r.daemonId === "a").map((r) => r.event)).toEqual([
    "backup/storage",
    "backup/storage_test"
  ]);
});

describe("a node whose features could not be read", () => {
  /** `features` is what the node reports when it is asked again, undefined for no answer. */
  const unread = (uuid: string, features?: string[], extra = {}) => {
    const service = node(uuid, { supportsBackup: false, featuresUnknown: true, ...extra });
    service.refreshFeatures = vi.fn(async () => {
      if (!features) return;
      service.supportsBackup = features.includes("instance-backup");
      service.featuresUnknown = false;
    });
    services.set(uuid, service);
    return service;
  };
  const sent = (event: string) =>
    requests.filter((r) => r.event === event).map((r) => r.daemonId);

  it.each([undefined, ["instance-backup"]])("gets saved settings (%s)", async (features) => {
    const service = unread("n1", features);
    expect(await testBackupStorage()).toEqual([{ daemonId: "n1", name: "N1", result: "ok" }]);
    expect(sent("backup/storage")).toEqual(["n1"]);
    // The backup pages of this node work from now on.
    expect(service.supportsBackup).toBe(true);
  });

  it("learns that the settings were cleared, unlike an old node", async () => {
    unread("n1");
    services.set("old", node("old", { supportsBackup: false }));
    await pushBackupStorageToAll();
    expect(sent("backup/storage")).toEqual(["n1"]);
  });

  it("is outdated when it reports no backups, and is not asked again", async () => {
    unread("n1", [], { fail: true });
    expect((await testBackupStorage())[0].result).toBe("outdated");
    const count = requests.length;
    await vi.advanceTimersByTimeAsync(RETRY_MAX_MS * 3);
    expect(requests).toHaveLength(count);
  });

  it("is reported as failed when it does not answer at all", async () => {
    unread("n1", undefined, { fail: true });
    expect((await testBackupStorage())[0].result).toBe("failed");
  });
});
