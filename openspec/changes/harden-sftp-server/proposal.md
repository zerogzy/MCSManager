# Proposal

## Why

An independent security review of the shipped SFTP server (2026-12-13, change `add-sftp-access`) confirmed, by executing probes against the real server, that a session can escape the instance workspace through a path-swap race, exhaust the daemon's file descriptors through the handle limit, and exhaust its memory with unanswered requests. A Linux run with the real OpenSSH client also showed that `sftp -b` never exits because the server does not close the channel at end of input. These are reachable by any user with SFTP access on an internet-facing port, so they block merging the feature.

## What Changes

- **Race-free workspace confinement.** Every SFTP filesystem effect is applied through a descriptor or a parent directory that has been verified to lie inside the workspace after it was opened, so swapping a path component for a link between the check and the use cannot reach outside. Truncation is applied only after verification. Ownership sync verifies the descriptor it chowns the same way.
- **Handle limit holds under pipelining** and descriptors opened by requests that finish after the session ended are closed.
- **Per-session request flow control.** A bounded number of requests run at once; further requests wait, the client's send window stops growing while requests wait or replies are unsent, and a session that queues an abusive number of requests is closed. Read replies are capped at 64 KiB.
- **Renames across file systems keep working.** A rename between a mounted subdirectory and the rest of the workspace copies and then deletes through verified handles, rolling back on failure, as the shipped implementation did through fs-extra.
- **Regular files only.** Opening a FIFO, socket or device fails without blocking the daemon.
- **End of input closes the session.** When the client ends its input, the server closes the SFTP channel, and the connection if the client does not.
- **Revocation without the panel.** A daemon that has lost every panel connection for 3 minutes stops SFTP (closes sessions and the port) until a panel syncs again. Password reset and disable report the nodes the change could not reach yet. Administrative edits that change the permission level or assigned instances of a user with an SFTP password, and deletions of such users, wait for the sync before returning.
- **Connection flood resistance.** A connection must finish the SSH handshake within 20 seconds, and new unauthenticated connections are dropped at random, with a probability rising to 100 %, once more than a quarter of the unauthenticated slots are taken.
- **Quota counts recent writes.** Bytes added since the last usage measurement count against the storage limit.
- **Smaller fixes.** Directory creation is non-recursive; set-stat on the workspace root is refused; the world-write permission bit is never applied.
- **Tests.** The test client turns off Nagle like real clients do (measured with OpenSSH 10.0), and a test drives the real OpenSSH `sftp` client in batch mode where it is installed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sftp-access`: workspace confinement under concurrent path changes, regular-file-only opens, request flow control, handle limit, end-of-input handling, revocation when the panel is unreachable, unsynced-node reporting on password changes, handshake timeout and early drop, quota accounting of recent writes, non-recursive directory creation and set-stat restrictions.

## Impact

- daemon: `src/service/sftp/` (handler, server, limits, service wiring, a new verified-path helper), `src/tools/file_ownership.ts` (descriptor location check, shared with browser uploads), test harness and SFTP tests.
- panel: `src/app/service/sftp/` (sync results), `general_user_router.ts` (unsynced nodes in the password responses), `user_overview_router.ts` and `manage_user_router.ts` (await the sync).
- frontend: `useSftp.ts` warning for unsynced nodes; one new text key in the 12 `languages/*.json` files.
- Out of scope: the browser file manager uses the same path check (`FileManager.toAbsolutePath`) and has the same check-then-use window; it is a pre-existing issue with a slower request rate, to be handled in a separate change. Only the shared ownership sync is hardened here.
