import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Only the modules with import-time side effects (timers, docker, logging) are
// mocked; InstanceSubsystem itself is the real one.
vi.mock("../log", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}));
vi.mock("../instance_trend", () => ({ instanceTrendService: {} }));
vi.mock("../system_instance_control", () => ({ default: {} }));
vi.mock("../takeover_container", () => ({ default: {} }));
vi.mock("../../entity/commands/dispatcher", () => ({ default: class FunctionDispatcher {} }));
vi.mock("../../entity/instance/instance", () => ({
  default: class Instance {},
  GLOBAL_INSTANCE_KEY: "__MCSM_GLOBAL_INSTANCE__",
  GLOBAL_INSTANCE_UUID_KEY: "global0001"
}));

const cwd = process.cwd();
let tmpDir: string;
let subsystem: typeof import("../system_instance").default;

beforeAll(async () => {
  // The constructor creates data/InstanceData under the working directory.
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-system-instance-test-"));
  process.chdir(tmpDir);
  subsystem = (await import("../system_instance")).default;
});

afterAll(() => {
  process.chdir(cwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => subsystem.instances.clear());

const add = (instanceUuid: string, nickname: string) =>
  subsystem.instances.set(instanceUuid, { instanceUuid, config: { nickname } } as any);

const nicknames = () => subsystem.getInstances().map((v) => v.config.nickname);
const uuids = () => subsystem.getInstances().map((v) => v.instanceUuid);

it.each([
  [["charlie", "alpha", "bravo"]],
  [["alpha", "bravo", "charlie"]],
  [["delta", "charlie", "bravo", "alpha"]],
  [["b", "B", "a", "A", "中文", "10", "9"]]
])("sorts the instances by nickname, ascending (%j)", (input) => {
  input.forEach((nickname, i) => add(`uuid-${i}`, nickname));
  // Same ordering as instance/select in Instance_router: plain string comparison.
  expect(nicknames()).toEqual([...input].sort());
});

it("keeps instances with the same nickname in insertion order", () => {
  add("first", "same");
  add("other", "alpha");
  add("second", "same");
  add("third", "same");
  expect(uuids()).toEqual(["other", "first", "second", "third"]);
});

it("leaves out the global instance", () => {
  add("global0001", "zzz");
  add("by-name", "__MCSM_GLOBAL_INSTANCE__");
  add("normal", "server");
  expect(uuids()).toEqual(["normal"]);
});
