# Proposal

## Why

An independent security review of the shipped SFTP server (2026-12-13, change `add-sftp-access`) confirmed, by executing probes against the real server, that a session can escape the instance workspace through a path-swap race, exhaust the daemon's file descriptors through the handle limit, and exhaust its memory with unanswered requests. A Linux run with the real OpenSSH client also showed that `sftp -b` never exits because the server does not close the channel at end of input. These are reachable by any user with SFTP access on an internet-facing port, so they block merging the feature.

A second independent review of the fixes (2026-12-13, executed on Windows and as root on the Linux test server) confirmed the handle and descriptor fixes and the data-level path confinement on Linux, and found that:

- read-only and set-stat opens still follow a swapped link before checking it, so the root daemon can open an outside device and take a terminal as its controlling terminal, which lets a tenant kill it with SIGHUP;
- a client that stops reading TCP after granting a large window, or ignores its send window, still grows daemon memory without bound (768 MiB and 488 MiB per session);
- stopped instances with a disk limit refuse every upload over 10 bytes, a regression of the quota fix;
- the cross-file-system move has no quota, depth or descriptor limits;
- directory listings are held whole in memory;
- set-stat on the workspace root is refused only by name;
- revocation failures on connected nodes are ignored and a rejected sync keeps the old entitlements;
- metadata of outside files can leak under a race.

The user decided on 2026-12-13 to fix all of them in this change. They are reachable by regular users once an administrator allows SFTP for them (off by default); N4 also affects administrators.

A third independent review (2026-12-16, executed as root on the Linux test server; the main findings were re-run afterwards) confirmed the path confinement under 2.6 million swaps, and found nine more problems (F1–F9). Five of them sit in three mechanisms added by the earlier rounds: the SFTP quota, the cross-file-system move and the per-user buffer budget. While planning the fixes, three more ways around the memory and CPU limits were measured (F10–F12), and two more while implementing them (F13, F14).

- F1: an unauthenticated client that sends login requests without reading the replies grows daemon memory without bound (416 MiB in 4 s; with a 160 MiB heap the process aborts). Connection-level requests after login do the same.
- F2, F8: the SFTP quota counts 0 when `du` fails because a file disappeared (22 of 60 measurements), and does not count writes into sparse files.
- F3: a short write on a nearly full disk is acknowledged, which truncates the upload silently.
- F4, F5: a cross-file-system move deletes a version saved during the move, and its rollback deletes files it did not create, at any depth.
- F6: requests that were waiting when access was revoked still run.
- F7: the per-user budget can leave an idle session blocked.
- F9: a second SFTP subsystem request gets no answer; a file name ending in ` (deleted)` syncs the ownership of another file; renames may fail on FAT drives.
- F10: compression is offered before login, and a 30 KB packet inflates to 30 MB (1.17 MB sent cost about 2 s of daemon CPU).
- F11: a login-free client can repeat 8192-bit key exchanges, about 9 ms of daemon CPU each.
- F12: replies produced during a key re-exchange collect in a queue the flow control does not see (52 MiB in one session, reported as 0).
- F13: the packet size a client asks for when it opens a channel is used unchecked. With 0, ssh2 splits a reply forever and the daemon never answers anyone again; with 1, 64 reads kept a CPU core busy for more than 20 s. Any user with SFTP access can do this.
- F14: a chunk of tiny requests is handled without a break. One user with 10 sessions sending global requests kept the whole daemon's event loop blocked for up to 2.5 s at a time, terminals of other instances included.
- F15 (last independent review): the workspace check looks up every path component synchronously. One STAT of a 64 KB path stopped the daemon for 39 s, and 64 STATs of an 80-byte path through prepared links for 19 s. The same function took a link beyond 4,096 bytes of path for a missing entry, so the browser file manager could be led outside the workspace (older than SFTP, fixed here because the function is shared).

The user decided on 2026-12-16 to end the review loop by removing mechanisms instead of repairing them, by fixing a merge bar (design D15), and by running only the tests that the changes touch.

## What Changes

- **Race-free workspace confinement.** Every SFTP filesystem effect is applied through a descriptor or a parent directory that has been verified to lie inside the workspace after it was opened, so swapping a path component for a link between the check and the use cannot reach outside. Truncation is applied only after verification. Ownership sync verifies the descriptor it chowns the same way.
- **Handle limit holds under pipelining** and descriptors opened by requests that finish after the session ended are closed.
- **Per-session request flow control.** A bounded number of requests run at once; further requests wait, the client's send window stops growing while requests wait or replies are unsent, and a session that queues an abusive number of requests is closed. Read replies are capped at 64 KiB.
- **Renames across file systems keep working.** A rename between a mounted subdirectory and the rest of the workspace copies and then deletes through verified handles, rolling back on failure, as the shipped implementation did through fs-extra.
- **Regular files only.** Opening a FIFO, socket or device fails without blocking the daemon.
- **End of input closes the session.** When the client ends its input, the server closes the SFTP channel, and the connection if the client does not.
- **Revocation without the panel.** A daemon that has lost every panel connection for 3 minutes stops SFTP (closes sessions and the port) until a panel syncs again. Password reset and disable report the nodes the change could not reach yet. Administrative edits that change the permission level or assigned instances of a user with an SFTP password, and deletions of such users, wait for the sync before returning.
- **Connection flood resistance.** A connection must finish the SSH handshake within 20 seconds, and new unauthenticated connections are dropped at random, with a probability rising to 100 %, once more than a quarter of the unauthenticated slots are taken.
- **Smaller fixes.** Directory creation is non-recursive; set-stat on the workspace root is refused; the world-write permission bit is never applied.
- **Tests.** The test client turns off Nagle like real clients do (measured with OpenSSH 10.0), and a test drives the real OpenSSH `sftp` client in batch mode where it is installed.

Second review fixes:

- **No open before the type check (Linux).** Every open first takes an `O_PATH` descriptor of the entry through the verified parent without following links. Only a regular file (or a directory where one is expected) is then reopened through that descriptor, always with `O_NOCTTY`. So the daemon never opens an outside object, a device, FIFO or socket node, even one an instance created inside the workspace. Stat and listings read metadata from the `O_PATH` descriptor without opening the object. Ownership sync uses the same path.
- **Set-stat on the root by real path.** Set-stat is refused when the target resolves to the workspace root, also through a link.
- **Flow control that holds against hostile clients.**
  - Unsent replies include the socket's write buffer.
  - A client that sends more than its window is disconnected.
  - A user may hold at most 10 sessions on a node, counted across instances.
  - A connection may hold at most four open session channels.
  - Stalled sessions wake on the socket's `drain` event instead of a 20 ms poll.
  - Directory listings are read in batches instead of whole.
- **Bounded cross-file-system move.**
  - Trees are limited to depth 64 and 100,000 entries.
  - At most two copies run per daemon.
  - A copy is cancelled and rolled back when the session ends.
  - Moving a directory into itself is refused.
  - Only copied, unchanged entries are removed from the source, and a rollback removes only what the move created.
- **Rename without overwrite, atomically.** Regular files are renamed by `link` + `unlink`, like OpenSSH's sftp-server.
- **Revocation.**
  - The panel retries a failed push to a connected node until it succeeds.
  - A user edit changes nothing in memory when it fails validation.
  - The daemon disables SFTP on a malformed sync and grants nothing for an invalid entry, instead of keeping the old entitlements.
- **Diagnostics.** A one-time log line when `/proc` is unavailable, and a warning when `fs.protected_hardlinks` is off.
- **Tests that fail without the fix.** Each flow-control gate and the open path get a test that fails when the gate is removed (mutation runs are recorded).

Third review fixes:

- **One input gate per connection instead of one patch per request type.** While the client does not read what the daemon already sent, the daemon stops reading from that connection, before and after login. This covers login requests, global requests, channel requests and every other message that produces a reply.
- **Smaller attack surface in the SSH layer.**
  - No compression is offered.
  - The SFTP subsystem is refused on a channel with a packet size below 1 KiB.
  - Only elliptic-curve key exchanges are offered.
  - No key re-exchange before login; after login at most 60 per minute, and one that does not finish within 2 minutes closes the connection.
  - No SFTP request starts during a key re-exchange.
  - At most 20 login requests of any kind per connection.
  - SFTP extended requests go through the same queue as all others.
- **BREAKING (unreleased): no SFTP disk quota.** SFTP writes no longer check the instance's disk limit, like uploads in the browser file manager, which never did. The existing limit stays: a running instance over its limit is stopped, and it cannot be started while over it.
- **No per-user buffer budget.** Fixed limits per session, and at most 10 sessions per user on a node, bound the memory.
- **No silent truncation.** A write is acknowledged only when every byte is written.
- **Cross-file-system moves lose no data.** An entry that changed during the copy is kept, and a rollback leaves foreign entries alone.
- **Revocation stops waiting requests.** A request that has not started its effect when the session ends has none.
- **Smaller fixes.** F9: a second SFTP subsystem is refused, file names ending in ` (deleted)`, and renames on file systems without hard links on Windows.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sftp-access`: workspace confinement under concurrent path changes (no open of outside or special files), regular-file-only opens, request flow control (unread output stops input, window enforcement, batched listings), SSH algorithm and key re-exchange limits, handle and session limits, end-of-input handling, revocation when the panel is unreachable or a push fails, sync payload validation, unsynced-node reporting on password changes, handshake timeout and early drop, removal of the SFTP disk quota, bounded cross-file-system moves, atomic no-overwrite rename, non-recursive directory creation and set-stat restrictions.

## Impact

- daemon:
  - `src/service/sftp/`: handler, server, limits, service wiring, and a new verified-path helper. `quota.ts` and `flow_budget.ts` are deleted.
  - `src/tools/file_ownership.ts`: descriptor location check and `O_PATH` open, shared with browser uploads.
  - `src/routers/sftp_router.ts`: payload validation.
  - `src/service/disk_limit_service.ts`: bytes in the default value (a display fix; SFTP no longer reads it).
  - `src/entity/commands/task/any_stats.ts` and `docker_stats.ts`: the limit is stored in bytes on stop.
  - The test harness and the SFTP tests.
- panel:
  - `src/app/service/sftp/`: sync results and retry.
  - `general_user_router.ts`: unsynced nodes in the password responses.
  - `user_overview_router.ts` and `manage_user_router.ts`: await the sync.
  - `src/app/service/user_service.ts`: validate before changing a user.
- Display: a stopped instance with a disk limit now reports its limit in bytes (it showed the GB count as bytes before).
- frontend: `useSftp.ts` warning for unsynced nodes; one new text key in the 12 `languages/*.json` files.
- Out of scope: the browser file manager uses the same path check (`FileManager.toAbsolutePath`) and has the same check-then-use window. It may also open device nodes an instance created in its workspace; that is not verified. It is a pre-existing issue, to be handled in a separate change. Only the shared ownership sync is hardened here.
