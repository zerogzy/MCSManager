import fs from "fs-extra";
import { createHash } from "crypto";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildProbeImage, command, HOST, Lab, leaks, MB, PROBE_IMAGE, scan } from "./harness";

const LIMITS = { memory: 512, cpuUsage: 200 };
const SHOWN = { memory: 512 * MB, cores: [0, 1] };

beforeAll(buildProbeImage);
let lab: Lab;
beforeEach(async () => {
  lab = new Lab();
  await lab.startDaemon();
});
afterEach(() => lab.close());

const hash = () => createHash("sha256").update(process.cwd()).digest("hex").slice(0, 12);
const pins = () => `/sys/fs/bpf/mcsm-${hash()}`;
const state = () => `/run/mcsmanager-${hash()}`;
const boxes = () => (fs.existsSync(`${state()}/boxes`) ? fs.readdirSync(`${state()}/boxes`) : []);
const used = async (instance: any) =>
  Number(await instance.exec("cat", "/sys/fs/cgroup/memory.current"));
const FILL = "python3 -c 'import time;x=bytearray(200<<20);time.sleep(20)' & sleep 1";

it("a restart of the daemon goes on where it stopped", async () => {
  const instance = await lab.run({ docker: LIMITS });
  const ends = await lab.run({ docker: LIMITS });
  lab.stopDaemon();
  command(`docker kill ${ends.id}`);
  expect(leaks(await scan(instance), SHOWN)).toEqual([]);
  await instance.exec("bash", "-c", FILL);
  expect(await used(instance)).toBeLessThan(150 * MB);
  await lab.startDaemon();
  await vi.waitFor(async () => expect(await used(instance)).toBeGreaterThan(190 * MB), 5000);
  expect(leaks(await scan(instance), SHOWN)).toEqual([]);
  expect(boxes()).toHaveLength(1);
  const { boxes: registered } = await lab.service.options.client.request("list");
  expect(registered.map((v: any) => v.id)).toEqual([instance.id]);
});

it("switching off leaves a running instance hidden and cleans up after it", async () => {
  const instance = await lab.run({ docker: LIMITS });
  lab.enabled = false;
  await lab.service.switched();
  expect(leaks(await scan(instance), SHOWN)).toEqual([]);
  const next = await lab.run({ docker: LIMITS });
  expect((await next.exec("nproc")).trim()).toBe(String(HOST.cores));
  await instance.stop();
  await vi.waitFor(() => {
    expect(fs.existsSync(pins())).toBe(false);
    expect(fs.existsSync(state())).toBe(false);
  });
  lab.enabled = true;
  await lab.service.switched();
  expect(leaks(await scan(await lab.run({ docker: LIMITS })), SHOWN)).toEqual([]);
});

it("an instance that cannot be hidden runs anyway and is named", async () => {
  const good = await lab.run({ docker: LIMITS });
  // Docker refuses to mount something that does not exist.
  const write = lab.service.options.state.write;
  lab.service.options.state.write = function (folder: string, name: string, text: string) {
    if (name !== "swaps") write.call(this, folder, name, text);
  };
  const bad = await lab.run({ uuid: "unlucky", docker: LIMITS });
  lab.service.options.state.write = write;
  expect((await bad.exec("nproc")).trim()).toBe(String(HOST.cores));
  expect(lab.service.status().notHidden).toEqual({
    total: 1,
    instances: [{ uuid: "unlucky", name: "unlucky" }]
  });
  expect(lab.warnings.join()).toMatch(/unlucky runs without hiding.*swaps/s);
  expect(leaks(await scan(good), SHOWN)).toEqual([]);
  await bad.stop();
  expect(lab.service.status().notHidden.total).toBe(0);
  await vi.waitFor(() => expect(command(`docker ps -aq --filter id=${bad.id}`)).toBe(""), 5000);
});

it("the mounts of the administrator win", async () => {
  const file = `${lab.root}/own-meminfo`;
  fs.writeFileSync(file, "MemTotal: 1 kB\n");
  const instance = await lab.run({
    docker: { ...LIMITS, extraVolumes: [`${file}|/proc/meminfo`] }
  });
  expect(await instance.exec("cat", "/proc/meminfo")).toBe("MemTotal: 1 kB\n");
  expect((await instance.exec("nproc")).trim()).toBe("2");
  expect(lab.service.status().notHidden.total).toBe(0);
});

it("an instance with a device can read device information, and nothing else", async () => {
  const instance = await lab.run({ docker: { ...LIMITS, devices: ["/dev/fuse"] } });
  const result = await scan(instance);
  expect(result.folders["/sys/bus/pci"]).toBeDefined();
  // What the machine's devices tell: one entry per core for interrupts and queues.
  expect(leaks(result, SHOWN).filter((v) => !v.startsWith("/sys/devices/pci"))).toEqual([]);
});

it("privileged instances are left alone", async () => {
  const instance = await lab.run({ docker: { ...LIMITS, privileged: true } });
  expect((await instance.exec("nproc")).trim()).toBe(String(HOST.cores));
  expect(lab.service.status().notHidden.total).toBe(0);
  expect(boxes()).toHaveLength(0);
});

it("an update command in a container is hidden too", async () => {
  const { SetupDockerContainer } = (lab as any).modules;
  const instance = await lab.run({ docker: LIMITS });
  const task = new SetupDockerContainer(
    Object.assign(instance.task.instance, {}),
    'bash -c "nproc; free -m; sleep 5"',
    PROBE_IMAGE
  );
  instance.task.instance.config.docker.containerName += "-update";
  await task.start();
  const logs = await vi.waitUntil(async () => {
    const text = command(`docker logs ${task.getContainer().id}`);
    return text.includes("Swap:") && text;
  }, 4000);
  expect(logs).toMatch(/^2\r?\n/);
  expect(logs).toMatch(/Mem: +512 /);
  await task.stop();
});
