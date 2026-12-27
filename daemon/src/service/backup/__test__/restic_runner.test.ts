import { spawnSync } from "child_process";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RESTIC_PATH } from "../../../const";
import { maskSecrets, parseItemErrors, ResticRunner, type ResticProgress } from "../restic_runner";

// Starting processes is slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000 });

const FAKE = path.resolve("test/fixtures/fake_restic.mjs");
let dir: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-runner-"));
  fs.chmodSync(RESTIC_PATH, 0o755);
});
afterAll(() => fs.removeSync(dir));

const repository = {
  url: "unused",
  env: { AWS_ACCESS_KEY_ID: "ACCESS", AWS_SECRET_ACCESS_KEY: "SECRET" }
};
const fake = (limits = {}) =>
  new ResticRunner({
    command: [process.execPath, FAKE],
    cacheDir: path.join(dir, "cache"),
    ...limits
  });

describe("process handling", () => {
  it("passes an explicit environment", async () => {
    process.env.RESTIC_PASSWORD = "foreign";
    process.env.MCSM_TEST_FOREIGN = "foreign";
    let env: any;
    await fake().run({ repository, args: ["env"], onMessage: (m) => (env = m.env) });
    delete process.env.RESTIC_PASSWORD;
    delete process.env.MCSM_TEST_FOREIGN;
    expect(env).toMatchObject({
      ...repository.env,
      RESTIC_REPOSITORY: "unused",
      RESTIC_CACHE_DIR: path.join(dir, "cache")
    });
    expect(env.RESTIC_PASSWORD).toBeUndefined();
    expect(env.MCSM_TEST_FOREIGN).toBeUndefined();
    expect(process.env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it.each([0, 1, 3, 10, 11])("returns the exit code %i", async (code) => {
    const result = await fake().run({ repository, args: ["exit", String(code)] });
    expect(result).toMatchObject({ code, cancelled: false, stalled: false });
    expect(maskSecrets(result.stderr, ["SECRET"])).toContain("something with *** happened");
  });

  it("keeps only the end of a long error output", async () => {
    const { stderr } = await fake().run({ repository, args: ["stderr"] });
    expect(stderr).toHaveLength(64 * 1024);
    expect(stderr.endsWith("END")).toBe(true);
  });

  it("ends a process whose counters stand still", async () => {
    const result = await fake({ stallMs: 500 }).run({ repository, args: ["stall"] });
    expect(result).toMatchObject({ stalled: true, cancelled: false });
    expect(result.code).not.toBe(0);
  });

  it("does not end a slow process that moves", async () => {
    const progress: number[] = [];
    const result = await fake({ stallMs: 5000 }).run({
      repository,
      args: ["steady"],
      onProgress: (p) => progress.push(p.bytesDone!)
    });
    expect(result).toMatchObject({ code: 0, stalled: false });
    expect(progress).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("ends a prune whose counters stand still while its elapsed time moves", async () => {
    // Ends by itself when the limit does not work, so the test fails and does not hang.
    const result = await fake({ stallMs: 1000 }).run({
      repository,
      args: ["prune-stall"],
      signal: AbortSignal.timeout(20_000)
    });
    expect(result).toMatchObject({ stalled: true, cancelled: false });
  });

  it("does not end a slow prune that moves", async () => {
    const progress: number[] = [];
    const result = await fake({ stallMs: 5000 }).run({
      repository,
      args: ["prune-steady"],
      onProgress: (p) => progress.push(p.percent!)
    });
    expect(result).toMatchObject({ code: 0, stalled: false });
    expect(progress).toEqual([1, 2, 3, 4, 5, 6].map((v) => v / 6));
  });

  it("reports files and bytes, and 0 for the counters restic leaves out", async () => {
    const progress: ResticProgress[] = [];
    await fake().run({ repository, args: ["counters"], onProgress: (p) => progress.push(p) });
    const total = { totalFiles: 4, totalBytes: 100 };
    expect(progress).toEqual([
      { percent: undefined, filesDone: 0, bytesDone: 0 },
      { percent: 0, filesDone: 0, bytesDone: 0, ...total },
      { percent: 0.5, filesDone: 2, bytesDone: 50, ...total },
      { percent: 0.75, filesDone: 3, bytesDone: 75, ...total }
    ]);
  });

  it.each(["stall", "deaf"])("cancels a running process (%s)", async (mode) => {
    const abort = new AbortController();
    let pid = 0;
    const done = fake({ killGraceMs: 300 }).run({
      repository,
      args: [mode],
      signal: abort.signal,
      onSpawn: (v) => (pid = v),
      onProgress: () => abort.abort()
    });
    expect(await done).toMatchObject({ cancelled: true, stalled: false });
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("does not start when it is already cancelled", async () => {
    const result = await fake().run({
      repository,
      args: ["env"],
      signal: AbortSignal.abort(),
      onSpawn: () => expect.unreachable()
    });
    expect(result.cancelled).toBe(true);
  });

  it("reports a binary that cannot be started", async () => {
    const runner = new ResticRunner({ command: [path.join(dir, "none")], cacheDir: dir });
    const result = await runner.run({ repository, args: [] });
    expect(result.code).not.toBe(0);
    expect(result.stderr).not.toBe("");
  });

  it.runIf(process.platform === "linux" && process.getuid?.() === 0)(
    "reads nothing outside of the workspace when a folder becomes a link meanwhile",
    async () => {
      const work = path.join(dir, "links");
      const root = path.join(work, "it's a \"root\"");
      const outside = path.join(work, "outside");
      fs.outputFileSync(path.join(outside, "file"), "SECRET");
      fs.outputFileSync(path.join(root, "own"), "own");
      // As if it had been a folder when the scope was checked.
      fs.symlinkSync(outside, path.join(root, "folder"));
      const unavoidable = vi.fn();
      const runner = new ResticRunner({
        command: [RESTIC_PATH],
        cacheDir: path.join(work, "cache"),
        onLinksUnavoidable: unavoidable
      });
      const local = { url: path.join(work, "repository"), env: {} };
      const run = (args: string[], options = {}) =>
        runner.run({ repository: local, args, ...options });
      await run(["init"]);
      const select = (items: string[], noLinks: boolean) =>
        run(["backup", "--files-from-raw", "-"], {
          cwd: root,
          noLinks,
          stdin: Buffer.from(items.map((item) => `${item}\0`).join(""))
        });
      // This is what happens without the protection.
      expect((await select(["folder/file"], false)).code).toBe(0);
      expect((await select(["folder/file"], true)).code).not.toBe(0);
      expect((await select(["own", "folder"], true)).code).toBe(0);
      expect(unavoidable).not.toHaveBeenCalled();

      const nodes: any[] = [];
      await run(["ls", "--json", "latest"], { onMessage: (v: any) => nodes.push(v) });
      const types = nodes.filter((v) => v.path).map((v) => [v.path, v.type]);
      expect(types.sort()).toEqual([
        ["/folder", "symlink"],
        ["/own", "file"]
      ]);
      expect(fs.readFileSync("/proc/self/mountinfo", "utf-8")).not.toContain(work);
    }
  );

  it.runIf(process.platform === "linux")("runs with a lower priority", async () => {
    let priority = 0;
    const abort = new AbortController();
    let pid = 0;
    await fake().run({
      repository,
      args: ["stall"],
      signal: abort.signal,
      onSpawn: (v) => (pid = v),
      onProgress: () => {
        priority = os.getPriority(pid);
        abort.abort();
      }
    });
    expect(priority).toBe(10);
  });
});

it("masks keys in plain and URL-encoded form", () => {
  expect(maskSecrets("a/b+c a%2Fb%2Bc", ["a/b+c", ""])).toBe("*** ***");
});

it("reads the files named in error lines", () => {
  const line = (item: string) =>
    JSON.stringify({ message_type: "error", error: { message: "denied" }, item });
  expect(parseItemErrors(`${line("/a")}\nwarning: x\n${line("/b c")}\n{broken`)).toEqual([
    { item: "/a", message: "denied" },
    { item: "/b c", message: "denied" }
  ]);
});

it("runs the real binary: init, backup, list and prune", async () => {
  const runner = new ResticRunner({ command: [RESTIC_PATH], cacheDir: path.join(dir, "cache") });
  const repo = { url: path.join(dir, "repo"), env: {} };
  const work = path.join(dir, "work");
  fs.outputFileSync(path.join(work, "world/level.dat"), "data");
  const run = async (args: string[], cwd?: string) => {
    const messages: any[] = [];
    const result = await runner.run({
      repository: repo,
      args,
      cwd,
      onMessage: (m) => messages.push(m)
    });
    return { ...result, messages };
  };
  expect((await run(["cat", "config"])).code).toBe(10);
  expect((await run(["init", "--json"])).code).toBe(0);
  const backup = await run(["backup", "--json", "."], work);
  expect(backup.code).toBe(0);
  const summary = backup.messages.find((m) => m.message_type === "summary");
  const list = await run(["snapshots", "--json"]);
  expect(list.messages[0].map((v: any) => v.id)).toEqual([summary.snapshot_id]);
  expect((await run(["forget", summary.snapshot_id, "--prune", "--max-unused", "0"])).code).toBe(0);
  expect((await run(["snapshots", "--json"])).messages[0]).toEqual([]);
}, 120_000);

it("keeps the storage keys out of the daemon and instance environment", async () => {
  // Instance processes inherit process.env (instance.ts, generateEnv).
  await fake().run({ repository, args: ["exit", "0"] });
  const child = spawnSync(process.execPath, ["-p", "JSON.stringify(process.env)"], {
    env: process.env,
    encoding: "utf-8"
  });
  expect(child.stdout).not.toContain("SECRET");
  expect(child.stdout).not.toContain("AWS_ACCESS_KEY_ID");
});
