import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeInstance, mockGlobalConfig, mockInstanceSystem } from "../../../test/harness/mocks";
import { dispatch, flush, packetsFor } from "../../../test/harness/router";

// backup/* events: the auth gate, the shape of the answers and what is passed on.

const logged = vi.hoisted(() => [] as string[]);
vi.mock("../../service/log", () => {
  const f = (...args: any[]) => void logged.push(args.join(" "));
  return { default: { info: f, warn: f, error: f, debug: f } };
});
vi.mock("../../entity/config", () => mockGlobalConfig());
vi.mock("../../service/system_instance", () => mockInstanceSystem([fakeInstance("inst1")]));
vi.mock("../../service/backup", () => ({
  backupService: {
    status: vi.fn(async () => ({ storage: "ok" })),
    listFiles: vi.fn(async () => ({ items: [], total: 0, pageSize: 100 })),
    purgeStatus: vi.fn(() => ({ state: "none" })),
    changeSettings: vi.fn(async () => ({ before: { keep: 7 }, after: { keep: 3 } })),
    startBackup: vi.fn(async () => {}),
    startRestore: vi.fn(async () => ({ backupTime: 5 })),
    startDelete: vi.fn(async () => ({ backupTime: 5 })),
    startClear: vi.fn(async () => {}),
    summary: vi.fn(async (instances: unknown[]) => ({ storage: "ok", instances })),
    cancel: vi.fn(),
    dismissUnfinished: vi.fn(),
    retryComponentDownload: vi.fn()
  },
  backupStorage: { replace: vi.fn(), test: vi.fn(async () => "ok") }
}));

import { backupService, backupStorage } from "../../service/backup";
import { BackupRefusedError } from "../../service/backup/reasons";
import "../auth_router";
import "../backup_router";

const AUTHED = { key: "test-key", login: true, id: "s1", type: "TOP_LEVEL" };
async function call(event: string, data: any, session: any = AUTHED) {
  const { socket } = dispatch(event, data, { session });
  for (let i = 0; i < 50 && packetsFor(socket, event).length === 0; i++) await flush();
  return packetsFor(socket, event)[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  logged.length = 0;
});

describe("backup router", () => {
  it("rejects a socket that has not authenticated", async () => {
    for (const event of ["backup/status", "backup/storage", "backup/create"]) {
      expect((await call(event, { instanceUuid: "inst1" }, {})).status).toBe(500);
    }
    expect(backupService.startBackup).not.toHaveBeenCalled();
    expect(backupStorage.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["create", {}, "startBackup", []],
    ["cancel", {}, "cancel", []],
    ["clear", {}, "startClear", []],
    ["dismiss", {}, "dismissUnfinished", []],
    ["delete", { backupId: "b" }, "startDelete", ["b"]],
    [
      "restore",
      { backupId: "b", mode: "keep", items: ["x"], other: 1 },
      "startRestore",
      [{ backupId: "b", mode: "keep", items: ["x"] }]
    ],
    ["settings", { keep: 3 }, "changeSettings", [{ keep: 3 }]]
  ] as const)("backup/%s is accepted and passed on", async (event, data, method, args) => {
    const answer = await call(`backup/${event}`, { instanceUuid: "inst1", ...data });
    expect(answer).toMatchObject({ status: 200, data: { accepted: true } });
    const instance = expect.objectContaining({ instanceUuid: "inst1" });
    expect(backupService[method]).toHaveBeenCalledWith(instance, ...args);
  });

  it("tells the panel what it needs for the operation log", async () => {
    const target = { instanceUuid: "inst1" };
    const data = { accepted: true, backupTime: 5 };
    expect((await call("backup/restore", target)).data).toEqual(data);
    expect((await call("backup/delete", target)).data).toEqual(data);
    expect((await call("backup/settings", target)).data).toEqual({
      accepted: true,
      before: { keep: 7 },
      after: { keep: 3 }
    });
  });

  it("summarizes the known instances only", async () => {
    await call("backup/summary", { instanceUuids: ["inst1", "gone"] });
    expect(backupService.summary).toHaveBeenLastCalledWith([
      expect.objectContaining({ instanceUuid: "inst1" })
    ]);
    await call("backup/summary", {});
    expect(backupService.summary).toHaveBeenLastCalledWith([]);
  });

  it("answers a refusal with its code, not as an error", async () => {
    vi.mocked(backupService.startRestore).mockRejectedValueOnce(
      new BackupRefusedError("nestedInstance", "Lobby")
    );
    expect(await call("backup/restore", { instanceUuid: "inst1" })).toMatchObject({
      status: 200,
      data: { accepted: false, code: "nestedInstance", detail: "Lobby" }
    });
  });

  it("answers an unknown instance with an error", async () => {
    expect((await call("backup/status", { instanceUuid: "none" })).status).toBe(500);
    expect((await call("backup/create", undefined)).status).toBe(500);
  });

  it("reads status, files and the state of a deletion", async () => {
    await call("backup/status", { instanceUuid: "inst1", refresh: "yes" });
    expect(backupService.status).toHaveBeenCalledWith(expect.anything(), false);
    await call("backup/list_files", { instanceUuid: "inst1", backupId: "b", page: "2" });
    expect(backupService.listFiles).toHaveBeenCalledWith(expect.anything(), "b", "", 2);
    const purge = await call("backup/purge_status", { instanceUuid: "inst1" });
    expect(purge.data).toEqual({ state: "none" });
  });

  it("sets and tests the storage without logging a key", async () => {
    const settings = { endpoint: "http://x", secretKey: "TOPSECRET" };
    expect((await call("backup/storage", settings)).data).toBe(true);
    expect(backupStorage.replace).toHaveBeenCalledWith(settings);
    expect((await call("backup/storage_test", { settings })).data).toEqual({ result: "ok" });
    await call("backup/storage_test", {});
    expect(backupStorage.test).toHaveBeenLastCalledWith(undefined);

    vi.mocked(backupStorage.replace).mockImplementationOnce(() => {
      throw new Error("invalid");
    });
    expect((await call("backup/storage", settings)).status).toBe(500);
    expect(logged.join("\n")).not.toContain("TOPSECRET");
  });
});
