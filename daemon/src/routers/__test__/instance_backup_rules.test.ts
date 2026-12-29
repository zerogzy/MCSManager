import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, invoke, packetsFor } from "../../../test/harness/router";

// What a backup, a restore or an unfinished restore means for other instance
// operations: real instances, router and commands, with a stubbed backup state.

vi.mock("../../service/log", () => {
  const f = () => {};
  return { default: { info: f, warn: f, error: f, debug: f } };
});
vi.mock("../../service/disk_limit_service", () => ({
  default: { checkDiskNow: async () => ({ isFull: false }), checkInstanceDiskSize: () => {} }
}));
vi.mock("../../service/upload_manager", () => ({ default: { getUploads: () => new Map() } }));
vi.mock("../../service/download_manager", () => ({ default: { tasks: [], downloadingCount: 0 } }));
vi.mock("../../service/mod_service", () => ({ modService: {} }));

const originalCwd = process.cwd();
let dir: string;
let Instance: typeof import("../../entity/instance/instance").default;
let system: typeof import("../../service/system_instance").default;
let service: typeof import("../../service/backup").backupService;
let instance: InstanceType<typeof Instance>;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-rules-"));
  process.chdir(dir);
  Instance = (await import("../../entity/instance/instance")).default;
  system = (await import("../../service/system_instance")).default;
  service = (await import("../../service/backup")).backupService;
  await import("../Instance_router");
  await import("../stream_router");
});
afterAll(() => {
  process.chdir(originalCwd);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
const create = () => {
  const cwd = path.join(dir, "work", String(++counter));
  fs.outputFileSync(path.join(cwd, "file"), "content");
  return system.createInstance({
    nickname: `name${counter}`,
    cwd,
    type: "universal",
    processType: "general",
    startCommand: "none"
  });
};
beforeEach(() => {
  instance = create();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const unfinished = () => vi.spyOn(service, "isRestoreUnfinished").mockReturnValue(true);
const active = () => vi.spyOn(service, "isActive").mockReturnValue(true);
async function call(event: string, data: any, session = {}) {
  const { socket } = invoke(event, data, { session });
  for (let i = 0; i < 200 && !packetsFor(socket, event).length; i++) await flush();
  return packetsFor(socket, event)[0];
}
const MESSAGE = /TXT_CODE_backup\.restoreUnfinished|上次恢复没有完成/;

describe("unfinished restore", () => {
  beforeEach(() => void unfinished());

  it("refuses to start and leaves the state unchanged", async () => {
    const answer = await call("instance/open", { instanceUuids: [instance.instanceUuid] });
    expect(answer.status).toBe(500);
    expect(answer.data.err).toMatch(MESSAGE);
    expect(instance.status()).toBe(Instance.STATUS_STOP);
    expect(instance.startCount).toBe(0);
  });

  it("does not start by a schedule", async () => {
    const control = (await import("../../service/system_instance_control")).default;
    await control.action({
      instanceUuid: instance.instanceUuid,
      name: "x",
      actions: [{ type: "start", payload: "" }]
    } as any);
    expect(instance.startCount).toBe(0);
  });

  it("does not keep a running container from being taken over", async () => {
    const { default: Takeover } = await import("../../entity/commands/docker/docker_takeover");
    const createProcess = vi
      .spyOn(Takeover.prototype as any, "createProcess")
      .mockResolvedValue(undefined);
    await new Takeover({ Id: "x" } as any).exec(instance);
    expect(createProcess).toHaveBeenCalled();
  });

  it("refuses to restart before it stops anything", async () => {
    const stop = vi.spyOn(instance.getPreset("stop")!, "exec");
    const answer = await call("instance/restart", { instanceUuids: [instance.instanceUuid] });
    expect(answer.data.err).toMatch(MESSAGE);
    expect(stop).not.toHaveBeenCalled();
    expect(instance.lock).toBe(false);
  });
});

describe.each([
  ["a running backup", active],
  ["an unfinished restore", unfinished]
])("%s", (_, prepare) => {
  beforeEach(() => void prepare());
  const file = () => path.join(instance.absoluteCwdPath(), "file");

  it.each(["update", "install_instance"])("refuses %s", async (taskName) => {
    const answer = await call("instance/asynchronous", {
      instanceUuid: instance.instanceUuid,
      taskName,
      parameter: { targetLink: "", setupInfo: {} },
      role: 10
    });
    expect(answer.status).toBe(500);
    expect(instance.status()).toBe(Instance.STATUS_STOP);
    expect(fs.existsSync(file())).toBe(true);
    // The commands themselves refuse too, whoever calls them.
    const command = taskName === "update" ? "update" : "install";
    await expect(instance.execPreset(command, {})).rejects.toThrow();
    expect(fs.existsSync(file())).toBe(true);
  });

  it("refuses a new workspace and accepts other changes", async () => {
    const before = instance.config.cwd;
    const update = (config: any) =>
      call("instance/update", { instanceUuid: instance.instanceUuid, config });
    expect((await update({ cwd: path.join(dir, "other"), nickname: "new" })).status).toBe(500);
    expect(instance.config.cwd).toBe(before);
    expect(instance.config.nickname).not.toBe("new");
    expect((await update({ cwd: before, nickname: "new" })).status).toBe(200);
    expect(instance.config.nickname).toBe("new");
  });
});

it("keeps a restore running on kill and on the generic task stop", async () => {
  // The task slot of a restore (BackupService.startRestore).
  const slot = { exec: async () => {}, stop: async () => {} };
  instance.status(Instance.STATUS_BUSY);
  instance.asynchronousTask = slot;
  await call("instance/kill", { instanceUuids: [instance.instanceUuid] });
  await call("instance/stop_asynchronous", {
    instanceUuid: instance.instanceUuid,
    parameter: {}
  });
  expect(instance.status()).toBe(Instance.STATUS_BUSY);
  expect(instance.asynchronousTask).toBe(slot);
});

describe("marks in the instance data", () => {
  const flags = { restoring: false, restoreUnfinished: true, deleting: false };
  beforeEach(() => void unfinished());

  it.each([
    ["instance/select", () => ({ page: 1, pageSize: 50, condition: {} }), (v: any) => v.data],
    ["instance/overview", () => ({}), (v: any) => v],
    ["instance/section", () => ({ instanceUuids: [instance.instanceUuid] }), (v: any) => v],
    ["instance/detail", () => ({ instanceUuid: instance.instanceUuid }), (v: any) => [v]]
  ])("%s", async (event, data, list) => {
    const found = list((await call(event, data())).data).find(
      (v: any) => v.instanceUuid === instance.instanceUuid
    );
    expect(found).toMatchObject(flags);
  });

  it("stream/detail", async () => {
    const session = { stream: { check: true, instanceUuid: instance.instanceUuid } };
    expect((await call("stream/detail", {}, session)).data).toMatchObject(flags);
  });

  it("stream/detail holds only the public Docker settings", async () => {
    Object.assign(instance.config.docker, { image: "a", env: ["A=1"], cpusetCpus: "2,3" });
    const session = { stream: { check: true, instanceUuid: instance.instanceUuid } };
    const { docker } = (await call("stream/detail", {}, session)).data.config;
    expect(docker).toMatchObject({ image: "a", env: ["A=1"] });
    expect(Object.keys(docker).sort()).toEqual(
      ["containerName", "env", "image", "memory", "networkMode", "ports"].filter(
        (name) => name in docker
      )
    );
    expect(instance.config.docker.cpusetCpus).toBe("2,3");
  });
});

describe("deletion", () => {
  const remove = (...targets: any[]) =>
    call("instance/delete", { instanceUuids: targets.map((v) => v.instanceUuid) });

  it("removes, purges and refuses in one request", async () => {
    const purged = create();
    const kept = create();
    vi.spyOn(service, "prepareInstanceDeletion").mockImplementation(async (v) => {
      if (v.instanceUuid === purged.instanceUuid) return { action: "purge" };
      if (v.instanceUuid === kept.instanceUuid) {
        return { action: "refuse", reason: "storageUnreachable" };
      }
      return { action: "remove" };
    });
    const { data } = await remove(instance, purged, kept);
    const target = (v: any) => ({ instanceUuid: v.instanceUuid, nickname: v.config.nickname });
    expect(data).toMatchObject({
      instances: [target(instance)],
      purging: [target(purged)],
      refused: [{ ...target(kept), reason: "storageUnreachable" }]
    });
    expect(system.exists(instance.instanceUuid)).toBe(false);
    expect(system.exists(purged.instanceUuid)).toBe(true);
    expect(system.exists(kept.instanceUuid)).toBe(true);
  });

  it("removes a busy instance only when its backups were just deleted", async () => {
    instance.status(Instance.STATUS_BUSY);
    expect((await remove(instance)).status).toBe(500);
    vi.spyOn(service, "isPurged").mockReturnValue(true);
    vi.spyOn(service, "prepareInstanceDeletion").mockImplementation(async () => {
      instance.status(Instance.STATUS_STOP);
      return { action: "remove" };
    });
    expect((await remove(instance)).data.instances).toHaveLength(1);
    expect(system.exists(instance.instanceUuid)).toBe(false);
  });

  it("removes the backup state together with the instance", async () => {
    await service.changeSettings(instance as any, { keep: 3 });
    const file = path.join(dir, `data/InstanceBackup/${instance.instanceUuid}.json`);
    expect(fs.existsSync(file)).toBe(true);
    expect((await remove(instance)).data.instances).toHaveLength(1);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("refuses the whole request when one instance runs", async () => {
    const running = create();
    running.status(Instance.STATUS_RUNNING);
    expect((await remove(instance, running)).status).toBe(500);
    expect(system.exists(instance.instanceUuid)).toBe(true);
    running.status(Instance.STATUS_STOP);
  });

  it("keeps an instance that was started meanwhile", async () => {
    vi.spyOn(service, "prepareInstanceDeletion").mockImplementation(async () => {
      instance.status(Instance.STATUS_RUNNING);
      return { action: "remove" };
    });
    expect((await remove(instance)).data.refused).toMatchObject([{ reason: "instanceRunning" }]);
    expect(system.exists(instance.instanceUuid)).toBe(true);
    instance.status(Instance.STATUS_STOP);
  });
});
