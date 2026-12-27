import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { answers, request, deleteUserInstances, log, warn } = vi.hoisted(() => ({
  answers: {} as Record<string, any[]>,
  request: vi.fn(),
  deleteUserInstances: vi.fn(),
  log: vi.fn(),
  warn: vi.fn()
}));

vi.mock("../../remote_service", () => ({ default: { getInstance: () => ({}) } }));
vi.mock("../../remote_command", () => ({
  default: class {
    request = request;
  }
}));
vi.mock("../../user_service", () => ({ default: { deleteUserInstances } }));
vi.mock("../../operation_logger", () => ({ operationLogger: { log } }));
vi.mock("../../log", () => ({ logger: { warn } }));

import { deleteInstances, POLL_INTERVAL_MS } from "../instance_deletion";

const A = { instanceUuid: "a", nickname: "Alpha" };
const B = { instanceUuid: "b", nickname: "Beta" };
const call = {
  daemonId: "n1",
  deleteFile: true,
  operator: { operator_ip: "1.2.3.4", operator_name: "admin" }
};
const removed = (...targets: { instanceUuid: string }[]) => ({
  instanceUuids: targets.map((v) => v.instanceUuid),
  instances: targets,
  purging: [],
  refused: []
});
const sent = (event: string) => request.mock.calls.filter(([name]) => name === event);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  request.mockImplementation(async (event: string) => {
    const next = answers[event].shift();
    if (next instanceof Error) throw next;
    return next;
  });
});

afterEach(() => vi.useRealTimers());

it("clears assignments and logs only after the backups are gone and the instance is removed", async () => {
  answers["instance/delete"] = [{ ...removed(B), purging: [A] }, removed(A)];
  answers["backup/purge_status"] = [
    { state: "running" },
    new Error("node unreachable"),
    { state: "done" }
  ];
  const result = await deleteInstances(call, ["a", "b"]);
  expect(result.purging).toEqual([A]);
  expect(deleteUserInstances.mock.calls).toEqual([
    [null, [{ instanceUuid: "b", daemonId: "n1" }], true]
  ]);
  expect(log).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
  expect(sent("instance/delete")).toHaveLength(1);
  expect(log).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
  expect(sent("instance/delete")[1][1]).toEqual({ instanceUuids: ["a"], deleteFile: true });
  expect(deleteUserInstances).toHaveBeenLastCalledWith(
    null,
    [{ instanceUuid: "a", daemonId: "n1" }],
    true
  );
  expect(log).toHaveBeenLastCalledWith(
    "instance_delete",
    { ...call.operator, daemon_id: "n1", instance_id: "a", instance_name: "Alpha" },
    "error"
  );
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps an instance the node refuses, and passes the reason on", async () => {
  const refused = [{ ...A, reason: "storageUnreachable" }];
  answers["instance/delete"] = [{ ...removed(B), refused }];
  const result = await deleteInstances(call, ["a", "b"]);
  expect(result.refused).toEqual(refused);
  expect(deleteUserInstances).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["the deletion of the backups fails", { state: "failed", reason: "storageUnreachable" }],
  ["the node restarted", { state: "none" }]
])("keeps the instance when %s", async (_, status) => {
  answers["instance/delete"] = [{ ...removed(), purging: [A] }];
  answers["backup/purge_status"] = [status];
  await deleteInstances(call, ["a"]);
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
  expect(sent("backup/purge_status")).toHaveLength(1);
  expect(sent("instance/delete")).toHaveLength(1);
  expect(deleteUserInstances).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
});

it("gives up when the node keeps refusing the second step", async () => {
  answers["instance/delete"] = [{ ...removed(), purging: [A] }];
  answers["backup/purge_status"] = [];
  request.mockImplementation(async (event: string) => {
    if (event === "backup/purge_status") return { state: "done" };
    const next = answers["instance/delete"].shift();
    if (!next) throw new Error("The instance is not stopped");
    return next;
  });
  await deleteInstances(call, ["a"]);
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 150);
  expect(sent("instance/delete")).toHaveLength(101);
  expect(vi.getTimerCount()).toBe(0);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(deleteUserInstances).not.toHaveBeenCalled();
});

it("reports a refused second step, and waits again for a changed storage", async () => {
  const refused = [{ ...A, reason: "storageUnreachable" }];
  answers["instance/delete"] = [
    { ...removed(), purging: [A] },
    { ...removed(), purging: [A] },
    { ...removed(), refused }
  ];
  answers["backup/purge_status"] = [{ state: "done" }, { state: "running" }, { state: "done" }];
  await deleteInstances(call, ["a"]);
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
  expect(sent("instance/delete")).toHaveLength(3);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("storageUnreachable"));
  expect(log).not.toHaveBeenCalled();
});

it("waits once for an instance that is deleted twice", async () => {
  answers["instance/delete"] = [
    { ...removed(), purging: [A] },
    { ...removed(), purging: [A] },
    removed(A)
  ];
  answers["backup/purge_status"] = [{ state: "done" }];
  await deleteInstances(call, ["a"]);
  await deleteInstances(call, ["a"]);
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
  expect(sent("backup/purge_status")).toHaveLength(1);
  expect(log).toHaveBeenCalledTimes(1);
});

it("understands an older node that answers without the new lists", async () => {
  answers["instance/delete"] = [{ instanceUuids: ["a"], instances: [A] }];
  expect(await deleteInstances(call, ["a"])).toEqual(removed(A));
  expect(log).toHaveBeenCalledTimes(1);
});
