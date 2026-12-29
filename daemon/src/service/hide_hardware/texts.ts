import { Counters, formatCoreList, swappedOut, Usage, usedMemory } from "./figures";

/**
 * The text of every replaced file. A reader may see the moment in which a file
 * is written, so a line keeps its length whatever the numbers are: old and new
 * lines then start at the same places.
 */

const LINE_WIDTH = 120;
const DISK_LINE_WIDTH = 220;
const kB = (bytes: number) => Math.floor(bytes / 1024);
const fixed = (line: string, width = LINE_WIDTH) => line.padEnd(width) + "\n";

export interface HostFiles {
  meminfo: string;
  stat: string;
  diskstats: string;
  swaps: string;
}

function hostTotal(meminfo: string): number {
  return Number(/^MemTotal:\s+(\d+) kB/m.exec(meminfo)?.[1]) * 1024;
}

/** /proc/meminfo: the lines of the host, with the numbers of the instance or 0. */
export function meminfoText(host: string, usage: Usage, limit: number) {
  const { stat } = usage;
  const total = kB(limit || hostTotal(host));
  const used = Math.min(total, kB(usedMemory(usage, limit)));
  const away = swappedOut(usage);
  const values: Record<string, number> = {
    MemTotal: total,
    MemFree: total - used,
    MemAvailable: Math.min(total, total - used + kB(stat.inactive_file ?? 0)),
    Cached: kB(stat.file ?? 0),
    Active: kB((stat.active_anon ?? 0) + (stat.active_file ?? 0)),
    Inactive: kB((stat.inactive_anon ?? 0) + (stat.inactive_file ?? 0) + away),
    "Active(anon)": kB(stat.active_anon ?? 0),
    "Inactive(anon)": kB((stat.inactive_anon ?? 0) + away),
    "Active(file)": kB(stat.active_file ?? 0),
    "Inactive(file)": kB(stat.inactive_file ?? 0),
    AnonPages: kB((stat.anon ?? 0) + away),
    Mapped: kB(stat.file_mapped ?? 0),
    Shmem: kB(stat.shmem ?? 0),
    Slab: kB(stat.slab ?? 0),
    SReclaimable: kB(stat.slab_reclaimable ?? 0),
    SUnreclaim: kB(stat.slab_unreclaimable ?? 0),
    Dirty: kB(stat.file_dirty ?? 0),
    Writeback: kB(stat.file_writeback ?? 0)
  };
  const width = Math.max(8, String(total).length);
  return host
    .trim()
    .split("\n")
    .map((line) => {
      const name = line.slice(0, line.indexOf(":"));
      const value =
        name === "Hugepagesize"
          ? Number(/\d+/.exec(line)?.[0])
          : Math.min(total, values[name] ?? 0);
      const unit = line.endsWith(" kB") ? " kB" : "";
      return `${`${name}:`.padEnd(16)}${String(value).padStart(width)}${unit}\n`;
    })
    .join("");
}

/** /proc/stat */
export function statText(host: string, counters: Counters, usage: Usage, cores: number[]) {
  const ticks = (microseconds: number) => Math.floor(microseconds / 10000);
  const line = (name: string, share: number) =>
    fixed(
      `${name} ${ticks(counters.user / share)} 0 ${ticks(counters.system / share)} ` +
        `${ticks(counters.idle / share)} 0 0 0 0 0 0`
    );
  return (
    line("cpu ", 1) +
    cores.map((core) => line(`cpu${core}`, cores.length)).join("") +
    "intr 0\nctxt 0\n" +
    `${/^btime \d+$/m.exec(host)?.[0] ?? "btime 0"}\n` +
    fixed(`processes ${usage.processes}`, 24) +
    "procs_running 1\nprocs_blocked 0\nsoftirq 0 0 0 0 0 0 0 0 0 0 0\n"
  );
}

export function loadavgText(counters: Counters, usage: Usage) {
  const load = counters.load.map((value) => value.toFixed(2)).join(" ");
  return fixed(`${load} 1/${usage.processes} ${usage.processes}`, 60);
}

export const SWAPS_TEXT = "Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n";

/** /proc/diskstats without the devices that are swap space. */
export function diskstatsText(host: string, swaps: string) {
  const hidden = new Set(
    swaps
      .split("\n")
      .slice(1)
      .map((line) => /^\/dev\/(\S+)/.exec(line)?.[1])
  );
  return host
    .split("\n")
    .filter((line) => {
      const name = line.trim().split(/\s+/)[2];
      return name && !hidden.has(name) && !/^zram\d/.test(name);
    })
    .map((line) => fixed(line, DISK_LINE_WIDTH))
    .join("");
}

/** /proc/cpuinfo: the real processors, reduced to the shown ones. */
export function cpuinfoText(host: string, cores: number[]) {
  const blocks = new Map(
    host
      .trim()
      .split(/\n\n+/)
      .map((block) => [Number(/^processor\s*: (\d+)/m.exec(block)?.[1]), block])
  );
  const any = [...blocks.values()][0] ?? "";
  return cores
    .map((core) => {
      const text = (blocks.get(core) ?? any)
        .replace(/^(processor|core id|apicid|initial apicid)(\s*): .*$/gm, `$1$2: ${core}`)
        .replace(/^(siblings|cpu cores)(\s*): .*$/gm, `$1$2: ${cores.length}`)
        .replace(/^(physical id)(\s*): .*$/gm, "$1$2: 0");
      return `${text}\n\n`;
    })
    .join("");
}

// Counters that tell about swapping or about the pressure on the machine. The size
// of "percpu" grows with every core of the machine.
const HIDDEN_COUNTER =
  /swap|swp|refault|^percpu$|^pg(scan|steal|refill|activate|deactivate|demote|promote|majfault)|^workingset_/;

/** memory.stat of the cgroup. Memory in swap counts as used, at most up to the limit. */
export function memoryStatText(usage: Usage, limit: number) {
  const away = swappedOut(usage);
  const { stat } = usage;
  const upTo = (most: number, value: number) => (limit ? Math.min(most, value) : value);
  const shown: Record<string, number> = {
    anon: upTo(limit, (stat.anon ?? 0) + away),
    inactive_anon: upTo(
      Math.max(0, limit - (stat.active_anon ?? 0)),
      (stat.inactive_anon ?? 0) + away
    )
  };
  return Object.entries(stat)
    .map(([name, value]) => {
      if (HIDDEN_COUNTER.test(name)) return fixed(`${name} 0`, 48);
      return fixed(`${name} ${shown[name] ?? value}`, 48);
    })
    .join("");
}

/** A mask as in /sys: "ff" or "1,00000003", 32 cores per group. */
export function coreMask(cores: number[]) {
  let mask = 0n;
  for (const core of cores) mask |= 1n << BigInt(core);
  const digits = mask.toString(16);
  return digits.replace(/\B(?=(.{8})+$)/g, ",");
}

/**
 * /sys/devices/system/cpu as path → text. "possible" is a round number, like on
 * a virtual machine with room for more cores: MongoDB crashes when it equals the
 * shown cores, and Java 8 finds no processor when the cores are renumbered.
 */
export function cpuFolder(cores: number[], possible: number): Record<string, string> {
  const top = cores[cores.length - 1];
  const list = `${formatCoreList(cores)}\n`;
  const all = `${coreMask(cores)}\n`;
  const zeroTo = (n: number) => (n ? `0-${n}\n` : "0\n");
  let room = 128;
  while (room < possible) room *= 2;
  const files: Record<string, string> = {
    online: list,
    present: zeroTo(top),
    possible: zeroTo(room - 1),
    offline: "\n",
    isolated: "\n",
    kernel_max: `${room - 1}\n`
  };
  for (let core = 0; core <= top; core++) {
    if (!cores.includes(core)) {
      files[`cpu${core}/`] = "";
      continue;
    }
    const one = `${coreMask([core])}\n`;
    const topology = {
      core_id: `${core}\n`,
      physical_package_id: "0\n",
      die_id: "0\n",
      cluster_id: "0\n",
      thread_siblings: one,
      thread_siblings_list: `${core}\n`,
      core_cpus: one,
      core_cpus_list: `${core}\n`,
      core_siblings: all,
      core_siblings_list: list,
      package_cpus: all,
      package_cpus_list: list
    };
    for (const [name, text] of Object.entries(topology))
      files[`cpu${core}/topology/${name}`] = text;
  }
  return files;
}
