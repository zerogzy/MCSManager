# sftp-access Specification

## Purpose

Lets users reach an instance's workspace with standard SFTP clients (WinSCP, FileZilla, Xftp) through an SFTP server embedded in each daemon, authorized by a panel-issued per-user SFTP password and bounded by the same ownership, sandbox and switch rules as the browser file manager.

## Requirements

### Requirement: SFTP Access Switch
The panel SHALL provide a security setting "Allow regular users to use SFTP" with enable and disable values, defaulting to disabled on fresh installs and upgrades. A regular user SHALL be able to use SFTP only while both this switch and the file-manager switch are enabled. Administrators SHALL NOT be restricted by either switch.

#### Scenario: Default is disabled
- **WHEN** a panel starts with a configuration that has no SFTP switch value
- **THEN** the switch reads as disabled, regular users cannot generate an SFTP password, and an existing one does not log in

#### Scenario: File manager switch also gates SFTP
- **WHEN** the SFTP switch is enabled but the file-manager switch is disabled
- **THEN** a regular user's SFTP requests are rejected and existing regular-user SFTP access is revoked

#### Scenario: Administrators are exempt
- **WHEN** both switches are disabled and an administrator requests SFTP connection details for an instance
- **THEN** the request succeeds

### Requirement: Node SFTP Address
Each node SHALL carry an optional SFTP address set by administrators in the node's advanced settings: a host name or IP address, without scheme, port, path or whitespace. The address SHALL be what users are told to connect to. An empty address SHALL mean the node offers no SFTP.

#### Scenario: Address with a port is rejected
- **WHEN** an administrator saves the SFTP address `frp.example.com:35012`
- **THEN** the save is rejected with a validation error and the stored address is unchanged

#### Scenario: Address with a scheme is rejected
- **WHEN** an administrator saves the SFTP address `sftp://node.example.com`
- **THEN** the save is rejected with a validation error

#### Scenario: Empty address disables SFTP on the node
- **WHEN** a node's SFTP address is cleared
- **THEN** no SFTP password is accepted for any instance on that node and the node's SFTP listener stops

### Requirement: Node SFTP Port
Each daemon SHALL carry an SFTP listen port in its own configuration, defaulting to 24446, editable by administrators in the node's advanced settings within 1–65535. The SFTP listener SHALL bind on the daemon's configured listen IP.

#### Scenario: Default port
- **WHEN** a daemon starts with a configuration that has no SFTP port value
- **THEN** its SFTP port is 24446

#### Scenario: Port change rebinds the listener
- **WHEN** an administrator changes a node's SFTP port while its listener is running
- **THEN** the listener stops accepting on the old port and starts accepting on the new port, and sessions on the old port are closed

#### Scenario: Out-of-range port is rejected
- **WHEN** an administrator saves the SFTP port 70000
- **THEN** the save is rejected and the stored port is unchanged

### Requirement: Independence From Data-Plane Mode
SFTP availability SHALL NOT depend on the panel's data-plane mode. SFTP clients SHALL connect directly to the node SFTP address and port in both direct and panel-relay modes.

#### Scenario: Panel relay mode keeps SFTP available
- **WHEN** the data-plane mode is panel relay and a node has an SFTP address
- **THEN** entitled users can log in and the connection details name the node SFTP address and port

### Requirement: Connection Details
For an instance the caller may access, the panel SHALL return the connection details: host equal to the node SFTP address, port equal to the node SFTP port, account equal to the first 8 characters of the instance UUID, the daemon host key fingerprint, and the state of the caller's SFTP password (whether one exists and when it was generated). When the node has no SFTP address, the panel SHALL answer with a distinct "SFTP address not set" error.

#### Scenario: Details for an owned instance
- **WHEN** a regular user with SFTP access requests connection details for their instance `a1b2c3d4e5f6...` on a node whose SFTP address is `sftp.example.com` and port 24446
- **THEN** the response carries host `sftp.example.com`, port 24446 and account `a1b2c3d4`

#### Scenario: Node without an SFTP address
- **WHEN** connection details are requested for an instance whose node has an empty SFTP address
- **THEN** the panel returns the "SFTP address not set" error

#### Scenario: Non-owner is rejected
- **WHEN** a regular user requests connection details for an instance not assigned to them
- **THEN** the request is rejected

### Requirement: Global Instance Exclusion
SFTP SHALL NOT be available for the synthetic global instance (`global0001`), for any caller including administrators.

#### Scenario: Global instance is refused
- **WHEN** an administrator requests SFTP connection details for the global instance
- **THEN** the panel rejects the request and the daemon never accepts a login for it

### Requirement: SFTP Password
A user SHALL have at most one SFTP password. The panel SHALL generate it on the user's request as 24 random characters and SHALL return it only in that response. The panel SHALL store only a one-way hash of it and its generation time on the user record and SHALL NOT store the password itself. The password SHALL NOT expire and SHALL authenticate the user for every instance the user is entitled to at the moment of login, each instance under its own account name.

#### Scenario: Password is shown once
- **WHEN** a user generates an SFTP password and later requests connection details
- **THEN** the generate response contained the password and the details contain only that a password exists and its generation time

#### Scenario: One password for every entitled instance
- **WHEN** a user with an SFTP password is entitled to two instances on different nodes
- **THEN** the same password logs in to each instance under that instance's account

#### Scenario: Newly assigned instance works at once
- **WHEN** an administrator assigns an instance to a user who has an SFTP password and SFTP access
- **THEN** the user can log in to that instance with the password without further action

#### Scenario: Passwords are per user
- **WHEN** an instance owner and an administrator each have an SFTP password
- **THEN** both passwords log in under the instance's account, each identifying its own user

### Requirement: SFTP Password Reset
A user with an SFTP password SHALL be able to reset it, which generates a new password exactly as generation does and replaces the stored hash. The old password SHALL stop authenticating immediately on every node, and sessions authenticated with it SHALL be closed.

#### Scenario: Reset cuts old sessions everywhere
- **WHEN** a user resets their SFTP password while sessions on two nodes use the old password
- **THEN** both sessions are closed, the old password no longer authenticates on any node, and the new password authenticates

### Requirement: SFTP Password Disable
A user with an SFTP password SHALL be able to disable it, which removes the stored hash. The user SHALL then be unable to log in over SFTP until generating a new password, and the user's sessions SHALL be closed on every node. Other users' passwords, sessions and the node's listener SHALL be unaffected.

#### Scenario: Disable refuses logins and cuts sessions
- **WHEN** a user disables their SFTP password while a session uses it
- **THEN** the session is closed and the password no longer authenticates on any instance

#### Scenario: Other users keep working
- **WHEN** a user disables their SFTP password while an administrator has a session on the same instance
- **THEN** the administrator's session stays open, the administrator's password still logs in, and the node keeps listening on the shared port

### Requirement: SFTP Password Exposure
No response SHALL contain the SFTP password hash. Responses SHALL expose at most whether a user has an SFTP password and its generation time. The hash and generation time SHALL be changeable only through the user's own generate, reset and disable actions; administrative user edits and self-service profile updates SHALL ignore them. Changing the panel login password SHALL NOT change or remove the SFTP password.

#### Scenario: Password fields cannot be injected
- **WHEN** an administrator edit or a self-service update supplies SFTP password fields
- **THEN** the stored SFTP password fields are unchanged

#### Scenario: User listings carry no hash
- **WHEN** an administrator lists or views users
- **THEN** no response contains an SFTP password hash

#### Scenario: Panel password change keeps the SFTP password
- **WHEN** a user with an SFTP password changes their panel login password
- **THEN** the SFTP password still authenticates

### Requirement: Session Idle Timeout
The daemon SHALL close any SFTP session that has carried no SFTP request for 30 minutes.

#### Scenario: Idle session is closed
- **WHEN** an authenticated session sends no SFTP request for 30 minutes
- **THEN** the daemon closes it

### Requirement: Entitlement Rules
A user SHALL be entitled to SFTP on an instance when the node has an SFTP address, the instance is not the global instance, the user is not banned, and either the user is an administrator or the instance is assigned to the user while both switches are enabled.

#### Scenario: Banned user loses access
- **WHEN** a user with an SFTP password is banned
- **THEN** the password stops authenticating and the user's sessions are closed

#### Scenario: Switch disabled revokes regular users only
- **WHEN** an administrator disables the SFTP switch
- **THEN** every regular user's sessions are closed and their passwords stop authenticating while administrators' access continues, and regular users' passwords authenticate again once the switch is re-enabled

### Requirement: Entitlement Sync
The panel SHALL push to each connected daemon the complete set of SFTP entitlements for that node, including each entitled user's SFTP password hash, after the daemon authenticates and after any change that can alter it: switches, node SFTP address, user creation, edit, ban or deletion, assignment changes, instance deletion, and SFTP password generation, reset or disable.

#### Scenario: Daemon restart restores passwords
- **WHEN** a daemon restarts and the panel reconnects to it
- **THEN** SFTP passwords authenticate again for entitled users without any user action

### Requirement: Revocation On Entitlement Loss
When a sync removes a user's entitlement for an instance, the daemon SHALL stop accepting that user's password for the instance and SHALL close every session of that user on that instance.

#### Scenario: Instance deletion closes sessions
- **WHEN** an instance with active SFTP sessions is deleted
- **THEN** those sessions are closed and no password authenticates for it

### Requirement: Credential Persistence On Daemon
The daemon SHALL keep SFTP password hashes and entitlements in memory only and SHALL NOT write them to disk.

#### Scenario: Nothing credential-related is persisted
- **WHEN** entitlements with password hashes have been synced to a daemon
- **THEN** no password hash or entitlement appears in the daemon's data directory

### Requirement: SFTP Listener Lifecycle
A daemon SHALL accept SFTP connections only while its node has an SFTP address and at least one user entitled on it has an SFTP password. Otherwise the port SHALL be closed. Closing the listener SHALL NOT close sessions that are still entitled.

#### Scenario: No passwords, no open port
- **WHEN** a node has an SFTP address but no user entitled on it has an SFTP password
- **THEN** the SFTP port is not listening

#### Scenario: First password opens the port
- **WHEN** a user entitled on such a node generates an SFTP password
- **THEN** the node's SFTP port is listening before the generate response is returned

#### Scenario: Port in use is reported
- **WHEN** the listener cannot bind because the port is in use
- **THEN** the daemon log records the bind failure and the SFTP dialog for instances on that node shows an error naming the port

### Requirement: SFTP Authentication
The daemon SHALL accept only the password authentication method. The login name SHALL be matched against the first 8 characters of the node's instance UUIDs, and the login SHALL succeed only if the password matches the SFTP password of a user currently entitled to a matching instance. A connection SHALL allow at most 6 authentication attempts.

#### Scenario: Wrong password
- **WHEN** a client logs in with a valid account and a wrong password
- **THEN** authentication fails

#### Scenario: Password of a user not entitled to the instance
- **WHEN** a client logs in with account `a1b2c3d4` using the SFTP password of a user who is not entitled to that instance
- **THEN** authentication fails

#### Scenario: Public key is refused
- **WHEN** a client offers a public key
- **THEN** authentication fails and only the password method is advertised

#### Scenario: Keyboard-interactive is not offered
- **WHEN** a client attempts keyboard-interactive or none authentication
- **THEN** the method is rejected and only password is advertised

### Requirement: SFTP-Only Channel
An authenticated connection SHALL be able to open only session channels running the `sftp` subsystem. Shell, exec, pseudo-terminal, environment, agent and port-forwarding requests and any other subsystem SHALL be refused.

#### Scenario: Shell is refused
- **WHEN** an authenticated client requests a shell or exec channel
- **THEN** the request is refused and no process is started

#### Scenario: Port forwarding is refused
- **WHEN** an authenticated client requests local or remote port forwarding
- **THEN** the request is refused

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

### Requirement: Unsupported SFTP Operations
Creating symlinks and reading link targets SHALL be refused as unsupported.

#### Scenario: Symlink creation is refused
- **WHEN** a client requests to create a symlink
- **THEN** the request fails as unsupported and no link is created

### Requirement: Instance State Gate for SFTP
While the instance is busy or starting, a session SHALL still list, stat, read and write files, but SHALL be refused removing, renaming, creating directories and set-stat.

#### Scenario: Delete refused while installing
- **WHEN** a session tries to remove a file while the instance is busy installing
- **THEN** the request fails and the file remains

### Requirement: Ownership Sync for SFTP Writes
On Linux, files and directories created or written through SFTP SHALL be chowned to the instance's run-as user under the same rules as browser uploads.

#### Scenario: Uploaded file matches run-as
- **WHEN** a file is uploaded over SFTP to an instance whose run-as user resolves
- **THEN** after the file is closed it is owned by that user

### Requirement: SFTP Transfer Rate Limiting
SFTP reads SHALL honor the node's download speed rate and SFTP writes SHALL honor its upload speed rate, measured per session in 64 KiB packets per second; zero SHALL mean unlimited.

#### Scenario: Download is throttled
- **WHEN** the download speed rate is 16 and a session reads a large file
- **THEN** the session's read throughput does not exceed 16 × 64 KiB per second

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

### Requirement: Daemon Host Key
The daemon SHALL generate an ed25519 host key the first time SFTP is needed, persist it in its data directory readable only by its owner, reuse it across restarts, and never write its private part to any log.

#### Scenario: Host key is stable
- **WHEN** a daemon restarts
- **THEN** clients see the same host key fingerprint as before

### Requirement: SFTP Audit Logging
The panel operation log SHALL record session summaries under the file category and SFTP password generation, reset and disable under the user category. Session summaries SHALL carry user, instance, source address, duration and counts and bytes of uploads, downloads, deletions and renames. No entry SHALL contain a password or a password hash.

#### Scenario: Session summary is logged
- **WHEN** an SFTP session that uploaded 3 files and deleted 1 ends while the daemon is connected to the panel
- **THEN** one file-category entry records the user, instance, upload count 3, deletion count 1 and the byte totals

#### Scenario: Secrets never logged
- **WHEN** a user generates or resets an SFTP password
- **THEN** the user-category entry records the action and contains neither the password nor its hash

### Requirement: Daemon SFTP Activity Log
The daemon SHALL write each SFTP login, logout and file mutation (write, delete, rename, mkdir, set-stat) with user, instance and path to its own log, and SHALL NOT log credentials.

#### Scenario: File mutation appears in daemon log
- **WHEN** a session renames `a.txt` to `b.txt`
- **THEN** the daemon log contains an entry naming the user, instance and both paths

### Requirement: SFTP Entry in File Manager
The instance file manager toolbar SHALL show an "SFTP connection" button to administrators, and to regular users while both switches are enabled. When the node has no SFTP address, clicking it SHALL show a warning toast "No SFTP address is set for the current instance. Please contact the administrator." and SHALL open no dialog.

#### Scenario: Button hidden for regular users when disabled
- **WHEN** the SFTP switch is disabled and a regular user opens the file manager
- **THEN** no SFTP button is shown

#### Scenario: Missing address warns
- **WHEN** a user clicks the button for an instance whose node has no SFTP address
- **THEN** a warning toast with the missing-address message appears and no dialog opens

### Requirement: SFTP Connection Dialog
The SFTP dialog SHALL show host, port and account, each with a copy action, and SHALL NOT display the host key fingerprint. Copy, success and error feedback SHALL use the project's toast messages.

#### Scenario: Copy uses a toast
- **WHEN** a user clicks copy next to the host
- **THEN** the host is copied and a "copied" success toast appears

#### Scenario: Listener error is shown
- **WHEN** the node's SFTP listener failed to bind its port and a user opens the dialog for an instance on that node
- **THEN** an error toast names the port

### Requirement: SFTP Password Section
The SFTP dialog SHALL show the caller's SFTP password state: not enabled, or enabled with its generation time. Without a password it SHALL offer "Generate password". Right after generation or reset it SHALL show the password once with a copy action and a warning that it will not be shown again; otherwise it SHALL show a masked placeholder. While a password exists it SHALL offer reset and disable, each behind a confirmation stating that it affects every instance and closes current connections.

#### Scenario: Reset asks first
- **WHEN** a user clicks reset on an enabled password
- **THEN** a confirmation dialog explains that the old password stops working on every instance and its connections are closed, and nothing changes unless the user confirms

#### Scenario: Hidden password after reopening
- **WHEN** a user closes and reopens the dialog after generating a password
- **THEN** the password is no longer displayed; the masked placeholder, the generation time and the reset and disable actions are shown

### Requirement: Open in WinSCP
While the caller has an SFTP password, the dialog SHALL offer an "Open in WinSCP" button with no text beside it. It SHALL open a WinSCP session link in the `winscp-sftp:` form without `//` for the site named `<account>@<host>:<port>`. The link SHALL contain nothing a browser rewrites when the link is clicked.

#### Scenario: Host key is checked from the saving link
- **WHEN** the password is displayed and the server presents a host key whose fingerprint differs from the one in the link
- **THEN** WinSCP refuses the connection without sending the password

#### Scenario: Browser does not alter the link
- **WHEN** the link is normalized by a browser before it reaches WinSCP
- **THEN** the normalized link is identical to the one the dialog built

#### Scenario: No button without a password
- **WHEN** the user has no SFTP password
- **THEN** no "Open in WinSCP" button is shown

### Requirement: WinSCP Save Or Open
While the password is displayed, the WinSCP link SHALL carry the password and the daemon host key fingerprint and SHALL make WinSCP save the site under the name `<account>@<host>:<port>`. Once the password is no longer displayed, the link SHALL be `winscp-sftp:<account>@<host>:<port>/`, so WinSCP opens the saved site of that name when one exists and otherwise connects directly and asks for the password. That link SHALL never save or overwrite a site.

#### Scenario: Right after generation the site is saved
- **WHEN** a user clicks "Open in WinSCP" right after generating or resetting the password for account `a1b2c3d4` on `sftp.example.com` port 24446
- **THEN** WinSCP offers to save a site named `a1b2c3d4@sftp.example.com:24446` with the account, password, host, port and host key filled in, and the saved site connects without a host-key trust prompt

#### Scenario: The saved site is opened
- **WHEN** the user saved that site together with its password and clicks "Open in WinSCP" after reopening the dialog
- **THEN** WinSCP opens the saved site and logs in without asking for the password

#### Scenario: A saved site without its password
- **WHEN** the user saved that site without its password and clicks "Open in WinSCP" after reopening the dialog
- **THEN** WinSCP opens the saved site and asks for the password

#### Scenario: Without a saved site the link connects directly
- **WHEN** no WinSCP site of that name exists and the user clicks "Open in WinSCP" after reopening the dialog
- **THEN** WinSCP connects directly, asks for the password and saves no site

### Requirement: Node SFTP Settings UI
The node advanced settings SHALL contain "SFTP address" and "SFTP port" side by side, each with a one-line hint consistent with neighboring fields: the address hint states that empty disables SFTP; the port hint states the default 24446.

#### Scenario: Invalid address is flagged inline
- **WHEN** an administrator types `frp.example.com:35012` into the SFTP address field
- **THEN** the field shows a validation error saying no port is needed and the form cannot be saved

### Requirement: SFTP Endpoint Access
The panel SFTP connection-details endpoint SHALL apply the same authentication (session or API key), ownership checks and per-route rate limiting as the existing file-management endpoints. The SFTP password endpoints SHALL require an authenticated user (session or API key), SHALL refuse regular users while either switch is disabled, and SHALL be rate limited.

#### Scenario: API key caller
- **WHEN** a user calls the connection-details endpoint with their API key for an instance they own
- **THEN** the request is authorized exactly as a session request from that user would be

#### Scenario: Regular user cannot generate while the switch is off
- **WHEN** the SFTP switch is disabled and a regular user requests to generate an SFTP password
- **THEN** the request is rejected and no password is stored

#### Scenario: Regular user cannot disable while the switch is off
- **WHEN** the SFTP switch is disabled and a regular user requests to disable their SFTP password
- **THEN** the request is rejected and the stored hash is unchanged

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
