# Design

## Context

See `proposal.md` for the motivation and `specs/` for the required behaviour. What shapes the approach:

- Docker instances are created in one place, `SetupDockerContainer.onStart` in `daemon/src/service/docker_process_service.ts`. Update commands that run in a container go through the same class. Containers use `AutoRemove`, have no restart policy, keep running while the daemon is stopped, and are taken over again by `takeover_container.ts`.
- A container shares the kernel with the host. Files under `/proc` and `/sys` can be covered by mounts, but `sysinfo(2)`, `sched_getaffinity(2)`, `statfs(2)` and the per-process files cannot; Java and most runtimes use both kinds.
- The built-in update delivers only `app.js`, never `lib/`. The backup component (`daemon/src/service/backup/component.ts`) already solves "a verified binary that may have to be downloaded".
- The `latest` release of the repository is the update source, and `release.yml` and `docker.yml` run for every published release.
- A prototype was measured on Debian 13 (kernel 6.12, Docker 29.5.3, runc 1.3.5). It is in `.local/hide-hardware-prototype/` (not committed) and is a reference, not code to copy. Statements marked "measured" come from it.

## Goals / Non-Goals

**Goals:**

- One mechanism, all or nothing, so that "on" always means the full protection described in the specs.
- An instance never depends on the hiding: when anything fails, it starts and runs as before.
- No effect on a node where the switch is off.

**Non-Goals:**

- A security boundary against purpose-built programs. `getcpu(2)` and timing can still tell which core a thread runs on.
- Older systems, ARM, Podman, rootless Docker, a daemon in Docker. They are detected and reported, not worked around.
- Changing real limits. The feature only changes what is shown, with three exceptions that are needed to hide: the single request limit (D6), the fixed process and signal limits (D4), and refused files (D5).

## Decisions

### D1: Files written by the daemon plus eBPF programs, no lxcfs

The daemon writes the replaced files itself and mounts them into the container. eBPF programs cover what mounts cannot. The daemon already knows the limits, the exemptions and the container, so lxcfs would add a package and a FUSE process whose crash breaks every running container, and would still need the eBPF part.

Alternatives: lxcfs (above); `LD_PRELOAD` (ignored by static and Go programs, removable by the user); gVisor or VMs (another product).

### D2: One separate native program, built from this repository

`daemon/native/hide-hardware/` holds a C program with libbpf and the embedded eBPF objects, linked statically, x86_64 only, about 2 MB. It is called "the component" below.

- eBPF helpers that this needs are available to GPL programs only, so this folder is GPL-2.0 with its own `LICENSE`. It runs as its own process with a text protocol; the daemon stays Apache-2.0. `README.md` names it like restic, and the license text ships next to the binary, together with the versions and licenses of the linked libraries.
- Kernel types come from a small header with only the used fields (`preserve_access_index`), not from a generated `vmlinux.h` of several MB. libbpf adapts the offsets to the running kernel, so nothing is compiled on the node.

Alternative: loading from Node through a native module. It would need a prebuilt binary per Node ABI, and it would put GPL code into the daemon process.

### D3: Programs stay in the kernel, the process only loads and updates

The component starts as a child of the daemon, loads and attaches the programs, and pins links and maps under `/sys/fs/bpf/mcsm-<hash of the install path>/v<version with underscores>/` (mode 0700, bpffs allows no dots). Pinned programs keep working when the process or the daemon ends.

The daemon talks to it in JSON lines over stdin and stdout, one answer per request:

| Request | Meaning |
|---|---|
| `prepare` | Reuse complete pins of this version or load, attach and pin; run the self-test (D8) |
| `check` | Load all programs without attaching them (D8) |
| `register {id, cpus, limit}` | Before the container starts |
| `update {boxes: [{id, used, load, processes}]}` | Once a second, in groups, several containers in one line |
| `unregister {id}` | End of a container |
| `list` | Registered containers with their version, and all pinned versions; for the reconciliation after a restart |
| `sweep {versions}` | Unpin the listed versions |

- Container IDs must match `^[0-9a-f]{64}$`; numbers are range-checked. End of stdin ends the process.
- When the process dies it is restarted with growing delay. Running instances stay hidden, only their numbers stand still.
- Programs find the container by the name of its cgroup or of a parent (`docker-<id>.scope` with the systemd driver, `<id>` with cgroupfs), so an entry made before the start is in force from the first instruction. A task outside a registered container leaves every program after that lookup.
- One map holds everything per container: core mask, number of cores, limit, used bytes, load, processes. Entries are changed under `BPF_F_LOCK`, so a program never sees half of an update. A process that was started again opens the pinned map by itself; `update` and `unregister` need no new `prepare`. New fields are only appended. The component writes maps of older versions with their own value size, so an instance started before an upgrade keeps being refreshed.

Alternative: a new process per operation. Starting a process every second for each refresh costs more than the refresh.

### D4: Files and mounts

**State directory.** `/run/mcsmanager-<hash of the install path>/` is a tmpfs of its own with fixed `size` and `nr_inodes`. The default size of a tmpfs is half of the memory, and `df` and `stat -f` would show it. One directory per container holds the files and `state.json` (container ID, instance, limits, cores, component version, counters).

**Covered with files:** `/proc/{meminfo,stat,loadavg,swaps,cpuinfo,diskstats}`, `/sys/devices/system/cpu`, and in `/sys/fs/cgroup`: `memory.{current,peak,stat}`, `memory.swap.{max,current,high,peak,events}`, `memory.zswap.current`. The CPU directory depends only on the set of cores, so containers with the same set share it.

**Rules for writing:**

- A bind mount follows the inode, so files are changed in place, with one `write` of the full content. Lines are padded to a fixed length and a file never becomes shorter, so a reader never sees a truncated file and every line stays where it is. A read at the moment of a write can combine two refreshes, because tmpfs does not lock reads against writes; both hold only shown values. Measured with about 10,000 writes per second instead of one: 6.5 million reads, none truncated, 4,479 with lines of two refreshes, 13 with a number that was half replaced.
- **Limits come from the instance settings, never from the cgroup.** Docker creates the cgroup before it writes the limits. A refresh in that moment reads `max` and would publish the real total. Measured: 16 of 24 starts exposed it, 0 of 24 with the limit from the settings.
- Containers are refreshed once a second, spread over the second.

**Core numbers.** `online` lists the shown cores with their real numbers, `present` and the `cpuN` folders go from 0 to the highest shown number, `possible` is `0-127` (the next power of two on larger machines). Measured: with `possible` equal to the shown cores MongoDB 8 crashes, and with renumbered cores Java 8 finds 0 processors on a pinned instance. As a side effect `nproc --all` prints 128.

**Everything else** under `/proc` and `/sys` follows an allow list (`KEEP` in the prototype): at creation the daemon lists the real directories and passes every entry that is not on the list as `MaskedPaths`, plus known entries inside kept directories (`/proc/partitions`, memory-derived sysctls, pressure files and so on). `MaskedPaths` replaces Docker's default list, so the defaults are kept as a constant and always added; a CI test compares the constant with what the installed Docker reports.

**Derived limits.** `ulimit -i` and the default `pids.max` follow from the memory size, so hidden containers get `sigpending=65535` and `PidsLimit=16384`. `file-max` and `file-nr` follow from it as well and are masked. `CgroupnsMode` is always `private`, because the covered cgroup files are at the root of the container's own namespace.

**Administrator mounts** win: Docker refuses a duplicate target, so our mount for that path is left out, and masks at or below it are dropped. **GPU and device instances** get a longer allow list (PCI, DRM and vendor module entries).

### D5: eBPF programs

| Hook | Purpose |
|---|---|
| `fexit` `sysinfo`, `sched_getaffinity`, `statfs`, `fstatfs`, 64 and 32 bit | Total, free, swap, load, processes; core mask; memory-derived tmpfs sizes |
| `fexit` `sched_getattr`, `sched_rr_get_interval`, 64 and 32 bit | The time slice of an ordinary process, which the kernel derives from the number of cores (up to 8); shown as 0, as before Linux 6.12 |
| `fexit/seq_read` | `/proc/<pid>/{status,stat,statm,smaps_rollup,oom_score}` |
| `fexit/seq_read_iter` | Second number of `/proc/uptime` |
| `fexit/netlink_recvmsg` | Queue counts of network devices |
| `fmod_ret/security_file_open` | Refuses `smaps`, `numa_maps`, `pagemap`, `/proc/<pid>/sched` (time slice), `softnet_stat`, `/proc/net/stat/*`, `rps_cpus`, `xps_cpus`, `local_cpus`, `local_cpulist`, `cpu_list` |
| `fmod_ret/security_file_permission` | Refuses `sendfile` and `splice` from `/proc/uptime`, which bypass the rewritten read |
| `fmod_ret/security_file_ioctl`, `security_file_ioctl_compat`, `security_netlink_send` | Refuses the query behind `ethtool -l` |
| `fmod_ret/security_task_setscheduler` | Binding only to cores that are not shown returns `EINVAL` |
| `fmod_ret/security_vm_enough_memory_mm` | Single request limit (D6) |

- Text is replaced within its original length. When a number grows, digits are taken from a later number nobody uses.
- The number is rewritten whatever part of the text a read returns, so reading byte by byte shows nothing. The read that takes the rest of a text resets the position in the kernel's buffer; its length is then what was read so far. The C library reads 1024 bytes at a time and gets there with every `status`.
- `readv` and `recvmsg` with up to eight parts are followed. More parts are refused for `/proc/uptime`; for network messages, more parts or parts that split a number keep the real queue count, which takes a program written for it.
- `sysinfo` reports the limit plus one page, otherwise Java concludes that there is no container limit. A 32-bit caller gets a `mem_unit` of 4096 when the total does not fit.
- Core checks use the mask from the map, not "the first n", so pinned instances are correct.
- Costs, measured: reading a process status takes 4 µs with one copy and 8 µs with four, opening a file 0.1 to 0.2 µs more. Start times of Minecraft servers did not change.

**Preemption.** The kernel skips a tracing program when the same program is already active on that core. With full preemption another reader can get in, and the skipped program lets real values through. Measured under a load of 24 readers: 1 copy 7.8% leaked, 2 copies 0.44%, 3 copies 1 of 281,543, 4 copies 0 of 724,429; without full preemption 1 copy leaked 0 of 246,436. So the component attaches four copies unless the kernel states `none` or `voluntary`. Each program marks what it has already changed, so copies do not add up.

### D6: One definition of used memory, and the request limit

```
used = min(limit, memory.current + memory.swap.current - swapcached)
```

`swapcached` pages are counted in both. The daemon calculates this once a second and uses the one number for `meminfo`, `memory.current`, the map (`sysinfo`) and the panel. For a process it is resident plus swapped pages, at most the limit, calculated in the kernel at the time of the read. Without a memory limit the total is the real one and the usage is still the instance's own.

Counters that show swapping (`memory.stat`: all swap, refault, scan and steal entries and `pgmajfault`) are written as 0.

A single request above the limit is refused where the kernel checks memory commitments. Requests below 64 MB pass without a lookup. A fork passes as well: it asks again for every area of the parent, and the kernel joins neighbouring requests to one area, so Redis could not save above half of its limit otherwise. The daemon does not parse start commands for `-Xms`: Java can also get it from variables, scripts and argument files, while the kernel check sees the real request. It cannot allow more than the kernel does, hence the exception in the spec.

### D7: Start sequence

1. Is hiding wanted: node switch on, instance not exempted, not privileged. If not, nothing changes.
2. Wait until the service is ready, at most 10 seconds and only while it is preparing. A download in progress is not waited for.
3. Write the files, create the container with mounts, masks and limits, register the ID, start.
4. If a step fails, remove that container with its anonymous volumes and start once more without hiding. If this works, the instance is recorded as not hidden. If it fails too, its error is reported as today; the cause was not the hiding.

`SetupDockerContainer.onStop` unregisters and deletes the files. The reason of a failure goes to the daemon log and the service, never to `instance.println` or `instance.info`, which regular users receive.

At daemon start: cheap checks and `prepare` begin before instances load. The service then compares `state.json` files, map entries and running containers, resumes the refresh of living ones and removes the rest. `autoStart` waits for readiness with the same limit of 10 seconds.

### D8: What counts as supported

Checks in this order, the first failure gives the reason code:

| Code | Check |
|---|---|
| `platform` | Linux and x86_64 |
| `root` | Effective user 0 |
| `container` | Container markers, or a mount namespace different from PID 1 |
| `docker` | Local socket; engine is not Podman or Docker Desktop, not rootless, no `userns-remap`, no SELinux |
| `cgroup` | Docker reports cgroup v2 |
| `component_downloading`, `component_missing` | D9 |
| `lockdown` | Kernel lockdown (secure boot) forbids writing to user memory |
| `kernel` | No BTF, or a program is refused by the verifier, cannot be attached, or fails the self-test |

- To grey the switch out before anyone turns it on, the component has a `check` mode that loads all programs without attaching them. The result is stored per kernel release and component version, because each load leaves a line in the log of some kernels. A refusal is stored only until the next boot, since a setting of the machine may be the reason.
- **Self-test.** Attaching is no proof: a future kernel may serve a file through another function. `prepare` therefore puts a child process into a temporary registered cgroup, lets it use every covered call and file, and compares the answers. Any real value means `kernel`. The child does not depend on the core binding and OOM adjustment the daemon was started with.
- When the switch is off and no hidden container is left, everything is unpinned. If that fails, for example because the component just crashed, it is tried again every minute.

### D9: Component delivery

- `component_release.json` in the daemon source records version, file name, size and SHA-256. `BackupComponent` is split into a reusable base (state, hash check, download with retries, atomic move) and the restic part (archive extraction); the hiding component uses the base. Existing tests of the restic part must keep passing unchanged.
- The file is checked at every daemon start and before every launch. A missing file is downloaded at the start and then once an hour, only on nodes that pass the checks before it.
- `scripts/fetch-hide-hardware.mjs` does the same for release builds and CI.
- The workflow `hide-hardware.yml`, started by hand, builds in a container image pinned by digest, with packages from a fixed date of the Debian snapshot archive and libraries pinned by hash, so the same sources give the same file. It publishes `hide-hardware-v<version>` with `--latest=false`. Releases created with the workflow token start no other workflow; `release.yml` and `docker.yml` additionally skip tags with this prefix.
- CI builds the component from the checked-out sources and, for that run only, writes its hash into `component_release.json`. Changes to the sources are tested before anything is published. A check fails when the sources changed and the recorded version did not.

Alternative: committing the binary. It cannot be reviewed and grows the repository with each version.

### D10: Settings and interfaces

- Daemon config `hideHostHardware` (default `false`), returned in `config` of `info/overview` and accepted by `info/setting`; the panel already passes unknown settings on.
- `info/overview` gains the feature `hide-hardware` and `hideHardware: { state: "off" | "preparing" | "ready" | "unsupported", reason?, notHidden: [{ uuid, name }] }` with at most 20 names plus the total. Only administrators can call it.
- Instance setting `docker.showHostHardware`, default `false`. Missing means `false`, so stored instances need no migration. The existing filter `checkInstanceAdvancedParams` already drops it for regular users.
- Turning the switch on starts `prepare` at once, so the administrator sees a problem before restarting instances.

### D11: Panel figures

`docker_stats.ts` subtracts `cache`, which does not exist with cgroup v2, so the file cache is counted today. It will subtract `inactive_file` (`total_inactive_file` with v1), as `docker stats` does. Hidden instances use the number of D6 minus `inactive_file`. The limit is the configured one when set, because Docker reports the size of the machine when the limit is larger. Recorded history uses the same values; old records are not converted, so a chart shows a step at the time of the upgrade.

### D12: Reduced Docker settings for regular users

A function in `common` with an allow list of six fields is applied in `GET /api/instance` (not for administrators), in `getInstancesByUuid`, and in `stream/detail` for everyone. The daemon cannot tell the roles apart there: in proxy mode an administrator and a user share the connection. The administrator's settings dialog loads its data from `GET /api/instance`, so saving loses nothing.

### D13: User interface

Follows the approved mock-up `.local/hide-hardware-prototype/ui-mockup.html`:

- Node settings, advanced, right of "soft shutdown wait seconds": a switch with one line of text.
- Instance settings, container limits, right of "device write rate": a switch, not shown in the template editor.
- Node card: an extra entry through the existing `warn` and `warnText`, only when the switch is on and hiding is not in effect.
- Reasons appear in `a-tooltip` around the greyed-out control, as in `BackupSettingsDialog.vue`. When the switch is on and the node is unsupported, it stays usable so that it can be turned off.

### D14: Tests

- **Component:** the self-test of D8, plus unit tests of the text functions.
- **CI job on `ubuntu-latest` as root**, separate from the existing job because of its 30-minute limit: real containers on a real daemon. It runs the leak scan (known host numbers in all readable files, system calls in 64 and 32 bit, command output), repeated starts, concurrent readers in all preemption modes the kernel can switch to, failures, daemon restart, and quick software checks.
- **Machine comparison**, a separate workflow started by hand and when the component's sources change: virtual machines with Debian 13 and Ubuntu 24.04 that differ only in memory, cores or swap space. All readable files and command outputs are compared. This finds leaks nobody thought of: the first run found the uevent counter, `percpu` in `memory.stat` and the time slice. There are four equal machines and two of each other kind, so that chance does not look like a difference. When a difference is found, as many machines are added and it has to be there too: numbers such as the memory the instance uses still agreed by chance once.
- **Test server:** the Docker and instance lifecycle suites and the large software checks. No virtual machines are started there.

## Risks / Trade-offs

- [A kernel update changes a hooked function] → The self-test turns the node to "unsupported" instead of leaking. Instances start unhidden and the node card says so.
- [A future Docker or runc refuses a mount or mask] → The start is repeated without hiding (D7) and the administrator is told. CI runs with the current Docker of the runner.
- [Programs in the kernel run for every file open and memory request on the host] → They end after the cgroup lookup; the cost was measured (D5) and is measured again as a task.
- [`-Xms` above the limit no longer starts] → Documented; affects only nodes where the switch is on.
- [Tools without data inside hidden instances: `lsblk`, `ethtool -l`, `pmap -x`, `jcmd System.map`] → Documented. Their data is what has to be hidden.
- [Some capabilities let an instance get around the hiding] → Shown in the instance settings. Every capability of kernel 6.12 was granted to a hidden container, one at a time, and the container ran the leak scan and a list of bypasses. The scan found nothing with any of them. These open a bypass; all others do not:

  | Capability | Way around |
  |---|---|
  | `SYS_ADMIN` | Unmount the files, mount another `/proc`, read and change the maps of the component |
  | `SYS_MODULE` | Load a kernel module |
  | `SYS_RAWIO` | Read hardware registers through I/O ports |
  | `SYSLOG` | Read the kernel log, which names the memory size |
  | `DAC_READ_SEARCH` | Open files of the host by number |
  | `BPF` together with `PERFMON` | Load tracing programs (neither is enough alone) |
  | `ALL` | All of the above |

  Network devices an instance creates with `NET_ADMIN` have the shown number of queues.
- [`mount` shows that files are covered] → Accepted; it reveals that something is hidden, not the values.
- [Kernel log line about programs that write to user memory, on some kernel versions (seen on an earlier 6.12, no longer on 6.12.122)] → Cannot be avoided; explained in the documentation.
- [Not yet tested: Ubuntu 24.04 with all programs, `lazy` preemption, GPU instances, Wine] → Ubuntu and `lazy` are tested in CI and the comparison. GPU needs hardware nobody has provided, so the documentation says it is untested.
- [Docker from a snap cannot see `/run`] → The start falls back to no hiding and the node card says so.
- [Hosted runners without KVM] → The comparison runs with emulation, slower.

## Migration Plan

1. The component is published before the first MCSManager release that needs it, and its hash is recorded.
2. After the upgrade nothing changes until an administrator turns the switch on. Only the panel's memory figures and the reduced Docker settings take effect at once.
3. Rolling back: an older daemon ignores the new settings. Hidden instances keep running with standing numbers until their next start. Pins and the state directory disappear with a reboot; the documentation has the command to remove them by hand.
