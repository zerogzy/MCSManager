import fs from "fs-extra";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import type { ResticResult } from "../restic_runner";
import { until, useBackupLab, writeFiles } from "../../../../test/harness/backup";

const t = useBackupLab();
const { idle, backup, names, ran } = t;

describe("the list follows the storage", () => {
  const synced = (count: number) =>
    until(async () => (await t.service.status(t.instance)).backups.length === count);

  it("is rebuilt when the state file is lost", async () => {
    writeFiles(t.ws, { "p/a": "a", "p/b": "b" });
    await t.service.changeSettings(t.instance, { scope: { mode: "exclude", items: ["p/b"] } });
    const before = await backup();
    fs.removeSync(path.join(t.lab.dir, "data/InstanceBackup"));
    t.service = t.lab.createService();
    await synced(1);
    expect((await t.service.status(t.instance)).backups).toEqual(before.backups);
  });

  it("changes with the bucket and comes back", async () => {
    const first = t.lab.storage;
    const before = await backup();
    t.lab.storage = t.lab.makeStorage(`second${t.uuid}`);
    expect((await t.service.status(t.instance)).backups).toEqual([]);
    expect((await backup()).backups).toHaveLength(1);
    t.lab.storage = first;
    await synced(1);
    expect((await t.service.status(t.instance)).backups).toEqual(before.backups);
  });

  it("is not overwritten by a listing that waited while a backup ran", async () => {
    await backup();
    const others = ["b", "c"].map((v) => t.lab.addInstance(`${t.uuid}${v}`));
    for (const other of others) {
      writeFiles(other.absoluteCwdPath(), { a: "a" });
      await t.service.startBackup(other);
      await idle(other);
    }
    t.service = t.lab.createService();
    const turn = Promise.withResolvers<void>();
    const end = Promise.withResolvers<void>();
    let early = true;
    t.lab.intercept = async (options, run) => {
      const own = options.repository.url.endsWith(t.uuid);
      const command = options.args[4];
      if (command === "snapshots" && !own) await turn.promise;
      const result = await run();
      if (own && command === "backup") early = false;
      // Read before the new backup, answered after it is in the list.
      if (own && command === "snapshots" && early) await end.promise;
      return result;
    };
    // Both places for listings are taken, so the one of this instance waits.
    for (const other of others) await t.service.status(other);
    await until(() => ran("snapshots") >= 2);
    await t.service.status(t.instance);
    const run = t.lab.intercept;
    t.lab.intercept = async (options, real) => {
      if (options.args[4] === "backup") {
        turn.resolve();
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      return run(options, real);
    };
    await t.service.startBackup(t.instance);
    await until(() => !t.service.isActive(t.uuid));
    end.resolve();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await t.service.status(t.instance)).backups).toHaveLength(2);
  });

  it("is read by one query at a time, however often it is refreshed", async () => {
    await backup();
    t.service = t.lab.createService();
    const storage = t.lab.storage!;
    const test = vi.spyOn(storage, "test");
    const answer = Promise.withResolvers<void>();
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "snapshots") await answer.promise;
      return run();
    };
    const before = ran("snapshots");
    for (let i = 0; i < 20; i++) await t.service.status(t.instance, true);
    await until(() => ran("snapshots") > before);
    // The others neither wait for a turn nor get one when the first has ended.
    answer.resolve();
    await synced(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (let i = 0; i < 20; i++) await t.service.status(t.instance, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ran("snapshots")).toBe(before + 1);
    expect(test).toHaveBeenCalledTimes(1);
  });

  it("is read again by a later refresh, together with the connection", async () => {
    await backup();
    const storage = t.lab.storage!;
    const test = vi.spyOn(storage, "test");
    const before = ran("snapshots");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      for (const [seconds, size] of [
        [0, 1000],
        [4, 2000]
      ]) {
        clock.mockReturnValue(now + seconds * 1000);
        storage.usedBytes = async () => size;
        await t.service.status(t.instance, true);
        await until(async () => (await t.service.status(t.instance)).usedBytes === size);
      }
    } finally {
      clock.mockRestore();
    }
    expect(ran("snapshots")).toBe(before + 2);
    expect(test).toHaveBeenCalledTimes(2);
  });

  it("is read again after a deletion failed while the storage was away", async () => {
    await backup();
    const { backups } = await backup();
    t.lab.intercept = async (options, run) => {
      const result = await run();
      if (options.args[4] !== "forget") return result;
      // The backup is gone, but the answer does not arrive any more.
      t.lab.storage!.result = "unreachable";
      return { ...result, code: 1, stderr: "connection reset" };
    };
    await t.service.startDelete(t.instance, backups[1].id);
    await idle();
    expect((await t.service.status(t.instance)).backups).toHaveLength(2);

    t.lab.intercept = undefined;
    t.lab.storage!.result = "ok";
    // Without a refresh, once the cached connection test is too old.
    await synced(1);
    expect((await t.service.status(t.instance)).backups).toEqual([backups[0]]);
  });

  it("is read again after a deletion whose list could not be read", async () => {
    await backup();
    const { backups } = await backup();
    let deleted = false;
    t.lab.intercept = async (options, run) => {
      if (deleted && options.args[4] === "snapshots") {
        return { code: 1, stderr: "broken", cancelled: false, stalled: false };
      }
      const result = await run();
      if (options.args[4] === "forget") deleted = true;
      return result;
    };
    await t.service.startDelete(t.instance, backups[1].id);
    await until(() => !t.service.isActive(t.uuid));
    t.lab.intercept = undefined;
    await synced(1);
  });

  it("shows a new backup although the list could not be read right after it", async () => {
    await backup();
    let made = false;
    t.lab.intercept = async (options, run) => {
      if (made && options.args[4] === "snapshots") {
        return { code: 1, stderr: "broken", cancelled: false, stalled: false };
      }
      const result = await run();
      if (options.args[4] === "backup") made = true;
      return result;
    };
    await t.service.startBackup(t.instance);
    await until(() => !t.service.isActive(t.uuid));
    t.lab.intercept = undefined;
    await synced(2);
    expect((await t.service.status(t.instance)).lastFailure).toBeUndefined();
  });

  const BROKEN: ResticResult = { code: 1, stderr: "broken", cancelled: false, stalled: false };
  /** Lets listings fail once restic has made the next backup. */
  const failListingAfterBackup = () => {
    let made = false;
    t.lab.intercept = async (options, run) => {
      if (made && options.args[4] === "snapshots") return BROKEN;
      const result = await run();
      if (options.args[4] === "backup") made = true;
      return result;
    };
  };
  const failCounting = () => {
    const storage = t.lab.storage!;
    const { usedBytes } = storage;
    storage.usedBytes = async () => {
      throw new Error("The operation was aborted due to timeout");
    };
    return () => void (storage.usedBytes = usedBytes);
  };
  /** Runs a backup and returns the first status without a task, like the page sees it. */
  const firstStatusAfterBackup = async () => {
    writeFiles(t.ws, { a: "a", "b/c": "content" });
    await t.service.startBackup(t.instance);
    await until(() => !t.service.isActive(t.uuid));
    return t.service.status(t.instance);
  };
  const settled = () => until(async () => !(await t.service.status(t.instance)).reading);

  it("has the first backup at once when it cannot be read again", async () => {
    failListingAfterBackup();
    const first = await firstStatusAfterBackup();
    expect(first.task).toBeUndefined();
    expect(first.lastFailure).toBeUndefined();
    expect(first.backups).toHaveLength(1);
    expect(first.backups[0]).toMatchObject({ trigger: "manual", files: 2, size: 8 });
    expect(first.usedBytes).toBeGreaterThan(0);
    expect(first).toMatchObject({ leftover: false, reading: true });

    // What restic reported is exactly what the storage holds.
    t.lab.intercept = undefined;
    await settled();
    await t.service.status(t.instance, true);
    await settled();
    const { backups, usedBytes } = await t.service.status(t.instance);
    expect(backups).toEqual(first.backups);
    expect(usedBytes).toBe(await t.lab.storage!.usedBytes(t.uuid));
  });

  it("has a new backup at once when the space cannot be counted", async () => {
    const before = await backup();
    let restore = () => {};
    t.lab.intercept = async (options, run) => {
      const result = await run();
      if (options.args[4] === "backup") restore = failCounting();
      return result;
    };
    const first = await firstStatusAfterBackup();
    expect(first.lastFailure).toBeUndefined();
    expect(first.leftover).toBe(false);
    expect(first.backups).toHaveLength(2);
    expect(first.backups[1]).toEqual(before.backups[0]);
    expect(first.usedBytes).toBeGreaterThan(before.usedBytes);

    restore();
    const real = await t.lab.storage!.usedBytes(t.uuid);
    await settled();
    // Without a task: a refresh of the page is enough.
    await t.service.status(t.instance, true);
    await until(async () => (await t.service.status(t.instance)).usedBytes === real);
  });

  it.each([
    ["", 8],
    ["", 1],
    ["list", 8],
    ["space", 8]
  ] as const)("replaces the row of the task by the new backup (failing: %j, keep %i)", async (failing, keep) => {
    await t.service.changeSettings(t.instance, { keep });
    const [old] = (await backup()).backups;
    const storage = t.lab.storage!;
    const { usedBytes } = storage;
    const counted = Promise.withResolvers<void>();
    let made = false;
    t.lab.intercept = async (options, run) => {
      if (made && failing === "list" && options.args[4] === "snapshots") {
        await counted.promise;
        return BROKEN;
      }
      const result = await run();
      if (options.args[4] === "backup") made = true;
      return result;
    };
    storage.usedBytes = async (uuid) => {
      if (made) await counted.promise;
      if (made && failing === "space") throw new Error("The operation was aborted due to timeout");
      return usedBytes(uuid);
    };

    await t.service.startBackup(t.instance);
    let status = await t.service.status(t.instance);
    let cleanups = 0;
    while (status.task) {
      // The old one can go before the task ends, the new one never shows next to its row.
      expect(status.backups.filter((v) => v.id !== old.id)).toEqual([]);
      if (status.task.phase === "cleanup" && ++cleanups === 5) {
        // It is safe on the disk all the same.
        const store = path.join(t.lab.dir, `data/InstanceBackup/${t.uuid}.json`);
        expect(fs.readJsonSync(store).backups).toHaveLength(2);
        counted.resolve();
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      status = await t.service.status(t.instance);
    }
    expect(cleanups).toBeGreaterThanOrEqual(5);
    expect(status.lastFailure).toBeUndefined();
    expect(status.backups).toHaveLength(keep === 1 ? 1 : 2);
    expect(status.backups[0].id).not.toBe(old.id);
  });

  it("does not prune after a list or a space that could not be read", async () => {
    failListingAfterBackup();
    await firstStatusAfterBackup();
    t.lab.intercept = undefined;
    await settled();
    const restore = failCounting();
    await backup();
    restore();
    await backup();
    expect(ran("prune") + ran("forget")).toBe(0);
  });

  it("still removes surplus backups when the space cannot be counted", async () => {
    await t.service.changeSettings(t.instance, { keep: 1 });
    await backup();
    failCounting();
    const status = await firstStatusAfterBackup();
    expect(status.backups).toHaveLength(1);
    expect(status.leftover).toBe(false);
    expect(ran("forget")).toBe(1);
  });

  it("is kept when only the space cannot be counted, also without a state file", async () => {
    const { backups, usedBytes } = await backup();
    fs.removeSync(path.join(t.lab.dir, "data/InstanceBackup"));
    t.service = t.lab.createService();
    const restore = failCounting();
    await synced(1);
    expect(await t.service.status(t.instance)).toMatchObject({ backups, usedBytes: 0 });

    // The limit needs the space, so the next backup counts it before anything else.
    await t.service.startBackup(t.instance);
    await until(() => !t.service.isActive(t.uuid));
    expect(ran("backup")).toBe(1);
    restore();
    await t.service.status(t.instance, true);
    await until(async () => (await t.service.status(t.instance)).usedBytes === usedBytes);
  });

  it("is marked as being read until that succeeded or failed", async () => {
    await backup();
    expect((await t.service.status(t.instance)).reading).toBe(false);
    t.service = t.lab.createService();
    t.lab.intercept = async () => BROKEN;
    const before = ran("snapshots");
    expect((await t.service.status(t.instance)).reading).toBe(true);
    await settled();
    // The next polls do not start all over again at once.
    expect((await t.service.status(t.instance)).reading).toBe(false);
    expect(ran("snapshots")).toBe(before + 1);

    t.lab.intercept = undefined;
    expect((await t.service.status(t.instance, true)).reading).toBe(true);
    await settled();
    expect(ran("snapshots")).toBe(before + 2);
    expect((await t.service.status(t.instance)).backups).toHaveLength(1);
  });

  it("does not record a failure when a request to the storage is cancelled", async () => {
    const storage = t.lab.storage!;
    const asked = Promise.withResolvers<void>();
    storage.hasRepository = (_uuid: string, signal?: AbortSignal) =>
      new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
        asked.resolve();
      });
    writeFiles(t.ws, { a: "a" });
    await t.service.startBackup(t.instance);
    await asked.promise;
    t.service.cancel(t.instance);
    await until(() => !t.service.isActive(t.uuid));
    expect((await t.service.status(t.instance)).lastFailure).toBeUndefined();
  });

  it("does not count a backup that a crash interrupted", async () => {
    await backup();
    const store = path.join(t.lab.dir, `data/InstanceBackup/${t.uuid}.json`);
    // The snapshot was written, but the daemon died before it recorded that.
    t.lab.intercept = async (options, run) => {
      const result = await run();
      if (options.args[4] === "backup") fs.copySync(store, `${store}.crashed`);
      return result;
    };
    await backup();
    fs.moveSync(`${store}.crashed`, store, { overwrite: true });
    t.lab.intercept = undefined;

    t.service = t.lab.createService();
    t.service.recover();
    const status = await t.service.status(t.instance);
    expect(status.lastFailure?.reason).toBe("nodeRestarted");
    await synced(1);
    const after = await backup();
    expect(after.backups).toHaveLength(2);
    expect(after.lastFailure).toBeUndefined();
    expect(fs.readdirSync(path.join(t.lab.storage!.folder(t.uuid), "snapshots"))).toHaveLength(2);
  });

  it("ends the running task at shutdown and records it at the next start", async () => {
    t.lab.intercept = async (options, run) => {
      if (options.args[4] === "backup") void t.service.shutdown();
      return run();
    };
    writeFiles(t.ws, { a: "a" });
    await t.service.startBackup(t.instance);
    await until(() => !t.service.isActive(t.uuid));
    await t.service.shutdown();
    await expect(t.service.startBackup(t.instance)).rejects.toMatchObject({ code: "shuttingDown" });
    t.lab.intercept = undefined;
    t.service = t.lab.createService();
    t.service.recover();
    expect((await t.service.status(t.instance)).lastFailure?.reason).toBe("nodeRestarted");
    expect((await backup()).backups).toHaveLength(1);
  });
});

describe("browsing", () => {
  it("lists nested folders, special names and pages, folders first", async () => {
    const many = Array.from({ length: 120 }, (_, i) => `many/f${String(i).padStart(3, "0")}`);
    writeFiles(t.ws, Object.fromEntries(many.map((v) => [v, "x"])));
    writeFiles(t.ws, { "many/zdir/in": "1", "mods/[1.20.1] jei.jar": "j", "中文 目录/a'b": "q" });
    const [entry] = (await backup()).backups;
    const list = (folder: string, page = 1) =>
      t.service.listFiles(t.instance, entry.id, folder, page);

    const first = await list("many");
    expect(first).toMatchObject({ total: 121, pageSize: 100 });
    expect(first.items).toHaveLength(100);
    expect(first.items[0]).toMatchObject({ name: "zdir", type: "dir" });
    const calls = ran("ls");
    const second = await list("many", 2);
    expect(second.items).toHaveLength(21);
    expect(second.items.at(-1)).toMatchObject({ name: "f119", type: "file", size: 1 });
    expect(ran("ls")).toBe(calls);

    expect(await names(entry.id, "many/zdir")).toEqual(["in"]);
    expect(await names(entry.id, "mods")).toEqual(["[1.20.1] jei.jar"]);
    expect(await names(entry.id, "中文 目录")).toEqual(["a'b"]);
    await expect(list("../x")).rejects.toMatchObject({ code: "invalidPath" });
  });

  it("works while a deletion runs", async () => {
    await backup();
    const { backups } = await backup();
    let listed: string[] | undefined;
    const recorded: number[] = [];
    const store = path.join(t.lab.dir, `data/InstanceBackup/${t.uuid}.json`);
    const pid = () => fs.readJsonSync(store).operation.pid;
    writeFiles(t.ws, { a: "a" });
    t.lab.intercept = async (options, run) => {
      if (options.args[4] !== "forget") return run();
      // The next start of the daemon has to find this process, not the listing.
      options.onSpawn?.(4711);
      recorded.push(pid());
      listed = await names(backups[0].id);
      recorded.push(pid());
      return run();
    };
    await t.service.startDelete(t.instance, backups[1].id);
    await idle();
    expect(listed).toEqual(["default"]);
    expect(recorded).toEqual([4711, 4711]);
  });
});
