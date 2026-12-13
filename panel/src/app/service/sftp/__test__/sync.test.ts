import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requests = vi.hoisted(() => [] as any[]);
const services = vi.hoisted(() => new Map<string, any>());
vi.mock("../../remote_command", () => ({
  default: class {
    constructor(public service: any) {}
    async request(event: string, data: any) {
      requests.push({ daemonId: this.service.uuid, event, data });
      if (this.service.fail) throw new Error("unknown event");
      return { listening: false, port: 24446, fingerprint: "SHA256:x", error: "" };
    }
  }
}));
vi.mock("../../remote_service", () => ({
  default: { services, getInstance: (uuid: string) => services.get(uuid) }
}));
vi.mock("../../../setting", () => ({ systemConfig: { canSftp: true, canFileManager: true } }));
vi.mock("../../user_service", () => ({
  default: {
    objects: new Map([
      ["admin", { uuid: "admin", userName: "admin", permission: 10, instances: [] }]
    ]),
    onChange: vi.fn()
  }
}));
vi.mock("../../log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

import { scheduleSftpSync, SFTP_SYNC_DEBOUNCE_MS, syncSftpNow } from "../sync";

beforeEach(() => {
  requests.length = 0;
  services.clear();
  services.set("n1", { uuid: "n1", available: true, config: { sftpAddress: "a.example.com" } });
  services.set("n2", { uuid: "n2", available: true, config: { sftpAddress: "" } });
  services.set("n3", { uuid: "n3", available: false, config: { sftpAddress: "c.example.com" } });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SFTP sync", () => {
  it("sends each available node its own full payload", async () => {
    await syncSftpNow();
    expect(requests.map((r) => r.daemonId).sort()).toEqual(["n1", "n2"]);
    const n1 = requests.find((r) => r.daemonId === "n1");
    expect(n1.event).toBe("sftp/sync");
    expect(n1.data.enabled).toBe(true);
    expect(n1.data.entitlements[0]).toMatchObject({ userUuid: "admin", allInstances: true });
    expect(requests.find((r) => r.daemonId === "n2").data).toEqual({
      enabled: false,
      entitlements: []
    });
  });

  it("syncs a single node and returns its info", async () => {
    const outcomes = await syncSftpNow("n1");
    expect(requests.map((r) => r.daemonId)).toEqual(["n1"]);
    expect(outcomes).toEqual([
      { daemonId: "n1", ok: true, info: expect.objectContaining({ port: 24446 }) }
    ]);
  });

  it("reports unavailable nodes and nodes that do not support SFTP as not synced", async () => {
    services.get("n1").fail = true;
    const outcomes = await syncSftpNow();
    expect(outcomes.map((o) => [o.daemonId, o.ok]).sort()).toEqual([
      ["n1", false],
      ["n2", true],
      ["n3", false]
    ]);
  });

  it("debounces bursts of changes into one sync per node", async () => {
    for (let i = 0; i < 10; i++) scheduleSftpSync();
    expect(requests.length).toBe(0);
    await vi.advanceTimersByTimeAsync(SFTP_SYNC_DEBOUNCE_MS + 10);
    expect(requests.length).toBe(2);
  });
});
