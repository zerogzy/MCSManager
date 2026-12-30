# instance-management Specification

## Purpose

Defines the game-server instance: its configuration model, lifecycle state machine, execution backends (host process, PTY, Docker container), control commands, terminal streaming, automated behaviors, and the install/update task system. The daemon owns the instance entity and its processes; the panel orchestrates instances across nodes and enforces per-user ownership on top of daemon capabilities.

## Requirements

### Requirement: Instance Configuration Model
The daemon SHALL persist each instance as a configuration record identified by a dashless UUID v4, containing at minimum: display name, start/stop/update command lines, stop timeout, workspace directory, stdin/stdout/file encodings, game type, process backend type, tags, expiry timestamp, category, base port, terminal options, event task options (auto start, auto restart, max restart times, ignore flag), optional RCON and ping settings, Docker container settings, and extra service settings.

#### Scenario: Creation applies defaults
- **WHEN** an instance is created without optional fields
- **THEN** the stored configuration carries the documented defaults (universal game type, general process backend, empty start command, caret-C stop command, PTY enabled, auto start and auto restart disabled, expiry zero meaning never)

#### Scenario: Creation normalizes encodings and workspace
- **WHEN** an instance is created
- **THEN** stdin, stdout, and file encodings are forced to UTF-8, and an empty or dot workspace is resolved to the per-instance data directory under the daemon data root

#### Scenario: Docker settings are complete
- **WHEN** a Docker-backed instance is configured
- **THEN** its Docker settings can express image, container name, port mappings, extra volumes, working directory, environment, labels, network mode and aliases, capabilities, devices, privileged mode, memory / CPU / disk-quota limits, I/O and bandwidth limits, GPU request parameters, and an update-command image selector

#### Scenario: OpenFRP extra service is dormant
- **WHEN** extra service settings carry an OpenFRP tunnel id and token
- **THEN** the values are accepted and persisted but no tunnel task is ever registered or started (current behavior)

### Requirement: Configuration Mutation Rules
The daemon SHALL accept configuration updates through a parameterized merge that type-checks every field and persists the result atomically. Changes to the game type, process backend type, PTY toggle, or RCON enablement SHALL be accepted only while the instance is stopped or busy, and after such a change the instance's preset command bindings SHALL be rebuilt. The stop timeout SHALL be clamped to integer values between 0 and 86400 seconds.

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

### Requirement: Workspace Change During a Backup or Restore
A change of the workspace directory SHALL be refused while a backup or restore of the instance is running or queued, or while its restore is unfinished.

#### Scenario: Workspace change during a backup is refused
- **WHEN** a configuration update changes the workspace directory while a backup of the instance is running
- **THEN** the update is rejected and the stored configuration is unchanged

### Requirement: Lifecycle State Machine
The daemon SHALL track every instance in exactly one of the states BUSY (-1), STOP (0), STOPPING (1), STARTING (2), or RUNNING (3). Runtime state SHALL NOT be persisted, so every instance SHALL boot in STOP.

#### Scenario: Process exit settles at stopped
- **WHEN** the instance process exits on its own
- **THEN** the instance state becomes STOP, an exit event is emitted to subscribers, and the configuration is persisted

#### Scenario: Daemon restart yields stopped instances
- **WHEN** the daemon restarts and no live container exists for an instance
- **THEN** that instance boots in the STOP state regardless of its prior runtime state (Docker instances with a live labeled container are taken over and end up RUNNING)

### Requirement: Lifecycle Transitions
Start SHALL be possible only from STOP and only while no restore of the instance is unfinished; stop SHALL move RUNNING to STOPPING and then to STOP; kill SHALL force the process to exit and settle at STOP; restart SHALL sequence stop then start; install, update and restore SHALL occupy BUSY and settle at STOP. Attaching to a container that is already running is not a start.

#### Scenario: Start requires stopped state
- **WHEN** a start command is issued for an instance that is not stopped
- **THEN** the command fails and the state is unchanged

#### Scenario: Start with an unfinished restore is refused
- **WHEN** a start command is issued for a stopped instance whose last restore did not finish
- **THEN** the command fails with a reason that points to the backup page, and the state is unchanged

### Requirement: Instance Creation and Deletion
The daemon SHALL create instances with a fresh dashless UUID v4 and persist their configuration. Deletion SHALL be accepted only when every targeted instance is stopped, and SHALL remove the instance's configuration, its scheduled tasks, its recorded resource history, its backups, and optionally its workspace files. The panel SHALL remove a deleted instance from every user's assignment list.

#### Scenario: Deleting a running instance is refused
- **WHEN** a delete request targets an instance that is running
- **THEN** the request fails and the instance is preserved

#### Scenario: Delete with file removal wipes the workspace
- **WHEN** a delete request for a stopped instance requests file removal
- **THEN** the configuration, scheduled tasks, and workspace directory are removed

#### Scenario: Delete removes resource history
- **WHEN** a stopped instance with recorded resource history is deleted, with or without file removal
- **THEN** its resource history is removed together with its configuration

### Requirement: Backups Are Deleted Before the Instance
When an instance is deleted, its backups SHALL be deleted first, with or without file removal; the instance SHALL be removed only after nothing of it remains in the backup storage. The deletion of the backups of an instance that is being deleted SHALL NOT be cancellable, also while it is queued.

#### Scenario: Delete removes backups first
- **WHEN** a stopped instance with backups is deleted and the storage is reachable
- **THEN** the interface shows it as being deleted, its backups are removed from the storage, and then the instance is removed

#### Scenario: Deleting the backups fails halfway
- **WHEN** the storage becomes unreachable while the backups of an instance are being deleted
- **THEN** the instance is preserved, can be deleted again later, and the backup page shows the backups that still exist

### Requirement: Instance Is Held During Its Deletion
From the start of the deletion of the backups until the instance is removed, the instance SHALL NOT be startable; if it is not removed within 10 minutes after its backups are gone, it SHALL become usable again.

#### Scenario: Instance is not started between the two steps
- **WHEN** the backups of an instance that is being deleted are gone and a schedule tries to start the instance before it is removed
- **THEN** the instance does not start and is then removed

### Requirement: Instance Deletion and the State of the Backup Storage
While the storage is configured but unreachable or refuses access, an instance that has data there SHALL NOT be deleted; the other instances of the same request SHALL still be deleted. When no storage is configured, deletion SHALL proceed and leave the bucket untouched. An instance without data in the storage SHALL be deletable regardless of the storage.

#### Scenario: Storage unreachable keeps the instance
- **WHEN** a batch delete targets instance A with backups and instance B without backups while the storage is unreachable
- **THEN** B is deleted, A is preserved, and the response names A with the reason

#### Scenario: Storage settings were cleared
- **WHEN** an instance with backups is deleted after an administrator cleared the storage settings
- **THEN** the instance is deleted, and the confirmation says that its backups stay in the bucket

### Requirement: Confirmation of an Instance Deletion
The confirmation of an instance deletion SHALL state how many backups will be deleted, and SHALL name the instances that cannot be deleted and why.

#### Scenario: Confirmation names what cannot be deleted
- **WHEN** an administrator is about to delete one instance with three backups and one without, while the storage is unreachable
- **THEN** the confirmation names the first instance and the reason why it cannot be deleted

#### Scenario: Confirmation counts the backups
- **WHEN** an administrator is about to delete an instance with three backups while the storage is reachable
- **THEN** the confirmation says that three backups will be deleted

### Requirement: Process Instance Start
When the process backend is general, starting SHALL parse the configured start command into an argument vector without invoking a shell, resolve the workspace as working directory, substitute documented text placeholders, and spawn the process. Unbalanced quotes in the command SHALL abort the start with an error instead of spawning. Start SHALL refuse expired instances and instances whose disk quota is exhausted.

#### Scenario: Shell metacharacters are inert
- **WHEN** the start command contains shell operators or command substitution
- **THEN** they are passed as literal argv elements and no shell interpretation occurs

#### Scenario: Unbalanced quote aborts start
- **WHEN** the start command contains an unclosed quoted token
- **THEN** the start fails with an error and no process is spawned

#### Scenario: Placeholders resolve at start
- **WHEN** a start command references a supported placeholder (workspace path, instance uuid, run-as user, steamcmd path, instance name, base port, allocated ports, configured Java runtime, or random uuid)
- **THEN** the spawned argument vector carries the resolved values

### Requirement: Graceful Stop and Timeout Escalation
Stopping SHALL send the configured stop command to the instance's standard input as one or more lines (a caret-C / Ctrl-C token SHALL be translated to an interrupt signal instead of text), mark the instance STOPPING, and start a watchdog. With a positive stop timeout, the watchdog SHALL force-kill the process when the timeout elapses; with a zero timeout, the watchdog SHALL return the instance to RUNNING after ten minutes and report an error. Intentional stops SHALL suppress crash auto-restart.

#### Scenario: Multi-line stop command is delivered
- **WHEN** a stop command contains multiple lines and the instance is running
- **THEN** each line is written to standard input in order

#### Scenario: Timeout escalates to force kill
- **WHEN** a stop is issued with a positive timeout and the process ignores the stop command
- **THEN** the process is force-killed once the timeout elapses and the instance settles at STOP

#### Scenario: Zero timeout falls back to running
- **WHEN** a stop is issued with a zero timeout and the process is still alive ten minutes later
- **THEN** the instance returns to the RUNNING state and an error is reported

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

### Requirement: Command Input
The command preset SHALL write the supplied text to the instance's standard input encoded with the configured stdin encoding and terminated with the configured line ending. The literal caret-C token SHALL be treated as an interrupt signal rather than text. When RCON is enabled, commands SHALL instead be delivered to the configured RCON endpoint with a bounded response timeout.

#### Scenario: Commands reach the process verbatim
- **WHEN** a command is sent to a running instance with RCON disabled
- **THEN** the encoded text plus line ending appears on the process's standard input

#### Scenario: Caret-C is a control code
- **WHEN** the caret-C token is sent as a command
- **THEN** an interrupt signal is delivered and no caret-C text is written

#### Scenario: Line-ending setting selects LF or CRLF
- **WHEN** the line-ending setting is 1 or 2
- **THEN** commands are terminated with LF or CRLF respectively (current default is platform-dependent)

#### Scenario: Non-UTF-8 encodings round-trip
- **WHEN** stdin or stdout encoding is set to a legacy encoding such as gbk
- **THEN** command input is encoded and output is decoded with that encoding

#### Scenario: RCON traffic is echoed into the terminal
- **WHEN** a command is delivered through an enabled RCON endpoint
- **THEN** the command and its response are echoed into the terminal stream, with a bounded response timeout yielding an empty result (current behavior)

### Requirement: PTY Terminal Backend
When PTY mode is enabled for a general instance, the daemon SHALL spawn the process through the bundled PTY helper with a named-pipe control channel for window resizing, decode output as UTF-8, and apply the effective terminal size as the minimum of the configured size and all attached watchers. When the PTY helper binary is missing, the daemon SHALL transparently fall back to non-PTY execution.

#### Scenario: Watchers resize the terminal
- **WHEN** a terminal watcher reports a smaller window size than the configured size
- **THEN** the effective PTY size becomes the smaller value

#### Scenario: Missing helper falls back
- **WHEN** the PTY helper binary is absent from the daemon library directory
- **THEN** the instance starts in non-PTY mode and remains fully operable

### Requirement: Docker Container Backend
When the process backend is Docker, starting SHALL validate all container parameters, pull the image when absent, and create a container that binds the instance workspace to the container working directory, labels the container with the instance uuid, and auto-removes it on exit. Container name conflicts SHALL be retried only when the conflicting container carries the same instance label. Bandwidth limits SHALL be applied after start; failure SHALL kill and remove the container.

#### Scenario: Container parameters are validated
- **WHEN** a Docker start request supplies an invalid container name, port mapping, volume, device, CPU set, or GPU request
- **THEN** the start is rejected with a validation error and no container is created (capability lists are passed through unchecked, and out-of-range resource numbers are silently ignored — current behavior)

#### Scenario: Attach stream survives transient disconnects
- **WHEN** the container attach stream drops
- **THEN** the daemon reconnects automatically and keeps streaming; writes during the gap are queued (current behavior)

#### Scenario: Port and volume mappings use string tuple formats
- **WHEN** ports, extra volumes, or devices are configured
- **THEN** they follow the documented string tuple formats (host:container/proto, host|container, host|in|mode)

#### Scenario: Container is labeled and bound
- **WHEN** a Docker instance starts successfully
- **THEN** the created container carries the instance-uuid label and mounts the instance workspace at the configured container working directory

#### Scenario: Foreign name conflict aborts
- **WHEN** container creation fails because a container with the same name exists but lacks this instance's label
- **THEN** the start fails and no takeover of the foreign container occurs

#### Scenario: Restart creates a fresh container
- **WHEN** a Docker instance is restarted after a clean stop
- **THEN** a new container is created under the same name with a new container id

### Requirement: Docker Container Takeover
On daemon boot, the daemon SHALL find containers carrying its instance-uuid label, re-attach each to its Docker-type instance, resume paused containers, and stream their output into the instance channel. A container that cannot be re-attached SHALL be killed and removed.

#### Scenario: Boot re-attaches labeled containers
- **WHEN** the daemon boots while a labeled container from a previous run is still alive
- **THEN** the container's output and lifecycle are re-attached to its instance without restarting the container

#### Scenario: Orphaned labeled containers are skipped
- **WHEN** a labeled container has no matching instance, or its instance is not Docker-backed
- **THEN** the takeover skips it silently and leaves the container running (current behavior)

### Requirement: Terminal Output Streaming and Logs
The daemon SHALL buffer instance output in a bounded ring buffer flushed to connected watchers and appended to a per-instance log file, and SHALL notify watchers of instance start, exit, and failure events. Overflowing the ring buffer SHALL insert a dropped-output notice (oldest entries are evicted); the log file SHALL be deleted once it exceeds its size cap (512 KB).

#### Scenario: Multiple watchers receive the same output
- **WHEN** two terminal watchers are attached to a running instance
- **THEN** both receive identical output events

#### Scenario: Log file self-truncates
- **WHEN** the per-instance log file grows past its size cap
- **THEN** the file is deleted and logging continues to a fresh file

### Requirement: Auto-Start and Crash Auto-Restart
On daemon boot, instances with auto start enabled SHALL be started sequentially after a short delay. When an instance exits and auto restart is enabled and not suppressed, and the restart budget (unlimited exactly when the max-restart-times value is -1) is not exhausted, the daemon SHALL start it again and increment the restart counter. Stop, kill, and restart SHALL suppress exactly one auto-restart cycle. Opening an instance manually SHALL reset the restart counter.

#### Scenario: Crash triggers restart within budget
- **WHEN** an instance with auto restart enabled and budget remaining exits unexpectedly
- **THEN** it is started again and its auto-restart counter increments

#### Scenario: Intentional stop does not restart
- **WHEN** an instance is stopped gracefully through the stop command
- **THEN** no auto-restart occurs

#### Scenario: Exhausted budget stops restarting
- **WHEN** an instance whose restart budget is exhausted exits again
- **THEN** it remains stopped

### Requirement: Instance Expiry Enforcement
An instance whose expiry timestamp is in the past SHALL refuse to start, and any running expired instance SHALL be killed by a periodic check.

#### Scenario: Expired instance refuses start
- **WHEN** start is issued for an instance whose expiry timestamp has passed
- **THEN** the start is refused with an expiry error

#### Scenario: Running expired instance is killed
- **WHEN** the periodic expiry check finds a running instance past its expiry timestamp
- **THEN** that instance is stopped and killed (the check runs hourly, so a running instance may survive up to an hour past expiry — current behavior)

### Requirement: Disk Quota Enforcement
When a Docker-style disk quota greater than zero is configured, the daemon SHALL periodically measure the workspace and, on overflow, stop the instance and force-kill it if it does not exit within a grace period. Start SHALL refuse to launch an instance whose workspace already exceeds the quota. The check is a no-op on Windows and for the global node instance (current behavior).

#### Scenario: Overflow stops the instance
- **WHEN** a running instance's workspace exceeds its configured disk quota
- **THEN** the instance is stopped and, if still alive after the grace period, force-killed

### Requirement: Asynchronous Install and Update Tasks
The daemon SHALL run per-instance asynchronous tasks (quick install, preset reinstall, update) that occupy the BUSY state, report progress, and settle at STOP. Quick install and preset reinstall SHALL require an administrator role at the daemon, and preset reinstall SHALL wipe the workspace before unpacking. Update SHALL be available to any role allowed to reach the instance. Task errors SHALL be reported without leaking credentials.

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

### Requirement: Install and Update During a Backup or Restore
Quick install, preset reinstall and update SHALL be refused while a backup or restore of the instance is running or queued, or while its restore is unfinished.

#### Scenario: Reinstall during a backup is refused
- **WHEN** a preset reinstall or an update is requested while a backup of the instance is running
- **THEN** the request is rejected with the reason and the workspace is unchanged

#### Scenario: Update with an unfinished restore is refused
- **WHEN** an update is requested for an instance whose last restore did not finish
- **THEN** the request is rejected with a reason that points to the backup page

### Requirement: Asynchronous Task Identification
Asynchronous tasks SHALL be addressable by an opaque task id or by the instance's own singleton task. Task detail queries by id SHALL NOT check ownership.

#### Scenario: Task detail is readable by id without an ownership check
- **WHEN** a query request presents a valid task id
- **THEN** the task detail (including its instance configuration) is returned (current behavior)

### Requirement: Asynchronous Task Stop Semantics
Stopping by task id SHALL stop that task wherever it runs without verifying that the task belongs to the requesting instance (the id's unguessability is the only guard — current behavior); stopping without a task id SHALL stop the instance's own asynchronous task, unless that task is a restore, which only the backup operations can cancel.

#### Scenario: Stopping by task id does not verify task-instance binding
- **WHEN** a stop request carries a task id belonging to another instance
- **THEN** that task is stopped anyway (current behavior)

#### Scenario: Singleton stop targets the instance's own task
- **WHEN** a stop request carries no task id
- **THEN** only the instance's own asynchronous task is stopped

#### Scenario: Generic stop leaves a restore running
- **WHEN** a stop request without a task id reaches an instance that is being restored
- **THEN** the restore continues

### Requirement: Asynchronous Task Role Delegation
Asynchronous task dispatch SHALL carry the caller's role in the request, and the daemon SHALL trust that claim to gate administrator-only tasks (quick install, preset reinstall) without independent caller verification (current behavior). The panel SHALL forward the real user role except for preset reinstalls, which it forwards as administrator.

#### Scenario: Daemon gates task names from the in-band role claim
- **WHEN** an asynchronous request claims a non-administrator role for an administrator-only task
- **THEN** the daemon rejects it

#### Scenario: Panel elevates preset reinstall to an administrator role
- **WHEN** a regular user requests preset reinstall while the preset switch is enabled
- **THEN** the panel forwards it with an administrator role and the daemon executes it (current behavior)

### Requirement: Run-As User Enforcement
The daemon SHALL run instance processes under the configured run-as user where supported: on Unix-like hosts the process spawns with that user's uid and gid, and Docker containers run with the mapped uid:gid; environment variables SHALL reflect the run-as identity. Run-as user names SHALL be restricted to safe characters and rejected otherwise. The setting SHALL be ignored on Windows (current behavior).

#### Scenario: Process spawns under the resolved uid and gid
- **WHEN** a run-as user is configured on a Unix-like host
- **THEN** the child process runs with that user's uid and gid

#### Scenario: Unsafe user names are rejected
- **WHEN** a run-as user name contains characters outside letters, digits, underscore, and hyphen
- **THEN** the start is rejected

#### Scenario: Docker containers run as the mapped user
- **WHEN** a Docker-backed instance has a run-as user
- **THEN** the container is created with that user's uid:gid (current behavior)

### Requirement: Privilege Separation for Instance Configuration
The panel SHALL restrict non-administrators to a whitelist of instance configuration fields (encodings, line endings, stop command, terminal options, event-task options, RCON settings, ping settings, extra service settings, and tags for administrators). Start command, update command, and Docker environment changes SHALL be accepted only for administrators, or when the allow-command-change switch is enabled and the request claims a Docker process backend.

#### Scenario: Backend claim is taken from the request body
- **WHEN** the allow-command-change switch is enabled and a non-administrator claims `processType: "docker"` for a host-process instance
- **THEN** the command change is accepted because the claim is not verified against the stored instance (current behavior)

#### Scenario: Administrator-only fields are stripped for non-administrators
- **WHEN** a non-administrator submits changes to the nickname, expiry, workspace, run-as user, or Java runtime
- **THEN** those fields are ignored and the stored configuration is unchanged

#### Scenario: Tag count and length are bounded
- **WHEN** an administrative tag update carries more than 6 tags or a tag longer than 20 characters
- **THEN** the update is rejected (current behavior)

#### Scenario: Regular user cannot change start command
- **WHEN** a non-administrator submits a start-command change for a general-process instance
- **THEN** the change is rejected or stripped and the stored start command is unchanged

#### Scenario: Docker command change honors the switch
- **WHEN** a non-administrator submits a start-command change for a Docker instance while the allow-command-change switch is enabled
- **THEN** the change is applied

### Requirement: Non-Administrator Docker Image Changes
A non-administrator SHALL be able to change the Docker image of an instance assigned to them only through the Java environment switch, which accepts an environment name rather than an image reference and resolves it to a Java image already present on the instance's node. The low-privilege configuration update SHALL keep ignoring Docker image changes, and every other container parameter SHALL stay administrator-only.

#### Scenario: Low-privilege update ignores the image
- **WHEN** a non-administrator sends a Docker image through the low-privilege configuration update, with or without the allow-command-change switch enabled
- **THEN** the stored Docker image is unchanged

#### Scenario: Java environment switch changes only the image
- **WHEN** a non-administrator owner switches an eligible instance to an available Java environment
- **THEN** only the Docker image changes; ports, volumes, privileges, devices, network, limits, and environment variables are unchanged

#### Scenario: Image references cannot be submitted
- **WHEN** a non-administrator includes an image reference in a Java environment switch request
- **THEN** the reference is ignored and only a valid environment name can change the image

### Requirement: Game Configuration File Editing
The daemon SHALL read and write structured game configuration files (YAML, TOML, properties, JSON, and plain text) inside the instance workspace, using format-specific serialization, and SHALL list which recognized config files are present.

#### Scenario: Structured round-trip preserves values
- **WHEN** a game config file is read, modified, and written back through the config interface
- **THEN** the file remains parseable with the edited values and unaffected keys preserved

### Requirement: Port Allocation
The daemon SHALL allocate each instance a base port from the configured allocatable range on first persistence, wrapping through the range and skipping the daemon's own port, and SHALL expose derived port placeholders as base port plus a bounded offset.

#### Scenario: Base port is assigned once
- **WHEN** an instance is persisted without a base port
- **THEN** it receives the next free base port and keeps that value on later updates

### Requirement: Global Node Instance
The daemon SHALL maintain a fixed synthetic instance (global0001) with a root working directory for node-level operations, hidden from all instance listings, and SHALL recreate it on every boot. The panel assignment API does not filter it out, so keeping it unassigned is by operator discipline (current behavior).

#### Scenario: Hidden from listings
- **WHEN** an instance listing is requested
- **THEN** the global instance is not present in the result

### Requirement: Panel Instance Access Control
The panel SHALL gate every instance-scoped operation (lifecycle, terminal stream, schedules, files, mods) behind instance ownership: administrators pass implicitly, other users only for assigned (daemonId, instanceUuid) pairs. Cross-node batch operations and unrestricted instance search SHALL require administrator level.

#### Scenario: Non-owner is rejected at the gate
- **WHEN** a regular user requests an instance-scoped operation on an unassigned instance
- **THEN** the request is rejected before reaching the daemon

#### Scenario: API key does not bypass ownership
- **WHEN** a valid API key request targets an instance outside that user's assignments
- **THEN** the ownership check still rejects the request

### Requirement: Direct Terminal Streaming
The panel SHALL mint a single-purpose, time-limited stream credential for an authorized instance, allowing the browser to connect directly to the daemon for terminal input, raw input, output, and resize events; the daemon SHALL bind such a stream session to the instance it was issued for.

#### Scenario: Stream credential grants only its instance
- **WHEN** a browser connects to the daemon with a valid stream credential
- **THEN** it can read and write only the terminal of the instance the credential was issued for

#### Scenario: Forged stream password is refused
- **WHEN** a connection presents an invalid or expired stream credential
- **THEN** the daemon refuses the stream session

#### Scenario: Stream credential is reusable within its one-hour validity
- **WHEN** a stream credential is used and the browser reconnects with the same credential inside its TTL
- **THEN** the reconnect succeeds (unlike file transfer credentials, stream credentials are not consumed — current behavior; see also Mission Passport Credentials in file-management)

#### Scenario: Stream channels distinguish line input, raw write, and resize
- **WHEN** a stream session sends a line command, raw bytes, or a terminal size
- **THEN** the line command goes through the command preset, raw bytes go to standard input directly, and a size update resizes the PTY within bounds (current behavior)

### Requirement: Daemon Socket Authentication
Daemon socket connections SHALL authenticate with the shared panel-daemon key compared in constant time; authentication MAY additionally be gated by a panel IP whitelist. Sockets that have not authenticated within six seconds SHALL be disconnected, and every non-stream event SHALL require an authenticated session first. Stream routes SHALL bypass this gate and rely on their own stream session check.

#### Scenario: Unauthenticated sockets are disconnected after six seconds
- **WHEN** a socket connects and sends no valid auth event within six seconds
- **THEN** the daemon disconnects it

#### Scenario: Key comparison is timing-safe
- **WHEN** an auth event carries a key
- **THEN** it is compared against the configured key with a constant-time comparison

#### Scenario: Panel IP whitelist optionally gates authentication
- **WHEN** a panel IP whitelist is configured and an auth event arrives from another address
- **THEN** authentication fails even with the correct key (current behavior)

### Requirement: Instance Search and Pagination
The daemon SHALL return paginated instance listings excluding the global node instance, filtered by a case-insensitive name substring, exact status, and tag set where an instance must carry every requested tag. Results SHALL sort by status descending then name, and the response SHALL include the distinct tag cloud capped at sixty entries.

#### Scenario: Tag filter requires all requested tags
- **WHEN** a listing requests instances carrying tags A and B
- **THEN** only instances carrying both tags are returned (current behavior)

#### Scenario: Tag cloud is capped at sixty entries
- **WHEN** instances carry more than sixty distinct tags
- **THEN** the returned tag cloud is truncated to sixty (current behavior)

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

### Requirement: Cross-Node Batch Instance Operations
The panel SHALL let administrators open, stop, kill, or restart many instances at once, grouping targets per node and forwarding one batched request per node. Batch operations SHALL return immediately while node responses are consumed asynchronously for audit purposes (current behavior).

#### Scenario: Batch operations are grouped per node
- **WHEN** an administrator batch-starts instances spanning two nodes
- **THEN** one forwarded request per node carries that node's instance ids

#### Scenario: Batch responses are not awaited
- **WHEN** a batch operation returns
- **THEN** the response is immediate and per-node outcomes are recorded asynchronously (current behavior)

### Requirement: Instance Operation Audit Logging
The panel SHALL record instance lifecycle and configuration events (start, stop, restart, kill, create, delete, config change, file update, task create/delete) to the operation log with the operator's address, name, and source. Config changes SHALL record a before/after diff, and file edits SHALL be recorded only when content actually changed.

#### Scenario: Config changes are logged with a diff
- **WHEN** an instance configuration update succeeds
- **THEN** an audit entry records the differing fields before and after

#### Scenario: Unchanged file edits are not logged
- **WHEN** a file save writes identical content
- **THEN** no file-update audit entry is written (current behavior)

### Requirement: Runtime Statistics and Start Counter
While an instance runs, the daemon SHALL refresh game-server status (online flag, player counts, version, latency) for supported game types on a timer, and container resource usage for Docker-backed instances. The start counter SHALL increment on every start attempt and serve as the race sentinel for restart, stop escalation, and quota enforcement. Game-server and container statistics SHALL reset when the instance stops.

#### Scenario: Game-server status is polled while running
- **WHEN** a supported game-type instance is running
- **THEN** its status fields refresh periodically and reset on stop

#### Scenario: Start counter advances on every attempt
- **WHEN** a start is attempted, even one that fails
- **THEN** the start counter increments (current behavior)

#### Scenario: Stale lifecycle operations are detected by the start counter
- **WHEN** a lifecycle watcher observes that the start counter changed since it began
- **THEN** it treats its own operation as stale and does not touch the new process (current behavior)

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
