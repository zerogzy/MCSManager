# Proposal

## Why

Anyone who can run a command, a plugin or a Java program inside a Docker instance sees the memory, the number of cores and the swap space of the whole machine instead of what the instance was given. Hosting providers who sell more than the machine physically has (common practice in this trade) therefore cannot hide it, and software sizes itself for a machine it does not own.

## What Changes

- New node switch **Hide host hardware**, off by default and never turned on by an upgrade. While it is on, Docker instances see only their own memory limit, their own cores, and no swap space. An instance picks the change up at its next start.
- New per-instance switch **Do not hide host hardware** to exempt a single instance.
- Hidden places are the common commands (`free`, `top`, `ps`, `lscpu`, `nproc`, `vmstat`, `df`), the files and system calls behind them, what Java and plugins report, and about twenty indirect traces. Kernel information that is not on a list of known-needed entries cannot be read at all.
- Used memory, and the memory of each process, include what the machine moved to swap, so that the numbers of an instance do not stop at the size of the real machine. They never exceed the limit.
- A single memory request larger than the instance's limit is refused, because trying growing values reveals the size of the machine. **Instances started with a Java `-Xms` above their memory limit no longer start while hiding is on.**
- Nodes that cannot hide everything are treated as unsupported: the switch is greyed out and states the reason. There is no partial mode.
- When preparing one instance fails, it starts without hiding and administrators are told on the node card. The instance's terminal does not mention it.
- The panel's memory figure for Docker instances is corrected (it includes reclaimable file cache today), and the limit shown is the configured one instead of the size of the machine when the limit is larger.
- Regular users no longer receive the full Docker settings of their instances, only the fields their pages use. This applies always and has no switch.

Not hidden: disk capacity, CPU model, kernel version, and measurements that need a purpose-built program (such as watching which core number a thread runs on). Privileged instances are never hidden.

## Capabilities

### New Capabilities

- `instance-hardware-hiding`: what a Docker instance can learn about its host, the switches that control it, on which nodes it is available, and how it behaves across failures, daemon restarts and host reboots.

### Modified Capabilities

- `instance-management`: regular users receive a reduced set of Docker settings; the memory usage and limit reported for Docker instances are redefined.
- `release-artifacts`: Linux install packages contain the verified hiding component and its license, and publishing the component must not disturb the update source.

## Impact

- **daemon**: new hiding service (component check and download, state files, once-a-second refresh, registration of containers), changes to container creation, container cleanup, takeover at boot, container statistics, node overview and settings, and `stream/detail`.
- **panel**: reduces Docker settings for regular users in two responses. The node setting already passes through unchanged.
- **frontend**: one switch in the node settings, one in the instance settings, one entry on the node card that appears only when hiding is not in effect.
- **common**: the shared list of Docker fields regular users may see; the new instance field in the shared types.
- **Native component**: a new Linux x64 program with embedded eBPF programs, built from sources in this repository. It is licensed under GPL-2.0 because the kernel offers the needed functions to GPL programs only; it runs as a separate process and the rest of the project stays under Apache-2.0.
- **Build and release**: a workflow that builds and publishes the component, a script that fetches and verifies it, and CI jobs that scan a real container for leaks.
- **Dependencies**: no new npm package.
- **Nodes**: developed for and tested on Debian 13 and Ubuntu 24.04 or newer, x86_64, daemon running as root directly on the machine with Docker on the same machine. Everything else is unsupported, including ARM and a daemon that itself runs in Docker.
- **Security**: the component runs as root and loads programs into the kernel. `design.md` lists the limits placed on it.
