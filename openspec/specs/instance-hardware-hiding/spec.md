# instance-hardware-hiding Specification

## Purpose

Defines what a Docker instance can learn about the memory, cores and swap space of the machine it runs on: what it is shown instead, the switches administrators control this with, the nodes it is available on, and how it behaves across failures, daemon restarts and host reboots.

## Requirements

### Requirement: Node Switch
Each node SHALL have a setting "Hide host hardware" that only administrators can see and change. It SHALL be off on new and on upgraded nodes. A change SHALL affect an instance at its next start and MUST NOT disturb running instances.

#### Scenario: Upgrade leaves the setting off
- **WHEN** a node is upgraded from a version without this setting
- **THEN** the setting is off and instances see the same values as before

#### Scenario: Turned on while an instance runs
- **WHEN** an administrator turns the setting on while an instance runs
- **THEN** the instance keeps running unchanged, and hides the host from its next start on

#### Scenario: Turned off while an instance runs
- **WHEN** an administrator turns the setting off while an instance with hiding runs
- **THEN** the instance keeps its hidden view until it is started again

### Requirement: Per-Instance Exemption
A Docker instance SHALL have a setting "Do not hide host hardware", off by default, that exempts it on a node where hiding is on. Only administrators can see and change it. It SHALL take effect at the next start. It SHALL be offered for existing Docker instances only, not for other instances and not in the template editor.

#### Scenario: Exempted instance
- **WHEN** hiding is on for the node and an instance with the exemption is started
- **THEN** that instance sees the real machine and every other Docker instance does not

#### Scenario: Regular user submits the setting
- **WHEN** a regular user sends the exemption setting in a configuration change
- **THEN** it is ignored and the stored value is unchanged

#### Scenario: Setting without effect
- **WHEN** an administrator opens the settings of an instance on a node where hiding is off or unsupported, or of a privileged instance
- **THEN** the switch is greyed out and states the reason on hover

### Requirement: Total Memory
An instance with a memory limit SHALL be shown that limit as the total memory by every command, file and system call that reports it, in 64-bit and 32-bit programs, also when the limit is larger than the memory of the machine. An instance without a memory limit SHALL be shown the real total.

#### Scenario: Common commands and Java
- **WHEN** an instance limited to 4096 MB on a machine with 64 GB runs `free`, `top`, `cat /proc/meminfo` and a Java program that asks for the total memory
- **THEN** each reports 4096 MB

#### Scenario: Limit above the machine
- **WHEN** an instance is limited to 12288 MB on a machine with 6 GB
- **THEN** it is shown 12288 MB, and the panel neither warns nor refuses the setting

#### Scenario: No limit
- **WHEN** an instance has no memory limit
- **THEN** it is shown the real total, and its cores and swap space are still treated as this specification requires

### Requirement: Used Memory
The used memory shown to an instance SHALL be its own usage: what it holds in RAM plus what the machine moved to swap, without counting pages that exist in both places twice, and at most its limit. All places that report used, free or available memory SHALL agree within one refresh, and SHALL refresh about once per second while the daemon runs.

#### Scenario: Part of the memory was moved to swap
- **WHEN** an instance with a 1536 MB limit uses about 915 MB, of which 568 MB are in swap
- **THEN** `free`, the container's memory files, the system call and Java all report about 915 MB used

#### Scenario: Usage beyond the limit
- **WHEN** an instance limited to 1024 MB holds 1024 MB in RAM and 300 MB in swap
- **THEN** it is shown 1024 MB used of 1024 MB

### Requirement: Process Memory
The resident memory shown for a process of an instance SHALL include the pages of that process that were moved to swap, and SHALL NOT exceed the instance's memory limit. Every per-process source SHALL agree, and none SHALL report swapped memory. The text format of these sources MUST stay valid for existing tools.

#### Scenario: Process list
- **WHEN** a Java process has 3.5 GB in RAM and 6.5 GB in swap, and its instance is limited to 12 GB
- **THEN** `top` and `ps` inside the instance show about 10 GB for it

#### Scenario: Process above the limit
- **WHEN** a process of an instance limited to 12 GB has 13 GB in RAM and swap together
- **THEN** its resident memory is shown as 12 GB

#### Scenario: Read in small pieces
- **WHEN** a program reads a process status file one byte at a time
- **THEN** the assembled text is well formed and contains only the replaced values

### Requirement: Cores
An instance with a CPU limit SHALL be shown the limit divided by 100 and rounded up, at most the number of cores it may use. An instance without a CPU limit SHALL be shown the cores it may use. When the instance is pinned to chosen cores, the shown core numbers SHALL be the lowest real pinned ones. Binding to a core that is not shown SHALL fail like binding to a core that does not exist.

#### Scenario: Fractional limit
- **WHEN** an instance limited to 150% runs on a machine with 16 cores
- **THEN** `nproc`, `lscpu`, `/proc/cpuinfo` and Java's available processors report 2

#### Scenario: Pinned cores
- **WHEN** an instance is pinned to cores 2 and 3 without a CPU limit
- **THEN** it is shown two cores numbered 2 and 3, and Java 8, Java 21 and MongoDB start and report two cores

#### Scenario: Binding to a core that is not shown
- **WHEN** an instance that is shown two cores runs `taskset -c 5 true`
- **THEN** the command fails with an invalid-argument error, and binding to a shown core works

### Requirement: CPU Usage and Load
The CPU usage, load average and process counts shown to an instance SHALL describe that instance only, relative to the cores it is shown. Counters MUST never run backwards.

#### Scenario: Busy neighbour
- **WHEN** another instance keeps all cores of the machine busy while this one idles
- **THEN** `top` inside this instance shows it as idle with a load near zero

#### Scenario: Full use of a fractional limit
- **WHEN** an instance limited to 150% uses all of it
- **THEN** `top` inside shows about 75% total usage of two cores

### Requirement: Swap Space Is Hidden
An instance SHALL be shown no swap space and no swap usage by any command, file or system call, while the swap space the administrator granted keeps working.

#### Scenario: Swap in use
- **WHEN** 568 MB of an instance's memory are in swap
- **THEN** no readable file and no command inside shows a swap total, a swap amount, a swap device or a counter that reveals the swapping

#### Scenario: Machine uses compressed memory as swap
- **WHEN** the swap space of the machine is a compressed memory device
- **THEN** neither the device nor its size appears inside the instance

### Requirement: Single Memory Request Limit
A single memory request larger than the instance's memory limit SHALL fail with an out-of-memory error, so that trying growing sizes reveals the limit. Reserving address space without using it, the sum of smaller requests, and instances without a memory limit SHALL NOT be restricted. Hiding cannot raise what the kernel itself refuses: where RAM and swap of the machine together are below the limit, that sum stays detectable.

#### Scenario: Probing with growing requests
- **WHEN** a program in an instance limited to 1536 MB on a machine with 7466 MB of RAM and swap searches for the largest single request that succeeds
- **THEN** it finds 1536 MB

#### Scenario: Java heap at the limit
- **WHEN** an instance limited to 1536 MB starts Java with `-Xms1536M -Xmx1536M`, or with `-Xms1G -Xmx20G`
- **THEN** Java starts

#### Scenario: Java initial heap above the limit
- **WHEN** an instance limited to 4096 MB starts Java with the G1 collector and `-Xms6G`
- **THEN** Java ends with its own out-of-memory message

### Requirement: Indirect Traces
Kernel information inside a hidden instance SHALL be readable only when it is on a maintained list of needed entries; anything else, including entries added by future kernels or drivers, SHALL be unreadable. Entries on the list that vary with the machine's memory, cores or swap space SHALL be replaced or refused.

#### Scenario: Two machines cannot be told apart
- **WHEN** the same instance runs on two machines that differ only in memory, core count or swap space, and everything readable under `/proc` and `/sys` and the output of the common system tools are collected on both
- **THEN** no difference between the collections is related to memory, core count or swap space

#### Scenario: Derived values
- **WHEN** a program inside reads the ratio in `/proc/uptime`, the size of a default tmpfs, the default process and signal limits, network queue counts, or a process's out-of-memory score
- **THEN** none of them lets it work out the memory or core count of the machine

#### Scenario: Unknown entry
- **WHEN** a kernel module adds a new entry directly under `/proc`, `/sys` or `/sys/kernel` before the instance starts
- **THEN** the entry cannot be read inside the instance

### Requirement: Information That Stays Visible
Hiding SHALL NOT change what an instance is shown about disk capacity, the CPU model and features, the kernel version and its own network addresses and traffic.

#### Scenario: Disk and CPU model
- **WHEN** a hidden instance runs `df -h /` and `lscpu`
- **THEN** the disk size and the CPU model name are the real ones

### Requirement: No Exposure at Start or Under Load
From its first instruction on, and after every restart, no process of a hidden instance SHALL be able to read a real value in any of the covered places. This SHALL hold when many processes read at the same time, on every preemption mode the kernel offers.

#### Scenario: Refresh during the start
- **WHEN** the shown values are refreshed at the moment a container exists but its limits are not in force yet
- **THEN** the instance's first reads and all later ones report the configured limit

#### Scenario: Many readers
- **WHEN** four times as many processes as cores read all covered places in a loop, on a kernel with full preemption
- **THEN** none of at least 500,000 reads per place returns a real value

### Requirement: Software Keeps Working
Hiding SHALL NOT keep ordinary server software from starting and running, and SHALL NOT noticeably slow down its start. System tools that only describe the machine MAY report nothing or an error.

#### Scenario: Server software
- **WHEN** Minecraft servers on Java 8, 17, 21 and 25, SteamCMD (32-bit), MongoDB 8, MySQL 8, Redis, .NET 8 and Node.js 26 are started in hidden instances
- **THEN** each starts, does its work, and sizes itself for the shown memory and cores

#### Scenario: Tools that describe the machine
- **WHEN** a user runs `lsblk` or `ethtool -l` inside a hidden instance
- **THEN** the tool may print nothing or an error, and no other program is affected

### Requirement: Other Processes Are Not Affected
Hiding SHALL apply only to processes inside instances it is active for. The host, containers not managed by the node, exempted instances and non-Docker instances SHALL see real values and SHALL NOT be restricted.

#### Scenario: Host and foreign container
- **WHEN** hidden instances run on a node
- **THEN** commands on the host and in a container created outside of MCSManager report the real machine

### Requirement: Update Tasks Are Covered
A container that runs an instance's update command SHALL be treated exactly like the container that runs the instance.

#### Scenario: Update command prints the memory
- **WHEN** the update command of a hidden instance runs in a container and prints the output of `free -m` to the terminal
- **THEN** the terminal shows the memory limit of the instance

### Requirement: Instances That Are Never Hidden
Hiding SHALL NOT apply to privileged instances and to instances that do not run in Docker.

#### Scenario: Privileged instance
- **WHEN** a privileged Docker instance starts on a node with hiding on
- **THEN** it starts as before and sees the real machine

#### Scenario: Extra capabilities
- **WHEN** an instance that was given the `SYS_ADMIN` capability starts on a node with hiding on
- **THEN** it is hidden, and its settings tell the administrator that such an instance can undo the hiding

### Requirement: Administrator Mounts Take Precedence
When an administrator mounted something onto a path that hiding would use, the administrator's mount SHALL be kept and hiding SHALL cover the remaining places.

#### Scenario: Own meminfo mount
- **WHEN** an instance has an extra volume onto `/proc/meminfo` and hiding is on
- **THEN** the instance starts, `/proc/meminfo` is the administrator's file, and the other places are hidden

### Requirement: Instances With Devices
For an instance with GPU support or passed-through devices, the kernel information that such devices need SHALL stay readable without any extra setting. What it reveals beyond a normal hidden instance SHALL be limited to information about devices.

#### Scenario: GPU instance
- **WHEN** an instance with GPU support starts on a node with hiding on
- **THEN** the PCI and graphics device information is readable inside, and memory, cores and swap space are hidden

### Requirement: Supported Nodes
Hiding SHALL be available only on a node where every part of it can be put in place: Linux on x86_64, a daemon running as root directly on the machine, Docker (not Podman, not rootless) on the same machine with cgroup v2, and a kernel that accepts all parts. The daemon SHALL find this out by trying, not from a list of systems. There SHALL be no partial mode.

#### Scenario: One part is refused
- **WHEN** the kernel of a node accepts all parts but one
- **THEN** the node is reported as unsupported and no instance is hidden

#### Scenario: Unsupported environments
- **WHEN** the node is an ARM machine, a daemon that itself runs in Docker, a daemon without root rights, or a machine whose secure boot forbids the needed kernel functions
- **THEN** the node switch is greyed out and the reason is shown on hover

#### Scenario: Node with an older daemon
- **WHEN** an administrator opens the settings of a node whose daemon does not know this feature
- **THEN** the switch is greyed out and asks to upgrade the node

### Requirement: Failure of a Single Instance
When hiding cannot be put in place for one instance, that instance SHALL start without it, other instances SHALL NOT be affected, and administrators SHALL be able to see on the node which instances are affected and why. The instance's terminal, status and logs available to regular users MUST NOT mention it.

#### Scenario: Preparation fails
- **WHEN** hiding is on and preparing it for one instance fails
- **THEN** the instance runs, the node card shows how many instances are not hidden and names them on hover, and the daemon log holds the reason

#### Scenario: What the user of the instance sees
- **WHEN** that instance's user opens its terminal
- **THEN** nothing there says that hiding failed

#### Scenario: Recovery
- **WHEN** the instance is started again and the preparation succeeds
- **THEN** it is hidden and no longer counted on the node card

### Requirement: Daemon Restart and Upgrade
Stopping, restarting or upgrading the daemon SHALL NOT disturb running hidden instances or reveal real values to them. While the daemon is away their changing values SHALL stand still, and SHALL be refreshed again once it is back. An instance started before an upgrade SHALL keep the hiding it was started with until its next start.

#### Scenario: Daemon restart
- **WHEN** the daemon is stopped for a minute and started again while a hidden instance runs
- **THEN** the instance keeps running, never sees a real value, and its used memory is current again within a few seconds

#### Scenario: Upgrade with a new hiding version
- **WHEN** the daemon is upgraded to a version with changed hiding while an instance runs
- **THEN** that instance stays hidden with unchanged behaviour, and the next start uses the new version

### Requirement: Host Reboot
After a reboot of the machine the daemon SHALL prepare hiding before it starts instances automatically. The wait SHALL be limited, and a node on which the preparation fails SHALL still start its instances.

#### Scenario: Automatic start after a reboot
- **WHEN** the machine reboots and an instance is set to start automatically on a node with hiding on
- **THEN** the instance is hidden from its first start on

### Requirement: Status for Administrators
The node settings SHALL describe the switch in one line and SHALL show why it is unavailable on hover. The node card SHALL show an additional entry, with the reason on hover, only when hiding is switched on and not in effect for the node or for some instances. No status SHALL be shown as a dialog.

#### Scenario: Everything works
- **WHEN** hiding is on and in effect for every instance it applies to
- **THEN** the node card looks the same as without the feature

#### Scenario: Switched on but unsupported
- **WHEN** hiding is on and the node became unsupported, for example after a kernel change
- **THEN** the node card shows that hiding is not in effect, with the reason on hover, and the administrator can still turn the setting off

### Requirement: Hiding Component on the Node
The daemon SHALL run only a hiding component whose content matches the version recorded in that daemon. When it is missing or different, the daemon SHALL download it in the background and verify it before use, without delaying the start of the daemon. Until then, and when the download fails, the node SHALL count as not ready, with that reason.

#### Scenario: Node upgraded in place
- **WHEN** a node is upgraded with the built-in update, whose package holds no binaries, and hiding is on
- **THEN** the component is downloaded and verified, and hiding is available without further action

#### Scenario: Altered download
- **WHEN** the downloaded file does not match the recorded hash
- **THEN** it is deleted, never executed, and the node reports the component as missing

### Requirement: Cleanup
Everything hiding keeps for an instance on the machine SHALL be removed when its container ends, also when the daemon was not running at that moment.

#### Scenario: Container ended while the daemon was away
- **WHEN** a hidden container ends while the daemon is stopped and the daemon starts again
- **THEN** no file and no registration of that container remains
