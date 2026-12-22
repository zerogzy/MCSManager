# Design

## Context

See proposal.md for motivation and specs/sftp-access/spec.md for the behavior contract. Facts about the current code that shape the approach:

- **Trust and direction.** The panel connects to each daemon over socket.io and authenticates with the node key; only top-level authenticated contexts reach business routes (`daemon/src/routers/auth_router.ts`). The daemon never calls the panel and has no user database. The panel↔daemon link is plain `ws://` unless the panel runs with SSL.
- **Precedent for delegated credentials.** Browser uploads/downloads already use panel-minted credentials that the daemon holds in memory (`passport/register` → `missionPassport`). SFTP follows the same direction: the panel decides, the daemon enforces what it was last sent and keeps it in memory only.
- **Reusable daemon pieces.** `FileManager` (`daemon/src/service/system_file.ts`) implements the physical-path sandbox, existence/containment checks, delete, move-without-overwrite and mkdir; `getFileManager(instanceUuid)` builds it with the instance's workspace root. `syncInstancePathOwnership` / `resolveInstanceFileOwnership` (`daemon/src/tools/file_ownership.ts`) implement Linux chown rules. `instance.info.storageUsage` / `storageLimit` are maintained by `disk_limit_service.ts`. Transfer rates live in `globalConfiguration.config.{upload,download}SpeedRate` (64 KiB packets/s).
- **ssh2.** `ssh2@1.16.0` is installed in `daemon/node_modules` through `dockerode`; the BUNDLE=1 webpack config already externalizes its optional native module, so its pure-JS path runs in production bundles. A temporary script verified on Node 26.3.0 (Windows) that it serves SFTP, password login, refuses shell, confines paths, and that kicking sessions works. `@types/ssh2` was removed from `daemon/package.json` by the recent unused-dependency cleanup and must come back.
- **Panel pieces.** The file-manager router (`panel/src/app/routers/filemananger_router.ts`) already applies the `canFileManager` gate and `isHaveInstanceByUuid` ownership check in one `router.use`. Node edits go through `PUT /service/remote_service`, which forwards daemon-side settings with `info/setting` and persists panel-side fields through `RemoteServiceSubsystem.edit`. Operation-log categories are derived from the type prefix (`instance_file_*` → file, `user_*` → user) in `operation_logger.ts`.
- **Frontend pieces.** `toCopy` (`frontend/src/tools/copy.ts`) already shows the "copied" toast; `message` and `Modal.confirm` from ant-design-vue are the standard feedback; the file manager toolbar lives in `FileManager.vue` with logic in `hooks/useFileManager.ts`.

## Goals / Non-Goals

**Goals:**
- Keep panel passwords and SFTP password plaintext off the panel↔daemon link and off every disk.
- Make the panel the single place where access is decided; the daemon only enforces what it was last told.
- Reuse the daemon sandbox and ownership code paths unchanged, so SFTP inherits their hardening.

**Non-Goals:**
- Persisting anything SFTP-related on the daemon besides its host key.
- Per-file entries in the panel operation log (summaries only).
- Making the SFTP port reachable through the panel in relay mode.
- SSH key login (D4).

## Decisions

### D1. The daemon hosts SFTP; the panel only authorizes

The SFTP server runs inside each daemon next to the files. Alternative: a panel-side SFTP server that relays every request to the daemon — rejected: it would need a full SFTP-to-daemon file protocol (random-offset reads/writes, handles) that does not exist, which is the "new wheel" the project rules avoid. Consequence: admins must open each node's SFTP port; this is independent of the data-plane mode by design (spec: Independence From Data-Plane Mode).

### D2. Entitlement sync instead of per-login callbacks

Wings validates every login by calling the panel. The daemon here cannot reach the panel, so the panel pushes state instead: `sftp/sync` carries the **complete** entitlement set for that node and replaces the previous one.

```
{ enabled: boolean,                       // node has an SFTP address
  entitlements: [ { userUuid, userName,
                    passwordHash?: string,   // sha256 hex of the user's SFTP password
                    allInstances: boolean,   // administrators
                    instanceUuids: string[] } ] }
```

- Full replacement is idempotent and self-healing: a missed incremental update cannot leave stale access, the next sync fixes it.
- The panel computes it from `SystemConfig` switches, the node's `sftpAddress`, users (permission, assignments, password hash) and the global-instance exclusion (spec: Entitlement Rules).
- Triggers call a single debounced `scheduleSftpSync()` (≈300 ms, coalescing bulk edits) that recomputes and sends to every available daemon: daemon `auth()` success, `PUT /overview/setting`, `PUT /service/remote_service`, user create / edit / delete / assignment changes, instance deletion. Password generate / reset / disable `await` a direct sync instead, so the new state is in force (and the listener is open) before the response returns.
- On every sync the daemon closes a user's sessions on instances the user is no longer entitled to (spec: Revocation On Entitlement Loss) and all of a user's sessions when the user's `passwordHash` changed or disappeared (spec: SFTP Password Reset / Disable). Because hashes arrive with every sync, a daemon restart heals as soon as the panel reconnects (spec: Entitlement Sync).

Alternative: daemon→panel validation over the existing socket (the panel would answer `sftp/auth` events). Rejected: inverts the trust direction, makes logins fail whenever the panel is briefly down, and adds a request type the daemon has never made.

### D3. One long-lived SFTP password per user, hash on the user record

- **Generation.** The panel generates 24 characters from an unambiguous 56-symbol alphabet (~139 bits) with `crypto.randomInt` and returns it once to the caller.
- **Storage.** `User.sftpPasswordHash` (sha256 hex) and `User.sftpPasswordCreatedAt` (ms). They are written only by `UserSubsystem.setSftpPassword()`, ignored by `edit()` and the self-update route, and stripped from every response; responses expose at most whether a password exists and its generation time (spec: SFTP Password Exposure).
- **Verification.** The hash travels in `sftp/sync`; the daemon compares `sha256(input)` with `timingSafeEqual` against the hashes of the users entitled to the instance the account resolves to (D5). A slow KDF is unnecessary for a 139-bit random secret: neither the panel's user files nor daemon memory yield the password, and the plaintext never crosses a possibly unencrypted `ws://` link.
- **Reset / disable.** Reset = generate + replace hash + awaited sync; disable = clear hash + awaited sync. The daemon closes the user's sessions everywhere when the hash changes (D2). Administrators cannot disable another user's password; they revoke access with the switches, a ban or assignments, all of which take effect at the next (immediate) sync. Changing the panel login password does not touch the SFTP password, the same as the API key.
- **One user's disable leaves everyone else alone.** The node's port is shared, but sync carries a hash per user: clearing one user's hash closes only that user's sessions and refuses only that password; other users' sessions and logins continue, and the listener keeps listening while any entitled user still has a hash (D8).
- **Confirmations sit over the dialog.** The reset and disable confirmations stay the standard `Modal.confirm` (its mask, buttons and wording unchanged) but open at the top of the SFTP dialog's body instead of near the top of the page, so they cover the connection details rather than floating above the dialog. The dialog and the confirmation are both horizontally centered, so only the vertical offset is set, from the dialog body's position when the button is clicked.

Why long-lived and per user: the first implementation (2026-12-13) issued a password per (user, instance), valid 3 days, held only in daemon memory. With WinSCP that meant a site saved from the dialog stopped working after 3 days, every daemon restart dropped every password, and each instance needed its own password. A long-lived password per user matches how users keep sites in WinSCP; instances are still told apart by the account name. The larger exposure window is mitigated by reset and disable cutting sessions everywhere, immediate revocation on entitlement loss, and the per-session operation-log entry with the source address.

Alternatives: reuse the panel login password — rejected: SFTP logins would bypass the panel's two-factor check, and daemons would need the panel's bcrypt hashes, spreading panel-password hashes to every node. User-chosen passwords — rejected: they need strength rules and a slow KDF on every login, and users would reuse their panel password.

### D4. No SSH key login

The first implementation generated an ed25519 key per user on the panel (OpenSSH private key downloaded once, public half on the user record) and offered key login next to the password. It was removed before release: the dialog's target client is WinSCP, and a link cannot tell WinSCP which key file to use. The key-tab link opened a password prompt, and the user had to open Advanced → SSH → Authentication, pick the file and let WinSCP convert the OpenSSH key to `.ppk`. Keys remain a possible follow-up for scripted clients (rsync, CI); nothing has been released, so there is no migration.

### D5. Login name resolution

The account is the first 8 hex characters of the instance UUID. On login the daemon collects every non-global instance whose UUID starts with the account (normally one) and accepts if the password matches the hash of a user entitled to any of them; the matched instance becomes the session's root and the matched user its identity. This keeps the account short and stable while making a prefix collision harmless: a password still resolves to an instance its user is entitled to.

### D6. SFTP request handler on top of `FileManager`

One `FileManager` per session from `getFileManager(instanceUuid)`. SFTP paths are normalized with `path.posix` against virtual `/` and passed as workspace-relative names, so every operation goes through `checkPath` / `check` / `toAbsolutePath` (physical resolution, containment) before touching the filesystem.

| SFTP op | Implementation |
| --- | --- |
| REALPATH, STAT, LSTAT, FSTAT | `check` + `fs.stat` (LSTAT follows links like STAT; links are resolved by the sandbox anyway) |
| OPENDIR / READDIR | `check` + `fs.readdir(withFileTypes)` + per-entry `stat`, streamed in batches |
| OPEN / READ / WRITE / CLOSE | `checkPath` (+ `check` for read) then `fs.open` with the client pflags mapped directly to `fs.constants` (ssh2's `flagsToString` rejects combinations WinSCP uses to resume, such as WRITE alone or WRITE\|APPEND); handles map to fds; requests on one handle run and reply strictly in arrival order (WinSCP pipelines CLOSE behind unacknowledged WRITEs and aborts uploads on out-of-order WRITE replies); CLOSE of a written file triggers ownership sync |
| MKDIR | `FileManager.mkdir` + ownership sync |
| REMOVE | `FileManager.delete` |
| RMDIR | `check` + `fs.rmdir` (non-recursive, empty only) |
| RENAME | `FileManager.move` (refuses existing target) |
| SETSTAT / FSETSTAT | `fs.chmod(mode & 0o777)` (setuid / setgid / sticky never applied: with no run-as user the daemon owns files as root), `fs.utimes`, `fs.truncate`; uid/gid ignored |
| SYMLINK, READLINK, EXTENDED | `OP_UNSUPPORTED` |

`FileManager.chmod` is deliberately not reused: it spawns `/bin/chmod` per call, and WinSCP sends SETSTAT after every uploaded file. The state gate (spec: Instance State Gate for SFTP) reuses the same `Instance.STATUS_BUSY` / `STATUS_STARTING` test as `file_router.ts`. The quota check reads `instance.info.storageUsage >= storageLimit > 0` before OPEN-for-write and WRITE. Errors map to SFTP status codes: sandbox violation → `PERMISSION_DENIED`, missing → `NO_SUCH_FILE`, quota → `FAILURE` with the message "Disk quota exceeded" (ssh2 speaks SFTP v3, whose status codes stop at 8, so the v5+ `QUOTA_EXCEEDED` code cannot be sent), other → `FAILURE` with the message logged on the daemon.

### D7. Throttling, limits and idle timeout

A small per-session limiter (packet budget refilled per second from the configured rate, 64 KiB per packet) delays READ replies and WRITE acknowledgements. The existing `ThrottleTransform` is stream-based and SFTP is request/response, so it cannot be reused directly; the limiter keeps the same unit and "0 = unlimited" semantics. Connection limits are counters keyed by source address (IPv6 truncated to /64) and by `userUuid:instanceUuid`; the handshake timer closes sockets still unauthenticated after 2 minutes; an idle timer per session resets on every SFTP request. Accepted sockets get `setNoDelay(true)`: SFTP is request/response, and with Nagle on each small reply waits for the peer's delayed ACK, which measured 0.34 MiB/s on the test server versus 60-85 MiB/s without it. TCP connections are accepted by the daemon's own `net.Server` and handed to ssh2 with `injectSocket()`, so the unauthenticated caps and the handshake timeout destroy the raw socket directly, even before the SSH handshake starts.

### D8. Listener lifecycle and host key

`SftpServer` exposes `reconcile()`, called after every sync and port change: listen iff `enabled` and at least one entitlement carries a `passwordHash`; close the `net.Server` otherwise (open sessions survive a close, matching the spec). The `sftp/sync` handler awaits `reconcile()`, so the awaited sync after a password generation returns only once the port is listening. A bind failure (`EADDRINUSE` with the port) is written to the daemon log and kept as the listener's last error; `sftp/info` returns it with the fingerprint, port and listen state, and the panel's connection-details route passes it to the dialog, which shows it as an error toast. The host key is generated with `ssh2.utils.generateKeyPairSync("ed25519")` on first need and written to `data/Config/sftp_host_ed25519_key` with mode 0600 (same hardening approach as `global.json`); it is a PEM file, not a JSON model, so `StorageSubsystem` does not apply.

### D9. Daemon → panel session summaries

`sftp/sync` only reaches authenticated panel contexts, so the daemon records the sockets that have sent a sync and drops them on disconnect. When a session closes, the daemon emits `sftp/session_summary` to those sockets. The panel's `RemoteService` registers one listener that validates the payload shape and writes an `instance_file_sftp_session` operation-log entry. No connected panel → the summary exists only in the daemon log (accepted: same as any daemon-side event while the panel is down).

### D10. Panel routes and naming

- `GET /api/files/sftp` in the file-manager router, so its `canFileManager` + ownership `router.use` applies; an extra check adds the SFTP switch for non-administrators and rejects `global0001`. It returns host, port, account, host key fingerprint, the caller's password state `{ active, createdAt }` and the node listener error, if any. A missing node address returns a dedicated error code that the frontend maps to the warning toast.
- `POST /api/auth/sftp_password` (generate when absent, reset when present; returns the password once) and `DELETE /api/auth/sftp_password` (disable) in `general_user_router.ts`, refused for regular users unless `canFileManager && canSftp`, rate limited. POST and DELETE share the route's 3-second per-user cooldown.
- Setting `SystemConfig.canSftp` (mirrors `canFileManager` naming), node field `RemoteServiceConfig.sftpAddress`, daemon field `Config.sftpPort`.
- Operation-log types: `instance_file_sftp_session` (file category by prefix) and `user_sftp_password_change` with `action: "generate" | "reset" | "disable"` (user category by prefix).

### D11. WinSCP link

Built in the frontend from the details response, in two forms. Both name the WinSCP site `<account>@<host>:<port>`, e.g. `a1b2c3d4@sftp.example.com:24446`:

```
right after generate / reset:  winscp-sftp:<account>:<password>;fingerprint=<fp>;x-name=<account>@<host>:<port>@<host>:<port>/;save
afterwards:                    winscp-sftp:<account>@<host>:<port>/
```

- **No `//`.** With `winscp-sftp://`, the part before `@` is URL userinfo, and browsers apply WHATWG URL rules when the link is clicked: they percent-encode `;` and `=` there, so WinSCP read the parameters as part of the user name or the password (found by the user on 2026-12-13; parameters after the path are ignored by WinSCP). Without `//`, WHATWG treats the rest as an opaque path and percent-encodes only control and non-ASCII characters, so the link reaches WinSCP unchanged.
- **Parameters of the first form.** `fingerprint=ssh-ed25519-<SHA-256 of the host key, base64url, no padding>`; `x-name=` is the site name passed through `encodeURIComponent` (`@` and `:` become `%40` and `%3A`, so the browser has nothing left to rewrite). IPv6 hosts are bracketed, in the link and in the site name.
- **Why the second form opens a saved site.** When WinSCP parses a session URL it first compares the decoded text after the scheme with the names of saved sites (the whole text, or the text up to a `/`); a match opens that site with everything stored in it, including a saved password. With no match it parses the text as `user@host:port`. Naming the site `<account>@<host>:<port>` therefore makes one link open the saved site when it exists and fall back to a plain connection otherwise. The second form must stay exactly that text: adding `;fingerprint=` or `;x-name=` changes what is compared with site names, so the fallback connection carries no fingerprint (a computer that never connected gets WinSCP's host-key prompt once).
- **Alternative: the instance name as the site name.** A `winscp-sftp:<instance name>/` link also opens the saved site, but when no site has that name (never saved, renamed, another computer, instance renamed in the panel) WinSCP treats the name as a host name and fails with "host does not exist", so a second "connect" control would be needed. The user chose the `<account>@<host>:<port>` name on 2026-12-13, accepting that WinSCP's site list shows accounts rather than instance names.
- **Why the second form has no `;save`.** For a `;save` link WinSCP opens the save dialog again and silently overwrites a site of the same name, which wiped the saved password when the link carried none.
- WinSCP's "Save password (not recommended)" box is unchecked by default; the dialog does not prompt about it (user decision). The dialog does not display the fingerprint; WinSCP checks it from the saving link.
- **Evidence (2026-12-13).** Edge 158: links of both shapes are unchanged after `<a href>` normalization, including names with Chinese, spaces, `[]`, `#`, `@`, `:` and `?` and an IPv6 host. WinSCP 6.7.2 through its registered handler command (`WinSCP.exe /Unsafe "%1"`) against a local ssh2 server: the saved user name is exactly the account and the saved password exactly the link's; with the correct fingerprint neither the direct connection nor the saved site (opened with WinSCP's host-key cache cleared; the fingerprint is stored in the site as `SshHostKey`) shows a trust prompt; with a wrong fingerprint WinSCP reports that verification failed, offers no "accept", and the server receives no authentication attempt. Site lookup: `winscp-sftp:<site name>/`, with or without `//`, opens a saved site and logs in with its stored password (also for names with Chinese, spaces, `[]` and `#`) and asks for the password when the site stores none; a name that matches no site fails with "host ... does not exist"; a site saved as `a1b2c3d4@127.0.0.1:2299` is opened by `winscp-sftp:a1b2c3d4@127.0.0.1:2299/`, and without that site the same link connects and asks for the password. Task 9.4 repeated the three cases for `127.0.0.1` and a bracketed IPv6 host (`a1b2c3d4@[::1]:2299`) with the panel's real link builder: same results for both; task 9.6 confirmed them through the deployed panel.

## Risks / Trade-offs

- [A leaked SFTP password does not expire] → Reset and disable cut sessions on every node at once; entitlement loss revokes immediately; every session is in the operation log with its source address.
- [SFTP logins do not pass the panel's two-factor check] → Accepted, as for any SFTP credential; the password is random, separate from the panel password and limited to SFTP.
- [Password hashes reach every node where the user is entitled] → sha256 of a 139-bit random secret cannot be reversed; held in daemon memory only.
- [Panel down or node unreachable ⇒ changes do not reach that daemon] → The daemon keeps enforcing the last sync; a reset or disable reaches the node when the panel reconnects to it.
- [Host key regenerated after the daemon data directory is wiped] → WinSCP sites saved with the old fingerprint fail with "verification failed"; the user deletes the site and saves it again (reset the password to get a saving link), or edits the site's host key. Documented, no UI.
- [The fallback connection link carries no fingerprint] → A computer that never connected to the node gets WinSCP's host-key prompt once; a site saved first from the saving link stores the fingerprint and never prompts.
- [The user renames the saved site or moves it into a site folder] → The link no longer matches it and falls back to a plain connection that asks for the password; nothing fails.
- [Debounced sync leaves a short window after a revocation trigger] → ≤300 ms plus network; revocation-critical paths (switch off, user delete, ban) can call the awaited sync directly.
- [ssh2 runs its pure-JS crypto in BUNDLE=1 builds] → Throughput is lower than native; acceptable for game-server file sizes and bounded by the rate limiter anyway. Verified on the Linux test server.
- [Prefix collision of instance UUIDs on one node] → Resolved per credential (D5); only cost is trying more than one candidate.
- [WinSCP sends SETSTAT after uploads] → Handled with direct `fs` calls (D6), not a process per file.
- [Large directory listings] → READDIR streams batches instead of building the full stat list first, unlike the paginated browser listing.

## Migration Plan

- All new fields have defaults (`canSftp = false`, `sftpAddress = ""`, `sftpPort = 24446`, empty SFTP password fields), so existing JSON loads unchanged and nothing listens until an administrator sets a node SFTP address and an entitled user generates a password.
- Mixed versions: a new panel talking to an old daemon gets "unknown event" errors on `sftp/*`; the panel treats a failed sync as "node offers no SFTP" and the details endpoint reports the node as not supporting SFTP. An old panel never sends syncs, so a new daemon never listens.
- Rollback: downgrade both binaries; the extra JSON fields are ignored by old code; delete `data/Config/sftp_host_ed25519_key` if desired.

## Open Questions

- Resolved 2026-12-13 against WinSCP 6.7.2 and Edge 158: the `winscp-sftp:` link without `//` carries the password, host key fingerprint and site name through a browser click, and once the password is hidden it opens the saved site `<account>@<host>:<port>` or falls back to a plain connection (D11). Key login was dropped (D4) and the per-instance short-lived passwords were replaced by one long-lived password per user (D3).
