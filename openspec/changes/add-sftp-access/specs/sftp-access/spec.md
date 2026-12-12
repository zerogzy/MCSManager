# Spec Delta

## Purpose

Lets users reach an instance's workspace with standard SFTP clients (WinSCP, FileZilla, Xftp) through an SFTP server embedded in each daemon, authorized by panel-issued passwords and SSH keys and bounded by the same ownership, sandbox and switch rules as the browser file manager.

## ADDED Requirements

### Requirement: SFTP Access Switch
The panel SHALL provide a security setting "Allow regular users to use SFTP" with enable and disable values, defaulting to disabled on fresh installs and upgrades. A regular user SHALL be able to use SFTP only while both this switch and the file-manager switch are enabled. Administrators SHALL NOT be restricted by either switch.

#### Scenario: Default is disabled
- **WHEN** a panel starts with a configuration that has no SFTP switch value
- **THEN** the switch reads as disabled and regular users cannot obtain SFTP credentials

#### Scenario: File manager switch also gates SFTP
- **WHEN** the SFTP switch is enabled but the file-manager switch is disabled
- **THEN** a regular user's SFTP requests are rejected and existing regular-user SFTP access is revoked

#### Scenario: Administrators are exempt
- **WHEN** both switches are disabled and an administrator requests SFTP credentials for an instance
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
- **THEN** no credential for any instance on that node is accepted and the node's SFTP listener stops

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
- **THEN** entitled users can obtain credentials and the connection details name the node SFTP address and port

### Requirement: Connection Details
For an instance the caller may access, the panel SHALL return the connection details: host equal to the node SFTP address, port equal to the node SFTP port, account equal to the first 8 characters of the instance UUID, and the daemon host key fingerprint. When the node has no SFTP address, the panel SHALL answer with a distinct "SFTP address not set" error.

#### Scenario: Details for an owned instance
- **WHEN** a regular user with SFTP access requests connection details for their instance `a1b2c3d4e5f6...` on a node whose SFTP address is `sftp.example.com` and port 24446
- **THEN** the response carries host `sftp.example.com`, port 24446 and account `a1b2c3d4`

#### Scenario: Node without an SFTP address
- **WHEN** connection details are requested for an instance whose node has an empty SFTP address
- **THEN** the panel returns the "SFTP address not set" error and issues no credential

#### Scenario: Non-owner is rejected
- **WHEN** a regular user requests connection details or credentials for an instance not assigned to them
- **THEN** the request is rejected before any credential is created

### Requirement: Global Instance Exclusion
SFTP SHALL NOT be available for the synthetic global instance (`global0001`), for any caller including administrators.

#### Scenario: Global instance is refused
- **WHEN** an administrator requests SFTP credentials for the global instance
- **THEN** the panel rejects the request and the daemon never accepts a login for it

### Requirement: Instance Password Issuance
The panel SHALL issue, on request, a random instance password for the caller and one instance, valid for 3 days. The password SHALL be returned only in that response; the panel SHALL NOT store it and the daemon SHALL store only a one-way hash in memory. Issuing again for the same caller and instance SHALL replace the previous password.

#### Scenario: Password is shown once
- **WHEN** a user issues an instance password and later requests the password status
- **THEN** the issue response contained the password and the status response contains only whether a password is active and its expiry time

#### Scenario: Regeneration invalidates the old password
- **WHEN** a user issues a new password for an instance while a previous one is active and a client session uses the previous one
- **THEN** the previous password no longer authenticates and that session is closed

#### Scenario: Passwords are per user
- **WHEN** an instance owner and an administrator each issue a password for the same instance
- **THEN** both passwords authenticate under the same account name, each identifying its own user, and neither replaces the other

### Requirement: Instance Password Revocation
The panel SHALL let the caller revoke their own active password for an instance. Revocation SHALL take effect immediately and SHALL close every session authenticated with that password.

#### Scenario: Revoke cuts the session
- **WHEN** a user revokes their instance password while a client session uses it
- **THEN** the session is closed and the password no longer authenticates

### Requirement: Password Expiry
A password SHALL stop authenticating new logins when it expires. Sessions already authenticated with it SHALL continue until they end or have been idle for 30 minutes.

#### Scenario: Expired password cannot log in
- **WHEN** a client logs in with a password whose 3-day validity has passed
- **THEN** authentication fails

#### Scenario: Running transfer survives expiry
- **WHEN** a password expires while a session authenticated with it is actively transferring
- **THEN** the session continues until it ends or stays idle for 30 minutes

### Requirement: Session Idle Timeout
The daemon SHALL close any SFTP session that has carried no SFTP request for 30 minutes.

#### Scenario: Idle session is closed
- **WHEN** an authenticated session sends no SFTP request for 30 minutes
- **THEN** the daemon closes it

### Requirement: SSH Key Generation
A user without an SSH key SHALL be able to generate one. The panel SHALL create an ed25519 key pair, return the private key once as an OpenSSH-format file, and store only the public key, its fingerprint and its creation time. A user SHALL have at most one key; generation SHALL be refused while one exists.

#### Scenario: Private key is returned once
- **WHEN** a user generates an SSH key
- **THEN** the response carries an OpenSSH private key file and the stored user record contains the public key, fingerprint and creation time but no private key

#### Scenario: Second generation is refused
- **WHEN** a user who already has an SSH key requests generation
- **THEN** the request is rejected and the existing key is unchanged

#### Scenario: Generated key is standard
- **WHEN** the returned private key file is read by a standard OpenSSH tool
- **THEN** the tool derives the same public key the panel stored

### Requirement: SSH Key Rotation
A user with an SSH key SHALL be able to rotate it, which generates a new key pair exactly as generation does and replaces the stored key. The old key SHALL stop authenticating immediately on every node, and sessions authenticated with it SHALL be closed. Deleting a key without replacement SHALL NOT be offered.

#### Scenario: Rotation replaces the key everywhere
- **WHEN** a user rotates their key while sessions on two nodes use the old key
- **THEN** both sessions are closed, the old private key no longer authenticates on any node, and the new private key authenticates

### Requirement: SSH Key Scope and Lifetime
An SSH key SHALL NOT expire. It SHALL authenticate the user for every instance the user is entitled to at the moment of login, following ownership and switch changes without any per-instance activation.

#### Scenario: Newly assigned instance works at once
- **WHEN** an administrator assigns an instance to a user who has a key and SFTP access
- **THEN** the user can log in to that instance with the key without further action

#### Scenario: Unassigned instance stops working
- **WHEN** an instance is removed from a user's assignments
- **THEN** the user's key no longer authenticates for that instance and the user's sessions on it are closed

### Requirement: SSH Key Exposure
User-record responses SHALL expose at most the SSH key fingerprint and creation time, never the private key. The public key, fingerprint and creation time SHALL be changeable only through key generation and rotation; administrative user edits and self-service profile updates SHALL ignore them.

#### Scenario: Profile shows the fingerprint
- **WHEN** a user with a key requests their own profile
- **THEN** the response includes the key fingerprint and creation time and no private key material

#### Scenario: Key fields cannot be injected
- **WHEN** an administrator edit or a self-service update supplies SSH key fields
- **THEN** the stored key fields are unchanged

### Requirement: Entitlement Rules
A user SHALL be entitled to SFTP on an instance when the node has an SFTP address, the instance is not the global instance, the user is not banned, and either the user is an administrator or the instance is assigned to the user while both switches are enabled.

#### Scenario: Banned user loses access
- **WHEN** a user with active SFTP credentials is banned
- **THEN** the user's credentials stop authenticating and the user's sessions are closed

#### Scenario: Switch disabled revokes regular users only
- **WHEN** an administrator disables the SFTP switch
- **THEN** every regular user's passwords and sessions are revoked while administrators' access continues

### Requirement: Entitlement Sync
The panel SHALL push to each connected daemon the complete set of SFTP entitlements for that node, including each entitled user's public key, after the daemon authenticates and after any change that can alter it: switches, node SFTP address, user creation, edit, ban or deletion, assignment changes, instance deletion, and key generation or rotation.

#### Scenario: Daemon restart restores keys
- **WHEN** a daemon restarts and the panel reconnects to it
- **THEN** SSH keys authenticate again for entitled users without any user action

#### Scenario: Daemon restart drops passwords
- **WHEN** a daemon restarts
- **THEN** previously issued instance passwords no longer authenticate and users must issue new ones

### Requirement: Revocation On Entitlement Loss
When a sync removes a user's entitlement for an instance, the daemon SHALL discard that user's password for the instance and SHALL close every session of that user on that instance.

#### Scenario: Instance deletion closes sessions
- **WHEN** an instance with active SFTP sessions is deleted
- **THEN** those sessions are closed and no credential for it authenticates

### Requirement: Credential Persistence On Daemon
The daemon SHALL keep SFTP credentials and entitlements in memory only and SHALL NOT write them to disk.

#### Scenario: Nothing credential-related is persisted
- **WHEN** credentials have been issued and synced to a daemon
- **THEN** no password hash, public key or entitlement appears in the daemon's data directory

### Requirement: SFTP Listener Lifecycle
A daemon SHALL accept SFTP connections only while its node has an SFTP address and at least one usable credential exists on it (an unexpired password or an entitled key). Otherwise the port SHALL be closed. Closing the listener SHALL NOT close sessions that are still entitled.

#### Scenario: No credentials, no open port
- **WHEN** a node has an SFTP address but no user holds a password or an entitled key for it
- **THEN** the SFTP port is not listening

#### Scenario: First credential opens the port
- **WHEN** the first password is issued on such a node
- **THEN** the SFTP port starts listening before the issue response is returned

#### Scenario: Port in use is reported
- **WHEN** the listener cannot bind because the port is in use
- **THEN** the issue request fails with an error naming the port, and the daemon log records the bind failure

### Requirement: SFTP Authentication
The daemon SHALL accept only the password and public-key authentication methods. The login name SHALL be matched against the first 8 characters of the node's instance UUIDs, and the login SHALL succeed only if the credential matches a current entitlement for a matching instance. A connection SHALL allow at most 6 authentication attempts.

#### Scenario: Wrong password
- **WHEN** a client logs in with a valid account and a wrong password
- **THEN** authentication fails

#### Scenario: Unregistered key
- **WHEN** a client offers a public key no entitled user owns
- **THEN** authentication fails

#### Scenario: Credential bound to another instance
- **WHEN** a client logs in with account `a1b2c3d4` using a password issued for a different instance
- **THEN** authentication fails

#### Scenario: Keyboard-interactive is not offered
- **WHEN** a client attempts keyboard-interactive or none authentication
- **THEN** the method is rejected and only password and publickey are advertised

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
Within the workspace a session SHALL support listing, stat, reading, writing at any offset (including resume), creating directories, removing files, removing empty directories, renaming without overwriting an existing target, and set-stat for permission bits, timestamps and size. Ownership changes in set-stat SHALL be ignored.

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
When an instance has a storage limit and its last measured usage has reached that limit, SFTP writes and file creation SHALL fail with a quota-exceeded status.

#### Scenario: Full instance refuses uploads
- **WHEN** an instance at its storage limit receives an SFTP write
- **THEN** the write fails with quota exceeded and the file is unchanged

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
The panel operation log SHALL record instance password issue and revoke and session summaries under the file category, and SSH key generation and rotation under the user category. Session summaries SHALL carry user, instance, source address, duration and counts and bytes of uploads, downloads, deletions and renames. No entry SHALL contain a password or private key.

#### Scenario: Session summary is logged
- **WHEN** an SFTP session that uploaded 3 files and deleted 1 ends while the daemon is connected to the panel
- **THEN** one file-category entry records the user, instance, upload count 3, deletion count 1 and the byte totals

#### Scenario: Secrets never logged
- **WHEN** a password is issued or a key is generated
- **THEN** the corresponding entries contain neither the password nor the private key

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
The SFTP dialog SHALL show host, port and account with copy actions, and two tabs: "Password login" (issue, show once, regenerate, revoke, expiry) and "Key login" (key state, generate when absent, link to the profile for rotation). Copy, success and error feedback SHALL use the project's toast messages; regenerate, revoke and rotate SHALL ask for confirmation first.

#### Scenario: Copy uses a toast
- **WHEN** a user clicks copy next to the host
- **THEN** the host is copied and a "copied" success toast appears

#### Scenario: Regenerate asks first
- **WHEN** a user clicks regenerate on an active password
- **THEN** a confirmation dialog explains the old password and its sessions will be cut, and nothing changes unless the user confirms

#### Scenario: Hidden password after reopening
- **WHEN** a user closes and reopens the dialog after issuing a password
- **THEN** the password is no longer displayed and only its expiry and the regenerate and revoke actions are offered

### Requirement: Open in WinSCP
The dialog SHALL offer "Open in WinSCP", which opens an `sftp://` link that makes WinSCP save a site named after the instance with host, port, account and host key fingerprint filled in, plus the password when it is still displayed. Characters WinSCP treats as folder separators SHALL be replaced in the site name.

#### Scenario: Password tab link carries the password
- **WHEN** a user clicks "Open in WinSCP" right after issuing a password for instance "Survival-1.20.4"
- **THEN** the opened link names site "Survival-1.20.4" and carries the account, the password, the host, the port and the host key fingerprint

#### Scenario: Hidden password disables the password link
- **WHEN** the password is no longer displayed
- **THEN** "Open in WinSCP" on the password tab is disabled

#### Scenario: Key tab link has no secret
- **WHEN** a user with a key clicks "Open in WinSCP" on the key tab
- **THEN** the link carries no password or key material

### Requirement: SSH Key in Profile
The user profile dialog SHALL show an "SSH key" row: a generate action when the user has none, otherwise the key type, fingerprint, creation time and a rotate action. Generating or rotating SHALL download the private key file immediately.

#### Scenario: Rotate from profile
- **WHEN** a user confirms rotation in the profile
- **THEN** a new private key file downloads, the displayed fingerprint changes, and a success toast appears

### Requirement: Node SFTP Settings UI
The node advanced settings SHALL contain "SFTP address" and "SFTP port" side by side, each with a one-line hint consistent with neighboring fields: the address hint states that empty disables SFTP; the port hint states the default 24446.

#### Scenario: Invalid address is flagged inline
- **WHEN** an administrator types `frp.example.com:35012` into the SFTP address field
- **THEN** the field shows a validation error saying no port is needed and the form cannot be saved

### Requirement: SFTP Endpoint Access
The panel SFTP endpoints SHALL apply the same authentication (session or API key), ownership checks and per-route rate limiting as the existing file-management endpoints.

#### Scenario: API key caller
- **WHEN** a user calls the password issue endpoint with their API key for an instance they own
- **THEN** the request is authorized exactly as a session request from that user would be
