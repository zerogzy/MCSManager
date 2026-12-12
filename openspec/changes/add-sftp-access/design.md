# Design

## Context

See proposal.md for motivation and specs/sftp-access/spec.md for the behavior contract. Facts about the current code that shape the approach:

- **Trust and direction.** The panel connects to each daemon over socket.io and authenticates with the node key; only top-level authenticated contexts reach business routes (`daemon/src/routers/auth_router.ts`). The daemon never calls the panel and has no user database. The panel↔daemon link is plain `ws://` unless the panel runs with SSL.
- **Precedent for delegated credentials.** Browser uploads/downloads already use panel-minted, daemon-held, typed, expiring credentials (`passport/register` → `missionPassport`). SFTP credentials follow the same shape, held by the daemon in memory.
- **Reusable daemon pieces.** `FileManager` (`daemon/src/service/system_file.ts`) implements the physical-path sandbox, existence/containment checks, delete, move-without-overwrite and mkdir; `getFileManager(instanceUuid)` builds it with the instance's workspace root. `syncInstancePathOwnership` / `resolveInstanceFileOwnership` (`daemon/src/tools/file_ownership.ts`) implement Linux chown rules. `instance.info.storageUsage` / `storageLimit` are maintained by `disk_limit_service.ts`. Transfer rates live in `globalConfiguration.config.{upload,download}SpeedRate` (64 KiB packets/s).
- **ssh2.** `ssh2@1.16.0` is installed in `daemon/node_modules` through `dockerode`; the BUNDLE=1 webpack config already externalizes its optional native module, so its pure-JS path runs in production bundles. A temporary script verified on Node 26.3.0 (Windows) that it serves SFTP, password and public-key login, refuses shell, confines paths, and that kicking sessions works. `@types/ssh2` was removed from `daemon/package.json` by the recent unused-dependency cleanup and must come back.
- **Panel pieces.** The file-manager router (`panel/src/app/routers/filemananger_router.ts`) already applies the `canFileManager` gate and `isHaveInstanceByUuid` ownership check in one `router.use`. Node edits go through `PUT /service/remote_service`, which forwards daemon-side settings with `info/setting` and persists panel-side fields through `RemoteServiceSubsystem.edit`. Operation-log categories are derived from the type prefix (`instance_file_*` → file, `user_*` → user) in `operation_logger.ts`.
- **Frontend pieces.** `toCopy` (`frontend/src/tools/copy.ts`) already shows the "copied" toast; `message` and `Modal.confirm` from ant-design-vue are the standard feedback; the file manager toolbar lives in `FileManager.vue` with logic in `hooks/useFileManager.ts`.

## Goals / Non-Goals

**Goals:**
- Keep panel passwords, password plaintext and private keys off the panel↔daemon link and off every disk except the user's own machine.
- Make the panel the single place where access is decided; the daemon only enforces what it was last told.
- Reuse the daemon sandbox and ownership code paths unchanged, so SFTP inherits their hardening.

**Non-Goals:**
- Persisting anything SFTP-related on the daemon besides its host key.
- Per-file entries in the panel operation log (summaries only).
- Making the SFTP port reachable through the panel in relay mode.

## Decisions

### D1. The daemon hosts SFTP; the panel only authorizes

The SFTP server runs inside each daemon next to the files. Alternative: a panel-side SFTP server that relays every request to the daemon — rejected: it would need a full SFTP-to-daemon file protocol (random-offset reads/writes, handles) that does not exist, which is the "new wheel" the project rules avoid. Consequence: admins must open each node's SFTP port; this is independent of the data-plane mode by design (spec: Independence From Data-Plane Mode).

### D2. Entitlement sync instead of per-login callbacks

Wings validates every login by calling the panel. The daemon here cannot reach the panel, so the panel pushes state instead: `sftp/sync` carries the **complete** entitlement set for that node and replaces the previous one.

```
{ enabled: boolean,                       // node has an SFTP address
  entitlements: [ { userUuid, userName, publicKey?: string,
                    allInstances: boolean,   // administrators
                    instanceUuids: string[] } ] }
```

- Full replacement is idempotent and self-healing: a missed incremental update cannot leave stale access, the next sync fixes it.
- The panel computes it from `SystemConfig` switches, the node's `sftpAddress`, users (permission, assignments, key) and the global-instance exclusion (spec: Entitlement Rules).
- Triggers call a single debounced `scheduleSftpSync()` (≈300 ms, coalescing bulk edits) that recomputes and sends to every available daemon: daemon `auth()` success, `PUT /overview/setting`, `PUT /service/remote_service`, user create / edit / delete / assignment changes, instance deletion, key generate / rotate. Paths whose correctness depends on the sync having landed (password issue, key generate / rotate) `await` a direct sync instead of the debounced one.
- On every sync the daemon drops password grants whose (user, instance) is no longer entitled and closes those users' sessions on those instances (spec: Revocation On Entitlement Loss). Because keys arrive with every sync, a daemon restart heals as soon as the panel reconnects (spec: Entitlement Sync).

Alternative: daemon→panel validation over the existing socket (the panel would answer `sftp/auth` events). Rejected: inverts the trust direction, makes logins fail whenever the panel is briefly down, and adds a request type the daemon has never made.

### D3. Password credentials: random, hashed before leaving the panel

The panel generates 24 characters from an unambiguous 56-symbol alphabet (~139 bits) with `crypto.randomInt`, returns it once to the caller, and sends only `sha256(password)` plus `expiresAt` to the daemon (`sftp/password/set {userUuid, instanceUuid, hash, expiresAt}`). The daemon compares `sha256(input)` with `timingSafeEqual`. A slow KDF is unnecessary for a 139-bit random secret, and hashing before sending keeps the plaintext off a possibly unencrypted `ws://` link. Grants are keyed by (userUuid, instanceUuid), so re-issuing replaces and closes sessions that used the old hash (spec: Instance Password Issuance). Expired grants are pruned by a timer; the `missionPassport` sweeper pattern is reused, not the store itself, because grants carry per-user keys and session links that passports do not.

Status (`sftp/password/status`) and revoke (`sftp/password/revoke`) are answered by the daemon, so the panel keeps no password state at all.

### D4. SSH keys: generated on the panel with Node's crypto, public half stored on the user

Generation uses `crypto.generateKeyPairSync("ed25519")` and serializes the private key into the `openssh-key-v1` unencrypted format by hand (≈40 lines: the JWK `d`/`x` fields plus SSH string framing). A temporary script verified that `ssh-keygen -y` reads the file back to the same public key and that ssh2 authenticates with it. No dependency is added to the panel. The panel stores `sshPublicKey`, `sshKeyFingerprint` (`SHA256:` base64 of the public blob, OpenSSH style) and `sshKeyCreatedAt` on `User`; these fields are written only by `UserSubsystem.setSshKey()` and are ignored by `edit()` and the self-update route (spec: SSH Key Exposure). Rotation = generate + replace + awaited sync; old-key sessions are closed by the daemon because their key is no longer in the entitlement set.

Format alternative: PuTTY `.ppk` (WinSCP-native) — rejected: other clients cannot read it and its output could not be verified with available tools. WinSCP imports OpenSSH keys with a one-time conversion prompt (to be confirmed by the manual check in tasks).

### D5. Login name resolution

The account is the first 8 hex characters of the instance UUID. On login the daemon collects every non-global instance whose UUID starts with the account (normally one) and accepts if the credential matches an entitlement for any of them; the matched instance becomes the session's root. This keeps the account short and stable while making a prefix collision harmless: a credential still resolves to exactly the instance it was granted for.

### D6. SFTP request handler on top of `FileManager`

One `FileManager` per session from `getFileManager(instanceUuid)`. SFTP paths are normalized with `path.posix` against virtual `/` and passed as workspace-relative names, so every operation goes through `checkPath` / `check` / `toAbsolutePath` (physical resolution, containment) before touching the filesystem.

| SFTP op | Implementation |
| --- | --- |
| REALPATH, STAT, LSTAT, FSTAT | `check` + `fs.stat` (LSTAT follows links like STAT; links are resolved by the sandbox anyway) |
| OPENDIR / READDIR | `check` + `fs.readdir(withFileTypes)` + per-entry `stat`, streamed in batches |
| OPEN / READ / WRITE / CLOSE | `checkPath` (+ `check` for read) then `fs.open` with the client flags; handles map to fds; CLOSE of a written file triggers ownership sync |
| MKDIR | `FileManager.mkdir` + ownership sync |
| REMOVE | `FileManager.delete` |
| RMDIR | `check` + `fs.rmdir` (non-recursive, empty only) |
| RENAME | `FileManager.move` (refuses existing target) |
| SETSTAT / FSETSTAT | `fs.chmod(mode & 0o7777)`, `fs.utimes`, `fs.truncate`; uid/gid ignored |
| SYMLINK, READLINK, EXTENDED | `OP_UNSUPPORTED` |

`FileManager.chmod` is deliberately not reused: it spawns `/bin/chmod` per call, and WinSCP sends SETSTAT after every uploaded file. The state gate (spec: Instance State Gate for SFTP) reuses the same `Instance.STATUS_BUSY` / `STATUS_STARTING` test as `file_router.ts`. The quota check reads `instance.info.storageUsage >= storageLimit > 0` before OPEN-for-write and WRITE. Errors map to SFTP status codes: sandbox violation → `PERMISSION_DENIED`, missing → `NO_SUCH_FILE`, quota → status 15 (quota exceeded), other → `FAILURE` with the message logged on the daemon.

### D7. Throttling, limits and idle timeout

A small per-session limiter (packet budget refilled per second from the configured rate, 64 KiB per packet) delays READ replies and WRITE acknowledgements. The existing `ThrottleTransform` is stream-based and SFTP is request/response, so it cannot be reused directly; the limiter keeps the same unit and "0 = unlimited" semantics. Connection limits are counters keyed by source address (IPv6 truncated to /64) and by `userUuid:instanceUuid`; the handshake timer closes sockets still unauthenticated after 2 minutes; an idle timer per session resets on every SFTP request.

### D8. Listener lifecycle and host key

`SftpServer` exposes `reconcile()`, called after every sync, password set / revoke / expiry and port change: listen iff `enabled && (live passwords || entitled keys)`, close the `net.Server` otherwise (open sessions survive a close, matching the spec). The first `password/set` awaits the listen and returns a bind error (`EADDRINUSE` with the port) to the panel. The host key is generated with `ssh2.utils.generateKeyPairSync("ed25519")` on first need and written to `data/Config/sftp_host_ed25519_key` with mode 0600 (same hardening approach as `global.json`); it is a PEM file, not a JSON model, so `StorageSubsystem` does not apply. `sftp/info` returns its SHA-256 fingerprint and the listen state.

### D9. Daemon → panel session summaries

`sftp/sync` only reaches authenticated panel contexts, so the daemon records the sockets that have sent a sync and drops them on disconnect. When a session closes, the daemon emits `sftp/session_summary` to those sockets. The panel's `RemoteService` registers one listener that validates the payload shape and writes an `instance_file_sftp_session` operation-log entry. No connected panel → the summary exists only in the daemon log (accepted: same as any daemon-side event while the panel is down).

### D10. Panel routes and naming

- `GET /api/files/sftp` (details + password status + key status), `POST /api/files/sftp/password` (issue), `DELETE /api/files/sftp/password` (revoke) — added to the file-manager router so its `canFileManager` + ownership `router.use` applies; an extra check adds the SFTP switch for non-administrators and rejects `global0001`. Missing node address returns a dedicated error code that the frontend maps to the warning toast.
- `POST /api/auth/sftp_key` (generate, refused if a key exists) and `PUT /api/auth/sftp_key` (rotate) in `general_user_router.ts`; the response is the private key text, downloaded by the frontend as `mcsm-<userName>.pem`.
- Setting `SystemConfig.canSftp` (mirrors `canFileManager` naming), node field `RemoteServiceConfig.sftpAddress`, daemon field `Config.sftpPort`.
- Operation-log types: `instance_file_sftp_password_issue`, `instance_file_sftp_password_revoke`, `instance_file_sftp_session` (file category by prefix) and `user_sftp_key_change` with `action: "generate" | "rotate"` (user category by prefix).

### D11. WinSCP link

`sftp://<account>[:<password>];fingerprint=<host key fingerprint>;x-name=<site name>@<host>:<port>/;save`, built in the frontend from the details response. Embedding the fingerprint lets WinSCP pin the real host key instead of asking the user to trust it blindly. The site name is the instance name with `/`, `\` and control characters replaced by `-`. The exact parameter syntax (`;save`, Chinese and `-` in `x-name`) is confirmed against a real WinSCP install in tasks; if a parameter is not honored, the link degrades to opening a session without saving, which the spec still satisfies except for the saved site.

## Risks / Trade-offs

- [Daemon restart drops all passwords] → Keys survive via resync; the dialog shows the password as inactive afterwards so users simply issue a new one. Documented in the SFTP switch hint.
- [Panel down ⇒ no revocation reaches daemons] → Daemon keeps enforcing the last sync, and passwords still expire after 3 days. Same exposure as today's mission passports.
- [Debounced sync leaves a short window after a revocation trigger] → ≤300 ms plus network; revocation-critical paths (switch off, user delete, ban) can call the awaited sync directly.
- [ssh2 runs its pure-JS crypto in BUNDLE=1 builds] → Throughput is lower than native; acceptable for game-server file sizes and bounded by the rate limiter anyway. Verify on the Linux test server.
- [Prefix collision of instance UUIDs on one node] → Resolved per credential (D5); only cost is trying more than one candidate.
- [WinSCP sends SETSTAT after uploads] → Handled with direct `fs` calls (D6), not a process per file.
- [Large directory listings] → READDIR streams batches instead of building the full stat list first, unlike the paginated browser listing.

## Migration Plan

- All new fields have defaults (`canSftp = false`, `sftpAddress = ""`, `sftpPort = 24446`, empty key fields), so existing JSON loads unchanged and nothing listens until an administrator sets a node SFTP address and someone issues a credential.
- Mixed versions: a new panel talking to an old daemon gets "unknown event" errors on `sftp/*`; the panel treats a failed sync as "node offers no SFTP" and the issue endpoint reports the node as not supporting SFTP. An old panel never sends syncs, so a new daemon never listens.
- Rollback: downgrade both binaries; the extra JSON fields are ignored by old code; delete `data/Config/sftp_host_ed25519_key` if desired.

## Open Questions

- Whether the WinSCP `;save` and `x-name` parameters behave as documented on the current WinSCP release; answered by the manual check task without changing the approach (D11 fallback).
