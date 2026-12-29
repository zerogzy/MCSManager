import fs from "fs-extra";
import path from "path";

/** A small copy of what the daemon reads on a machine with 8 cores, 64 GB and swap on zram. */
export const MEMINFO = `MemTotal:       65536000 kB
MemFree:        40000000 kB
MemAvailable:   50000000 kB
Buffers:          200000 kB
Cached:          9000000 kB
SwapCached:         1234 kB
Active:          7000000 kB
Inactive(anon):  3000000 kB
SwapTotal:       8388604 kB
SwapFree:        8000000 kB
Zswap:              4096 kB
AnonPages:       5000000 kB
CommitLimit:    41156604 kB
VmallocUsed:       70000 kB
HugePages_Total:       0
Hugepagesize:       2048 kB
DirectMap4k:      500000 kB
`;

export const STAT = `cpu  1000 2 3000 400000 50 0 6 0 0 0
cpu0 100 0 300 40000 5 0 1 0 0 0
intr 123456 1 2 3
ctxt 999999
btime 1766000000
processes 54321
`;

export const DISKSTATS = `   8       0 sda 100 1 2 3 4 5 6 7 0 8 9 0 0 0 0 0 0
   8       2 sda2 10 1 2 3 4 5 6 7 0 8 9 0 0 0 0 0 0
 253       0 zram0 55 0 2 3 4 5 6 7 0 8 9 0 0 0 0 0 0
`;

export const SWAPS = `Filename				Type		Size		Used		Priority
/dev/zram0                              partition	8388604		388604		100
/dev/sda2                               partition	1000000		0		-2
`;

export const CPUINFO = Array.from(
  { length: 8 },
  (_, i) => `processor	: ${i}
model name	: Example CPU
physical id	: 0
siblings	: 8
core id		: ${i}
cpu cores	: 8
apicid		: ${i}
flags		: fpu sse2`
).join("\n\n");

export function cgroupFiles(values: { current?: number; swap?: number; user?: number } = {}) {
  return {
    "memory.current": `${values.current ?? 0}\n`,
    "memory.swap.current": `${values.swap ?? 0}\n`,
    "memory.max": "max\n",
    "memory.peak": "0\n",
    "memory.swap.max": "max\n",
    "memory.stat":
      "anon 1000\nfile 5000\ninactive_anon 100\nactive_anon 900\ninactive_file 4096\nswapcached 0\npgmajfault 77\npgscan 5\nworkingset_refault_anon 6\nzswpin 9\n",
    "cpu.stat": `usage_usec 0\nuser_usec ${values.user ?? 0}\nsystem_usec 0\n`,
    "pids.current": "3\n"
  };
}

function writeTree(root: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) fs.outputFileSync(path.join(root, name), text);
}

export function writeCgroup(
  root: string,
  group: string,
  values?: Parameters<typeof cgroupFiles>[0]
) {
  const folder = path.join(root, "sys/fs/cgroup", group);
  writeTree(folder, cgroupFiles(values));
  return folder;
}

export function writeHost(root: string) {
  writeTree(root, {
    "proc/meminfo": MEMINFO,
    "proc/stat": STAT,
    "proc/diskstats": DISKSTATS,
    "proc/swaps": SWAPS,
    "proc/cpuinfo": CPUINFO,
    "proc/buddyinfo": "Node 0",
    "proc/sys/kernel/random/boot_id": "boot-1\n",
    "sys/devices/system/cpu/online": "0-7\n",
    "sys/devices/system/cpu/possible": "0-15\n",
    "sys/kernel/debug/x": "",
    "sys/kernel/mm/ksm/run": "0"
  });
  writeCgroup(root, "system.slice");
}
