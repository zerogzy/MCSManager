import { beforeEach, describe, expect, it } from "vitest";
import { useBackupLab, writeFiles } from "../../../../test/harness/backup";

const t = useBackupLab();
const { idle, ran } = t;

beforeEach(() => writeFiles(t.ws, { a: "a" }));

describe("scheduled backup", () => {
  it("waits for the end and records its trigger", async () => {
    await t.service.runScheduledBackup(t.uuid);
    expect((await t.service.status(t.instance)).backups).toMatchObject([{ trigger: "schedule" }]);
  });

  it("records a failure and does not throw", async () => {
    t.lab.storage!.result = "unreachable";
    await t.service.runScheduledBackup(t.uuid);
    expect((await t.service.status(t.instance)).lastFailure?.reason).toBe("storageUnreachable");
  });

  it("is skipped without a failure when it makes no sense", async () => {
    t.instance.status(-1);
    await t.service.runScheduledBackup(t.uuid);
    t.instance.status(0);
    t.lab.storage = undefined;
    await t.service.runScheduledBackup(t.uuid);
    await t.service.runScheduledBackup("deleted");
    expect((await t.service.status(t.instance)).lastFailure).toBeUndefined();
    expect(ran("backup")).toBe(0);
  });

  it("gives up after its time in the queue", async () => {
    t.service = t.lab.createService({ scheduleMaxWaitMs: 50 });
    const other = t.lab.addInstance(`${t.uuid}b`);
    const gate = Promise.withResolvers<void>();
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "backup") await gate.promise;
      return run();
    };
    await t.service.startBackup(other);
    await t.service.runScheduledBackup(t.uuid);
    expect((await t.service.status(t.instance)).lastFailure?.reason).toBe("queueTimeout");
    gate.resolve();
    await idle(other);
  });

  it.each([1, 2])("waits for an instance that is stopping or starting (%i)", async (state) => {
    t.instance.status(state);
    const done = t.service.runScheduledBackup(t.uuid);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.service.isActive(t.uuid)).toBe(false);
    t.instance.status(0);
    await done;
    expect((await t.service.status(t.instance)).backups).toHaveLength(1);
  });
});
