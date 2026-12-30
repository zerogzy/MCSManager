import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RefusedError } from "../client";
import { HideHardwareService } from "../service";
import { StateFolder } from "../state_folder";
import { writeCgroup, writeHost } from "./host_sample";

const MB = 1024 * 1024;
const id = (n: number) => n.toString(16).padStart(64, "0");

/** The component and the kernel behind it: what is registered survives a service. */
class FakeComponent {
  boxes = new Map<string, any>();
  versions = new Set<string>();
  requests: string[] = [];
  failing: Record<string, Error> = {};
  updates: any[] = [];
  stop = vi.fn();
  request = async (op: string, fields: any = {}): Promise<any> => {
    this.requests.push(op);
    if (this.failing[op]) throw this.failing[op];
    if (op === "prepare") this.versions.add("1.0.0");
    if (op === "register") this.boxes.set(fields.id, { ...fields, version: "1.0.0" });
    if (op === "unregister") this.boxes.delete(fields.id);
    if (op === "update") this.updates.push(...fields.boxes);
    if (op === "sweep") for (const version of fields.versions) this.versions.delete(version);
    if (op === "list") {
      const boxes = [...this.boxes.values()].map((v) => ({ id: v.id, version: v.version }));
      return { ok: true, boxes, versions: [...this.versions] };
    }
    return { ok: true };
  };
}

let root: string;
let host: string;
let kernel: FakeComponent;
let running: Set<string>;
let enabled: boolean;
let component: any;
let environment: any;
let log: { info: any; warn: any };
const services: HideHardwareService[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hide-service-"));
  host = path.join(root, "host");
  writeHost(host);
  kernel = new FakeComponent();
  running = new Set();
  enabled = true;
  component = { state: "ok", version: "1.0.0", keepInstalled: async () => {}, stopRetrying() {} };
  log = { info: vi.fn(), warn: vi.fn() };
  environment = {
    platform: "linux",
    arch: "x64",
    uid: 0,
    exists: async (file: string) => file === "/docker.sock",
    readlink: async () => "mnt:[1]",
    dockerSocket: "/docker.sock",
    docker: { info: async () => ({ CgroupVersion: "2" }), version: async () => ({}) }
  };
});
afterEach(() => {
  services.splice(0).forEach((service) => service.stop());
  fs.removeSync(root);
});

function createService() {
  const service = new HideHardwareService({
    state: new StateFolder(path.join(root, "state"), async () => {}),
    client: kernel as any,
    component,
    environment,
    docker: {
      listContainers: async () => [...running].map((Id) => ({ Id })),
      getContainer: (container: string) => ({
        inspect: async () => {
          if (!running.has(container)) throw Object.assign(new Error("gone"), { statusCode: 404 });
          return { State: { Running: true, Pid: 0 } };
        }
      })
    } as any,
    checkFile: path.join(root, "check.json"),
    enabled: () => enabled,
    instanceName: (uuid) => (uuid.startsWith("deleted") ? undefined : `name of ${uuid}`),
    log,
    host,
    readyTimeoutMs: 300
  });
  services.push(service);
  return service;
}

/** What docker_process_service does with an instance. */
async function run(service: HideHardwareService, uuid: string, n: number, docker: any = {}) {
  const attempt = await service.begin({ instanceUuid: uuid, docker, mounted: [] });
  if (!attempt) return undefined;
  if (!attempt.possible) {
    running.add(id(n));
    await attempt.startedWithout(id(n));
    return undefined;
  }
  const options = attempt.applyTo({ HostConfig: { Mounts: [], PidsLimit: 5 } } as any);
  try {
    await attempt.register(id(n));
  } catch (error) {
    await attempt.abandon(error);
    running.add(id(n));
    await attempt.startedWithout(id(n));
    return undefined;
  }
  running.add(id(n));
  writeCgroup(host, `system.slice/docker-${id(n)}.scope`, { current: 100 * MB, swap: 20 * MB });
  attempt.started();
  return options.HostConfig!;
}

const shown = (config: any, target: string) =>
  fs.readFileSync(config.Mounts.find((v: any) => v.Target === target).Source, "utf8");

describe("a hidden container", () => {
  it("gets files, masks and limits, and is registered with the settings of the instance", async () => {
    const service = createService();
    await service.start();
    expect(service.status()).toMatchObject({ state: "ready", notHidden: { total: 0 } });
    const config = await run(service, "a", 1, { memory: 2048, cpuUsage: 150 });
    expect(config).toMatchObject({ PidsLimit: 16384, CgroupnsMode: "private" });
    expect(config!.MaskedPaths).toContain("/proc/buddyinfo");
    expect(kernel.boxes.get(id(1))).toMatchObject({ cpus: [0, 1], limit: 2048 * MB });
    expect(shown(config, "/proc/meminfo")).toMatch(/^MemTotal: +2097152 kB/);
    expect(shown(config, "/sys/fs/cgroup/memory.current")).toBe(`${120 * MB}\n`);
    expect(service.memoryOf(id(1))).toEqual({ used: 120 * MB, inactiveFile: 4096 });
    expect(kernel.updates[0]).toMatchObject({ id: id(1), used: 120 * MB, processes: 3 });
    // memory.high does not exist in this kernel: mounting onto it would fail.
    expect(config!.Mounts!.some((v) => v.Target.endsWith("memory.swap.high"))).toBe(false);
  });

  it("is refreshed about once a second", async () => {
    const service = createService();
    await service.start();
    const config = await run(service, "a", 1, { memory: 2048 });
    writeCgroup(host, `system.slice/docker-${id(1)}.scope`, { current: 300 * MB });
    await vi.waitFor(
      () => expect(shown(config, "/sys/fs/cgroup/memory.current")).toBe(`${300 * MB}\n`),
      { timeout: 2500 }
    );
  });

  it("leaves nothing behind when it ends, also when only the control group shows it", async () => {
    const service = createService();
    await service.start();
    await run(service, "a", 1);
    await run(service, "b", 2);
    await service.release(id(1));
    expect([...kernel.boxes.keys()]).toEqual([id(2)]);
    running.delete(id(2));
    fs.removeSync(path.join(host, "sys/fs/cgroup/system.slice", `docker-${id(2)}.scope`));
    await vi.waitFor(() => expect(kernel.boxes.size).toBe(0), { timeout: 3000 });
    await vi.waitFor(() => {
      expect(fs.readdirSync(path.join(root, "state/boxes"))).toEqual([]);
      expect(fs.readdirSync(path.join(root, "state/cores"))).toEqual([]);
    });
  });

  it("is not wanted for exempted and privileged instances or with the switch off", async () => {
    const service = createService();
    await service.start();
    for (const docker of [{ showHostHardware: true }, { privileged: true }]) {
      expect(await service.begin({ instanceUuid: "a", docker, mounted: [] })).toBeUndefined();
    }
    enabled = false;
    expect(await service.begin({ instanceUuid: "a", docker: {}, mounted: [] })).toBeUndefined();
  });

  it("does not cover what the administrator mounted", async () => {
    const service = createService();
    await service.start();
    const attempt = await service.begin({
      instanceUuid: "a",
      docker: {},
      mounted: ["/proc/meminfo"]
    });
    const mounts = attempt!.applyTo({ HostConfig: {} } as any).HostConfig!.Mounts!;
    expect(mounts.map((v) => v.Target)).toContain("/proc/stat");
    expect(mounts.map((v) => v.Target)).not.toContain("/proc/meminfo");
  });
});

describe("when something fails", () => {
  it("counts the one instance that is not hidden, until it is hidden or ends", async () => {
    const service = createService();
    await service.start();
    await run(service, "good", 1);
    kernel.failing.register = new Error("map is full");
    await run(service, "bad", 2);
    expect(service.status()).toEqual({
      state: "ready",
      reason: undefined,
      notHidden: { total: 1, instances: [{ uuid: "bad", name: "name of bad" }] }
    });
    expect(log.warn.mock.calls.flat().join()).toContain("map is full");
    expect(kernel.boxes.has(id(1))).toBe(true);
    kernel.failing = {};
    await service.release(id(2));
    await run(service, "bad", 3);
    expect(service.status().notHidden.total).toBe(0);
  });

  it("still knows that instance after a restart of the daemon", async () => {
    const first = createService();
    await first.start();
    kernel.failing.register = new Error("no");
    await run(first, "bad", 2);
    first.stop();
    const second = createService();
    await second.start();
    expect(second.status().notHidden.instances).toEqual([{ uuid: "bad", name: "name of bad" }]);
  });

  it("reports a refusing kernel once per boot and version, and hides nothing", async () => {
    kernel.failing.check = kernel.failing.prepare = new RefusedError("bad program", "kernel");
    enabled = false;
    await createService().start();
    const service = createService();
    await service.start();
    expect(service.status()).toMatchObject({ state: "off", reason: "kernel" });
    expect(kernel.requests.filter((v) => v === "check")).toHaveLength(1);
    fs.writeFileSync(path.join(host, "proc/sys/kernel/random/boot_id"), "boot-2\n");
    await createService().start();
    expect(kernel.requests.filter((v) => v === "check")).toHaveLength(2);
    enabled = true;
    await service.switched();
    expect(service.status()).toMatchObject({ state: "unsupported", reason: "kernel" });
    expect(await run(service, "a", 1)).toBeUndefined();
    expect(service.status().notHidden.total).toBe(1);
  });

  it("repeats a passed check only for another kernel or component", async () => {
    enabled = false;
    await createService().start();
    fs.writeFileSync(path.join(host, "proc/sys/kernel/random/boot_id"), "boot-2\n");
    await createService().start();
    expect(kernel.requests.filter((v) => v === "check")).toHaveLength(1);
    component.version = "1.0.1";
    await createService().start();
    vi.spyOn(os, "release").mockReturnValue("99.0");
    await createService().start();
    vi.restoreAllMocks();
    expect(kernel.requests.filter((v) => v === "check")).toHaveLength(3);
  });

  it("does not wait for a download, and is ready when that is done", async () => {
    let done = () => {};
    component.state = "downloading";
    component.keepInstalled = () => new Promise<void>((resolve) => (done = resolve));
    const service = createService();
    await service.start();
    expect(service.status()).toMatchObject({
      state: "unsupported",
      reason: "component_downloading"
    });
    component.state = "ok";
    done();
    await vi.waitFor(() => expect(service.status().state).toBe("ready"));
  });

  it("looks again before it starts an instance without hiding", async () => {
    // Docker is not up yet when the daemon starts.
    const { info } = environment.docker;
    environment.docker.info = async () => Promise.reject(new Error("no such socket"));
    const service = createService();
    await service.start();
    expect(service.status()).toMatchObject({ state: "unsupported", reason: "docker" });
    environment.docker.info = info;
    expect(await run(service, "a", 1)).toBeDefined();
    expect(service.status().state).toBe("ready");
  });

  it("is ready when checking the installed component took long", async () => {
    let done = () => {};
    component.state = "missing";
    component.keepInstalled = () => new Promise<void>((resolve) => (done = resolve));
    const service = createService();
    await service.start();
    expect(service.status().reason).toBe("component_missing");
    component.state = "ok";
    done();
    await vi.waitFor(() => expect(service.status().state).toBe("ready"));
  });

  it("waits for the preparation, but not for ever", async () => {
    let answer = () => {};
    const request = kernel.request;
    kernel.request = async (op, fields) => {
      if (op === "prepare") await new Promise<void>((resolve) => (answer = resolve));
      return request(op, fields);
    };
    const service = createService();
    void service.start();
    expect(service.status().state).toBe("preparing");
    const late = await service.begin({ instanceUuid: "a", docker: {}, mounted: [] });
    expect(late!.possible).toBe(false);
    const waiting = service.begin({ instanceUuid: "b", docker: {}, mounted: [] });
    answer();
    expect((await waiting)!.possible).toBe(true);
  });
});

describe("a restart of the daemon", () => {
  it("goes on with running containers and removes the rest", async () => {
    const first = createService();
    await first.start();
    const config = await run(first, "a", 1, { memory: 1024 });
    await run(first, "b", 2);
    first.stop();
    running.delete(id(2));
    kernel.boxes.set(id(3), { id: id(3), version: "0.9.0" });
    kernel.versions.add("0.9.0");
    writeCgroup(host, `system.slice/docker-${id(1)}.scope`, { current: 7 * MB });

    const second = createService();
    await second.start();
    expect([...kernel.boxes.keys()]).toEqual([id(1)]);
    expect([...kernel.versions]).toEqual(["1.0.0"]);
    expect(fs.readdirSync(path.join(root, "state/boxes"))).toHaveLength(1);
    await vi.waitFor(
      () => expect(shown(config, "/sys/fs/cgroup/memory.current")).toBe(`${7 * MB}\n`),
      { timeout: 2500 }
    );
    expect(shown(config, "/sys/fs/cgroup/memory.peak")).toBe(`${120 * MB}\n`);
  });

  it("keeps an older version of the programs while a container uses it", async () => {
    const first = createService();
    await first.start();
    await run(first, "a", 1);
    first.stop();
    kernel.boxes.get(id(1)).version = "0.9.0";
    kernel.versions.add("0.9.0").add("0.8.0");
    await createService().start();
    expect([...kernel.versions].sort()).toEqual(["0.9.0", "1.0.0"]);
  });
});

describe("the switch", () => {
  it("prepares when it is turned on, without a restart", async () => {
    enabled = false;
    const service = createService();
    await service.start();
    expect(service.status()).toMatchObject({ state: "off", reason: undefined });
    expect(kernel.requests).not.toContain("prepare");
    enabled = true;
    await service.switched();
    expect(service.status().state).toBe("ready");
  });

  it("tries again when the programs cannot be taken away at once", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const service = createService();
      await service.start();
      enabled = false;
      kernel.failing.list = new Error("the hiding component is started again");
      await service.switched();
      expect(kernel.versions.size).toBe(1);
      kernel.failing = {};
      vi.advanceTimersByTime(60 * 1000);
      await vi.waitFor(() => expect(kernel.versions.size).toBe(0));
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the programs away when it is off and the last container ended", async () => {
    const service = createService();
    await service.start();
    await run(service, "a", 1);
    enabled = false;
    await service.switched();
    expect(kernel.versions.size).toBe(1);
    expect(kernel.boxes.size).toBe(1);
    await service.release(id(1));
    expect(kernel.versions.size).toBe(0);
    expect(kernel.stop).toHaveBeenCalled();
    enabled = true;
    await service.switched();
    expect(await run(service, "a", 2)).toBeDefined();
  });
});
