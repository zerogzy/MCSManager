/** What one container is shown and why (design D4, D6). No access to files here. */

const MB = 1024 * 1024;

export interface ShownLimits {
  /** Bytes, 0 without a memory limit. */
  limit: number;
  /** Real numbers of the shown cores, ascending. */
  cores: number[];
}

/** "0-3,8" as the kernel writes it. */
export function parseCoreList(text: string): number[] {
  const cores = new Set<number>();
  for (const part of text.trim().split(",")) {
    if (!part.trim()) continue;
    const [from, to = from] = part.split("-").map(Number);
    for (let i = from; i <= to; i++) cores.add(i);
  }
  return [...cores].sort((a, b) => a - b);
}

export function formatCoreList(cores: number[]): string {
  const ranges: string[] = [];
  for (let i = 0; i < cores.length;) {
    let end = i;
    while (cores[end + 1] === cores[end] + 1) end++;
    ranges.push(end > i ? `${cores[i]}-${cores[end]}` : `${cores[i]}`);
    i = end + 1;
  }
  return ranges.join(",");
}

/**
 * The limits come from the instance settings, never from the cgroup: Docker
 * creates that before it writes the limits, and a look in between would show
 * the real machine.
 */
export function shownLimits(
  docker: { memory?: number; cpuUsage?: number; cpusetCpus?: string },
  online: number[]
): ShownLimits {
  const pinned = docker.cpusetCpus ? parseCoreList(docker.cpusetCpus) : [];
  const allowed = pinned.length ? pinned.filter((core) => online.includes(core)) : online;
  const cpu = Number(docker.cpuUsage) || 0;
  const count = cpu > 0 ? Math.min(allowed.length, Math.ceil(cpu / 100)) : allowed.length;
  const memory = Number(docker.memory) || 0;
  if (!count) throw new Error(`none of the cores ${docker.cpusetCpus} is online`);
  return { limit: memory > 0 ? Math.floor(memory * MB) : 0, cores: allowed.slice(0, count) };
}

export interface Usage {
  /** Bytes in RAM and in swap, memory.current and memory.swap.current. */
  current: number;
  swap: number;
  /** memory.stat */
  stat: Record<string, number>;
  /** Microseconds */
  user: number;
  system: number;
  processes: number;
}

export const NO_USAGE: Usage = {
  current: 0,
  swap: 0,
  stat: {},
  user: 0,
  system: 0,
  processes: 1
};

/** "name 123" per line */
export function parseCounters(text: string): Record<string, number> {
  const result: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const [name, value] = line.split(" ");
    if (value !== undefined) result[name] = Number(value) || 0;
  }
  return result;
}

/** Reads the files of a cgroup through `read`, which returns undefined for a missing one. */
export function parseUsage(read: (name: string) => string | undefined): Usage {
  const cpu = parseCounters(read("cpu.stat") ?? "");
  return {
    current: Number(read("memory.current")) || 0,
    swap: Number(read("memory.swap.current")) || 0,
    stat: parseCounters(read("memory.stat") ?? ""),
    user: cpu.user_usec ?? 0,
    system: cpu.system_usec ?? 0,
    processes: Number(read("pids.current")) || 1
  };
}

/** Bytes that are in swap only; "swapcached" pages are counted in both places. */
export function swappedOut(usage: Usage) {
  return Math.max(0, usage.swap - (usage.stat.swapcached ?? 0));
}

/** The one number for used memory: RAM plus swap, at most the limit. */
export function usedMemory(usage: Usage, limit: number) {
  const used = usage.current + swappedOut(usage);
  return limit ? Math.min(limit, used) : used;
}

export interface Counters {
  /** Time of the last refresh in ms, 0 before the first. */
  at: number;
  /** Microseconds; idle is summed over the shown cores. */
  user: number;
  system: number;
  idle: number;
  load: [number, number, number];
  peak: number;
}

export const NO_COUNTERS: Counters = {
  at: 0,
  user: 0,
  system: 0,
  idle: 0,
  load: [0, 0, 0],
  peak: 0
};

const LOAD_SECONDS = [60, 300, 900];

/** The counters after a refresh. None of them ever gets smaller. */
export function advance(
  before: Counters,
  usage: Usage,
  limits: ShownLimits,
  now: number
): Counters {
  const user = Math.max(before.user, usage.user);
  const system = Math.max(before.system, usage.system);
  const seconds = before.at ? Math.max(0, now - before.at) / 1000 : 0;
  const busy = user + system - before.user - before.system;
  let { idle, load } = before;
  if (seconds > 0) {
    idle += Math.max(0, seconds * 1e6 * limits.cores.length - busy);
    const cores = busy / 1e6 / seconds;
    load = load.map((value, i) => {
      const keep = Math.exp(-seconds / LOAD_SECONDS[i]);
      return value * keep + cores * (1 - keep);
    }) as Counters["load"];
  }
  const peak = Math.max(before.peak, usedMemory(usage, limits.limit));
  return { at: now, user, system, idle, load, peak };
}
