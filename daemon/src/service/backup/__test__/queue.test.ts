import { describe, expect, it, vi } from "vitest";
import { BackupQueue, Limiter, TaskCancelledError } from "../queue";

const deferred = () => Promise.withResolvers<void>();
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("queue", () => {
  it("runs one task at a time in the order of arrival", async () => {
    const queue = new BackupQueue();
    const gates = [deferred(), deferred(), deferred()];
    const started: number[] = [];
    const done = gates.map((gate, i) =>
      queue.add(`i${i}`, () => {
        started.push(i);
        return gate.promise;
      })
    );
    await tick();
    expect(started).toEqual([0]);
    expect(["i0", "i1", "i2", "i3"].map((v) => queue.position(v))).toEqual([0, 1, 2, undefined]);
    expect([queue.isRunning("i0"), queue.isRunning("i1")]).toEqual([true, false]);
    gates[0].resolve();
    await done[0];
    expect(queue.isActive("i0")).toBe(false);
    expect(started).toEqual([0, 1]);
    gates[1].reject(new Error("x"));
    await expect(done[1]).rejects.toThrow("x");
    expect(started).toEqual([0, 1, 2]);
    gates[2].resolve();
    await done[2];
  });

  it("allows one task per instance", async () => {
    const queue = new BackupQueue();
    const gate = deferred();
    const first = queue.add("a", () => gate.promise);
    await expect(queue.add("a", async () => {})).rejects.toThrow("already");
    gate.resolve();
    await first;
    await queue.add("a", async () => {});
  });

  it("never runs a task that was cancelled while queued", async () => {
    const queue = new BackupQueue();
    const gate = deferred();
    const first = queue.add("a", () => gate.promise);
    const run = vi.fn(async () => {});
    const second = queue.add("b", run);
    expect(queue.cancel("b")).toBe(true);
    await expect(second).rejects.toBeInstanceOf(TaskCancelledError);
    gate.resolve();
    await first;
    expect(run).not.toHaveBeenCalled();
    expect(queue.cancel("b")).toBe(false);
  });

  it("signals a running task and keeps its place until it ended", async () => {
    const queue = new BackupQueue();
    const gate = deferred();
    let signal!: AbortSignal;
    const first = queue.add("a", (v) => {
      signal = v;
      return gate.promise;
    });
    await tick();
    queue.cancel("a");
    expect(signal.aborted).toBe(true);
    expect(queue.isActive("a")).toBe(true);
    gate.resolve();
    await first;
  });

  it("limits the time in the queue, not the time of the task", async () => {
    const queue = new BackupQueue();
    const gate = deferred();
    const first = queue.add("a", () => gate.promise, { maxWaitMs: 5 });
    const second = queue.add("b", async () => {}, { maxWaitMs: 20 });
    await expect(second).rejects.toMatchObject({ code: "queueTimeout" });
    gate.resolve();
    await first;
  });

  it("closes: signals the running task, drops the rest, accepts nothing", async () => {
    const queue = new BackupQueue();
    const first = queue.add(
      "a",
      (signal) => new Promise((resolve) => signal.addEventListener("abort", resolve))
    );
    const second = queue.add("b", async () => {});
    second.catch(() => {});
    await tick();
    queue.close();
    await first;
    await expect(second).rejects.toBeInstanceOf(TaskCancelledError);
    await expect(queue.add("c", async () => {})).rejects.toBeInstanceOf(TaskCancelledError);
  });
});

it("limits parallel work and frees the slot after an error", async () => {
  const limiter = new Limiter(2);
  let running = 0;
  let most = 0;
  const work = async () => {
    most = Math.max(most, ++running);
    await tick();
    running--;
    throw new Error("x");
  };
  await Promise.allSettled(Array.from({ length: 7 }, () => limiter.run(work)));
  expect(most).toBe(2);
  expect(await limiter.run(async () => "ok")).toBe("ok");
});
