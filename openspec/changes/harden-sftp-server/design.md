# Design

## Context

See proposal.md for the findings of the three reviews. Decisions marked "second review" or "third review" replace or extend earlier text where they conflict with it. The SFTP handler (`daemon/src/service/sftp/sftp_handler.ts`) validates a path with `FileManager.toAbsolutePath` / `checkPath` / `check`, which resolve the physical path and refuse anything outside the workspace, and then passes the textual path to `fs`. The kernel resolves the path a second time, so a component swapped for a link in between is followed. Requests arrive through ssh2 1.16's `SFTP` object, which parses every packet of a channel data chunk synchronously and emits one event per request; the server channel window (2 MiB, re-extended below 1 MiB) is only withheld when the channel's `push()` returns `false`, which ssh2's `SFTP.push()` never does. The daemon may run as root while the instance runs as its run-as user or inside a container that writes to the bind-mounted workspace.

## Goals / Non-Goals

**Goals:**
- No filesystem effect outside the workspace from any SFTP request, even under a concurrent path swap, on Linux. The daemon never opens an object outside the workspace, nor a device, FIFO or socket node inside it.
- Bounded memory and descriptors per session and per user regardless of client behaviour, including clients that violate the SSH window.
- Keep every existing client-visible behaviour that the spec does not change (ordering per handle, resume, rename without overwrite, symlinks inside the workspace).

**Non-Goals:**
- The browser file manager's own check-then-use window (separate change); only the shared ownership sync is hardened here.
- Running SFTP operations as the run-as user (a per-session helper process), see D1 alternatives.
- Multiple panels sharing one daemon.
- A disk quota for SFTP writes (D9).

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

**Second review: no open before the type check.** The first version opened read-only and set-stat targets by their textual path and verified the descriptor afterwards. The review showed that opening is itself an effect: during a swap, the root daemon opened an outside FIFO 4,436 times in 18 s. It also took a pty as its controlling terminal (no `O_NOCTTY`), so closing the pty master killed it with SIGHUP. The same happens without any race when an instance creates a device node in its workspace (Docker containers have `CAP_MKNOD` by default). Some devices also act on open, e.g. a watchdog is armed. Every open now follows one path:

- **Linux with `/proc`:**
  1. Open the entry through the verified parent as `O_PATH | O_NOFOLLOW` (`O_PATH` = `0o10000000`; it is defined locally because Node does not export it everywhere, and libuv passes flags to `open(2)` unchanged). An `O_PATH` open never calls a device's open method, never blocks on a FIFO and never assigns a terminal.
  2. `fstat` that descriptor:
     - A link is resolved with `realpath`; the result must be inside the workspace, and the entry is opened again from its real path. If it is a link again, the request fails with `EAGAIN`.
     - Anything but a regular file, or a directory where one is allowed, fails with `ENOTREG` / `EISDIR` without being opened.
  3. Reopen exactly that inode through `/proc/self/fd/<pathfd>` with the requested flags plus `O_NOCTTY | O_NONBLOCK`. Device and inode must equal the `O_PATH` `fstat`.
- **Creation:** when no entry exists, it is created with `O_CREAT | O_EXCL | O_NOFOLLOW | O_NOCTTY` through the verified parent. For a client open with `O_CREAT` but without `O_EXCL`, an `EEXIST` (the entry appeared in between) restarts at step 1, at most 3 times. An existing entry is therefore never opened by name with real flags.
- **Stat** is the `fstat` of the `O_PATH` descriptor: every file type, nothing opened. **Listings** `lstat` through the verified directory and follow a link only through the same resolution, never with `stat(path)` (this also closes the metadata leak of `realpath` followed by `stat`).
- **Set-stat:**
  - Only a regular file or a directory, reopened `O_RDONLY` / `O_WRONLY` or `O_RDONLY | O_DIRECTORY`.
  - It fails when the verified real path is the workspace root (D10).
- **Ownership sync** (`file_ownership.ts`) uses the same `O_PATH`-then-reopen path, and skips anything but regular files and directories.
- **Fallback without `/proc`:**
  - `lstat` through the verified parent; anything but a regular file (or a directory where allowed) is refused before the open.
  - The open uses `O_NOFOLLOW | O_NONBLOCK | O_NOCTTY` where defined.
  - `fstat` device and inode must equal the `lstat`. A narrow window remains between `lstat` and open.
  - Windows has no device nodes in a workspace and no controlling terminals; macOS never assigns a controlling terminal on `open`.

Alternative: `lstat` before a normal open on Linux too. A regular file can be swapped (renamed within the workspace) for a device node between the two calls, so it does not close the problem; `O_PATH` does.

Alternatives: run SFTP file operations in a per-session child process as the instance's run-as user — the strongest fix, but it does not help Docker instances (container root), doubles the process count per session and needs an IPC protocol for every SFTP operation; `openat`-style calls are not available in Node, which is why `/proc/self/fd` paths stand in for them.

### D2. Handle slots are reserved before the open

OPEN and OPENDIR reserve a slot synchronously (open handles plus opens in progress must stay below 64) and release it if the open fails. `closeAll()` marks the handler closed; an open that completes afterwards closes its descriptor at once instead of registering it, and no request starts on a closed handler.

**Third review: no effect after the session ended (F6).** Work queued on a handle and requests waiting for the transfer rate used to run after `closeAll()`: a file was truncated and a directory created after the revocation. Now:
- Work queued on a handle checks `closed` before it starts.
- The rate limiter's wait ends at once when the session ends, and the write after it is skipped.
- MKDIR, REMOVE, RMDIR, RENAME, SETSTAT and OPEN check `closed` right before the call that has the effect.
- A system call that has already started is not undone, except a cross-file-system move (D12).

### D3. Request scheduler with window backpressure

Every request event goes into a FIFO queue; at most 64 run at once, started in arrival order (which keeps the per-handle ordering of the existing `serial()` chain). The handler wraps the channel's `push()` so it returns `false` while the queue is not empty, while WRITE data of running and queued requests exceeds 4 MiB, or while at least 1 MiB of replies is buffered unsent (`sftp._buffer`, because the client stopped extending its window). ssh2 then stops extending the client's window, which bounds what the client can still send to the 2 MiB already granted. When those conditions clear, the handler calls ssh2's `windowAdjust()` (exported by `ssh2/lib/Channel.js`) to resume. A queue of more than 2048 requests (only reachable by a client that ignores replies) closes the session with a log line. Waiting on unsent replies re-checks every 20 ms while blocked. READ replies are capped at 64 KiB (common clients request 32 KiB).

These are ssh2 internals (`push`, `_buffer`, `_waitChanDrain`, `windowAdjust`, and since the second review `incoming.window` and `_client._sock`); ssh2 is pinned by the lock file, and a unit test fails if any of them disappears.

Alternatives: replying FAILURE to requests above the limit — clients abort transfers on unexpected failures; closing the session at the first excess request — OpenSSH and WinSCP legitimately pipeline 64+ requests.

**Second review.** The first version bounded memory only for clients that follow the protocol and stop granting window. Two bypasses were measured:
- A client that grants a huge window and stops reading TCP: ssh2 writes replies straight into the socket without checking `write()`'s return value, so `_buffer` stays empty while the socket buffer grows (768 MiB).
- A client that sends more than its window: ssh2 drops channel data only when the window is exactly 0, so the window goes negative and nothing stops the client (488 MiB of WRITE payload queued).

Changes:

- **Unsent replies** are ssh2's `_buffer` plus the socket's `writableLength` (`sftp._client._sock`; a unit test asserts the field exists).
- **Window enforcement.** ssh2 subtracts the data length from `incoming.window` before calling `push()`. The wrapped `push()` closes the session with a log line when the window is negative, i.e. the client sent more than it was granted. RFC 4254 §5.2 forbids this, so conforming clients (OpenSSH, WinSCP, PuTTY, ssh2) are unaffected. Once the window is withheld, a client can add at most the 2 MiB it was already granted.
- **Per-user budget** (removed by the third review, see below).
- **Wake-up.** The socket's `drain` event resumes a session blocked on its socket buffer. A session blocked on ssh2's `_buffer` (client window exhausted; ssh2 emits no event when it drains) re-checks with a timer starting at 20 ms and doubling to 1 s while nothing changes, instead of every 20 ms.
- **Listings.**
  - A directory handle keeps its verified directory descriptor and an `fs.Dir` opened through it (`/proc/self/fd/<n>` on Linux, the verified real path elsewhere).
  - Each READDIR reads at most 128 entries, so memory per handle is one batch instead of the whole directory (8 handles on a 100k-entry directory used 213 MiB).
  - Both descriptors count as the handle and are closed by CLOSE and at session end.

**Third review: gate the connection, not the request type.** The gates above only see the SFTP channel. Measured around them: login requests and global requests whose replies are never read (F1), replies queued by ssh2 during a key re-exchange (F12), and SFTP extended requests, which ssh2 answers itself because no handler was registered. Small replies cost about 25 times their size in the socket's write queue, so a byte limit on the output alone is not enough. Changes:

- **Input gate on the raw socket (`sftp_server.ts`, `onSocket`).**
  - The gate counts bytes received while the socket still has unsent output above its high-water mark (`writableNeedDrain`). The count restarts on `drain`.
  - At 64 KiB before login and 256 KiB after it, the socket is paused; `drain` resumes it. Input stops at TCP level, so it does not matter which message produces the reply.
  - One chunk (64 KiB) is handled per event loop turn: the socket is paused after each and resumed with `setImmediate` (F14, found while implementing). libuv otherwise reads up to 2 MiB in a row. Measured on the test server with floods of global requests: the longest block fell from 860 ms to 50 ms with one session and from 2,466 ms to 304 ms with ten; upload and download speed stayed at about 140 and 130 MiB/s.
  - Normal clients do not reach the byte limits: during a download, the client sends about 80 bytes per 32 KiB it receives, and an upload produces almost no output. Upload and download mixed on one slow connection only slows the upload until the output drains.
  - A client that never reads stays paused, sends no packet ssh2 sees, and is closed by ssh2's keepalive after about a minute, or by the 2-minute login timer before login.
- **Key re-exchange (F11, F12).**
  - While `_protocol._kexinit` is set, no SFTP request starts. At most the 64 requests already running can add to ssh2's queue (4 MiB). The client's `handshake` event wakes the scheduler.
  - A re-exchange before login closes the connection. After login, more than 60 in a minute close it (OpenSSH re-exchanges once per GiB), and so does one that has not finished within 2 minutes.
- **Algorithms (F10, F11).**
  - `compress: ["none"]`. Clients that ask for compression fall back to none.
  - `kex`: `curve25519-sha256`, `curve25519-sha256@libssh.org` and `ecdh-sha2-nistp256/384/521`. The Diffie-Hellman groups are dropped. OpenSSH, PuTTY, WinSCP and FileZilla support the elliptic-curve ones. A key exchange costs about 0.5 ms with curve25519 and 9 ms with the 8192-bit group (measured on the test server).
- **Channel packet size (F13, found while implementing).** ssh2 splits every reply into packets of the size the client gave when it opened the channel, without a lower bound; 0 makes that loop endless. The SFTP subsystem is refused below 1 KiB. RFC 4253 §6.1 requires support for 32 KiB, and common clients ask for 32 KiB or more. 64 reads of 64 KiB took 148 ms at 1 KiB and 83 ms at 32 KiB on the test server.
- **Cost of path checks (F15, last review).** `resolvePhysicalPath()` made a synchronous lookup and rebuilt the whole prefix for each component, without a bound, and 64 requests ran their checks in one turn.
  - `resolvePhysicalPath()` (shared with the browser file manager) looks nothing up below a missing directory, where nothing can exist, and refuses more than 1,000 components or 40 links, expanded links included. An absolute link restarts the same loop at its target's root. Callers already treat a refusal as outside the workspace.
  - A component too long to look up (`ENAMETOOLONG`) is refused. It used to count as missing, so a link beyond 4,096 bytes of physical path was not seen, and the browser file manager's check accepted a path that leads outside. SFTP refused such paths already.
  - SFTP refuses paths over 4,096 bytes (Linux `PATH_MAX`) or deeper than 256.
  - A session spends at most 10 ms per event loop turn on starting requests; the rest start in the next turn.
  - Measured: the longest block fell from 19,967 ms to 25 ms for the same requests, and from 7,761 ms to 36 ms for a chain of absolute links, which the first version of this fix had missed. Ten sessions sending the most expensive allowed paths block it for up to 230 ms. 1.3 million random paths with links and `..` gave the same result as the previous code, and the 45,233 existing ones the same as the kernel.
- **Login requests.** At most 20 of any method per connection, next to the 6 password attempts.
- **Extended requests** get a handler that answers "unsupported" through the queue.
- **The per-user budget is deleted.** Its wake-up rules caused F7, and three mutations of it were not detected by any test. The bound per session is fixed:
  - 4 MiB of WRITE data plus the 2 MiB window;
  - 4 MiB of READ data in progress (64 × 64 KiB);
  - 1 MiB of unsent replies, above which no request starts.

  That is about 11 MiB per session and 110 MiB per user with 10 sessions (D8).

Alternative: disconnect at the input gate instead of pausing. Rejected, because a mixed upload and download on a slow link reaches it legitimately.

### D4. Regular files only

Read-only opens use `O_NONBLOCK` (where defined) so a FIFO without a writer opens immediately; write opens of a FIFO without a reader fail with `ENXIO`. After the open, `fstat` must report a regular file, otherwise the descriptor is closed and the request fails. `O_NONBLOCK` has no effect on regular files.

### D5. End of input

On the SFTP object's `end` event (client sent EOF), the handler stops accepting requests and calls `sftp.end()`, which sends CHANNEL_CLOSE. A 10-second timer then ends the connection if the client has not closed it.

### D6. Daemon stops SFTP without a panel

`SftpService` already tracks the panel sockets that sent a sync. When the last one disconnects, a 3-minute timer starts; a new sync cancels it. On expiry the store applies an empty, disabled sync (closing every session) and the listener is reconciled (closing the port), with a log line. 3 minutes exceeds the panel's 60-second reconnect check plus socket.io's ping timeout, so a panel restart does not cut sessions.

### D7. Sync outcome reporting and awaited admin edits

`syncSftpNow()` returns, per node, whether the push succeeded. Generate, reset and disable responses carry `unsyncedNodes` (the display names — remarks, else `ip:port` — of nodes that were unavailable or failed). The dialog shows a warning toast listing them (`TXT_CODE_sftp.unsyncedNodes`). The admin user edit (`PUT /auth` in `user_overview_router.ts`) awaits `syncSftpNow()` only when the edit changes the user's SFTP access key — permission level plus assigned instances, for a user with an SFTP password (`sftpAccessKey()` in `entitlements.ts`; empty for users without a password, who have no sessions to close). User deletion (`DELETE /auth` in `manage_user_router.ts`) awaits it only when a deleted user had an SFTP password. The debounced sync triggered by every change still runs and is idempotent.

Why not await every edit: the push goes to every node in parallel and its cost is the slowest node's round trip, up to the 6-second request timeout for a connected node that does not answer; edits unrelated to SFTP (remarks, 2FA, password) would pay it for nothing. Measured 2026-12-13 on the test server (panel and node on the same host, from the server itself): edits took a median of 3.2–3.5 ms with the unconditional await and 2.4–2.5 ms without it; an awaited permission change took 3.4 ms (p90 6.3 ms). The push is cheap here because the node is local; the conditional await matters for remote and slow nodes (task 7.3).

**Second review: failed pushes and invalid payloads.**

- **Retry.** The panel retries a node whose push failed while it was connected, after 5 s and then doubling up to 60 s, until a push succeeds or the node disconnects. Reconnection already triggers a sync, and every new push supersedes a pending retry. This covers a connected node that timed out, which the daemon's no-panel stop (D6) cannot detect because the socket stays up.
- **Admin responses.** The admin edit and delete responses stay `true` for API compatibility. A failed node is logged as a warning with its name (once per run of failures; the retries stay quiet until a push succeeds again), and the retry applies the change later.
- **Daemon validation fails closed.**
  - A payload whose structure is invalid (not an object, `enabled` not a boolean, `entitlements` not an array) disables SFTP on the node: the disabled sync closes every session. The request answers with an error.
  - An invalid entry is dropped, so that user gets nothing on the node; the valid entries apply, and the response reports how many were rejected. The panel logs a warning when that number is not 0.
  - Before, one invalid entry made the daemon keep its old entitlements.
- **Edit atomicity.** `UserSubsystem.edit` validates every field, including the instance list, before it changes anything. Before, a permission change was applied in memory and a later validation error skipped both the save and the sync.

### D8. Handshake timeout and early drop

The raw-socket timer closes a connection whose ssh2 `handshake` event has not fired within 20 seconds (the 2-minute authentication timer stays). The unauthenticated limiter drops a new connection with probability `(n - 32) / (128 - 32)` when `n` unauthenticated connections exist (like OpenSSH's MaxStartups), before the per-address and total caps apply. The random source is injectable for tests.

**Second review.**
- **Sessions per user.** A user may hold at most 10 sessions on a node, counted across instances (32 in the second review, 32 per user and instance before; the third review lowered it because it now bounds the memory per user, D3). WinSCP uses up to about five connections per site.
- **Session channels.** A connection may hold at most four open session channels; further channel opens are rejected, and a closed channel frees its slot. Only one SFTP subsystem per connection was served before, but session channels themselves were unlimited. Implementation note: the plan said one channel, but the ssh2 client keeps a channel open after a refused shell or exec request, and data on a channel without a subsystem is dropped by ssh2, so a few extra channels cost no buffers; four keeps the existing behaviour that SFTP still works on a connection after refused requests.

### D9. No disk quota for SFTP writes (third review)

The shipped SFTP server refused writes once the last measured usage had reached the instance's disk limit. The first round added counting between measurements, the second its own `du` measurements and reservations. The third review still found two ways past it (F2, F8) and one case where it destroyed the old content of an overwritten file. `SftpQuota` is deleted, including the check the shipped version had.

- **Why removal is acceptable.** Uploads in the browser file manager never checked the limit (no code path in `file_router.ts`, `http_router.ts` or `system_file.ts` reads it), so the SFTP check did not protect the disk from a user who has both. The instance's own processes can exceed it too.
- **What still applies.** `disk_limit_service` measures running instances every 45 s and stops one over its limit; starting an instance over its limit is refused.
- **What is lost.** A stopped instance can be filled over SFTP beyond its limit, as it already can through the browser.
- **Kept from the second review.** The stop tasks and the default value store the limit in bytes. The frontend formats the value as bytes, so this is a display fix that does not depend on SFTP. `measureWorkspaceBytes()` is deleted.

A limit that holds for every way of writing belongs in the file system (project quotas) or in a separate change that covers the browser too.

### D12. Rename across file systems

`rename` through verified parents fails with `EXDEV` when the source and target are on different file systems inside the workspace (a disk or bind mount on a subdirectory). The shipped handler moved through `FileManager.move` (fs-extra), which falls back to copy + delete; `WorkspaceFs.rename` keeps that behaviour without giving up D1:

- **Copy.** Links are recreated with the same target (`readlink` / `symlink`, never followed). Regular files are opened with `O_NOFOLLOW` through the verified source parent and checked against the `lstat` result (device and inode), the target is created with `O_CREAT | O_EXCL | O_NOFOLLOW` through the verified target parent, both descriptors are verified, the data is copied, and mode, times and owner (`fchown`, best effort when the daemon is not root) are set on the target descriptor. Directories are created, then opened with `O_DIRECTORY | O_NOFOLLOW` and verified on both sides, and their entries are copied through those descriptors (`/proc/self/fd/<n>/<name>`), recursively. Anything else (FIFO, socket, device) aborts the move.
- **Commit or roll back.** Only when the whole copy succeeded is the source removed, again through verified directory descriptors, files and links first, directories bottom-up. On any failure the created target entries are removed in reverse order and the source is untouched.
- **Limits (second review).** The copy runs inside the single RENAME request, like the shipped fs-extra fallback; very large trees keep the client waiting for the reply. The first version had no other limits; the review moved a 1 GiB sparse file and 100 hard links past a 52 MiB quota and held 23,941 descriptors with eight deep moves. Now:
  - **Quota.** Removed by the third review (D9). Sparse files are written in full and hard links become separate files.
  - **Size.** At most depth 64 and 100,000 entries per move; exceeding either aborts and rolls back.
  - **Concurrency.** At most two copies run per daemon; further ones wait in arrival order. The removal of a copied source runs inside the same slot. A copy holds two directory descriptors per level, so all copies together hold at most about 2 × (2 × 64 + 2) descriptors (measured on the test server: eight concurrent 61-deep moves stayed below 300 above the baseline).
  - **Cancellation.** The handler passes an abort signal that fires when the session ends. The copy checks it between chunks and entries and rolls back.
  - **Into itself.** A move whose verified target parent is the source directory or below it is refused before any copy ("Cannot move a directory into itself"). Before, this recursed until the path became too long.
  - **Removal.** The source removal deletes only entries that were copied, matched by name, device and inode. Entries created in the source during the copy, and the directories holding them, are kept instead of deleted (fs-extra deleted them).

**Third review: lose nothing (F4, F5).** The user decided on 2026-12-16 to keep the move.

- **Changed sources are kept.** The copy records device, inode, size and modification time of every entry after reading it. Before an entry is removed from the source, it is looked at again and must match.
  - A moved file that no longer matches: the target is rolled back, the source stays, and the request fails with "The file changed while it was being moved".
  - Inside a moved tree, an entry that no longer matches stays in the source with the directories that hold it, like entries created during the copy.
  - Between that last look and the removal a window of microseconds remains, as in `mv`.
- **Rollback removes only what the move created.** Each copied directory records the entries it created (name, device and inode), and only those are removed. Anything else in the target, and the directories holding it, stays. The rollback therefore goes no deeper than the copy did (64 levels).

Alternative: refuse cross-file-system renames (the first hardened version) — a regression for workspaces that mount a data disk on a subdirectory, confirmed on the test server with a tmpfs mount on 2026-12-13.

### D10. Smaller fixes

MKDIR uses non-recursive `mkdir` through the verified parent. SETSTAT on `/` is refused. Modes from set-stat and from OPEN with create are masked with `0o775` (permission bits without world-write; setuid/setgid/sticky were already dropped).

Second review: the root check compared only the requested path, so a link `self -> .` let set-stat change the root's mode and times. Set-stat is now refused when the verified real path of the target is the workspace root (D1).

Third review:
- **Complete writes (F3).** WRITE and the cross-file-system copy share one helper that repeats `fs.write` until every byte is written. A write that makes no progress, or fails, fails the request. Before, 16,384 of 30,000 bytes reached a full disk and the client was told the write succeeded.
- **Second subsystem (F9).** A second SFTP subsystem request on a connection is refused; it used to get no reply.
- **Names ending in ` (deleted)` (F9).** `descriptorPath()` removes the kernel's suffix only when no entry with the full name has the descriptor's device and inode.

### D13. Rename without overwrite, atomically (second review)

The first version checked that the target does not exist and then renamed, so a target created in between was overwritten. Now:
- **Regular files (every platform) and links (Linux only, where `link` does not follow a link):** `link(from, to)` followed by `unlink(from)` through the verified parents, as OpenSSH's sftp-server does. `link` fails with `EEXIST` atomically. If the daemon dies between the two calls, both names exist and no data is lost.
  - When the filesystem refuses hard links (`EPERM`, `ENOTSUP` / `EOPNOTSUPP`, `ENOSYS`, `EMLINK`), the rename falls back to the check followed by `rename`. Third review: on Windows also `EISDIR`, which libuv reports for FAT and exFAT drives (read in libuv's error mapping, not verified on such a drive).
  - `EXDEV` goes to D12.
- **Directories:** keep the check followed by `rename`. On Linux, a directory rename can replace only an empty directory, so a target created in between loses nothing.

### D14. Diagnostics (second review)

- A one-time warning on Linux when `/proc/self/fd` is unavailable and the fallback is used. The Risks section promised it, but it was not implemented. On Windows and macOS the fallback is the normal path and is not warned about.
- A warning at SFTP start when `/proc/sys/fs/protected_hardlinks` is `0`. With it off, a run-as user can hard-link a file it cannot read (e.g. a root-only file on the same file system) into the workspace, and confinement cannot tell that link from a normal file. The default on current distributions is `1`.

### D11. Tests

The harness client calls `setNoDelay(true)` on its socket like OpenSSH (which logs `setting TCP_NODELAY` for SFTP sessions) and PuTTY-based clients do; without it, every request/reply pair waited ~45 ms for a delayed ACK on Linux (measured 2026-12-13: OpenSSH 64 downloads in ~200 ms vs the ssh2 client 64 open+close in 5.7 s). A new test runs the real OpenSSH `sftp` in batch mode with `SSH_ASKPASS` / `SSH_ASKPASS_REQUIRE=force` (OpenSSH ≥ 8.4) when `sftp` is on the PATH on Linux or macOS, and is reported as skipped otherwise. Race tests are deterministic: they call the verified helper with a path whose component is a link to outside the workspace (the textual check is bypassed on purpose) and assert refusal with no effect.

**Second review: tests must fail without the fix.** The review removed the window gating and every flow-control test still passed. The stalled-reader test was satisfied by the 2048-request close alone, and nothing tested WRITE backpressure. The confinement tests asserted `EACCES`, not that nothing outside was opened. New rules:

- **Nothing outside is opened.** An outside FIFO is held by a child process that opens it for writing. That open completes only if someone opens the FIFO for reading, so an open by the helper is observed directly. Read, set-stat and stat through a link to the FIFO's directory must leave the child blocked (Linux, macOS).
- **No controlling terminal (Linux, root, `python3` present, skipped otherwise).** A child running as a session leader (`setsid`) calls the helper on a pty slave, through a link and as a device node made with `mknod`. Its `tty_nr` must stay 0, and closing the pty master must not end it.
- **Flow control:**
  - A client that grants a large window and stops reading keeps the daemon's unsent bytes below the documented bound.
  - A client that overruns its window is disconnected.
  - Slow WRITEs (injected) keep the incoming window withheld and queued write bytes below 4 MiB plus the window.
- **Cross-file-system limits** with forced `EXDEV` on every platform, and real tmpfs mounts as root on Linux: depth and entry limits, move into a mount below, cancellation on disconnect, and the descriptor count of concurrent deep moves.
- **Mutation runs.** For each gate (window overrun close, socket-buffer gating, write gating, `O_PATH` type check, `O_NOCTTY`, root set-stat check, copy limits), the gate is removed temporarily, the matching test must fail, and the result is recorded in tasks.md.

**Third review: only the tests the changes touch.** The user decided on 2026-12-16 not to repeat the full loops. Section 10 of tasks.md names the suites: the SFTP tests of the daemon on Windows and Linux, and the `sftp` integration suite once on Linux. The panel and frontend are not changed in this round, so their suites are not run. The reviewer removed 14 gates and 10 went undetected; five of those gates are deleted with the quota and the budget. Four get a test: socket `drain` wake-up, the retry while ssh2 holds replies, OPENDIR finishing after the session ended, and the freed channel slot. The fifth, the inode comparison after the reopen, is defence in depth behind the `O_PATH` check and stays without one.

### D15. Merge bar and end of the review loop (third review)

Each review was asked to find anything, so each found something, and the fixes added code that the next one could find something in. Decided with the user on 2026-12-16:

- **Only four kinds of finding block the merge:**
  1. A client can crash or stall the daemon.
  2. SFTP can read or change something outside the workspace.
  3. Login or permissions can be bypassed, including access that outlives its revocation.
  4. Normal use loses or corrupts data.
- **Everything else** goes to the "Deferred" list in tasks.md and does not delay the merge.
- **One last review**, limited to these four kinds. A blocking finding is fixed with a test that fails without the fix, and only that fix is checked again. There is no further full review.

## Risks / Trade-offs

- [ssh2 internals used for backpressure may change in a future ssh2] → ssh2 is locked; a unit test asserts the internals exist and that a stalled client is throttled.
- [`/proc` not mounted in some containers] → Falls back to D1's realpath/inode verification and logs once that the strong check is unavailable (D14).
- [Fallback platforms keep a narrower race for directory-entry operations] → Documented; on Windows the instance has the daemon's own rights.
- [A rename across file systems copies inside one request (D12)] → Same as the shipped fs-extra fallback; the copy rolls back on failure, so an interrupted move never loses the source.
- [A node partitioned from the panel for 3 minutes drops SFTP sessions] → Intended (revocation guarantee); sessions resume on reconnect and sync.
- [64 KiB read cap] → Clients split reads; throughput is unaffected for the common 32 KiB request size.
- [Early drop can refuse a legitimate login during a flood] → Same trade-off as OpenSSH MaxStartups; normal load stays below 32 unauthenticated connections.
- [`O_PATH` and the reopen through `/proc/self/fd` are Linux-specific] → The fallback (D1) applies elsewhere; Linux is where a root daemon and a less privileged instance user meet.
- [10 sessions per user per node, counted across instances] → The 11th login is refused. Clients use a few connections per site; someone who opens many instances of one node at once can reach it.
- [No SFTP disk quota] → A stopped instance can be filled beyond its limit, as through the browser (D9).
- [Clients without elliptic-curve key exchange cannot connect] → Only clients from before about 2012.
- [The input gate pauses a connection that does not read] → Reading resumes on `drain`; only upload and download mixed on one very slow connection is slowed.
- [Accepted residuals] → On fallback platforms, directory-entry operations keep a narrow race; on Windows there is no privilege boundary to cross. A verified directory owned by the instance user can be moved after verification, but only by that user, so it gains nothing. Hard-link confinement relies on `fs.protected_hardlinks=1` (warned about otherwise, D14). Unauthenticated slots can still be taken by many addresses, as with OpenSSH MaxStartups.

## Migration Plan

Daemon and panel ship together; the panel's new `unsyncedNodes` field is optional for the frontend. No data migration. Rollback is redeploying the previous build.

Visible behaviour changes from the second review:
- A stopped instance with a disk limit reports its limit in bytes.
- A user's 11th session on a node is refused, also across instances.
- A sync payload the daemon cannot parse disables SFTP on that node until a valid sync arrives.

From the third review:
- SFTP uploads no longer fail with "disk quota exceeded".
- Clients that only offer Diffie-Hellman group key exchanges are refused.
- Moving a file that another program changes meanwhile to another file system fails, and the file stays where it was.
