import type Docker from "dockerode";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { sleep } from "../../utils/sleep";
import { HidingClient, RefusedError } from "./client";
import { HidingComponent } from "./component";
import {
  advance,
  NO_COUNTERS,
  NO_USAGE,
  parseCoreList,
  parseCounters,
  parseUsage,
  shownLimits,
  Usage,
  usedMemory
} from "./figures";
import { isTaken, maskedPaths } from "./paths";
import { BoxState, StateFolder } from "./state_folder";
import { Environment, findObstacle, UnsupportedReason } from "./support";
import {
  cpuFolder,
  cpuinfoText,
  diskstatsText,
  HostFiles,
  loadavgText,
  memoryStatText,
  meminfoText,
  statText,
  SWAPS_TEXT
} from "./texts";

const READY_TIMEOUT_MS = 10 * 1000;
const PREPARE_TIMEOUT_MS = 60 * 1000;
const RECHECK_INTERVAL_MS = 60 * 1000;
const REFRESH_INTERVAL_MS = 1000;
/** The containers are refreshed in groups, spread over the interval. */
const GROUPS = 10;
const ENDED_CHECK_INTERVAL_MS = 5000;
const INSTALLED_CHECK_MS = 1000;
/** Fixed values, because the defaults follow from the memory of the machine. */
const PIDS_LIMIT = 16384;
const SIGPENDING_LIMIT = 65535;
const LISTED_NAMES = 20;

const CPU_FOLDER = "/sys/devices/system/cpu";
const CGROUP = "/sys/fs/cgroup";
/** Path in the container → file of the box */
const PROC_FILES = {
  "/proc/meminfo": "meminfo",
  "/proc/stat": "stat",
  "/proc/loadavg": "loadavg",
  "/proc/swaps": "swaps",
  "/proc/cpuinfo": "cpuinfo",
  "/proc/diskstats": "diskstats"
};
const CGROUP_FILES = {
  "memory.current": "memory_current",
  "memory.peak": "memory_peak",
  "memory.stat": "memory_stat",
  "memory.swap.max": "zero",
  "memory.swap.current": "zero",
  "memory.swap.high": "zero",
  "memory.swap.peak": "zero",
  "memory.swap.events": "swap_events",
  "memory.zswap.current": "zero"
};

export interface HidingStatus {
  state: "off" | "preparing" | "ready" | "unsupported";
  /** Why hiding is impossible. Also set while the switch is off. */
  reason?: UnsupportedReason;
  /** Instances that should be hidden and are not. */
  notHidden: { total: number; instances: { uuid: string; name: string }[] };
}

export interface HidingRequest {
  instanceUuid: string;
  docker: {
    memory?: number;
    cpuUsage?: number;
    cpusetCpus?: string;
    privileged?: boolean;
    showHostHardware?: boolean;
    gpuEnabled?: boolean;
    devices?: string[];
  };
  /** Targets of the administrator's own mounts. */
  mounted: string[];
}

export interface HidingServiceOptions {
  state: StateFolder;
  client: Pick<HidingClient, "request" | "stop">;
  component: Pick<HidingComponent, "state" | "version" | "keepInstalled" | "stopRetrying">;
  environment: Environment;
  docker: Pick<Docker, "listContainers" | "getContainer">;
  /** Where the answer of the kernel is remembered. */
  checkFile: string;
  enabled(): boolean;
  instanceName(uuid: string): string | undefined;
  log: { info(message: string): void; warn(message: string): void };
  /** For tests: a folder that stands for "/". */
  host?: string;
  readyTimeoutMs?: number;
}

interface Box {
  folder?: string;
  state: BoxState;
  group: number;
  started: boolean;
  cgroup?: string;
  usage?: Usage;
  endedCheck?: { at: number; stopped: number };
  complained?: boolean;
}

/** One attempt to start a container with hidden hardware. */
export class HidingAttempt {
  private failure?: string;

  constructor(
    private readonly service: HideHardwareService,
    private readonly instanceUuid: string,
    private box: Box | undefined,
    private readonly hostConfig: Docker.HostConfig | undefined,
    failure?: string
  ) {
    this.failure = failure;
  }

  /** False when the container can only be started without hiding. */
  get possible() {
    return this.box !== undefined;
  }

  applyTo(options: Docker.ContainerCreateOptions): Docker.ContainerCreateOptions {
    const own = options.HostConfig ?? {};
    return {
      ...options,
      HostConfig: {
        ...own,
        ...this.hostConfig,
        Mounts: [...(own.Mounts ?? []), ...(this.hostConfig?.Mounts ?? [])]
      }
    };
  }

  /** Between the creation and the start, so it is in force from the first instruction on. */
  async register(containerId: string) {
    if (this.box) await this.service.register(this.box, containerId);
  }

  started() {
    if (this.box) this.service.started(this.box);
  }

  async abandon(error: any) {
    this.failure = error?.message ?? String(error);
    if (this.box) await this.service.discard(this.box);
    this.box = undefined;
  }

  /** The container was started without hiding. Never throws. */
  async startedWithout(containerId: string) {
    await this.service.noteNotHidden(this.instanceUuid, containerId, this.failure ?? "unknown");
  }
}

export class HideHardwareService {
  private readonly boxes = new Set<Box>();
  private obstacle?: UnsupportedReason;
  /** The obstacle may go away without anybody doing something on this node. */
  private passing = false;
  private prepared = false;
  private evaluation?: Promise<void>;
  private evaluateAgain = false;
  /** Removing the programs failed and has to be repeated. */
  private untidy = false;
  private installing?: Promise<void>;
  private resumed = false;
  private attempts = 0;
  private nextGroup = 0;
  private refreshTimer?: NodeJS.Timeout;
  private recheckTimer?: NodeJS.Timeout;
  private readonly updating = new Set<number>();
  private hostFiles?: { at: number; files: HostFiles };

  constructor(private readonly options: HidingServiceOptions) {}

  /* ---- for the daemon ---- */

  /** Finds out what this node can do and takes care of running containers. Never rejects. */
  start(): Promise<void> {
    this.recheckTimer ??= setInterval(() => {
      if (this.obstacle && this.passing) void this.evaluate();
      else if (this.untidy) void this.tidy();
    }, RECHECK_INTERVAL_MS).unref();
    return this.evaluate();
  }

  /** Hidden containers stay hidden, their numbers stand still. */
  stop() {
    clearInterval(this.recheckTimer);
    clearInterval(this.refreshTimer);
    this.recheckTimer = this.refreshTimer = undefined;
    this.options.component.stopRetrying();
    this.options.client.stop();
  }

  /** To be called when an administrator changed the switch. */
  async switched() {
    if (this.options.enabled()) await this.evaluate();
    else await this.tidy();
  }

  /** Waits for a running preparation, but not for ever. */
  async settled() {
    if (!this.options.enabled()) return;
    // Docker may have started after this daemon: look again before giving up on it.
    if (!this.evaluation && this.obstacle && this.passing) void this.evaluate();
    if (!this.evaluation) return;
    await Promise.race([this.evaluation, sleep(this.options.readyTimeoutMs ?? READY_TIMEOUT_MS)]);
  }

  status(): HidingStatus {
    const enabled = this.options.enabled();
    const affected = new Map<string, string>();
    for (const { state } of this.boxes) {
      if (!state.notHidden || !enabled) continue;
      const name = this.options.instanceName(state.instanceUuid);
      if (name !== undefined) affected.set(state.instanceUuid, name);
    }
    return {
      state: !enabled
        ? "off"
        : this.prepared
          ? "ready"
          : this.obstacle
            ? "unsupported"
            : "preparing",
      reason: this.prepared ? undefined : this.obstacle,
      notHidden: {
        total: affected.size,
        instances: [...affected].slice(0, LISTED_NAMES).map(([uuid, name]) => ({ uuid, name }))
      }
    };
  }

  /** Bytes, as the instance is shown them. Undefined for a container that is not hidden. */
  memoryOf(containerId: string): { used: number; inactiveFile: number } | undefined {
    const box = this.find(containerId);
    if (!box?.usage || box.state.notHidden) return undefined;
    return {
      used: usedMemory(box.usage, box.state.limit),
      inactiveFile: box.usage.stat.inactive_file ?? 0
    };
  }

  /* ---- starting and ending a container ---- */

  /** Undefined when this container is not to be hidden. Never rejects. */
  async begin(request: HidingRequest): Promise<HidingAttempt | undefined> {
    const { docker, instanceUuid } = request;
    if (!this.options.enabled() || docker.showHostHardware || docker.privileged) return undefined;
    await this.settled();
    let failure = this.obstacle ?? "the preparation takes too long";
    if (this.prepared) {
      this.attempts++;
      try {
        const { box, hostConfig } = this.createBox(request);
        return new HidingAttempt(this, instanceUuid, box, hostConfig);
      } catch (error: any) {
        this.attempts--;
        failure = error?.message ?? String(error);
      }
    }
    return new HidingAttempt(this, instanceUuid, undefined, undefined, failure);
  }

  private createBox({ docker, instanceUuid, mounted }: HidingRequest) {
    const { state: folders, component } = this.options;
    const online = parseCoreList(this.read(`${CPU_FOLDER}/online`));
    const possible = Math.max(...parseCoreList(this.read(`${CPU_FOLDER}/possible`))) + 1;
    const { limit, cores } = shownLimits(docker, online);
    const folder = folders.createBox();
    try {
      const box: Box = {
        folder,
        group: this.nextGroup++ % GROUPS,
        started: false,
        state: {
          id: "",
          instanceUuid,
          limit,
          cores,
          version: component.version,
          counters: { ...NO_COUNTERS, at: Date.now() },
          coreFolder: folders.createCoreFolder(cpuFolder(cores, possible))
        }
      };
      const sample = this.sampleCgroup();
      const stat = sample ? parseCounters(this.read(`${sample}/memory.stat`)) : {};
      for (const name of Object.keys(stat)) stat[name] = 0;
      folders.write(folder, "cpuinfo", cpuinfoText(this.read("/proc/cpuinfo"), cores));
      folders.write(folder, "swaps", SWAPS_TEXT);
      folders.write(folder, "zero", "0\n");
      folders.write(folder, "swap_events", "high 0\nmax 0\nfail 0\n");
      this.writeFiles(box, { ...NO_USAGE, stat });

      const targets: Record<string, string> = {
        [CPU_FOLDER]: folders.coreFolder(box.state.coreFolder)
      };
      for (const [target, file] of Object.entries(PROC_FILES)) {
        targets[target] = path.join(folder, file);
      }
      for (const [name, file] of Object.entries(CGROUP_FILES)) {
        // Which of them exist depends on the kernel and its parameters.
        if (sample && !fs.existsSync(this.host(`${sample}/${name}`))) continue;
        targets[`${CGROUP}/${name}`] = path.join(folder, file);
      }
      const hostConfig = {
        Mounts: Object.entries(targets)
          .filter(([target]) => !isTaken(target, mounted))
          .map(([target, source]) => ({
            Type: "bind" as const,
            Source: source,
            Target: target,
            ReadOnly: true
          })),
        MaskedPaths: maskedPaths({
          list: (dir) => this.list(dir),
          mounted,
          withDevices: Boolean(docker.gpuEnabled || docker.devices?.length)
        }),
        PidsLimit: PIDS_LIMIT,
        Ulimits: [{ Name: "sigpending", Soft: SIGPENDING_LIMIT, Hard: SIGPENDING_LIMIT }],
        // With the namespace of the host the container would see all groups.
        CgroupnsMode: "private" as const
      };
      return { box, hostConfig };
    } catch (error) {
      fs.removeSync(folder);
      throw error;
    }
  }

  async register(box: Box, containerId: string) {
    box.state.id = containerId;
    this.save(box);
    this.boxes.add(box);
    await this.sendRegistration(box);
  }

  private async sendRegistration({ state }: Box) {
    await this.options.client.request("register", {
      id: state.id,
      cpus: state.cores,
      limit: state.limit
    });
  }

  started(box: Box) {
    this.attempts--;
    box.started = true;
    this.refresh([box], box.group);
    this.keepRefreshing();
  }

  async discard(box: Box) {
    this.attempts--;
    await this.remove(box);
  }

  async noteNotHidden(instanceUuid: string, containerId: string, reason: string) {
    this.options.log.warn(
      `Instance ${instanceUuid} runs without hiding the host hardware: ${reason}`
    );
    const box: Box = {
      group: this.nextGroup++ % GROUPS,
      started: true,
      state: {
        id: containerId,
        instanceUuid,
        limit: 0,
        cores: [],
        version: "",
        counters: NO_COUNTERS,
        coreFolder: "",
        notHidden: reason
      }
    };
    this.boxes.add(box);
    this.keepRefreshing();
    if (!["platform", "root", "container", "docker", "cgroup"].includes(this.obstacle ?? "")) {
      try {
        // So it is still known after a restart of the daemon.
        await this.options.state.open();
        box.folder = this.options.state.createBox();
        this.save(box);
      } catch (error: any) {
        this.options.log.warn(`Cannot remember that: ${error?.message}`);
      }
    }
  }

  /** The container ended. Safe to call for any container. */
  async release(containerId: string) {
    const box = this.find(containerId);
    if (box) await this.remove(box);
  }

  private async remove(box: Box) {
    this.boxes.delete(box);
    if (box.state.id && !box.state.notHidden) {
      await this.options.client.request("unregister", { id: box.state.id }).catch(() => {
        // Removed by the comparison at the next daemon start.
      });
    }
    try {
      if (box.folder) await fs.remove(box.folder);
      if (!this.attempts) this.removeUnusedCoreFolders();
    } catch (error: any) {
      this.options.log.warn(`Cannot remove ${box.folder}: ${error?.message}`);
    }
    if (!this.options.enabled()) await this.tidy();
  }

  private removeUnusedCoreFolders() {
    this.options.state.removeUnusedCoreFolders(
      new Set([...this.boxes].map((box) => box.state.coreFolder))
    );
  }

  /** Takes the programs out of the kernel once nothing needs them. */
  private async tidy() {
    const inUse = () =>
      this.options.enabled() ||
      this.attempts > 0 ||
      [...this.boxes].some((box) => !box.state.notHidden);
    const unusable = this.obstacle && !["kernel", "lockdown"].includes(this.obstacle);
    if (this.evaluation || inUse() || unusable || !this.resumed) return;
    this.untidy = false;
    try {
      const { versions } = await this.options.client.request("list");
      if (inUse()) return;
      this.prepared = false;
      if (versions.length) await this.options.client.request("sweep", { versions });
      if (this.options.enabled()) return void this.evaluate();
      this.options.client.stop();
      if (!this.boxes.size) await this.options.state.close();
    } catch (error: any) {
      this.untidy = true;
      this.options.log.warn(`Cannot remove the unused hiding programs: ${error?.message}`);
    }
  }

  /* ---- finding out what is possible ---- */

  private evaluate(): Promise<void> {
    if (this.evaluation) {
      // The switch may have changed after the running evaluation looked at it.
      this.evaluateAgain = true;
      return this.evaluation;
    }
    this.evaluation = (async () => {
      do {
        this.evaluateAgain = false;
        try {
          await this.findOut();
        } catch (error: any) {
          this.setObstacle(error?.reason === "lockdown" ? "lockdown" : "kernel", error?.message);
          this.passing = !(error instanceof RefusedError);
        }
      } while (this.evaluateAgain);
    })().finally(() => {
      this.evaluation = undefined;
      if (!this.options.enabled()) void this.tidy();
    });
    return this.evaluation;
  }

  private setObstacle(reason: UnsupportedReason, detail?: string) {
    if (this.obstacle !== reason && (this.options.enabled() || detail)) {
      const text = detail ? `${reason} (${detail})` : reason;
      this.options.log.warn(`The hardware of this machine cannot be hidden: ${text}`);
    }
    this.obstacle = reason;
    this.passing = ["docker", "component_downloading", "component_missing"].includes(reason);
  }

  private async findOut() {
    if (this.prepared) return;
    const obstacle = await findObstacle(this.options.environment);
    if (obstacle) return this.setObstacle(obstacle);
    if (!this.resumed) await this.resume();

    const missing = await this.missingComponent();
    if (missing) return this.setObstacle(missing);
    await this.reconcile();

    const refused = await this.check();
    if (refused && !this.options.enabled()) return this.setObstacle(refused);
    if (this.options.enabled()) {
      await this.options.client.request("prepare", {}, PREPARE_TIMEOUT_MS);
      await this.options.state.open();
      this.prepared = true;
      for (const box of this.boxes) {
        // Without an entry in the kernel only the files of the container are replaced.
        if (box.state.id && !box.state.notHidden && !this.registered.has(box.state.id)) {
          await this.sendRegistration(box);
        }
      }
      this.options.log.info("The hardware of this machine is hidden from Docker instances");
    }
    this.obstacle = undefined;
  }

  private async missingComponent(): Promise<UnsupportedReason | undefined> {
    const { component } = this.options;
    if (!this.installing) {
      this.installing = component.keepInstalled();
      void this.installing.then(() => {
        if (this.obstacle?.startsWith("component_")) void this.evaluate();
      });
    }
    await Promise.race([this.installing, sleep(INSTALLED_CHECK_MS)]);
    if (component.state === "ok") return undefined;
    return component.state === "downloading" ? "component_downloading" : "component_missing";
  }

  /**
   * Whether the kernel accepts the programs. Each try leaves a line in the kernel
   * log, so the answer is stored: for good when it is yes, until the next boot when
   * it is no, because a setting of the machine may be the reason.
   */
  private async check(): Promise<UnsupportedReason | undefined> {
    const { checkFile, component, client } = this.options;
    const key = `${os.release()} ${component.version}`;
    const boot = this.tryRead("/proc/sys/kernel/random/boot_id")?.trim();
    const stored = await fs.readJson(checkFile).catch(() => undefined);
    if (stored?.key === key && (!stored.reason || stored.boot === boot)) return stored.reason;
    let reason: UnsupportedReason | undefined;
    try {
      await client.request("check", {}, PREPARE_TIMEOUT_MS);
    } catch (error: any) {
      if (!(error instanceof RefusedError)) throw error;
      reason = error.reason === "lockdown" ? "lockdown" : "kernel";
      this.options.log.warn(`The hiding programs were refused: ${error.message}`);
    }
    await fs.outputJson(checkFile, { key, boot, reason });
    return reason;
  }

  /* ---- after a restart of the daemon ---- */

  /** Containers that kept running are refreshed again, the rest is removed. */
  private async resume() {
    // In this order: a box that is noted meanwhile is not taken for a dead one.
    const folders = this.options.state.readBoxes();
    const running = new Set((await this.options.docker.listContainers()).map((v) => v.Id));
    for (const [folder, state] of folders) {
      if (this.find(state?.id)) continue;
      if (state && running.has(state.id)) {
        this.boxes.add({ folder, state, group: this.nextGroup++ % GROUPS, started: true });
      } else {
        await fs.remove(folder);
      }
    }
    this.removeUnusedCoreFolders();
    this.resumed = true;
    if (this.boxes.size) this.keepRefreshing();
  }

  private registered = new Set<string>();

  /** Removes what the kernel still holds for containers that are gone. */
  private async reconcile() {
    const { client, component } = this.options;
    const { boxes, versions } = await client.request("list");
    const used = new Set<string>([component.version]);
    this.registered = new Set();
    for (const { id, version } of boxes) {
      if (this.find(id)) {
        used.add(version);
        this.registered.add(id);
      } else {
        await client.request("unregister", { id });
      }
    }
    const old = versions.filter((version: string) => !used.has(version));
    if (old.length) await client.request("sweep", { versions: old });
  }

  /* ---- refreshing ---- */

  private keepRefreshing() {
    let group = 0;
    this.refreshTimer ??= setInterval(() => {
      if (!this.boxes.size) {
        clearInterval(this.refreshTimer);
        this.refreshTimer = undefined;
        return;
      }
      group = (group + 1) % GROUPS;
      this.refresh(
        [...this.boxes].filter((box) => box.started && box.group === group),
        group
      );
    }, REFRESH_INTERVAL_MS / GROUPS).unref();
  }

  private refresh(boxes: Box[], group: number) {
    const items: object[] = [];
    for (const box of boxes) {
      try {
        const usage = this.readUsage(box);
        if (!usage) {
          void this.checkEnded(box);
          continue;
        }
        box.endedCheck = undefined;
        if (box.state.notHidden) continue;
        box.state.counters = advance(box.state.counters, usage, box.state, Date.now());
        box.usage = usage;
        this.writeFiles(box, usage);
        this.save(box);
        items.push({
          id: box.state.id,
          used: Math.floor(usedMemory(usage, box.state.limit)),
          load: box.state.counters.load.map((v) => Math.round(v * 65536)),
          processes: usage.processes
        });
      } catch (error: any) {
        if (!box.complained) {
          this.options.log.warn(
            `Cannot refresh the shown hardware of ${box.state.instanceUuid}: ${error?.message}`
          );
        }
        box.complained = true;
      }
    }
    if (!items.length || this.updating.has(group)) return;
    this.updating.add(group);
    this.options.client
      .request("update", { boxes: items })
      .catch(() => {
        // Logged by the client. The numbers stand still until it is back.
      })
      .finally(() => this.updating.delete(group));
  }

  /** Undefined when the container has no control group (any more). */
  private readUsage(box: Box): Usage | undefined {
    const { id } = box.state;
    box.cgroup ??= [`system.slice/docker-${id}.scope`, `docker/${id}`]
      .map((v) => `${CGROUP}/${v}`)
      .find((v) => fs.existsSync(this.host(v)));
    if (!box.cgroup) return undefined;
    if (this.tryRead(`${box.cgroup}/memory.current`) === undefined) {
      box.cgroup = undefined;
      return undefined;
    }
    if (box.state.notHidden) return NO_USAGE;
    return parseUsage((name) => this.tryRead(`${box.cgroup}/${name}`));
  }

  /**
   * No control group: the container ended, is being restarted by somebody, or the
   * group is in a place only Docker knows.
   */
  private async checkEnded(box: Box) {
    const now = Date.now();
    if (box.endedCheck && now - box.endedCheck.at < ENDED_CHECK_INTERVAL_MS) return;
    const check = (box.endedCheck = { at: now, stopped: box.endedCheck?.stopped ?? 0 });
    try {
      const { State } = await this.options.docker.getContainer(box.state.id).inspect();
      if (State.Running && State.Pid) {
        const line = this.tryRead(`/proc/${State.Pid}/cgroup`)?.trim().split("::")[1] ?? "";
        const end = line.indexOf(box.state.id);
        if (end < 0) return;
        const rest = line.slice(end).split("/")[0].length;
        box.cgroup = `${CGROUP}${line.slice(0, end + rest)}`;
      } else if (++check.stopped > 1) {
        await this.remove(box);
      }
    } catch (error: any) {
      if (error?.statusCode === 404) await this.remove(box);
    }
  }

  private writeFiles(box: Box, usage: Usage) {
    const { state, folder } = box;
    if (!folder) return;
    const host = this.readHostFiles();
    const used = usedMemory(usage, state.limit);
    const files = {
      meminfo: meminfoText(host.meminfo, usage, state.limit),
      stat: statText(host.stat, state.counters, usage, state.cores),
      loadavg: loadavgText(state.counters, usage),
      diskstats: diskstatsText(host.diskstats, host.swaps),
      memory_current: `${used}\n`,
      memory_peak: `${Math.max(state.counters.peak, used)}\n`,
      memory_stat: memoryStatText(usage, state.limit)
    };
    for (const [name, text] of Object.entries(files)) this.options.state.write(folder, name, text);
  }

  private save(box: Box) {
    if (box.folder) this.options.state.save(box.folder, box.state);
  }

  /* ---- reading the machine ---- */

  private find(containerId?: string) {
    if (!containerId) return undefined;
    for (const box of this.boxes) if (box.state.id === containerId) return box;
    return undefined;
  }

  private host(file: string) {
    return this.options.host ? path.join(this.options.host, file) : file;
  }

  private read(file: string) {
    return fs.readFileSync(this.host(file), "utf8");
  }

  private tryRead(file: string) {
    try {
      return this.read(file);
    } catch {
      return undefined;
    }
  }

  private list(folder: string) {
    try {
      return fs.readdirSync(this.host(folder));
    } catch {
      return [];
    }
  }

  private readHostFiles() {
    const now = Date.now();
    if (!this.hostFiles || Math.abs(now - this.hostFiles.at) > REFRESH_INTERVAL_MS / 2) {
      this.hostFiles = {
        at: now,
        files: {
          meminfo: this.read("/proc/meminfo"),
          stat: this.read("/proc/stat"),
          diskstats: this.tryRead("/proc/diskstats") ?? "",
          swaps: this.tryRead("/proc/swaps") ?? ""
        }
      };
    }
    return this.hostFiles.files;
  }

  /** A control group that has the same files as one of a container. */
  private sampleCgroup() {
    return ["system.slice", "docker", "user.slice"]
      .map((v) => `${CGROUP}/${v}`)
      .find((v) => fs.existsSync(this.host(`${v}/memory.stat`)));
  }
}
