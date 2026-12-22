import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as any[]);
vi.mock("../../operation_logger", () => ({
  operationLogger: { log: vi.fn((type: string, payload: any) => logged.push({ type, payload })) }
}));
vi.mock("../../instance_name_service", () => ({
  getInstanceNameSafely: vi.fn(async () => "Survival")
}));
vi.mock("../../user_service", () => ({
  default: {
    getInstance: (uuid: string) => (uuid === "u1" ? { userName: "alice-renamed" } : undefined)
  }
}));
vi.mock("../../log", () => ({ logger: { warn: vi.fn() } }));

import { logSessionSummary, parseSessionSummary } from "../session_summary";

const valid = {
  userUuid: "u1",
  userName: "alice",
  instanceUuid: "a1b2c3d4e5f6",
  address: "203.0.113.9",
  startedAt: 1000,
  endedAt: 5000,
  uploads: 3,
  uploadBytes: 300,
  downloads: 0,
  downloadBytes: 0,
  deletions: 1,
  renames: 0
};

beforeEach(() => {
  logged.length = 0;
});

describe("parseSessionSummary", () => {
  it("accepts a well-formed summary", () => {
    expect(parseSessionSummary(valid)).toEqual(valid);
  });

  it.each([
    ["null", null],
    ["bad user uuid", { ...valid, userUuid: "../x" }],
    ["bad instance uuid", { ...valid, instanceUuid: "a b" }],
    ["negative counter", { ...valid, uploads: -1 }],
    ["fractional counter", { ...valid, uploadBytes: 1.5 }],
    ["string counter", { ...valid, deletions: "1" }],
    ["long address", { ...valid, address: "x".repeat(100) }]
  ])("rejects %s", (_, data) => {
    expect(parseSessionSummary(data)).toBeUndefined();
  });

  it("drops unknown fields", () => {
    expect(parseSessionSummary({ ...valid, password: "leak" })).not.toHaveProperty("password");
  });
});

describe("logSessionSummary", () => {
  it("writes one file-category entry with the counts", async () => {
    await logSessionSummary("node-1", { status: 200, data: valid });
    expect(logged).toHaveLength(1);
    expect(logged[0].type).toBe("instance_file_sftp_session");
    expect(logged[0].payload).toMatchObject({
      daemon_id: "node-1",
      instance_id: "a1b2c3d4e5f6",
      instance_name: "Survival",
      sftp_user_name: "alice-renamed",
      uploads: 3,
      deletions: 1,
      upload_bytes: 300,
      source_address: "203.0.113.9"
    });
  });

  it("ignores malformed packets", async () => {
    await logSessionSummary("node-1", { data: { ...valid, uploads: "x" } });
    expect(logged).toHaveLength(0);
  });
});
