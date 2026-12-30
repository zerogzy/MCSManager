import fs from "fs-extra";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildProbeImage,
  command,
  HOST,
  Lab,
  leaks,
  MB,
  PROBE_IMAGE,
  Running,
  Scan,
  scan
} from "./harness";

const CORES = [0, 1];
const SHOWN = { memory: 512 * MB, cores: CORES };
const LIMITS = { memory: 512, cpuUsage: 200 };

let lab: Lab;
beforeAll(async () => {
  buildProbeImage();
  lab = new Lab();
  await lab.startDaemon();
}, 300000);
afterAll(() => lab?.close(), 60000);

describe("a hidden instance", () => {
  let instance: Running;
  let result: Scan;
  beforeAll(async () => {
    instance = await lab.run({ docker: LIMITS });
    result = await scan(instance);
  }, 60000);

  it("finds nothing about the machine", () => {
    expect(lab.service.status().notHidden.total).toBe(0);
    expect(Object.keys(result.files).length).toBeGreaterThan(500);
    expect(leaks(result, SHOWN)).toEqual([]);
  });

  it("cannot read a masked path, and Docker masks nothing we do not mask", async () => {
    const own: string[] = instance.hostConfig.MaskedPaths;
    const below = own.filter((path) =>
      Object.keys(result.files).some(
        (file) => (file === path || file.startsWith(`${path}/`)) && result.files[file] !== ""
      )
    );
    expect(below).toEqual([]);
    const plain = await lab.run({ docker: { showHostHardware: true } });
    expect(own).toEqual(expect.arrayContaining(plain.hostConfig.MaskedPaths));
  });

  it("still sees the disk, the processor model and its network", async () => {
    const model = /model name\s*: (.*)/.exec(fs.readFileSync("/proc/cpuinfo", "utf8"))![1];
    expect(result.commands.lscpu).toContain(model);
    const size = (text: string) => text.trim().split("\n").pop()!.trim();
    const root = await instance.exec("df", "--output=size", "/etc/hostname");
    expect(size(root)).toBe(size(command("df --output=size /var/lib/docker")));
    expect(await instance.exec("ip", "-o", "-4", "addr", "show", "eth0")).toMatch(/inet \d/);
  });

  it("does not change the machine or other containers", async () => {
    expect(Number(command("nproc"))).toBe(HOST.cores);
    expect(command("free -b")).toContain(String(HOST.memory));
    const foreign = command(`docker run --rm ${PROBE_IMAGE} sh -c 'nproc; free -b'`);
    expect(foreign.split("\n")[0]).toBe(String(HOST.cores));
    expect(foreign).toContain(String(HOST.memory));
  });
});

describe("other limits", () => {
  it("shows only what is limited", async () => {
    const all = Array.from({ length: HOST.cores }, (_, i) => i);
    const memoryOnly = await scan(await lab.run({ docker: { memory: 512 } }));
    expect(memoryOnly.calls.affinity).toEqual(all);
    expect(memoryOnly.calls.sysinfo.total).toBe(512 * MB + 4096);
    const coresOnly = await scan(await lab.run({ docker: { cpuUsage: 150 } }));
    expect(coresOnly.calls.affinity).toEqual(CORES);
    expect(coresOnly.files["/proc/meminfo"]).toContain(` ${HOST.memory / 1024} kB`);
    expect(coresOnly.calls.sysinfo.swap).toBe(0);
  }, 60000);

  it("shows a limit above the machine", async () => {
    const memory = Math.ceil(HOST.memory / MB) + 4096;
    const result = await scan(await lab.run({ docker: { memory, cpuUsage: 200 } }));
    expect(leaks(result, { memory: memory * MB, cores: CORES })).toEqual([]);
  }, 60000);

  it.runIf(HOST.cores >= 4)(
    "shows pinned cores with their numbers",
    async () => {
      // Not the last core: with it, the cores up to the highest shown one are all there are.
      const result = await scan(await lab.run({ docker: { memory: 512, cpusetCpus: "1,2" } }));
      expect(leaks(result, { memory: 512 * MB, cores: [1, 2] })).toEqual([]);
    },
    60000
  );
});

describe("the scan itself", () => {
  it("finds every file, mask and program that is missing", async () => {
    const plain = await scan(await lab.run({ docker: { ...LIMITS, showHostHardware: true } }));
    const found = leaks(plain, SHOWN);
    const hidden = await lab.run({ docker: LIMITS });
    // Every file that is put into a hidden container is one the scan would miss.
    const targets = hidden.hostConfig.Mounts.map((v: any) => v.Target).filter((v: string) =>
      /^\/(proc|sys)/.test(v)
    );
    expect(targets.length).toBeGreaterThan(12);
    const unnoticed = targets.filter((v: string) => !found.includes(v));
    // These are the same with and without hiding while nothing was moved to swap.
    const same = /memory\.(current|peak|swap\.(current|peak|events)|zswap\.current)$/;
    const invisibleHere = (v: string) => same.test(v) || (!HOST.swap && v === "/proc/swaps");
    expect(unnoticed.filter((v: string) => !invisibleHere(v))).toEqual([]);
    expect(found).toEqual(
      expect.arrayContaining([
        "sysinfo",
        "affinity",
        "bind",
        "status",
        "uptime",
        "busybox uptime",
        "32 bit",
        "ulimit",
        "nproc",
        "/proc/1/smaps",
        "/proc/1/net/softnet_stat"
      ])
    );
    // The masks have an effect: without them these can be read.
    const readable = Object.keys(plain.files);
    for (const path of [
      "/proc/buddyinfo",
      "/proc/zoneinfo",
      "/proc/softirqs",
      "/sys/devices/system/node",
      "/proc/sys/fs/file-max",
      "/sys/fs/cgroup/cpuset.cpus.effective"
    ]) {
      expect(hidden.hostConfig.MaskedPaths).toContain(path);
      expect(
        readable.some((v) => v === path || v.startsWith(`${path}/`)),
        path
      ).toBe(true);
    }
  }, 90000);
});
