import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Boot behavior: stored schedule tasks are loaded when the subsystem module is
// imported, so the TaskConfig files must exist before the import. Each vitest
// file runs in its own forked process ("forks" pool), so this import is fresh.

vi.mock("../system_instance", () => ({ default: {} }));
vi.mock("../../entity/instance/instance", () => ({ default: class Instance {} }));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock("../log", () => ({ default: log }));

const cwd = process.cwd();
let tmpDir: string;
let taskDir: string;
let tasks: typeof import("../system_instance_control").default;
const before = new Map<string, Buffer>();
let bootWarnings: string[] = [];

const record = (instanceUuid: string, name: string, type: number, time: string, extra = {}) => ({
  instanceUuid,
  name,
  count: -1,
  time,
  type,
  actions: [],
  ...extra
});

const SEEDED: Record<string, unknown> = {
  "inst-a_hourly": record("inst-a", "hourly", 1, "3600"),
  "inst-a_weekly": record("inst-a", "weekly", 2, "8 19 14 * * 1,2,3"),
  "inst-b_once": record("inst-b", "once", 3, "5 4 13 25 12 *"),
  // invalid: over-long cron (the GHSA-r9w7-75q6-r884 attack shape)
  "inst-a_attack": record("inst-a", "attack", 2, `0 ${"*,".repeat(5000)}* * * * *`),
  // invalid: five fields
  "inst-b_short": record("inst-b", "short", 2, "0 0 12 * *"),
  // invalid: interval the timer cannot honour (would fire every millisecond)
  "inst-b_toolong": record("inst-b", "toolong", 1, "99999999"),
  // invalid AND in the legacy single-action format, which boot used to rewrite
  "inst-c_legacy": record("inst-c", "legacy", 2, "0 0 12 * * MON", {
    action: "command",
    payload: "say hi"
  })
};

beforeAll(async () => {
  vi.useFakeTimers();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-schedule-boot-"));
  taskDir = path.join(tmpDir, "data", "TaskConfig");
  fs.mkdirSync(taskDir, { recursive: true });
  for (const [file, content] of Object.entries(SEEDED)) {
    fs.writeFileSync(path.join(taskDir, `${file}.json`), JSON.stringify(content, null, 2));
  }
  // unreadable record: corrupt JSON
  fs.writeFileSync(path.join(taskDir, "inst-c_corrupt.json"), "{ not json");
  for (const file of fs.readdirSync(taskDir)) before.set(file, fs.readFileSync(path.join(taskDir, file)));

  process.chdir(tmpDir);
  tasks = (await import("../system_instance_control")).default;
  // Copied now: mock call history is cleared between tests.
  bootWarnings = log.warn.mock.calls.map(([message]) => String(message));
});

afterAll(() => {
  for (const uuid of ["inst-a", "inst-b", "inst-c"]) tasks.deleteInstanceAllTask(uuid);
  vi.useRealTimers();
  process.chdir(cwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

it("registers the valid stored tasks and finishes loading", () => {
  expect(tasks.listScheduleJob("inst-a").map((t) => t.name)).toEqual(["hourly", "weekly"]);
  expect(tasks.listScheduleJob("inst-b").map((t) => t.name)).toEqual(["once"]);
  expect(tasks.listScheduleJob("inst-c")).toEqual([]);
});

it("logs exactly one warning per skipped task, naming the instance and the task", () => {
  const messages = bootWarnings;
  expect(messages).toHaveLength(5);
  // Rendered through i18n, including the nested reason message.
  for (const m of messages) expect(m).not.toContain("TXT_CODE_");
  for (const [instance, name] of [
    ["inst-a", "attack"],
    ["inst-b", "short"],
    ["inst-b", "toolong"],
    ["inst-c", "legacy"]
  ]) {
    expect(messages.filter((m) => m.includes(instance) && m.includes(name))).toHaveLength(1);
  }
  // The corrupt file has no readable record, so the warning names the file.
  expect(messages.some((m) => m.includes("inst-c_corrupt"))).toBe(true);
});

it("keeps every stored file byte-for-byte, including the skipped ones", () => {
  const after = fs.readdirSync(taskDir).sort();
  expect(after).toEqual([...before.keys()].sort());
  for (const [file, content] of before) {
    expect(fs.readFileSync(path.join(taskDir, file)).equals(content), file).toBe(true);
  }
});

it("does not count skipped tasks against the per-instance limit", () => {
  // inst-b has one live task; seven more fit under the limit of eight.
  for (let i = 0; i < 7; i++) tasks.registerScheduleJob(record("inst-b", `extra${i}`, 1, "3600") as never);
  expect(tasks.listScheduleJob("inst-b")).toHaveLength(8);
});
