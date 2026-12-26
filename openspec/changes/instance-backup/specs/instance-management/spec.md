# Spec Delta

## MODIFIED Requirements

### Requirement: Configuration Mutation Rules
The daemon SHALL accept configuration updates through a parameterized merge that type-checks every field and persists the result atomically. Changes to the game type, process backend type, PTY toggle, or RCON enablement SHALL be accepted only while the instance is stopped or busy, and after such a change the instance's preset command bindings SHALL be rebuilt. A change of the workspace directory SHALL be refused while a backup or restore of the instance is running or queued, or while its restore is unfinished. The stop timeout SHALL be clamped to integer values between 0 and 86400 seconds.

#### Scenario: Runtime-only fields refuse mutation while running
- **WHEN** a configuration update changes the process backend while the instance is running
- **THEN** the change is rejected and the stored configuration is unchanged

#### Scenario: Stop timeout is clamped
- **WHEN** a configuration update sets a stop timeout outside 0–86400
- **THEN** the stored value is clamped into that range and truncated to an integer

#### Scenario: Invalid types are rejected
- **WHEN** a configuration update supplies a non-numeric value for a numeric field
- **THEN** the update is rejected and nothing is persisted

#### Scenario: Changing the start command clears the Java selection
- **WHEN** a start-command update no longer begins with the Java placeholder
- **THEN** the configured Java runtime id is cleared (current behavior)

#### Scenario: Workspace change during a backup is refused
- **WHEN** a configuration update changes the workspace directory while a backup of the instance is running
- **THEN** the update is rejected and the stored configuration is unchanged

### Requirement: Lifecycle State Machine
The daemon SHALL track every instance in exactly one of the states BUSY (-1), STOP (0), STOPPING (1), STARTING (2), or RUNNING (3). Start SHALL be possible only from STOP and only while no restore of the instance is unfinished; stop SHALL move RUNNING to STOPPING and then to STOP; kill SHALL force the process to exit and settle at STOP; restart SHALL sequence stop then start; install, update and restore SHALL occupy BUSY and settle at STOP. Attaching to a container that is already running is not a start. Runtime state SHALL NOT be persisted, so every instance SHALL boot in STOP.

#### Scenario: Start requires stopped state
- **WHEN** a start command is issued for an instance that is not stopped
- **THEN** the command fails and the state is unchanged

#### Scenario: Process exit settles at stopped
- **WHEN** the instance process exits on its own
- **THEN** the instance state becomes STOP, an exit event is emitted to subscribers, and the configuration is persisted

#### Scenario: Daemon restart yields stopped instances
- **WHEN** the daemon restarts and no live container exists for an instance
- **THEN** that instance boots in the STOP state regardless of its prior runtime state (Docker instances with a live labeled container are taken over and end up RUNNING)

#### Scenario: Start with an unfinished restore is refused
- **WHEN** a start command is issued for a stopped instance whose last restore did not finish
- **THEN** the command fails with a reason that points to the backup page, and the state is unchanged

### Requirement: Instance Creation and Deletion
The daemon SHALL create instances with a fresh dashless UUID v4 and persist their configuration. Deletion SHALL be accepted only when every targeted instance is stopped, and SHALL remove the instance's configuration, its scheduled tasks, its recorded resource history, its backups, and optionally its workspace files. Backups SHALL be deleted first, with or without file removal; the instance SHALL be removed only after nothing of it remains in the backup storage. While the storage is configured but unreachable or refuses access, an instance that has data there SHALL NOT be deleted; the other instances of the same request SHALL still be deleted. When no storage is configured, deletion SHALL proceed and leave the bucket untouched. An instance without data in the storage SHALL be deletable regardless of the storage. The confirmation SHALL state how many backups will be deleted, and SHALL name the instances that cannot be deleted and why. The panel SHALL remove a deleted instance from every user's assignment list.

#### Scenario: Deleting a running instance is refused
- **WHEN** a delete request targets an instance that is running
- **THEN** the request fails and the instance is preserved

#### Scenario: Delete with file removal wipes the workspace
- **WHEN** a delete request for a stopped instance requests file removal
- **THEN** the configuration, scheduled tasks, and workspace directory are removed

#### Scenario: Delete removes resource history
- **WHEN** a stopped instance with recorded resource history is deleted, with or without file removal
- **THEN** its resource history is removed together with its configuration

#### Scenario: Delete removes backups first
- **WHEN** a stopped instance with backups is deleted and the storage is reachable
- **THEN** the interface shows it as being deleted, its backups are removed from the storage, and then the instance is removed

#### Scenario: Storage unreachable keeps the instance
- **WHEN** a batch delete targets instance A with backups and instance B without backups while the storage is unreachable
- **THEN** B is deleted, A is preserved, and the response names A with the reason

#### Scenario: Deleting the backups fails halfway
- **WHEN** the storage becomes unreachable while the backups of an instance are being deleted
- **THEN** the instance is preserved, can be deleted again later, and the backup page shows the backups that still exist

#### Scenario: Storage settings were cleared
- **WHEN** an instance with backups is deleted after an administrator cleared the storage settings
- **THEN** the instance is deleted, and the confirmation says that its backups stay in the bucket

### Requirement: Force Kill
Force kill SHALL stop any running asynchronous task except a restore, delay the kill until the process has been alive for six seconds, and terminate the process tree (task-tree kill on Windows, recursive kill on Linux; other platforms fall back to killing the direct process) with an unconditional kill. Kill SHALL suppress crash auto-restart.

#### Scenario: Very young process is delayed
- **WHEN** kill is issued within six seconds of process start
- **THEN** the command waits until the six-second mark and then kills the process (it is delayed, not refused)

#### Scenario: Child processes die with the parent
- **WHEN** a running instance with child processes is killed on Windows or Linux
- **THEN** the entire process tree is terminated and the instance settles at STOP

#### Scenario: Restore survives a kill
- **WHEN** kill is issued for an instance that is being restored
- **THEN** the restore continues and the instance stays busy

### Requirement: Restart
Restart SHALL suppress crash auto-restart, sequence stop then start, and guard against racing with concurrent lifecycle operations by verifying the start counter has not changed; a mismatched counter or unexpected state SHALL abort the restart. Restart SHALL be refused before anything is stopped while a restore of the instance is unfinished.

#### Scenario: Restart produces a new process
- **WHEN** restart completes on a running instance
- **THEN** the old process has exited, a new process has been spawned, and the start counter has advanced

#### Scenario: Restart races are aborted
- **WHEN** a restart poller observes that the start counter changed or the state is unexpected
- **THEN** the restart is aborted instead of starting a second process

#### Scenario: Restart with an unfinished restore is refused
- **WHEN** a restart is requested for a stopped instance whose last restore did not finish
- **THEN** the request fails with the same reason as a start

### Requirement: Asynchronous Install and Update Tasks
The daemon SHALL run per-instance asynchronous tasks (quick install, preset reinstall, update) that occupy the BUSY state, report progress, and settle at STOP. Quick install and preset reinstall SHALL require an administrator role at the daemon, and preset reinstall SHALL wipe the workspace before unpacking. Update SHALL be available to any role allowed to reach the instance. All of them SHALL be refused while a backup or restore of the instance is running or queued, or while its restore is unfinished. Task errors SHALL be reported without leaking credentials.

#### Scenario: Preset reinstall wipes the workspace first
- **WHEN** a preset reinstall task starts for an instance
- **THEN** the workspace contents are removed before the package is unpacked

#### Scenario: Concurrent asynchronous task is refused
- **WHEN** an asynchronous task is requested while another is already running for the instance
- **THEN** the request is rejected

#### Scenario: Quick install denies non-administrators
- **WHEN** a non-administrator role requests a quick install task through the generic async route
- **THEN** the task is denied

#### Scenario: Docker instance requires a Docker package
- **WHEN** a quick install targets a Docker-backed instance with a non-Docker package
- **THEN** the install is refused

#### Scenario: Update runs on the host unless an update image is selected
- **WHEN** an update task runs with no update-command image configured
- **THEN** the update command executes as a host process; with an image configured it runs inside a container (current behavior)

#### Scenario: Quick install can create the instance itself
- **WHEN** quick install is requested without an existing instance
- **THEN** a new instance is created first, the package is downloaded into its workspace, and the package config (or setup info) is applied to the instance configuration

#### Scenario: Reinstall during a backup is refused
- **WHEN** a preset reinstall or an update is requested while a backup of the instance is running
- **THEN** the request is rejected with the reason and the workspace is unchanged

#### Scenario: Update with an unfinished restore is refused
- **WHEN** an update is requested for an instance whose last restore did not finish
- **THEN** the request is rejected with a reason that points to the backup page

### Requirement: Asynchronous Task Identification and Stop Semantics
Asynchronous tasks SHALL be addressable by an opaque task id or by the instance's own singleton task. Stopping by task id SHALL stop that task wherever it runs without verifying that the task belongs to the requesting instance (the id's unguessability is the only guard — current behavior); stopping without a task id SHALL stop the instance's own asynchronous task, unless that task is a restore, which only the backup operations can cancel. Task detail queries by id SHALL likewise not check ownership.

#### Scenario: Stopping by task id does not verify task-instance binding
- **WHEN** a stop request carries a task id belonging to another instance
- **THEN** that task is stopped anyway (current behavior)

#### Scenario: Singleton stop targets the instance's own task
- **WHEN** a stop request carries no task id
- **THEN** only the instance's own asynchronous task is stopped

#### Scenario: Task detail is readable by id without an ownership check
- **WHEN** a query request presents a valid task id
- **THEN** the task detail (including its instance configuration) is returned (current behavior)

#### Scenario: Generic stop leaves a restore running
- **WHEN** a stop request without a task id reaches an instance that is being restored
- **THEN** the restore continues

### Requirement: Instance Overview and Detail Reporting
Instance listing and detail responses SHALL report the instance identifier, start count, auto-restart count, status, full configuration, runtime info, and whether a restore of the instance is running or unfinished. Detail responses SHALL additionally include per-process statistics (cpu, memory, pid, parent pid, cpu time, elapsed, timestamp) when a process exists and zeros otherwise (current behavior).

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
