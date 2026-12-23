import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("../system_instance", () => ({ default: {} }));
vi.mock("../../entity/instance/instance", () => ({ default: class Instance {} }));
vi.mock("../log", () => ({ default: { info: vi.fn(), warn: vi.fn() } }));

const cwd = process.cwd();
let tmpDir: string;
let tasks: typeof import("../system_instance_control").default;
let storage: typeof import("../../common/system_storage").default;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-schedule-test-"));
  process.chdir(tmpDir);
  storage = (await import("../../common/system_storage")).default;
  tasks = (await import("../system_instance_control")).default;
});

afterAll(() => {
  process.chdir(cwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const task = (instanceUuid: string, name: string) => ({
  instanceUuid,
  name,
  time: "3600",
  type: 1,
  count: -1,
  action: undefined,
  payload: undefined,
  actions: []
});

it.each([
  ["scheduled", "invalid..name"],
  ["invalid/instance", "backup"]
])("rejects an invalid storage key before starting a timer (%s, %s)", (instanceUuid, name) => {
  expect(() => tasks.registerScheduleJob(task(instanceUuid, name))).toThrow();
  expect(tasks.listScheduleJob(instanceUuid)).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["", "nested/name", "invalid..name", "bad\0name"])(
  "rejects an invalid task name (%j) before calling storage delete",
  (name) => {
    const deleteFromStorage = vi.spyOn(storage, "delete");
    expect(() => tasks.deleteScheduleTask("scheduled", name)).toThrow();
    expect(deleteFromStorage).not.toHaveBeenCalled();
  }
);

it("cancels the scheduled timer even if deletion from disk fails", () => {
  tasks.registerScheduleJob(task("disk-error", "backup"));
  expect(vi.getTimerCount()).toBe(1);
  vi.spyOn(storage, "delete").mockImplementationOnce(() => {
    throw new Error("disk unavailable");
  });

  expect(() => tasks.deleteScheduleTask("disk-error", "backup")).toThrow("disk unavailable");
  expect(tasks.listScheduleJob("disk-error")).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

const cronTask = (instanceUuid: string, name: string, time: string, type = 2) => ({
  ...task(instanceUuid, name),
  type,
  time
});

const storedFile = (instanceUuid: string, name: string) =>
  path.join(tmpDir, "data", "TaskConfig", `${instanceUuid}_${name}.json`);

it.each([
  ["daily cycle", "8 19 14 * * 1,2,3", 2],
  ["daily cycle, Sunday as 7", "0 0 0 * * 7", 2],
  ["specified time", "5 4 13 25 12 *", 3],
  ["interval", "3600", 1]
])("registers a valid %s trigger", (_, time, type) => {
  tasks.registerScheduleJob(cronTask("valid-shapes", "t", time, type));
  expect(tasks.listScheduleJob("valid-shapes").map((t) => t.time)).toEqual([time]);
  expect(fs.existsSync(storedFile("valid-shapes", "t"))).toBe(true);
  tasks.deleteScheduleTask("valid-shapes", "t");
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["five fields", "0 0 12 * *", 2],
  ["letters", "0 0 12 * * MON", 2],
  ["out of range", "0 61 12 * * 1", 3],
  ["wildcard seconds", "* 0 12 * * 1", 2],
  // The old daemon check `isNaN(x) && Number(x) >= 0` never fired, so these passed before.
  ["non-numeric minute", "0 x 12 * * 1", 2],
  ["interval above the timer limit", "99999999", 1],
  ["fractional interval", "3.5", 1],
  ["unknown type", "3600", 4]
])("rejects %s without storing or starting a timer", (_, time, type) => {
  expect(() => tasks.registerScheduleJob(cronTask("invalid-shapes", "t", time, type))).toThrow();
  expect(tasks.listScheduleJob("invalid-shapes")).toEqual([]);
  expect(fs.existsSync(storedFile("invalid-shapes", "t"))).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects the cron-parser expansion attack (GHSA-r9w7-75q6-r884) before any parser runs", () => {
  // cron-parser 3.5.0 expands 200 KB of `*,` into ~6 million array elements (~150 MB of heap).
  const attack = `0 ${"*,".repeat(200_000)}* * * * *`;
  (globalThis as { gc?: () => void }).gc?.();
  const heapBefore = process.memoryUsage().heapUsed;
  const started = performance.now();

  expect(() => tasks.registerScheduleJob(cronTask("attack", "t", attack))).toThrow();

  const elapsed = performance.now() - started;
  const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
  expect(elapsed).toBeLessThan(100);
  expect(heapGrowth).toBeLessThan(8 * 1024 * 1024);
  expect(tasks.listScheduleJob("attack")).toEqual([]);
  expect(fs.existsSync(storedFile("attack", "t"))).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("runs a cron trigger at its next match, counts down and removes itself after the last run", () => {
  vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 0)); // local midnight
  const action = vi.spyOn(tasks, "action").mockResolvedValue(undefined);
  tasks.registerScheduleJob({ ...cronTask("cron-fires", "t", "0 0 1 * * *"), count: 2 });
  expect(vi.getTimerCount()).toBeGreaterThan(0);

  vi.advanceTimersByTime(60 * 60 * 1000 - 1000); // 00:59:59
  expect(action).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000); // 01:00:00
  expect(action).toHaveBeenCalledTimes(1);
  expect(tasks.listScheduleJob("cron-fires")[0].count).toBe(1);

  vi.advanceTimersByTime(24 * 60 * 60 * 1000); // next day 01:00:00
  expect(action).toHaveBeenCalledTimes(2);
  expect(tasks.listScheduleJob("cron-fires")).toEqual([]);
  expect(fs.existsSync(storedFile("cron-fires", "t"))).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
