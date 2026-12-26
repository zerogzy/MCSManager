import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, execSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { signRequest } from "../../../../daemon/src/service/backup/s3_client";
import {
  adm,
  appPath,
  assignToU1,
  createInstance,
  di,
  getStatusOf,
  openOf,
  requestPanel,
  RUNNING,
  setSetting,
  setupSecurityWorld,
  STOPPED,
  u1,
  u2,
  waitFor,
  world
} from "../lib";
import { groupKill, spawnApp } from "../lib/process";

// Instance backups against a real S3 server (rustfs in a container), driven
// through the panel. Linux with Docker only, like the docker suite: without it
// every test is shown as skipped.
//
// `docker pause` makes the storage unreachable, and also holds a running task at
// a known point, so the daemon can be killed in the middle of it.

const RUSTFS_IMAGE = "rustfs/rustfs:1.0.7";
const CONTAINER = `mcsm-it-rustfs-${process.pid}`;
const BUCKET = "mcsm-it";
const ACCESS_KEY = `it-access-${randomUUID().slice(0, 8)}`;
const SECRET_KEY = `it-secret-${randomUUID()}`;

function detectDocker(): boolean {
  if (process.platform !== "linux") return false;
  try {
    execSync("docker info", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const dockerOk = detectDocker();
const dockerIt = dockerOk ? it : it.skip;

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf-8" }).trim();
let paused = false;
const pauseStorage = () => {
  docker("pause", CONTAINER);
  paused = true;
};
const resumeStorage = () => {
  if (paused) docker("unpause", CONTAINER);
  paused = false;
};

let endpoint = "";
let uuid = "";
let restartedDaemon: ChildProcess | undefined;
let daemonPid = 0;

type Session = { cookie: string; token: string };
type Method = "GET" | "POST" | "PUT" | "DELETE";

const backupApi = (
  method: Method,
  route: string,
  { session = adm(), query = {}, body }: { session?: Session; query?: object; body?: unknown } = {}
) =>
  requestPanel({
    method,
    path: `/protected_backup${route}`,
    ...session,
    query: { daemonId: di(), uuid, ...query },
    body
  });

const storageApi = (method: Method, route: string, body?: unknown, session: Session = adm()) =>
  requestPanel({ method, path: `/backup/storage${route}`, ...session, body, timeout: 30000 });

async function status(query: object = {}): Promise<IBackupStatus> {
  const r = await backupApi("GET", "/status", { query });
  expect(r.httpStatus, JSON.stringify(r.raw).slice(0, 300)).toBe(200);
  return r.data;
}

/** Waits for the end of the task of the instance and returns the state after it. */
async function settled(): Promise<IBackupStatus> {
  let last: IBackupStatus | undefined;
  await waitFor(async () => !(last = await status()).task, {
    timeout: 120000,
    interval: 300,
    msg: "backup task ends"
  });
  return last!;
}

const accepted = (r: { data: any; raw: unknown }) =>
  expect(r.data, JSON.stringify(r.raw).slice(0, 300)).toMatchObject({
    accepted: true
  });
const refused = (r: { data: any }, code: string) =>
  expect(r.data).toMatchObject({ accepted: false, code });

async function backUp(): Promise<IBackupEntry> {
  accepted(await backupApi("POST", "/"));
  const after = await settled();
  expect(after.lastFailure).toBeUndefined();
  return after.backups[0];
}

const restore = (backupId: string, items: string[] = [], mode = "exact", session = adm()) =>
  backupApi("POST", "/restore", { session, body: { backupId, mode, items } });

const daemonDir = () => path.join(world.workDir, "daemon");
const file = (name: string, id = uuid) => path.join(daemonDir(), "data/InstanceData", id, name);
const write = (name: string, content: string | Buffer, id = uuid) => {
  fs.mkdirSync(path.dirname(file(name, id)), { recursive: true });
  fs.writeFileSync(file(name, id), content);
};
const read = (name: string) => fs.readFileSync(file(name), "utf-8");

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** IDs of the running processes whose command line contains the text. */
const processesWith = (text: string) =>
  fs
    .readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8").includes(text);
      } catch {
        return false;
      }
    })
    .map(Number);
const resticProcesses = () => processesWith(path.join(daemonDir(), "lib/restic_"));

/** Kills only the daemon process, as a crash would, and starts it again. */
async function crashDaemon(whileDown: () => void) {
  process.kill(daemonPid, "SIGKILL");
  await waitFor(() => !isAlive(daemonPid), { timeout: 10000, msg: "daemon is gone" });
  whileDown();
  const daemon = spawnApp({
    app: appPath(world.workDir, "daemon"),
    cwd: daemonDir(),
    logFile: path.join(world.workDir, "daemon-restarted.log")
  });
  restartedDaemon = daemon;
  daemonPid = daemon.pid!;
  await waitFor(
    async () => {
      const r = await backupApi("GET", "/status").catch(() => undefined);
      return r?.httpStatus === 200 && r.data?.accepted !== false && r.data?.storage === "ok";
    },
    { timeout: 90000, interval: 1000, msg: "restarted daemon answers with a storage" }
  );
}

/** Waits until restic transfers data for the task, then stops the storage. */
async function holdRunningTask(kind: IBackupTask["kind"]) {
  await waitFor(
    async () => {
      const { task } = await status();
      if (!task) throw new Error(`the ${kind} ended before it could be held`);
      return task.kind === kind && task.phase === "running";
    },
    { timeout: 30000, interval: 30, msg: `${kind} is running` }
  );
  pauseStorage();
  expect((await status()).task?.kind).toBe(kind);
}

async function deleteInstances(uuids: string[]) {
  const r = await requestPanel({
    method: "DELETE",
    path: "/instance",
    ...adm(),
    query: { daemonId: di() },
    body: { uuids, deleteFile: true },
    timeout: 30000
  });
  expect(r.httpStatus, JSON.stringify(r.raw).slice(0, 300)).toBe(200);
  return r.data;
}

const exists = async (id: string) => {
  const r = await requestPanel({
    method: "GET",
    path: "/instance",
    ...adm(),
    query: { daemonId: di(), uuid: id }
  });
  return r.httpStatus === 200;
};

/** Object names below the folder of an instance, read from the S3 server itself. */
async function storedObjects(id: string): Promise<string[]> {
  const url = new URL(
    `${endpoint}/${BUCKET}?list-type=2&prefix=${encodeURIComponent(`it/${id}/`)}`
  );
  const headers = signRequest({ method: "GET", url, accessKey: ACCESS_KEY, secretKey: SECRET_KEY });
  const r = await fetch(url, { headers });
  expect(r.status).toBe(200);
  return [...(await r.text()).matchAll(/<Key>(.*?)<\/Key>/g)].map((match) => match[1]);
}

const settings = (overrides = {}) => ({
  endpoint,
  bucket: BUCKET,
  prefix: "it",
  accessKey: ACCESS_KEY,
  secretKey: SECRET_KEY,
  ...overrides
});

beforeAll(async () => {
  if (!dockerOk) return;
  daemonPid = world.daemonPid!;
  // Its own network: the default bridge of a host can overlap with another one.
  docker("network", "create", CONTAINER);
  docker(
    ...["run", "-d", "--name", CONTAINER, "--network", CONTAINER, "-p", "127.0.0.1::9000"],
    ...["-e", `RUSTFS_ACCESS_KEY=${ACCESS_KEY}`, "-e", `RUSTFS_SECRET_KEY=${SECRET_KEY}`],
    ...[RUSTFS_IMAGE, "/data"]
  );
  endpoint = `http://${docker("port", CONTAINER, "9000/tcp").split("\n")[0]}`;
  const url = new URL(`${endpoint}/${BUCKET}`);
  await waitFor(
    async () => {
      const headers = signRequest({
        method: "PUT",
        url,
        accessKey: ACCESS_KEY,
        secretKey: SECRET_KEY
      });
      const r = await fetch(url, { method: "PUT", headers }).catch(() => undefined);
      return r?.status === 200;
    },
    { timeout: 60000, interval: 500, msg: "rustfs accepts a new bucket" }
  );
});

afterAll(async () => {
  if (!dockerOk) return;
  for (const args of [
    ["rm", "-f", "-v", CONTAINER],
    ["network", "rm", CONTAINER]
  ]) {
    try {
      docker(...args);
    } catch {
      /* it was never created */
    }
  }
  await groupKill(restartedDaemon ?? null);
});

describe("instance backups with a real S3 server", () => {
  dockerIt("prepares users and an instance", async () => {
    await setupSecurityWorld();
    uuid = world.instance.uuid!;
    write("world/level.dat", "one");
    write("world/region/[1.20.1] r.0.0.mca", randomBytes(300000));
    write("plugins/a.jar", "a1");
    write("logs/latest.log", "log");
  });

  dockerIt("without a storage the page says so and nothing starts", async () => {
    expect((await status()).storage).toBe("notConfigured");
    refused(await backupApi("POST", "/"), "notConfigured");
  });

  dockerIt("only administrators read and change the storage", async () => {
    expect((await storageApi("GET", "", undefined, u1())).httpStatus).toBe(403);
    expect((await storageApi("PUT", "", settings(), u1())).httpStatus).toBe(403);
    expect((await storageApi("PUT", "", settings({ bucket: "" }))).httpStatus).not.toBe(200);
  });

  dockerIt("tests the connection of every node with a short reason", async () => {
    const result = async (overrides: object) =>
      (await storageApi("POST", "/test", settings(overrides))).data[0]?.result;
    expect(await result({ secretKey: "wrong-secret" })).toBe("denied");
    expect(await result({ bucket: "missing-bucket" })).toBe("noBucket");
    expect(await result({ endpoint: "http://127.0.0.1:1" })).toBe("unreachable");
    expect(await result({})).toBe("ok");
    expect((await status()).storage).toBe("notConfigured");
  });

  dockerIt("saves the storage and never returns the secret key", async () => {
    const saved = await storageApi("PUT", "", settings());
    expect(saved.data[0].result).toBe("ok");
    const shown = await storageApi("GET", "");
    expect(shown.data.secretSet).toBe(true);
    expect(JSON.stringify(shown.raw)).not.toContain(SECRET_KEY);
    // An empty key keeps the stored one.
    expect((await storageApi("PUT", "", settings({ secretKey: "" }))).data[0].result).toBe("ok");
    expect((await status({ refresh: true })).storage).toBe("ok");
  });

  let first: IBackupEntry;
  dockerIt("backs up a running instance, and unchanged files need no space", async () => {
    await openOf(uuid);
    await waitFor(async () => (await getStatusOf(uuid)) === RUNNING, { msg: "instance runs" });
    first = await backUp();
    expect(first.trigger).toBe("manual");
    refused(await restore(first.id), "instanceRunning");

    await requestPanel({
      method: "GET",
      path: "/protected_instance/kill",
      ...u1(),
      query: { daemonId: di(), uuid }
    });
    await waitFor(async () => (await getStatusOf(uuid)) === STOPPED, {
      timeout: 30000,
      msg: "instance stops"
    });
    first = await backUp();
    const used = (await status()).usedBytes;
    const again = await backUp();
    expect(again.id).not.toBe(first.id);
    expect((await status()).usedBytes - used).toBeLessThan(20000);
  });

  dockerIt("browses a backup", async () => {
    const list = async (folder: string) =>
      (await backupApi("GET", "/files", { query: { backupId: first.id, folder, page: 1 } })).data;
    const root = await list("");
    expect(root.items.map((v: any) => v.name)).toEqual(
      expect.arrayContaining(["world", "plugins", "logs", "test.mjs"])
    );
    const region = await list("world/region");
    expect(region.items).toMatchObject([
      { name: "[1.20.1] r.0.0.mca", type: "file", size: 300000 }
    ]);
  });

  dockerIt("restores everything to the state of the backup", async () => {
    write("world/level.dat", "two");
    write("plugins/new.jar", "new");
    fs.rmSync(file("world/region"), { recursive: true });
    accepted(await restore(first.id));
    const after = await settled();
    expect(after.unfinished).toBeUndefined();
    expect(after.taskError).toBeUndefined();
    expect(read("world/level.dat")).toBe("one");
    expect(fs.existsSync(file("plugins/new.jar"))).toBe(false);
    expect(fs.statSync(file("world/region/[1.20.1] r.0.0.mca")).size).toBe(300000);
  });

  dockerIt("restores only the selected items, and keeps extra files on request", async () => {
    write("world/level.dat", "two");
    write("plugins/a.jar", "a2");
    write("plugins/new.jar", "new");
    accepted(await restore(first.id, ["plugins"], "keep"));
    await settled();
    expect(read("plugins/a.jar")).toBe("a1");
    expect(read("plugins/new.jar")).toBe("new");
    expect(read("world/level.dat")).toBe("two");
  });

  dockerIt("leaves out excluded files and refuses paths outside of the instance", async () => {
    const save = (items: string[]) =>
      backupApi("PUT", "/settings", { body: { scope: { mode: "exclude", items } } });
    refused(await save(["../other"]), "invalidPath");
    accepted(await save(["logs"]));
    const { id } = await backUp();
    const { data } = await backupApi("GET", "/files", {
      query: { backupId: id, folder: "", page: 1 }
    });
    expect(data.items.map((v: any) => v.name)).not.toContain("logs");
    write("logs/latest.log", "newer");
    accepted(await restore(id));
    await settled();
    expect(read("logs/latest.log")).toBe("newer");
  });

  dockerIt("keeps the newest backups and frees the space of the others", async () => {
    write("big.bin", randomBytes(3_000_000));
    await backUp();
    fs.rmSync(file("big.bin"));
    const before = (await status()).usedBytes;
    accepted(await backupApi("PUT", "/settings", { body: { keep: 1 } }));
    const newest = await backUp();
    const after = await settled();
    expect(after.backups.map((v) => v.id)).toEqual([newest.id]);
    expect(after.usedBytes).toBeLessThan(before - 2_900_000);
    accepted(await backupApi("PUT", "/settings", { body: { keep: 7 } }));
  });

  dockerIt("regular users need the assignment, the switch and file management", async () => {
    const as = (session: Session, method: Method, route: string, extra = {}) =>
      backupApi(method, route, { session, ...extra });
    expect((await as(u1(), "GET", "/status")).httpStatus).toBe(403);
    await setSetting({ allowUserBackup: true, canFileManager: true });
    expect((await as(u1(), "GET", "/status")).httpStatus).toBe(200);
    expect((await as(u2(), "GET", "/status")).httpStatus).toBe(403);
    expect((await as(u1(), "DELETE", "/all")).httpStatus).toBe(403);
    expect((await as(u1(), "PUT", "/settings", { body: { limitGb: 500 } })).httpStatus).toBe(403);
    expect((await status()).settings.limitGb).toBe(50);

    const { id } = (await status()).backups[0];
    const files = { query: { backupId: id, folder: "", page: 1 } };
    expect((await as(u1(), "GET", "/files", files)).httpStatus).toBe(200);
    await setSetting({ canFileManager: false });
    expect((await as(u1(), "GET", "/files", files)).httpStatus).toBe(403);
    expect((await restore(id, ["world"], "exact", u1())).httpStatus).toBe(403);
    accepted(await restore(id, [], "exact", u1()));
    await settled();
    await setSetting({ canFileManager: true });
  });

  dockerIt("an unreachable storage is reported within 6 seconds with the known list", async () => {
    pauseStorage();
    try {
      const started = Date.now();
      const now = await status({ refresh: true });
      expect(Date.now() - started).toBeLessThan(6000);
      expect(now.storage).toBe("unreachable");
      expect(now.backups).toHaveLength(1);
      refused(await backupApi("POST", "/"), "storageUnreachable");
    } finally {
      resumeStorage();
    }
    expect((await status({ refresh: true })).storage).toBe("ok");
  });

  dockerIt("a daemon killed during a backup reports it, and the next one works", async () => {
    write("large.bin", randomBytes(400_000_000));
    const { backups } = await status();
    accepted(await backupApi("POST", "/"));
    await holdRunningTask("backup");
    // The key must not be visible to other users of the machine.
    const interrupted = resticProcesses();
    expect(interrupted).not.toEqual([]);
    expect(processesWith(SECRET_KEY)).toEqual([]);
    await crashDaemon(resumeStorage);
    const now = await settled();
    expect(interrupted.filter(isAlive)).toEqual([]);
    expect(now.lastFailure?.reason).toBe("nodeRestarted");
    expect(now.backups.map((v) => v.id)).toEqual(backups.map((v) => v.id));
    await backUp();
  });

  dockerIt("a daemon killed during a restore blocks the start until it is restored", async () => {
    const [{ id }] = (await status()).backups;
    fs.rmSync(file("large.bin"));
    write("world/level.dat", "broken");
    accepted(await restore(id));
    await holdRunningTask("restore");
    const interrupted = resticProcesses();
    expect(interrupted).not.toEqual([]);
    await crashDaemon(resumeStorage);
    const now = await settled();
    expect(interrupted.filter(isAlive)).toEqual([]);
    expect(now.unfinished).toMatchObject({ backupId: id, mode: "exact", items: [] });

    expect((await openOf(uuid)).httpStatus).not.toBe(200);
    expect(await getStatusOf(uuid)).toBe(STOPPED);
    refused(await backupApi("POST", "/"), "restoreUnfinished");

    // A part of it is not enough.
    accepted(await restore(id, ["world"]));
    expect((await settled()).unfinished).toBeTruthy();
    accepted(await restore(id));
    expect((await settled()).unfinished).toBeUndefined();
    expect(fs.statSync(file("large.bin")).size).toBe(400_000_000);
    expect((await openOf(uuid)).httpStatus).toBe(200);
  });

  dockerIt("the manual restore of docs/backup.md works without the daemon", async () => {
    write("world/level.dat", "manual");
    await requestPanel({
      method: "GET",
      path: "/protected_instance/kill",
      ...u1(),
      query: { daemonId: di(), uuid }
    });
    await waitFor(async () => (await getStatusOf(uuid)) === STOPPED, {
      timeout: 30000,
      msg: "instance stops"
    });
    await backUp();
    const target = path.join(world.workDir, "manual");
    const restic = (...args: string[]) =>
      execFileSync(
        path.join(daemonDir(), "lib", `restic_linux_${process.arch}`),
        ["--insecure-no-password", "-o", "s3.bucket-lookup=path", ...args],
        {
          encoding: "utf-8",
          env: {
            HOME: world.workDir,
            AWS_ACCESS_KEY_ID: ACCESS_KEY,
            AWS_SECRET_ACCESS_KEY: SECRET_KEY,
            RESTIC_REPOSITORY: `s3:${endpoint}/${BUCKET}/it/${uuid}`
          }
        }
      );
    expect(restic("snapshots")).toContain("mcsmanager");
    expect(restic("ls", "latest").split("\n")).toContain("/world/level.dat");
    restic("restore", "latest", "--target", target, "--include", "/world");
    expect(fs.readdirSync(target)).toEqual(["world"]);
    restic("restore", "latest", "--target", target);
    expect(fs.readFileSync(path.join(target, "world/level.dat"), "utf-8")).toBe("manual");
    expect(fs.existsSync(path.join(target, "test.mjs"))).toBe(true);
  });

  dockerIt("instances with backups stay while the storage is unreachable", async () => {
    const withBackup = uuid;
    const without = await createInstance("mcsm-it-no-backup");
    await assignToU1([withBackup]);
    pauseStorage();
    try {
      const summary = await requestPanel({
        method: "POST",
        path: "/backup/summary",
        ...adm(),
        query: { daemonId: di() },
        body: { uuids: [withBackup, without] },
        timeout: 30000
      });
      expect(summary.data.storage).toBe("unreachable");
      const result = await deleteInstances([withBackup, without]);
      expect(result.instances).toMatchObject([{ instanceUuid: without }]);
      expect(result.refused).toMatchObject([
        { instanceUuid: withBackup, reason: "storageUnreachable" }
      ]);
    } finally {
      resumeStorage();
    }
    expect(await exists(withBackup)).toBe(true);
    expect(await exists(without)).toBe(false);
  });

  dockerIt("deleting an instance removes its backups from the storage first", async () => {
    await status({ refresh: true });
    expect(await storedObjects(uuid)).not.toEqual([]);
    const result = await deleteInstances([uuid]);
    expect(result.purging).toMatchObject([{ instanceUuid: uuid }]);
    await waitFor(async () => !(await exists(uuid)), {
      timeout: 60000,
      interval: 500,
      msg: "instance disappears"
    });
    expect(await storedObjects(uuid)).toEqual([]);
  });

  dockerIt("neither key is in a log, and the operations are", async () => {
    const operations = path.join(world.workDir, "panel/data/operation_logs");
    const operationLog = () =>
      fs
        .readdirSync(operations)
        .map((name) => fs.readFileSync(path.join(operations, name), "utf-8"))
        .join("\n");
    // The panel writes them in batches.
    await waitFor(() => operationLog().includes("instance_backup_restore"), {
      timeout: 30000,
      msg: "operation log is written"
    });
    const texts: Record<string, string> = { operations: operationLog() };
    const collect = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(full);
        else texts[full] = fs.readFileSync(full, "utf-8");
      }
    };
    for (const app of ["daemon", "panel"]) collect(path.join(world.workDir, app, "logs"));
    for (const name of fs.readdirSync(world.workDir).filter((v) => v.endsWith(".log"))) {
      texts[name] = fs.readFileSync(path.join(world.workDir, name), "utf-8");
    }
    expect(Object.keys(texts).length).toBeGreaterThan(2);
    for (const [name, text] of Object.entries(texts)) {
      expect(text.includes(SECRET_KEY), name).toBe(false);
      expect(text.includes(ACCESS_KEY), name).toBe(false);
    }
  });
});
