# Spec Delta

## MODIFIED Requirements

### Requirement: Workspace Confinement
An SFTP session SHALL see the instance workspace root as `/` and SHALL be subject to the same workspace path sandboxing as browser file management. A path that escapes the workspace SHALL fail with a permission error and SHALL cause no filesystem effect, also when a directory or link on the path is replaced while the request runs: reads, writes, truncation, permission and time changes, creation, removal and renames SHALL only ever act on objects inside the workspace.

#### Scenario: Dot-dot cannot reach another instance
- **WHEN** a session requests `/../<other-instance-uuid>/secret.txt`
- **THEN** the request fails and no file outside the workspace is read

#### Scenario: Symlink escape is rejected
- **WHEN** a session reads through a symlink inside the workspace whose target resolves outside it
- **THEN** the request fails with a permission error

#### Scenario: Directory swapped for a link during requests
- **WHEN** a process in the instance repeatedly swaps a workspace directory for a link to a directory outside the workspace while a session reads, writes, truncates, changes and removes files under that directory
- **THEN** no request reads, changes or removes anything outside the workspace

### Requirement: Supported SFTP Operations
Within the workspace a session SHALL support listing, stat, reading and writing regular files at any offset (including resume), creating a directory whose parent exists, removing files, removing empty directories, renaming without overwriting an existing target, and set-stat for permission bits, timestamps and size. Opening anything other than a regular file SHALL fail without blocking. Ownership changes and the setuid, setgid and sticky bits in set-stat SHALL be ignored.

#### Scenario: Upload resumes at an offset
- **WHEN** a client reopens a partially uploaded file and writes from its current size onward
- **THEN** the file contains the original prefix followed by the new data

#### Scenario: Rename onto an existing file fails
- **WHEN** a client renames `a.txt` to an existing `b.txt`
- **THEN** the request fails and both files are unchanged

#### Scenario: Ownership change is ignored
- **WHEN** a client sends set-stat with a uid and gid
- **THEN** the request succeeds without changing ownership

#### Scenario: FIFO cannot be opened
- **WHEN** a session opens a named pipe in the workspace for reading or writing
- **THEN** the open fails at once and other requests and sessions keep being served

#### Scenario: Directory creation is not recursive
- **WHEN** a session creates `/a/b` while `/a` does not exist
- **THEN** the request fails and neither directory is created

### Requirement: Disk Quota on Writes
When an instance has a storage limit, SFTP writes, size extensions and file and directory creation SHALL fail with a failure status whose message states that the disk quota is exceeded once the last measured usage plus the bytes SFTP sessions have added to the instance since that measurement would exceed the limit. Writing past the end of a file SHALL count the whole growth of the file.

#### Scenario: Full instance refuses uploads
- **WHEN** an instance at its storage limit receives an SFTP write
- **THEN** the write fails with a "disk quota exceeded" message and the file is unchanged

#### Scenario: Writes between measurements are counted
- **WHEN** an instance 10 MiB below its limit receives 11 MiB of SFTP writes before its usage is measured again
- **THEN** the write that would cross the limit fails with a "disk quota exceeded" message

### Requirement: SFTP Connection Limits
The daemon SHALL close a connection that has not completed the SSH handshake within 20 seconds or has not authenticated within 2 minutes. It SHALL hold at most 128 unauthenticated connections in total and 16 per source address (IPv6 grouped by /64), and above 32 SHALL drop new ones at random with a probability rising linearly to 100 % at 128. It SHALL allow at most 32 sessions per user and instance and 64 open file handles per session, counting opens still in progress.

#### Scenario: Unauthenticated flood is capped
- **WHEN** a single address opens a 17th connection while 16 of its connections are still unauthenticated
- **THEN** the 17th connection is closed immediately

#### Scenario: Silent connection is dropped early
- **WHEN** a client connects and does not complete the SSH handshake within 20 seconds
- **THEN** the daemon closes the connection

#### Scenario: Handle limit
- **WHEN** a session already holds 64 open handles and opens another file
- **THEN** the open fails and existing handles keep working

#### Scenario: Pipelined opens respect the handle limit
- **WHEN** a session sends 500 open requests without waiting for replies
- **THEN** at most 64 of them succeed

### Requirement: Entitlement Sync
The panel SHALL push to each connected daemon the complete set of SFTP entitlements for that node, including each entitled user's SFTP password hash, after the daemon authenticates and after any change that can alter it: switches, node SFTP address, user creation, edit, ban or deletion, assignment changes, instance deletion, and SFTP password generation, reset or disable. Administrative user edits and deletions SHALL respond only after that push has completed or failed for every node.

#### Scenario: Daemon restart restores passwords
- **WHEN** a daemon restarts and the panel reconnects to it
- **THEN** SFTP passwords authenticate again for entitled users without any user action

#### Scenario: Ban takes effect before the response
- **WHEN** an administrator bans a user who has an SFTP session on a connected node
- **THEN** the session has been closed by the time the ban request returns

## ADDED Requirements

### Requirement: SFTP Permission Restrictions
The world-write permission bit SHALL never be applied by set-stat or by file creation over SFTP, and set-stat on the workspace root `/` SHALL be refused with a permission error.

#### Scenario: World-writable mode is not applied
- **WHEN** a session sets mode `0777` on a file
- **THEN** the file's mode becomes `0775`

#### Scenario: Root attributes cannot change
- **WHEN** a session sends set-stat for `/`
- **THEN** the request fails with a permission error

### Requirement: SFTP Request Flow Control
A session SHALL execute at most 64 SFTP requests at a time and queue the rest in arrival order. While requests are queued, write data in progress exceeds 4 MiB or replies of at least 1 MiB are waiting for the client, the daemon SHALL stop extending the client's send window. A session with more than 2048 queued requests SHALL be closed. A read reply SHALL carry at most 64 KiB.

#### Scenario: Client that stops reading cannot exhaust memory
- **WHEN** a client sends 20,000 read requests and does not read the replies
- **THEN** the daemon's memory for the session stays bounded and the session is closed or throttled without affecting other sessions

#### Scenario: Normal pipelining is unaffected
- **WHEN** a client keeps 64 read or write requests outstanding during a transfer
- **THEN** every request is answered in order and the transfer completes

### Requirement: SFTP End Of Input
When the client ends its input on the SFTP channel, the daemon SHALL close the channel, and SHALL close the connection if the client has not done so within 10 seconds.

#### Scenario: OpenSSH batch mode exits
- **WHEN** the OpenSSH `sftp` client runs a batch file and reaches its end
- **THEN** the client exits with status 0 without waiting for a timeout

### Requirement: SFTP Without A Panel
A daemon whose every panel connection has been lost for 3 minutes SHALL close all SFTP sessions, stop accepting SFTP logins and close the port, and SHALL resume only after a panel syncs again.

#### Scenario: Partitioned node stops SFTP
- **WHEN** the panel loses its connection to a node and does not reconnect within 3 minutes
- **THEN** that node closes its SFTP sessions and port, and opens them again after the panel reconnects and syncs

#### Scenario: Short panel restart keeps sessions
- **WHEN** the panel restarts and reconnects to the node within 3 minutes
- **THEN** the node's SFTP sessions stay open

### Requirement: Unsynced Nodes On Password Change
Generating, resetting and disabling an SFTP password SHALL report the nodes the change could not be pushed to, and the SFTP dialog SHALL warn that the change takes effect on those nodes once they reconnect to the panel.

#### Scenario: Reset with a disconnected node
- **WHEN** a user resets their SFTP password while one node is disconnected from the panel
- **THEN** the new password is shown and a warning names that node
