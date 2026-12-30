import { spawnSync } from "child_process";
import { createHash } from "crypto";
import type Docker from "dockerode";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { vi } from "vitest";

/**
 * Real daemon code, real containers, real programs in the kernel. Needs Linux
 * x86_64, root, Docker and the component, built with
 * daemon/native/hide-hardware/build.sh and recorded in component_release.json.
 * Everything here fails, and never skips, when something is missing.
 */

export const MB = 1024 * 1024;
export const PROBE_IMAGE = "mcsm-hide-hardware-probe:test";
const HERE = import.meta.dirname;
const BUILT = path.resolve(HERE, "../../native/hide-hardware/out");
/** As in src/service/hide_hardware/index.ts */
const INSTALL = (folder: string) => createHash("sha256").update(folder).digest("hex").slice(0, 12);
const NAME_PREFIX = `mcsm-hh-${process.pid}-`;

export function command(line: string, ok = true): string {
  const { status, stdout, stderr } = spawnSync("bash", ["-c", line], {
    encoding: "utf8",
    maxBuffer: 256 * MB
  });
  if (ok && status !== 0) throw new Error(`${line}: ${stderr}`);
  return stdout;
}

const meminfo = fs.existsSync("/proc/meminfo") ? fs.readFileSync("/proc/meminfo", "utf8") : "";
const hostKb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(meminfo)?.[1]);
export const HOST = {
  memory: hostKb("MemTotal") * 1024,
  swap: hostKb("SwapTotal") * 1024,
  cores: os.cpus().length
};

export function buildProbeImage() {
  const folder = path.join(HERE, "fixtures");
  command(`docker build --network host -q -t ${PROBE_IMAGE} - < ${folder}/Dockerfile`);
}

export interface Running {
  id: string;
  hostConfig: any;
  task: any;
  exec(...args: string[]): Promise<string>;
  logs(): Promise<string>;
  stop(): Promise<void>;
}

export class Lab {
  readonly root = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-hide-hardware-"));
  private readonly before = process.cwd();
  private readonly running = new Set<Running>();
  private modules: any;
  private count = 0;
  readonly warnings: string[] = [];

  constructor() {
    process.chdir(this.root);
    fs.mkdirSync(path.join(this.root, "lib"));
    fs.copySync(
      path.join(BUILT, "hide_hardware_linux_x64"),
      path.join(this.root, "lib/hide_hardware_linux_x64")
    );
    const tools = this.tools;
    fs.mkdirSync(tools);
    fs.copySync(path.join(HERE, "fixtures"), tools);
    fs.copySync(path.join(BUILT, "probe32"), path.join(tools, "probe32"));
  }

  /** Mounted as /t into the containers. */
  get tools() {
    return path.join(this.root, "tools");
  }

  get service() {
    return this.modules.service;
  }

  set enabled(value: boolean) {
    this.modules.config.config.hideHostHardware = value;
  }

  /** Loads the daemon code anew, like a start of the daemon. */
  async startDaemon({ enabled = true } = {}) {
    vi.resetModules();
    // One after the other: these modules import each other, and this order works.
    const instance = await import("../../src/entity/instance/instance");
    const instanceConfig = await import("../../src/entity/instance/Instance_config");
    const process_ = await import("../../src/service/docker_process_service");
    const index = await import("../../src/service/hide_hardware");
    const config = await import("../../src/entity/config");
    const log = await import("../../src/service/log");
    const warn = log.default.warn.bind(log.default);
    log.default.warn = ((...args: any[]) => {
      this.warnings.push(args.join(" "));
      warn(...(args as [any]));
    }) as any;
    this.modules = {
      service: index.hideHardwareService,
      SetupDockerContainer: process_.SetupDockerContainer,
      config: config.globalConfiguration,
      Instance: instance.default,
      InstanceConfig: instanceConfig.default
    };
    index.bindInstanceNames((uuid) => uuid);
    this.enabled = enabled;
    await index.hideHardwareService.start();
    if (enabled && this.service.status().state !== "ready") {
      throw new Error(`cannot hide: ${JSON.stringify(this.service.status())} ${this.warnings}`);
    }
  }

  stopDaemon() {
    this.service.stop();
  }

  /** Starts an instance like the daemon does. */
  async run(
    config: {
      image?: string;
      command?: string;
      uuid?: string;
      docker?: Record<string, any>;
      /** Put into the folder of the instance */
      files?: Record<string, string>;
    } = {}
  ): Promise<Running> {
    const { Instance, InstanceConfig, SetupDockerContainer } = this.modules;
    const number = ++this.count;
    const settings = new InstanceConfig();
    settings.processType = "docker";
    settings.cwd = path.join(this.root, `instance-${number}`);
    settings.startCommand = config.command ?? "sleep 3600";
    for (const [name, text] of Object.entries(config.files ?? {})) {
      fs.outputFileSync(path.join(settings.cwd, name), text);
    }
    Object.assign(settings.docker, {
      image: PROBE_IMAGE,
      containerName: `${NAME_PREFIX}${number}`,
      ...config.docker,
      ...(config.image ? { image: config.image } : {}),
      extraVolumes: [`${this.tools}|/t`, ...(config.docker?.extraVolumes ?? [])]
    });
    const uuid = config.uuid ?? `instance-${number}`;
    const task = new SetupDockerContainer(new Instance(uuid, settings));
    await task.start();
    const container: Docker.Container = task.getContainer();
    const { HostConfig } = await container.inspect();
    const running: Running = {
      id: container.id,
      hostConfig: HostConfig,
      task,
      exec: (...args) => execIn(container, args),
      logs: async () => clean((await container.logs({ stdout: true, stderr: true })).toString()),
      stop: async () => {
        this.running.delete(running);
        await task.stop();
      }
    };
    this.running.add(running);
    return running;
  }

  async close() {
    await Promise.all([...this.running].map((v) => v.stop()));
    if (this.modules) {
      this.enabled = false;
      // Containers from before a restart of the daemon are found to be gone after some
      // seconds, and a component that a test killed starts again after a moment.
      await vi.waitFor(
        async () => {
          await this.service.switched();
          const left = [
            `/sys/fs/bpf/mcsm-${INSTALL(this.root)}`,
            `/run/mcsmanager-${INSTALL(this.root)}`
          ];
          if (left.some((v) => fs.existsSync(v)))
            throw new Error(`left behind: ${this.warnings.at(-1)}`);
        },
        { timeout: 20000, interval: 250 }
      );
      this.stopDaemon();
    }
    // Refused for a container that Docker is removing on its own at this moment.
    const containers = `docker ps -aq --filter name=${NAME_PREFIX}`;
    command(`${containers} | xargs -r docker rm -fv`, false);
    await vi.waitFor(
      () => {
        if (command(containers).trim()) throw new Error("containers are left behind");
      },
      { timeout: 10000, interval: 250 }
    );
    process.chdir(this.before);
    fs.removeSync(this.root);
  }
}

/** Without the colors of a terminal. */
const clean = (text: string) =>
  // eslint-disable-next-line no-control-regex
  text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\r/g, "");

async function execIn(container: Docker.Container, args: string[]): Promise<string> {
  const exec = await container.exec({ Cmd: args, AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({});
  let out = "";
  let err = "";
  const collect = (add: (text: string) => void) => ({
    write: (v: Buffer) => (add(v.toString()), true)
  });
  container.modem.demuxStream(
    stream,
    collect((v) => (out += v)) as any,
    collect((v) => (err += v)) as any
  );
  await new Promise((resolve, reject) => stream.on("end", resolve).on("error", reject));
  const { ExitCode } = await exec.inspect();
  if (ExitCode) throw new Error(`${args.join(" ")} ended with ${ExitCode}: ${err || out}`);
  return out;
}

export interface Scan {
  files: Record<string, string>;
  folders: Record<string, string[]>;
  calls: any;
  commands: Record<string, string>;
}

export async function scan(container: Running): Promise<Scan> {
  return JSON.parse(await container.exec("python3", "/t/scan.py"));
}

const lines = (text: string) => text.split("\n");
const numbersIn = (text: string) => (text.match(/\d+/g) ?? []).map(Number);

/**
 * Every place in a scan that tells something about the machine. `shown` is what
 * the instance should see. An empty list means: nothing leaked.
 */
export function leaks(
  { files, calls, commands }: Scan,
  shown: { memory: number; cores: number[] }
): string[] {
  const found: string[] = [];
  const check = (place: string, ok: boolean | undefined) => void (ok || found.push(place));
  const { cores, memory } = shown;

  // Numbers that would give the machine away wherever they stand.
  const secrets = new Set<number>();
  for (const bytes of [HOST.memory, HOST.swap]) {
    if (bytes) for (const unit of [1, 1024, 4096]) secrets.add(Math.floor(bytes / unit));
  }
  const allCores = new RegExp(`(^|[\\s,:])0-${HOST.cores - 1}([\\s,]|$)`);
  for (const [name, text] of Object.entries(files)) {
    if (/^\/proc\/(kallsyms|modules)$/.test(name)) continue;
    check(name, !numbersIn(text).some((v) => secrets.has(v)) && !allCores.test(text));
  }

  // Places with a known meaning.
  const meminfo = files["/proc/meminfo"] ?? "";
  const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(meminfo)?.[1]);
  check(
    "/proc/meminfo",
    kb("MemTotal") * 1024 === memory && !kb("SwapTotal") && !kb("DirectMap4k")
  );
  check(
    "/proc/stat",
    lines(files["/proc/stat"] ?? "").filter((v) => /^cpu\d/.test(v)).length === cores.length
  );
  check("/proc/stat", /^ctxt 0 *$/m.test(files["/proc/stat"] ?? ""));
  check("/proc/loadavg", Number(files["/proc/loadavg"]?.split("/")[1]?.split(" ")[0]) < 100);
  check("/proc/swaps", lines(files["/proc/swaps"] ?? "").length === 2);
  check(
    "/proc/cpuinfo",
    (files["/proc/cpuinfo"]?.match(/^processor/gm) ?? []).length === cores.length
  );
  check(
    "/proc/diskstats",
    / {8}/.test(files["/proc/diskstats"] ?? "") && !/zram/.test(files["/proc/diskstats"] ?? "")
  );
  check("/sys/devices/system/cpu", files["/sys/devices/system/cpu/possible"] === "0-127\n");
  for (const name of [
    "current",
    "peak",
    "stat",
    "swap.max",
    "swap.current",
    "swap.high",
    "swap.peak",
    "swap.events",
    "zswap.current"
  ]) {
    const file = `/sys/fs/cgroup/memory.${name}`;
    const text = files[file];
    if (text === undefined) continue;
    if (name.includes("swap"))
      check(file, !numbersIn(text).some(Boolean) && !text.includes("max\n"));
    else if (name === "stat") check(file, /^percpu 0 +$/m.test(text));
    else check(file, Number(text) <= memory);
  }
  for (const way of ["", " in pieces"]) {
    const status = files[`/proc/1/status${way}`] ?? "";
    check("status", new RegExp(`^Cpus_allowed_list:\\s+${list(cores)} *$`, "m").test(status));
    check("status", /^VmSwap:\s+0 kB/m.test(status));
    check("uptime", isOwnUptime(files[`/proc/uptime${way}`], cores.length));
  }
  check("oom_score", files["/proc/1/oom_score"]?.trim() === "666");
  check("smaps_rollup", /^Swap: +0 kB/m.test(files["/proc/1/smaps_rollup"] ?? "Swap: 0 kB"));
  for (const name of ["smaps", "numa_maps", "sched", "net/softnet_stat"].map(
    (v) => `/proc/1/${v}`
  )) {
    check(name, files[name] === undefined);
  }

  const { sysinfo } = calls;
  check("sysinfo", sysinfo.total * sysinfo.unit === memory + 4096 && sysinfo.swap === 0);
  check("affinity", String(calls.affinity) === String(cores));
  check("time slice", !calls["time slice"].some(Boolean));
  check("bind", String(calls.bindable) === String(cores));
  check("ulimit", calls.sigpending === 65535);
  check("request limit", calls["largest request MB"] <= memory / MB);
  if (calls["32 bit"]) {
    check("32 bit", calls["32 bit"].total === memory + 4096 && calls["32 bit"].swap === 0);
    check("32 bit", calls["32 bit"].mask === cores.reduce((mask, core) => mask + 2 ** core, 0));
  }

  const first = (name: string, line: string) =>
    numbersIn(lines(commands[name] ?? "").find((v) => v.includes(line)) ?? "");
  check("free", first("free -b", "Mem:")[0] === memory && !first("free -b", "Swap:")[0]);
  // From sysinfo, which shows one page more: Java takes the exact limit for "no limit".
  // Only the start is compared: its "used" is the difference of two readings, and when
  // these are of different seconds it can be a huge number that touches the total.
  check("busybox free", new RegExp(`Mem: +${memory / 1024 + 4}`).test(commands["busybox free"]));
  check("nproc", Number(commands.nproc) === cores.length);
  check("lscpu", first("lscpu", "On-line CPU(s) list").join() === numbersIn(list(cores)).join());
  check("getconf", Number(commands["getconf _NPROCESSORS_ONLN"]) === cores.length);
  check(
    "os.cpu_count",
    Number(commands["python3 -c 'import os;print(os.cpu_count())'"]) === cores.length
  );
  check("busybox uptime", isOwnUptime(commands["busybox cat /proc/uptime"], cores.length));
  check("swapon", commands["swapon --show"] === "");
  check(
    "top",
    /Mem *: /.test(commands["top -b -n1"] ?? "") && /PID/.test(commands["top -b -n1"] ?? "")
  );
  check("ethtool", !/Combined:\s+[1-9]/.test(commands["ethtool -l eth0"] ?? ""));
  const queues = numbersIn((/numtxqueues \d+/.exec(commands["ip -d link show"]) ?? [""])[0])[0];
  check("ip link", queues === cores.length);
  return [...new Set(found)];
}

const list = (cores: number[]) =>
  cores.length > 1 ? `${cores[0]}-${cores[cores.length - 1]}` : `${cores[0]}`;

/** The second number is the idle time of all cores together, so it tells how many there are. */
function isOwnUptime(text = "", cores: number) {
  const [up, idle] = text.split(" ").map(Number);
  return idle <= up * cores * 1.001;
}
