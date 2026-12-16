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

#### Scenario: Target created during a rename is not overwritten
- **WHEN** a regular file appears at the target path while a session renames another file to that path
- **THEN** the rename fails and the file at the target is unchanged

#### Scenario: Ownership change is ignored
- **WHEN** a client sends set-stat with a uid and gid
- **THEN** the request succeeds without changing ownership

#### Scenario: FIFO cannot be opened
- **WHEN** a session opens a named pipe in the workspace for reading or writing
- **THEN** the open fails at once and other requests and sessions keep being served

#### Scenario: Directory creation is not recursive
- **WHEN** a session creates `/a/b` while `/a` does not exist
- **THEN** the request fails and neither directory is created

### Requirement: SFTP Connection Limits
The daemon SHALL close a connection without a completed SSH handshake after 20 seconds and without a login after 2 minutes. It SHALL hold at most 128 unauthenticated connections, 16 per source address (IPv6 by /64), dropping new ones at random above 32 with a probability rising to 100 % at 128. It SHALL allow 10 sessions per user on a node across instances and 64 file handles per session, counting opens in progress.

#### Scenario: Unauthenticated flood is capped
- **WHEN** a single address opens a 17th connection while 16 of its connections are still unauthenticated
- **THEN** the 17th connection is closed immediately

#### Scenario: Silent connection is dropped early
- **WHEN** a client connects and does not complete the SSH handshake within 20 seconds
- **THEN** the daemon closes the connection

#### Scenario: Sessions are counted across instances
- **WHEN** a user holds 10 sessions on a node, split between two instances, and logs in again
- **THEN** the new login is refused and the existing sessions keep working

#### Scenario: Handle limit
- **WHEN** a session already holds 64 open handles and opens another file
- **THEN** the open fails and existing handles keep working

#### Scenario: Pipelined opens respect the handle limit
- **WHEN** a session sends 500 open requests without waiting for replies
- **THEN** at most 64 of them succeed

## ADDED Requirements

### Requirement: SFTP Opens Only Workspace Files
The daemon SHALL NOT open, even briefly, an object outside the workspace or a device, FIFO or socket node inside it while serving an SFTP request, also while paths change concurrently, and SHALL NOT acquire a controlling terminal. Stat and listings SHALL report such entries without opening them.

#### Scenario: Device node in the workspace is not opened
- **WHEN** a process in the instance creates a character device node in the workspace and a session reads it, stats it and sets its attributes
- **THEN** the read and the set-stat fail, the stat reports its metadata, and the daemon never opens the device

#### Scenario: Link to a terminal cannot hang up the daemon
- **WHEN** a directory on a requested path is replaced by a link to the system's terminal directory while a session reads through it
- **THEN** the daemon does not take a terminal as its controlling terminal and keeps running when that terminal is closed

#### Scenario: Outside named pipe is never opened
- **WHEN** a session reads, stats and sets attributes through a link to a directory outside the workspace that holds a named pipe
- **THEN** the requests fail and no process outside sees the pipe opened

### Requirement: Admin Edits Wait For SFTP Revocation
An administrative edit that changes the permission level or the assigned instances of a user who has an SFTP password, and a deletion of such a user, SHALL respond only after the entitlement push has completed or failed for every node. Other administrative edits SHALL NOT wait for the push. A push that failed for a connected node SHALL be retried until it succeeds or the node disconnects. An edit rejected by validation SHALL change nothing.

#### Scenario: Ban takes effect before the response
- **WHEN** an administrator bans a user who has an SFTP session on a connected node
- **THEN** the session has been closed by the time the ban request returns

#### Scenario: Unrelated edits do not wait
- **WHEN** an administrator edits a user without changing the permission level or the assigned instances, or edits a user who has no SFTP password
- **THEN** the response does not wait for the push to the nodes

#### Scenario: Failed push is retried
- **WHEN** the push of a ban to a connected node fails
- **THEN** the panel pushes again until the node applies the ban

#### Scenario: Rejected edit changes nothing
- **WHEN** an administrator's edit sets a new permission level together with an invalid instance list
- **THEN** the edit fails and the user's permission level and SFTP access are unchanged

### Requirement: SFTP Sync Validation
A daemon SHALL disable SFTP, closing every session and the port, when it receives a sync whose structure is invalid. An invalid entitlement entry SHALL grant nothing while the valid entries of the same sync apply, and the daemon SHALL report how many entries it rejected.

#### Scenario: Invalid entry grants nothing
- **WHEN** a sync contains one invalid entitlement entry and several valid ones
- **THEN** the user of the invalid entry cannot log in on that node and the valid entries apply

#### Scenario: Malformed sync disables SFTP
- **WHEN** a sync is not an object with a boolean `enabled` and an `entitlements` list
- **THEN** the node closes its SFTP sessions and port until a valid sync arrives

### Requirement: SFTP Rename Across File Systems
A rename whose source and target lie on different file systems inside the workspace SHALL move the file, link or directory tree by copying it and then removing the source, keeping contents, permission bits, timestamps and ownership. If the copy fails, everything it created at the target SHALL be removed and nothing else, and the source SHALL stay unchanged. A tree that contains anything other than regular files, directories and links SHALL be refused without change.

#### Scenario: File moves out of a mounted directory
- **WHEN** a session renames `/mnt/a.txt` to `/a.txt` and `/mnt` is a separate file system mounted inside the workspace
- **THEN** `/a.txt` has the contents, mode and modification time of the old file and `/mnt/a.txt` no longer exists

#### Scenario: Directory tree moves across file systems
- **WHEN** a session renames a directory with nested files, directories and links from `/mnt` to the workspace root
- **THEN** the whole tree exists at the target with the same contents and links, and the source tree is gone

#### Scenario: Failed copy changes nothing
- **WHEN** a tree being moved across file systems contains a named pipe
- **THEN** the rename fails, no part of the tree exists at the target and the source tree is unchanged

### Requirement: Cross File System Move Limits
A move across file systems SHALL refuse trees deeper than 64 levels or with more than 100,000 entries, SHALL run at most two copies per daemon at a time, SHALL refuse moving a directory into itself, and SHALL be rolled back when the session ends during the copy.

#### Scenario: Directory into a mount below itself
- **WHEN** a session moves `/data` to `/data/mnt/data` and `/data/mnt` is a separate file system
- **THEN** the move fails without copying anything

#### Scenario: Disconnect during a move
- **WHEN** the client disconnects while a tree is being copied across file systems
- **THEN** the partial target is removed and the source is unchanged

### Requirement: Moves Across File Systems Keep Other Data
A move across file systems SHALL NOT remove source entries that were changed, replaced or created during the copy, and its rollback SHALL remove only entries the move itself created.

#### Scenario: Files added during a move are kept
- **WHEN** a process creates a file in the source tree while it is being copied
- **THEN** that file is still in the source after the move

#### Scenario: File saved again during a move
- **WHEN** a program replaces or changes a file while it is being moved to another file system
- **THEN** the move fails, the new version stays at the source and nothing remains at the target

#### Scenario: Foreign files survive a rollback
- **WHEN** a process puts its own files into the target directory while a move copies into it, and the move is cancelled
- **THEN** those files are still there and everything the move created is gone

### Requirement: SFTP Permission Restrictions
The world-write permission bit SHALL never be applied by set-stat or by file creation over SFTP, and set-stat whose target resolves to the workspace root, by name or through a link, SHALL be refused with a permission error.

#### Scenario: World-writable mode is not applied
- **WHEN** a session sets mode `0777` on a file
- **THEN** the file's mode becomes `0775`

#### Scenario: Root attributes cannot change
- **WHEN** a session sends set-stat for `/`
- **THEN** the request fails with a permission error

#### Scenario: Link to the root cannot change it
- **WHEN** a session sends set-stat for a link inside the workspace that points to the workspace root
- **THEN** the request fails and the root's mode and times are unchanged

### Requirement: SFTP Request Flow Control
A session SHALL execute at most 64 SFTP requests at a time and queue the rest in arrival order. While requests are queued, write data in progress exceeds 4 MiB, or at least 1 MiB of replies waits in the daemon or in its socket buffer, the daemon SHALL stop extending the client's send window. A session with more than 2048 queued requests SHALL be closed. A read reply SHALL carry at most 64 KiB.

#### Scenario: Client that stops reading cannot exhaust memory
- **WHEN** a client sends 20,000 read requests and does not read the replies
- **THEN** the daemon's memory for the session stays bounded and the session is closed or throttled without affecting other sessions

#### Scenario: Large window and a stalled socket
- **WHEN** a client grants a window of several GiB, stops reading from its socket and keeps sending read requests
- **THEN** the replies the daemon holds for the session stay bounded and other sessions are served

#### Scenario: Normal pipelining is unaffected
- **WHEN** a client keeps 64 read or write requests outstanding during a transfer
- **THEN** every request is answered in order and the transfer completes

### Requirement: SFTP Session Memory Limits
A client that sends more data than its window allows SHALL be disconnected. Directory listings SHALL be read in batches of at most 128 entries. While the client does not read the daemon's output, the daemon SHALL stop reading from the connection after at most 64 KiB of further input before login and 256 KiB after it, whatever messages the input carries.

#### Scenario: Window overrun disconnects
- **WHEN** a client sends write data beyond the window the daemon granted
- **THEN** the daemon closes the session

#### Scenario: Large directory listing
- **WHEN** a session lists a directory of 100,000 entries through 8 handles at once
- **THEN** the daemon holds at most one batch of entries per handle

#### Scenario: Login flood without reading replies
- **WHEN** a client that has not logged in keeps sending login requests and does not read the replies
- **THEN** the daemon's memory for the connection stays bounded, the connection is closed and other sessions are served

#### Scenario: Request flood outside the SFTP channel
- **WHEN** a logged-in client keeps sending global or channel requests and does not read the replies
- **THEN** the daemon's memory for the connection stays bounded and other sessions are served

#### Scenario: Slow download is not interrupted
- **WHEN** a client downloads a file over a connection far slower than the daemon can send
- **THEN** the download completes

### Requirement: SFTP Input Fairness
The daemon SHALL handle at most 128 KiB of one connection's input before other work of the daemon gets its turn.

#### Scenario: Flood of small requests
- **WHEN** a logged-in client sends global requests as fast as it can
- **THEN** other sessions and instance terminals are served between chunks of its input

### Requirement: SFTP Path Limits
The daemon SHALL refuse SFTP paths longer than 4,096 bytes or deeper than 256 levels, and paths that expand to more than 1,000 components through links.

#### Scenario: Overlong path
- **WHEN** a session requests the attributes of a path of 64 KB
- **THEN** the request fails and other sessions are served without a noticeable delay

### Requirement: SFTP Session Channel Limits
A connection SHALL hold at most 4 open session channels, and only one of them SHALL run SFTP. The daemon SHALL refuse SFTP on a channel whose maximum packet size is below 1 KiB.

#### Scenario: Channel without a usable packet size
- **WHEN** a logged-in client opens a channel with a maximum packet size of 0 and requests SFTP
- **THEN** the request is refused and the daemon keeps serving other clients

#### Scenario: Second SFTP subsystem is refused
- **WHEN** a connection that already runs SFTP requests the SFTP subsystem on another channel
- **THEN** the request is refused and the running session keeps working

### Requirement: SSH Handshake Cost Limits
The daemon SHALL offer no compression and only elliptic-curve key exchanges. It SHALL close a connection that starts another key exchange before login, completes more than 60 in a minute, or leaves one unfinished for 2 minutes, and SHALL start no SFTP request while a key exchange is in progress. It SHALL close a connection after 20 login requests of any method.

#### Scenario: Compressed packets are not accepted
- **WHEN** a client offers only compressed transport
- **THEN** the connection is refused before login

#### Scenario: Repeated key exchange before login
- **WHEN** a client that has not logged in starts a second key exchange
- **THEN** the daemon closes the connection

#### Scenario: Unfinished key exchange with queued reads
- **WHEN** a session queues 1,900 reads of 64 KiB and then starts a key exchange it does not finish
- **THEN** the daemon holds at most the replies of the requests already running and closes the connection

#### Scenario: Regular re-exchange during a transfer
- **WHEN** a client re-exchanges keys in the middle of a transfer
- **THEN** the transfer continues and completes

### Requirement: SFTP Writes Are Complete
A write SHALL be acknowledged only after all of its bytes have been written, and SHALL fail otherwise.

#### Scenario: Disk full during an upload
- **WHEN** a write of 30,000 bytes reaches a file system with 16,384 bytes left
- **THEN** the write fails with a failure status

### Requirement: No SFTP Effects After Session End
A request that has not yet started its filesystem effect when its session ends SHALL have none, including requests waiting for the transfer rate or for earlier requests on the same handle.

#### Scenario: Waiting writes after revocation
- **WHEN** a session with rate-limited writes waiting loses its entitlement
- **THEN** none of the waiting writes reaches the file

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

## REMOVED Requirements

### Requirement: Disk Quota on Writes
**Reason**: Uploads in the browser file manager never checked the disk limit, so the check did not protect the disk, and three rounds of making it exact kept producing new defects.
**Migration**: None needed. Running instances over their disk limit are still stopped, and starting an instance over its limit is still refused.
