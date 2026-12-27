import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Both stores write below data/, which is derived from the working directory.

const logged = vi.hoisted(() => [] as string[]);
vi.mock("../../log", () => {
  const f = (...args: any[]) => void logged.push(args.join(" "));
  return { default: { info: f, warn: f, error: f, debug: f } };
});

const originalCwd = process.cwd();
let dir: string;
let state: typeof import("../state_store");
let storage: typeof import("../storage");

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-state-"));
  process.chdir(dir);
  state = await import("../state_store");
  storage = await import("../storage");
});
beforeEach(() => fs.emptyDirSync(dir));
afterAll(() => {
  process.chdir(originalCwd);
  fs.removeSync(dir);
});

describe("instance state", () => {
  const file = () => path.join(dir, "data/InstanceBackup/abc.json");

  it("gives the defaults, also for a stored limit of 0", () => {
    const store = new state.InstanceBackupStore();
    expect(state.effectiveSettings(store.get("abc"))).toEqual({
      scope: { mode: "all", items: [] },
      keep: 8,
      limitGb: 50,
      limitBytes: 50 * 1024 ** 3
    });
    store.update("abc", (v) => void (v.limitGb = 0));
    expect(state.effectiveSettings(store.get("abc")).limitGb).toBe(50);
  });

  it("survives a restart", () => {
    const change = (v: any) => {
      v.keep = 3;
      v.unfinished = [{ time: 1, areas: [{ include: [""], exclude: [] }] }];
      v.operation = { kind: "restore", id: "x", pid: 5 };
    };
    const before = new state.InstanceBackupStore().update("abc", change);
    const store = new state.InstanceBackupStore();
    expect({ ...store.get("abc") }).toEqual({ ...before });
    expect(store.list()).toEqual(["abc"]);
  });

  it("does not change the state when it cannot be written", () => {
    const store = new state.InstanceBackupStore();
    store.update("abc", (v) => void (v.keep = 3));
    expect(() =>
      store.update("abc", (v) => {
        v.keep = 4;
        throw new Error("x");
      })
    ).toThrow("x");
    expect(store.get("abc").keep).toBe(3);
  });

  it.each(["{broken", "null", '{"backups":"x"}', ""])(
    "falls back to the defaults for a damaged file: %j",
    (content) => {
      fs.outputFileSync(file(), content);
      const damaged = new state.InstanceBackupStore().get("abc");
      expect(damaged.keep).toBe(8);
      expect(damaged.backups).toEqual([]);
      // The storage may still hold backups, so a deletion has to look.
      expect(damaged.dataLocations).toEqual(["*"]);
    }
  );

  it("removes the file", () => {
    const store = new state.InstanceBackupStore();
    store.update("abc", (v) => void (v.keep = 3));
    store.remove("abc");
    expect(fs.existsSync(file())).toBe(false);
    expect(store.get("abc").keep).toBe(8);
    store.remove("never-stored");
  });
});

describe("storage settings", () => {
  const settings = {
    endpoint: "http://192.168.1.10:9000/",
    bucket: "mcsm",
    prefix: "/backups/",
    accessKey: "ACCESSKEY1",
    secretKey: "SECRETKEY1"
  };
  const file = () => path.join(dir, "data/BackupStorage/storage.json");

  it("starts without a storage", async () => {
    const store = new storage.BackupStorageStore();
    expect(store.current).toBeUndefined();
    expect(await store.test()).toBe("notConfigured");
  });

  it("replaces everything, keeps it across a restart and clears it", () => {
    const store = new storage.BackupStorageStore();
    store.replace(settings);
    store.replace({ ...settings, bucket: "other", prefix: "" });
    expect(store.current?.location).toBe("other");

    store.replace(settings);
    const restarted = new storage.BackupStorageStore();
    expect(restarted.current?.location).toBe("mcsm/backups");
    expect(restarted.current?.repository("abc")).toEqual({
      url: "s3:http://192.168.1.10:9000/mcsm/backups/abc",
      env: { AWS_ACCESS_KEY_ID: "ACCESSKEY1", AWS_SECRET_ACCESS_KEY: "SECRETKEY1" }
    });

    restarted.replace({});
    expect(restarted.current).toBeUndefined();
    expect(new storage.BackupStorageStore().current).toBeUndefined();
    expect(fs.readFileSync(file(), "utf-8")).not.toContain("SECRETKEY1");
  });

  it("refuses incomplete settings and keeps the previous ones", () => {
    const store = new storage.BackupStorageStore();
    store.replace(settings);
    expect(() => store.replace({ ...settings, bucket: "" })).toThrow();
    expect(store.current?.location).toBe("mcsm/backups");
    expect(new storage.BackupStorageStore().current?.location).toBe("mcsm/backups");
  });

  it("ignores a damaged file", () => {
    fs.outputFileSync(file(), '{"endpoint":5}');
    expect(new storage.BackupStorageStore().current).toBeUndefined();
  });

  it.runIf(process.platform === "linux")("is readable by its owner only", () => {
    fs.outputFileSync(file(), "{}");
    fs.chmodSync(file(), 0o644);
    new storage.BackupStorageStore().replace(settings);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });

  it("never logs a key", async () => {
    const store = new storage.BackupStorageStore();
    store.replace(settings);
    await store.test({ ...settings, endpoint: "http://127.0.0.1:1" });
    await expect(store.test({ ...settings, bucket: "!" })).rejects.not.toThrow(/KEY1/);
    expect(logged.join("\n")).not.toMatch(/ACCESSKEY1|SECRETKEY1/);
  });
});
