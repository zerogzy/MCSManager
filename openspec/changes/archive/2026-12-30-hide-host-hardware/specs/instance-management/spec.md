# Spec Delta

## ADDED Requirements

### Requirement: Docker Settings Visible to Regular Users
Responses that a regular user can receive about an instance SHALL contain only these Docker settings: image, container name, memory limit, network mode, ports and environment. Limits, mounts, devices, labels, capabilities, swap settings and hiding settings MUST NOT be sent. This SHALL apply on every node and SHALL NOT depend on any setting. A browser connected directly to a node that does not run this version yet still gets what that node sends. The resource history of an instance, when an administrator opened it to regular users, MAY name the instance's own CPU limit.

#### Scenario: Instance detail for a regular user
- **WHEN** a regular user requests the detail of an assigned instance or the list of assigned instances
- **THEN** the Docker settings in the response hold at most the six listed fields

#### Scenario: Instance detail for an administrator
- **WHEN** an administrator requests the detail of the same instance
- **THEN** the response holds all Docker settings, and saving the settings page loses none

#### Scenario: Terminal connection
- **WHEN** a browser receives the instance status over the terminal connection, which administrators and regular users may share
- **THEN** the Docker settings hold at most the six listed fields for everyone

#### Scenario: Regular user edits the environment
- **WHEN** a regular user who may change commands saves the environment variables of a Docker instance
- **THEN** the environment changes and every other Docker setting keeps its stored value

### Requirement: Memory Figures of Docker Instances
The memory usage the panel reports for a Docker instance SHALL exclude file cache the kernel can reclaim at once. For an instance whose host hardware is hidden it SHALL include memory moved to swap and be at most the limit. The reported limit SHALL be the configured one when there is one, else what Docker reports. Live figures and recorded history SHALL use the same values.

#### Scenario: File cache
- **WHEN** an instance holds 1 GB of program memory and 2 GB of inactive file cache
- **THEN** the panel reports about 1 GB used

#### Scenario: Limit above the machine
- **WHEN** an instance is limited to 12288 MB on a machine with 6 GB
- **THEN** the panel reports a limit of 12 GB and calculates the percentage from it

#### Scenario: Hidden instance with memory in swap
- **WHEN** a hidden instance holds 347 MB in RAM and 568 MB in swap
- **THEN** the panel reports about 915 MB used, like the instance itself does

## MODIFIED Requirements

### Requirement: Instance Overview and Detail Reporting
Instance listing and detail responses SHALL report the instance identifier, start count, auto-restart count, status, full configuration (with the Docker settings reduced where "Docker Settings Visible to Regular Users" applies), runtime info, and whether a restore of the instance is running or unfinished. Detail responses SHALL additionally include per-process statistics (cpu, memory, pid, parent pid, cpu time, elapsed, timestamp) when a process exists and zeros otherwise (current behavior).

#### Scenario: Detail carries process statistics when running
- **WHEN** detail is requested for a running instance
- **THEN** the response includes live process statistics alongside config and runtime info

#### Scenario: Detail without a process reports zeroed statistics
- **WHEN** detail is requested for a stopped instance
- **THEN** the process statistics are all zeros (current behavior)

#### Scenario: Unfinished restore is visible everywhere
- **WHEN** an instance whose restore did not finish appears in the instance list, the user's instance list, the node overview or the terminal page
- **THEN** each of them receives the mark and shows the start button disabled with the reason

#### Scenario: Batch start skips marked instances
- **WHEN** an administrator batch-starts ten instances and one of them has an unfinished restore
- **THEN** nine are started, and the interface says that one was skipped and why
