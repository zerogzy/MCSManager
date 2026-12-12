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
An SFTP session SHALL see the instance workspace root as `/` and SHALL be subject to the same workspace path sandboxing as browser file management. A path that escapes the workspace SHALL fail with a permission error and SHALL cause no filesystem effect.

#### Scenario: Dot-dot cannot reach another instance
- **WHEN** a session requests `/../<other-instance-uuid>/secret.txt`
- **THEN** the request fails and no file outside the workspace is read

#### Scenario: Symlink escape is rejected
- **WHEN** a session reads through a symlink inside the workspace whose target resolves outside it
- **THEN** the request fails with a permission error

### Requirement: Supported SFTP Operations
Within the workspace a session SHALL support listing, stat, reading, writing at any offset (including resume), creating directories, removing files, removing empty directories, renaming without overwriting an existing target, and set-stat for permission bits, timestamps and size. Ownership changes and the setuid, setgid and sticky bits in set-stat SHALL be ignored.

#### Scenario: Upload resumes at an offset
- **WHEN** a client reopens a partially uploaded file and writes from its current size onward
- **THEN** the file contains the original prefix followed by the new data

#### Scenario: Rename onto an existing file fails
- **WHEN** a client renames `a.txt` to an existing `b.txt`
- **THEN** the request fails and both files are unchanged

#### Scenario: Ownership change is ignored
- **WHEN** a client sends set-stat with a uid and gid
- **THEN** the request succeeds without changing ownership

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

### Requirement: Disk Quota on Writes
When an instance has a storage limit and its last measured usage has reached that limit, SFTP writes and file and directory creation SHALL fail with a failure status whose message states that the disk quota is exceeded.

#### Scenario: Full instance refuses uploads
- **WHEN** an instance at its storage limit receives an SFTP write
- **THEN** the write fails with a "disk quota exceeded" message and the file is unchanged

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
The daemon SHALL close a connection that has not authenticated within 2 minutes, SHALL hold at most 128 unauthenticated connections in total and 16 per source address (IPv6 grouped by /64), at most 32 sessions per user and instance, and at most 64 open file handles per session.

#### Scenario: Unauthenticated flood is capped
- **WHEN** a single address opens a 17th connection while 16 of its connections are still unauthenticated
- **THEN** the 17th connection is closed immediately

#### Scenario: Handle limit
- **WHEN** a session already holds 64 open handles and opens another file
- **THEN** the open fails and existing handles keep working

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
