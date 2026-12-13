# Design

## Context

See proposal.md for the findings. The SFTP handler (`daemon/src/service/sftp/sftp_handler.ts`) validates a path with `FileManager.toAbsolutePath` / `checkPath` / `check`, which resolve the physical path and refuse anything outside the workspace, and then passes the textual path to `fs`. The kernel resolves the path a second time, so a component swapped for a link in between is followed. Requests arrive through ssh2 1.16's `SFTP` object, which parses every packet of a channel data chunk synchronously and emits one event per request; the server channel window (2 MiB, re-extended below 1 MiB) is only withheld when the channel's `push()` returns `false`, which ssh2's `SFTP.push()` never does. The daemon may run as root while the instance runs as its run-as user or inside a container that writes to the bind-mounted workspace.

## Goals / Non-Goals

**Goals:**
- No filesystem effect outside the workspace from any SFTP request, even under a concurrent path swap, on Linux.
- Bounded per-session memory and descriptors regardless of client behaviour.
- Keep every existing client-visible behaviour that the spec does not change (ordering per handle, resume, rename without overwrite, symlinks inside the workspace).

**Non-Goals:**
- The browser file manager's own check-then-use window (separate change); only the shared ownership sync is hardened here.
- Running SFTP operations as the run-as user (a per-session helper process), see D1 alternatives.
- Multiple panels sharing one daemon.

## Decisions

### D1. Verified descriptors instead of re-resolved paths

A new helper (`daemon/src/service/sftp/workspace_fs.ts`) owns every filesystem call of the handler. It takes the workspace root's real path once per session and offers:

- **`openFile(absPath, flags, mode)`** opens without `O_TRUNC`, then verifies the descriptor, then truncates with `ftruncate` if the client asked for truncation. Writable opens resolve the final component first (an existing link must resolve inside the workspace and is replaced by its real path), then open through the verified parent directory (below) with `O_NOFOLLOW`, so neither a parent swap nor a final-component swap can create or truncate outside. Read-only opens add `O_NONBLOCK` (D4).
- **`withParent(absPath, fn)`** opens the parent directory (`O_RDONLY | O_DIRECTORY`), verifies that descriptor, and calls `fn("/proc/self/fd/<n>", name)`. Removal, rmdir, mkdir, rename (two verified parents) and `lstat` of directory entries go through it. `/proc/self/fd/<n>` is a magic link to the opened directory, so later swaps of the textual path do not change which directory the operation lands in.
- **Verification** on Linux reads `/proc/self/fd/<n>` (the kernel's path of the opened object) and requires it to be the workspace root or inside it; anything else closes the descriptor and fails with a permission error before any read, write or truncation.
- **Set-stat** opens the target (read-only, or write-only for a size change), verifies, and applies `fchmod` / `ftruncate` / `futimes`.
- **Stat and listing** use `fstat` of a verified descriptor, or `lstat` through a verified parent. A link entry in a listing is followed only if its real path is inside the workspace.
- **Fallback without `/proc`** (Windows, macOS): `realpath` of the path must be inside the workspace and `fstat(fd)` must equal `stat(realpath)` (device and inode, `bigint`), and directory-entry operations use the verified real parent path. This narrows the window but does not close it for directory-entry operations; on Windows the instance runs as the daemon's own user (run-as is not supported there), so a race grants nothing the instance does not already have.
- **Ownership sync** (`file_ownership.ts`, also used by browser uploads) already opens with `O_NOFOLLOW` and compares device/inode; it now also verifies the descriptor's `/proc/self/fd` path against the workspace before `fchown`, which closes the remaining double race on Linux.

The existing `FileManager` checks stay in front as the first gate (same errors and messages as before).

Alternatives: run SFTP file operations in a per-session child process as the instance's run-as user — the strongest fix, but it does not help Docker instances (container root), doubles the process count per session and needs an IPC protocol for every SFTP operation; `openat`-style calls are not available in Node, which is why `/proc/self/fd` paths stand in for them.

### D2. Handle slots are reserved before the open

OPEN and OPENDIR reserve a slot synchronously (open handles plus opens in progress must stay below 64) and release it if the open fails. `closeAll()` marks the handler closed; an open that completes afterwards closes its descriptor at once instead of registering it, and no request starts on a closed handler.

### D3. Request scheduler with window backpressure

Every request event goes into a FIFO queue; at most 64 run at once, started in arrival order (which keeps the per-handle ordering of the existing `serial()` chain). The handler wraps the channel's `push()` so it returns `false` while the queue is not empty, while WRITE data of running and queued requests exceeds 4 MiB, or while at least 1 MiB of replies is buffered unsent (`sftp._buffer`, because the client stopped extending its window). ssh2 then stops extending the client's window, which bounds what the client can still send to the 2 MiB already granted. When those conditions clear, the handler calls ssh2's `windowAdjust()` (exported by `ssh2/lib/Channel.js`) to resume. A queue of more than 2048 requests (only reachable by a client that ignores replies) closes the session with a log line. Waiting on unsent replies re-checks every 20 ms while blocked. READ replies are capped at 64 KiB (common clients request 32 KiB).

These are ssh2 internals (`push`, `_buffer`, `_waitChanDrain`, `windowAdjust`); ssh2 is pinned by the lock file, and a unit test fails if any of them disappears.

Alternatives: replying FAILURE to requests above the limit — clients abort transfers on unexpected failures; closing the session at the first excess request — OpenSSH and WinSCP legitimately pipeline 64+ requests.

### D4. Regular files only

Read-only opens use `O_NONBLOCK` (where defined) so a FIFO without a writer opens immediately; write opens of a FIFO without a reader fail with `ENXIO`. After the open, `fstat` must report a regular file, otherwise the descriptor is closed and the request fails. `O_NONBLOCK` has no effect on regular files.

### D5. End of input

On the SFTP object's `end` event (client sent EOF), the handler stops accepting requests and calls `sftp.end()`, which sends CHANNEL_CLOSE. A 10-second timer then ends the connection if the client has not closed it.

### D6. Daemon stops SFTP without a panel

`SftpService` already tracks the panel sockets that sent a sync. When the last one disconnects, a 3-minute timer starts; a new sync cancels it. On expiry the store applies an empty, disabled sync (closing every session) and the listener is reconciled (closing the port), with a log line. 3 minutes exceeds the panel's 60-second reconnect check plus socket.io's ping timeout, so a panel restart does not cut sessions.

### D7. Sync outcome reporting and awaited admin edits

`syncSftpNow()` returns, per node, whether the push succeeded. Generate, reset and disable responses carry `unsyncedNodes` (the display names — remarks, else `ip:port` — of nodes that were unavailable or failed). The dialog shows a warning toast listing them (`TXT_CODE_sftp.unsyncedNodes`). The admin user edit (`PUT /auth` in `user_overview_router.ts`) awaits `syncSftpNow()` only when the edit changes the user's SFTP access key — permission level plus assigned instances, for a user with an SFTP password (`sftpAccessKey()` in `entitlements.ts`; empty for users without a password, who have no sessions to close). User deletion (`DELETE /auth` in `manage_user_router.ts`) awaits it only when a deleted user had an SFTP password. The debounced sync triggered by every change still runs and is idempotent.

Why not await every edit: the push goes to every node in parallel and its cost is the slowest node's round trip, up to the 6-second request timeout for a connected node that does not answer; edits unrelated to SFTP (remarks, 2FA, password) would pay it for nothing. Measured 2026-12-13 on the test server (panel and node on the same host, from the server itself): edits took a median of 3.2–3.5 ms with the unconditional await and 2.4–2.5 ms without it; an awaited permission change took 3.4 ms (p90 6.3 ms). The push is cheap here because the node is local; the conditional await matters for remote and slow nodes (task 7.3).

### D8. Handshake timeout and early drop

The raw-socket timer closes a connection whose ssh2 `handshake` event has not fired within 20 seconds (the 2-minute authentication timer stays). The unauthenticated limiter drops a new connection with probability `(n - 32) / (128 - 32)` when `n` unauthenticated connections exist (like OpenSSH's MaxStartups), before the per-address and total caps apply. The random source is injectable for tests.

### D9. Quota accounting between measurements

A per-instance counter (keyed by the instance object) holds the bytes SFTP added since the usage value it last saw; when `instance.info.storageUsage` changes (a new measurement), the counter resets. A WRITE adds `max(0, offset + length - knownSize)` where `knownSize` is the handle's size from `fstat` at open, kept up to date by writes and truncations; a size-extending set-stat adds the growth. The quota check refuses when `usage + counter + growth > limit`.

### D12. Rename across file systems

`rename` through verified parents fails with `EXDEV` when the source and target are on different file systems inside the workspace (a disk or bind mount on a subdirectory). The shipped handler moved through `FileManager.move` (fs-extra), which falls back to copy + delete; `WorkspaceFs.rename` keeps that behaviour without giving up D1:

- **Copy.** Links are recreated with the same target (`readlink` / `symlink`, never followed). Regular files are opened with `O_NOFOLLOW` through the verified source parent and checked against the `lstat` result (device and inode), the target is created with `O_CREAT | O_EXCL | O_NOFOLLOW` through the verified target parent, both descriptors are verified, the data is copied, and mode, times and owner (`fchown`, best effort when the daemon is not root) are set on the target descriptor. Directories are created, then opened with `O_DIRECTORY | O_NOFOLLOW` and verified on both sides, and their entries are copied through those descriptors (`/proc/self/fd/<n>/<name>`), recursively. Anything else (FIFO, socket, device) aborts the move.
- **Commit or roll back.** Only when the whole copy succeeded is the source removed, again through verified directory descriptors, files and links first, directories bottom-up. On any failure the created target entries are removed in reverse order and the source is untouched.
- **Limits.** The copy runs inside the single RENAME request, like the shipped fs-extra fallback; very large trees keep the client waiting for the reply. Hard links in a copied tree become separate files (also as before). The quota counter is not charged: the instance's total stays the same once the source is removed.

Alternative: refuse cross-file-system renames (the first hardened version) — a regression for workspaces that mount a data disk on a subdirectory, confirmed on the test server with a tmpfs mount on 2026-12-13.

### D10. Smaller fixes

MKDIR uses non-recursive `mkdir` through the verified parent. SETSTAT on `/` is refused. Modes from set-stat and from OPEN with create are masked with `0o775` (permission bits without world-write; setuid/setgid/sticky were already dropped).

### D11. Tests

The harness client calls `setNoDelay(true)` on its socket like OpenSSH (which logs `setting TCP_NODELAY` for SFTP sessions) and PuTTY-based clients do; without it, every request/reply pair waited ~45 ms for a delayed ACK on Linux (measured 2026-12-13: OpenSSH 64 downloads in ~200 ms vs the ssh2 client 64 open+close in 5.7 s). A new test runs the real OpenSSH `sftp` in batch mode with `SSH_ASKPASS` / `SSH_ASKPASS_REQUIRE=force` (OpenSSH ≥ 8.4) when `sftp` is on the PATH on Linux or macOS, and is reported as skipped otherwise. Race tests are deterministic: they call the verified helper with a path whose component is a link to outside the workspace (the textual check is bypassed on purpose) and assert refusal with no effect.

## Risks / Trade-offs

- [ssh2 internals used for backpressure may change in a future ssh2] → ssh2 is locked; a unit test asserts the internals exist and that a stalled client is throttled.
- [`/proc` not mounted in some containers] → Falls back to D1's realpath/inode verification and logs once that the strong check is unavailable.
- [Fallback platforms keep a narrower race for directory-entry operations] → Documented; on Windows the instance has the daemon's own rights.
- [A rename across file systems copies inside one request (D12)] → Same as the shipped fs-extra fallback; the copy rolls back on failure, so an interrupted move never loses the source.
- [A node partitioned from the panel for 3 minutes drops SFTP sessions] → Intended (revocation guarantee); sessions resume on reconnect and sync.
- [64 KiB read cap] → Clients split reads; throughput is unaffected for the common 32 KiB request size.
- [Early drop can refuse a legitimate login during a flood] → Same trade-off as OpenSSH MaxStartups; normal load stays below 32 unauthenticated connections.

## Migration Plan

Daemon and panel ship together; the panel's new `unsyncedNodes` field is optional for the frontend. No data migration. Rollback is redeploying the previous build.
