import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// The backup action of a schedule (spec instance-schedules).

const mocks = vi.hoisted(() => ({
  instances: new Map<string, any>(),
  runScheduledBackup: vi.fn(),
  isShutdown: vi.fn(() => false)
}));
vi.mock("../system_instance", () => ({
  default: { getInstance: (uuid: string) => mocks.instances.get(uuid) }
}));
vi.mock("../../entity/instance/instance", () => ({
  default: { STATUS_STOP: 0, STATUS_RUNNING: 3 },
  GLOBAL_INSTANCE_UUID_KEY: "global0001"
}));
vi.mock("../backup", () => ({
  backupService: { runScheduledBackup: mocks.runScheduledBackup, isShutdown: mocks.isShutdown }
}));
vi.mock("../log", () => ({ default: { info: vi.fn(), warn: vi.fn() } }));

const cwd = process.cwd();
let dir: string;
let tasks: typeof import("../system_instance_control").default;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-schedule-backup-"));
  process.chdir(dir);
  // Stored by some other version: must load although "foo" is unknown.
  fs.mkdirSync("data/TaskConfig", { recursive: true });
  fs.writeFileSync(
    "data/TaskConfig/stored_task.json",
    JSON.stringify({ ...task(["foo", "start"], "7200"), instanceUuid: "stored", name: "task" })
  );
  tasks = (await import("../system_instance_control")).default;
});
afterAll(() => {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

let status: number;
let events: string[];
beforeEach(() => {
  vi.useFakeTimers();
  mocks.instances.clear();
  tasks.deleteInstanceAllTask("inst");
  status = 3;
  events = [];
  mocks.instances.set("inst", {
    config: {},
    status: () => status,
    execPreset: async (action: string) => {
      events.push(action);
      if (action === "stop") status = 0;
      if (action === "start") status = 3;
    }
  });
  mocks.runScheduledBackup.mockReset();
  mocks.runScheduledBackup.mockImplementation(async () => {
    events.push("backup");
  });
});

function task(types: string[], time = "600", count = -1): any {
  return {
    instanceUuid: "inst",
    name: "task",
    type: 1,
    time,
    count,
    action: undefined,
    payload: undefined,
    actions: types.map((type) => ({ type, payload: "" }))
  };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

it("runs stop, backup and start in order, and starts only after the backup ended", async () => {
  const gate = Promise.withResolvers<void>();
  mocks.runScheduledBackup.mockImplementation(async () => {
    events.push("backup");
    await gate.promise;
  });
  const done = tasks.action(task(["stop", "backup", "start"]));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(events).toEqual(["stop", "backup"]);
  gate.resolve();
  await done;
  expect(events).toEqual(["stop", "backup", "start"]);
});

it("does nothing while the previous firing still runs, and does not count it", async () => {
  const gate = Promise.withResolvers<void>();
  mocks.runScheduledBackup.mockImplementation(async () => {
    events.push("backup");
    await gate.promise;
  });
  const config = task(["stop", "backup", "start"], "600", 5);
  tasks.registerScheduleJob(config);
  await vi.advanceTimersByTimeAsync(1_801_000);
  expect(events).toEqual(["stop", "backup"]);
  expect(config.count).toBe(4);
  gate.resolve();
  await settle();
  expect(events).toEqual(["stop", "backup", "start"]);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(mocks.runScheduledBackup).toHaveBeenCalledTimes(2);
});

it("does not start the server when the daemon exits during the backup", async () => {
  mocks.isShutdown.mockReturnValueOnce(true);
  await tasks.action(task(["stop", "backup", "start"]));
  expect(events).toEqual(["stop", "backup"]);
});

it("stops the chain when the instance was deleted or replaced meanwhile", async () => {
  mocks.runScheduledBackup.mockImplementation(async () => {
    mocks.instances.set("inst", { ...mocks.instances.get("inst") });
  });
  await tasks.action(task(["stop", "backup", "start"]));
  expect(events).toEqual(["stop"]);
});

it("rejects what must not be registered and stores nothing", () => {
  const register = (config: any) => () => tasks.registerScheduleJob(config);
  expect(register(task(["foo"]))).toThrow(/foo/);
  expect(register(task(["backup"], "300"))).toThrow(/10/);
  expect(register({ ...task(["backup"]), instanceUuid: "global0001" })).toThrow();
  expect(tasks.listScheduleJob("inst")).toEqual([]);
  expect(fs.existsSync("data/TaskConfig/inst_task.json")).toBe(false);
  expect(register(task(["command"], "5"))).not.toThrow();
});

it("loads a stored task with an unknown action and skips that action", async () => {
  const [stored] = tasks.listScheduleJob("stored");
  expect(stored.actions.map((v) => v.type)).toEqual(["foo", "start"]);
  status = 0;
  mocks.instances.set("stored", mocks.instances.get("inst"));
  const done = tasks.action(stored);
  await vi.advanceTimersByTimeAsync(200);
  await done;
  expect(events).toEqual(["start"]);
});
