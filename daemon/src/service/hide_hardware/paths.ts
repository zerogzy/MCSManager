import path from "path";

/**
 * Which kernel paths a hidden container may read (design D4). Everything below a
 * folder listed here that is not listed itself is masked, so an entry added by a
 * new kernel or driver cannot tell anything.
 */
type AllowList = Record<string, string>;

const KEEP: AllowList = {
  "/proc":
    "cgroups cmdline consoles cpuinfo crypto devices diskstats driver execdomains fb filesystems kallsyms key-users kmsg loadavg locks meminfo misc modules mounts net partitions self stat swaps sys sysrq-trigger sysvipc thread-self tty uptime version version_signature",
  "/sys": "class devices fs hypervisor kernel",
  "/sys/class": "net tty",
  "/sys/devices": "system virtual",
  "/sys/devices/system": "clocksource cpu",
  "/sys/devices/virtual": "net tty",
  "/sys/fs": "bpf cgroup fuse selinux",
  // Not uevent_seqnum: every block of memory and every core counts it up at the start.
  "/sys/kernel": "address_bits cgroup cpu_byteorder fscaps mm notes security uevent_helper",
  "/sys/kernel/mm": "hugepages transparent_hugepage"
};

/** In addition for an instance with a graphics card or a passed-through device. */
const KEEP_WITH_DEVICES: AllowList = {
  "/proc": "bus",
  "/proc/bus": "pci input",
  "/sys": "bus dev module",
  "/sys/bus": "pci usb usb-serial",
  "/sys/class": "drm graphics hidraw input sound usbmisc video4linux",
  "/sys/dev": "char",
  "/sys/devices": "pci*",
  "/sys/devices/virtual": "drm graphics input misc",
  "/sys/module": "amdgpu drm* i915 nouveau nvidia* xe"
};

/** Entries inside the folders above that depend on the memory or the cores. */
const MASKED = [
  // runc refuses a mount onto this one
  "/proc/partitions",
  "/proc/sys/user",
  ...["file-max", "file-nr", "epoll/max_user_watches"].map((v) => `/proc/sys/fs/${v}`),
  ...["inotify/max_user_watches", "fanotify/max_user_marks"].map((v) => `/proc/sys/fs/${v}`),
  ...["threads-max", "watchdog_cpumask"].map((v) => `/proc/sys/kernel/${v}`),
  ...["min_free_kbytes", "user_reserve_kbytes", "admin_reserve_kbytes"].map(
    (v) => `/proc/sys/vm/${v}`
  ),
  ...["rps_default_mask", "flow_limit_cpu_bitmap"].map((v) => `/proc/sys/net/core/${v}`),
  ...[
    "tcp_ehash_entries",
    "udp_hash_entries",
    "tcp_max_syn_backlog",
    "tcp_max_tw_buckets",
    "tcp_max_orphans",
    "tcp_mem",
    "udp_mem"
  ].map((v) => `/proc/sys/net/ipv4/${v}`),
  ...["nf_conntrack_buckets", "nf_conntrack_expect_max", "nf_conntrack_max"].map(
    (v) => `/proc/sys/net/netfilter/${v}`
  ),
  "/proc/sys/net/nf_conntrack_max",
  ...[
    "cpuset.cpus.effective",
    "memory.numa_stat",
    "memory.zswap.max",
    "memory.zswap.writeback",
    "cpu.pressure",
    "io.pressure",
    "irq.pressure",
    "memory.pressure",
    "io.stat"
  ].map((v) => `/sys/fs/cgroup/${v}`)
];

/**
 * What Docker masks on its own. Setting MaskedPaths replaces that list, so it is
 * always added. A test compares it with the installed Docker.
 */
export const DOCKER_MASKED_PATHS = [
  "/proc/acpi",
  "/proc/asound",
  "/proc/interrupts",
  "/proc/kcore",
  "/proc/keys",
  "/proc/latency_stats",
  "/proc/sched_debug",
  "/proc/scsi",
  "/proc/timer_list",
  "/proc/timer_stats",
  "/sys/devices/virtual/powercap",
  "/sys/firmware"
];

const isInside = (file: string, folder: string) => file === folder || file.startsWith(`${folder}/`);

function matches(name: string, patterns: string[]) {
  return patterns.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : p === name));
}

export interface PathOptions {
  /** Names in a folder of the host, empty when there is none. */
  list(folder: string): string[];
  /** Targets of the administrator's own mounts. */
  mounted: string[];
  withDevices: boolean;
}

/** The paths to mask in a container. */
export function maskedPaths({ list, mounted, withDevices }: PathOptions): string[] {
  const keep = new Map<string, string[]>();
  for (const allowed of withDevices ? [KEEP, KEEP_WITH_DEVICES] : [KEEP]) {
    for (const [folder, names] of Object.entries(allowed)) {
      keep.set(folder, [...(keep.get(folder) ?? []), ...names.split(" ")]);
    }
  }
  const masks = new Set([...DOCKER_MASKED_PATHS, ...MASKED]);
  for (const [folder, names] of keep) {
    for (const name of list(folder)) {
      if (folder === "/proc" && /^\d+$/.test(name)) continue;
      if (!matches(name, names)) masks.add(`${folder}/${name}`);
    }
  }
  const targets = mounted.map((v) => path.posix.normalize(v).replace(/(.)\/$/, "$1"));
  return [...masks].flatMap((mask) => around(mask, targets, list)).sort();
}

/**
 * Keeps the mounts of the administrator reachable: no mask at or below one, and
 * a mask above one is replaced by masks on everything beside it.
 */
function around(mask: string, targets: string[], list: PathOptions["list"]): string[] {
  if (targets.some((target) => isInside(mask, target))) return [];
  if (!targets.some((target) => isInside(target, mask))) return [mask];
  return list(mask).flatMap((name) => around(`${mask}/${name}`, targets, list));
}

/** Whether our mount onto this path has to give way to one of the administrator. */
export function isTaken(target: string, mounted: string[]) {
  return mounted.some((v) => isInside(target, path.posix.normalize(v).replace(/(.)\/$/, "$1")));
}
