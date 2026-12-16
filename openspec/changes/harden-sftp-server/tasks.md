# Tasks

## 1. Test baseline

- [x] 1.1 Harness client turns off Nagle with a comment citing the 2026-12-13 measurement (design D11); the Linux timeout of "refuses the 65th open handle" no longer occurs; finish with `cd daemon && npm test`

## 2. Race-free workspace operations (design D1, D4, D10)

- [x] 2.1 Add `daemon/src/service/sftp/workspace_fs.ts` (verified open with deferred truncation and `O_NOFOLLOW` final component for writes, verified parent for directory-entry operations, `/proc/self/fd` verification with the realpath/inode fallback, regular-file check); unit tests that call it directly with a path whose directory component is a link (Windows: junction) to outside the workspace and assert refusal with no effect for read, write, create, truncate, chmod, utimes, unlink, rmdir, mkdir and rename, and that links resolving inside still work; finish with `cd daemon && npm test`
- [x] 2.2 Route every filesystem call of `sftp_handler.ts` through it (OPEN, READDIR, STAT/LSTAT, SETSTAT, REMOVE non-recursive, RMDIR, MKDIR non-recursive, RENAME); refuse non-regular files without blocking (FIFO test on Linux); refuse SETSTAT on `/`; mask modes with `0o775`; keep the existing handler tests green and add tests for the new rules; finish with `cd daemon && npm test`
- [x] 2.3 `file_ownership.ts`: verify the opened descriptor's `/proc/self/fd` path is inside the workspace before `fchown`; unit test with a swapped parent on Linux; finish with `cd daemon && npm test`

## 3. Session resource limits (design D2, D3, D5, D9)

- [x] 3.1 Reserve handle slots before the open, close descriptors of opens finishing after session end, start no request after close; tests: 500 pipelined opens yield at most 64 handles, and 5 sessions of 300 pipelined opens followed by disconnect leave no extra open descriptors (counted through `/proc/self/fd` on Linux, skipped elsewhere); finish with `cd daemon && npm test`
- [x] 3.2 Request scheduler (64 running, FIFO, push backpressure on queue / 4 MiB write data / 1 MiB unsent replies, close above 2048 queued, 64 KiB read cap) with a test that the ssh2 internals it uses exist; tests: a client that pauses reading and sends 20,000 READs is throttled or closed with bounded daemon memory, and a normal pipelined 8 MiB upload and download still complete byte-exact; finish with `cd daemon && npm test`
- [x] 3.3 End of input closes the channel, and the connection after 10 s; ssh2-client test that ending the SFTP stream closes the channel; real OpenSSH `sftp -b` test (Linux/macOS, `SSH_ASKPASS`, skipped when `sftp` is missing) that the batch completes and the client exits 0; finish with `cd daemon && npm test`
- [x] 3.4 Quota accounting between measurements (per-instance counter reset on a new measurement, growth from offsets and size changes); tests for the 10 MiB / 11 MiB scenario and the sparse-offset case; finish with `cd daemon && npm test`

## 4. Connections and revocation (design D6, D8)

- [x] 4.1 20-second handshake timeout and random early drop above 32 unauthenticated connections (injectable random); tests for both; finish with `cd daemon && npm test`
- [x] 4.2 Daemon stops SFTP 3 minutes after the last panel socket disconnects and resumes on the next sync; unit test with fake timers and fake sockets; finish with `cd daemon && npm test`

## 5. Panel and dialog (design D7)

- [x] 5.1 `syncSftpNow()` returns per-node outcomes; generate / reset / disable responses carry `unsyncedNodes`; the admin user edit and deletion routes await the sync; unit tests for the outcomes and `unsyncedNodes`; finish with `cd panel && npm test`
- [x] 5.2 Dialog warning toast listing unsynced nodes (`TXT_CODE_sftp.unsyncedNodes` in all 12 `languages/*.json`); `useSftp` test; finish with `cd frontend && npm run type-check && npm run lint && npm test`
- [x] 5.3 Integration suite: banning a user closes the session by the time the edit request returns; rebuild panel and daemon and run the `sftp` suite on its own, then update the count in `docs/integration-test-framework.md` if it changes

## 6. Verification

- [x] 6.1 Re-run the security reviewer's probes (path swap, pipelined handles, descriptor leak, stalled READs) against the fixed server and record before/after numbers here
  - Results 2026-12-13, the reviewer's unchanged probes against the fixed code (before = the reviewer's run on the shipped code, Windows):
    - Path swap (a process flips a workspace directory and a junction/link to outside while the session reads `/a/secret.txt` and writes `/a/planted.txt`): before 1–8 reads of the outside file in 18 s; after 0 on Windows (realpath fallback) and 0 on Linux (`/proc/self/fd`), where 97,414 requests hit the swapped state and were refused, 472 writes landed inside, nothing was created outside.
    - 500 pipelined opens: before 500 succeeded (cap 64); after 64 on Windows and Linux.
    - 5 sessions × 300 pipelined opens, then disconnect: before 1,500 descriptors left open; after 0 on Windows and Linux (control session 0 as before).
    - 20,000 READs with the client socket paused: before ~655 MB server growth; after ~1 MB on Windows and none on Linux (the probe's own "growth > 0" assertion now fails, as intended).
- [x] 6.2 Full test loop locally (`mcsmanager-test` skill) and on the Linux test server (`install-and-test.sh`), recording the results here
  - Results 2026-12-13, local Windows (Node 26): daemon 398 passed + 9 skipped (Linux-only cases: `/proc`, FIFO, OpenSSH, descriptor count); panel 265 passed; frontend 314 passed, `type-check` clean, `lint` 0 errors / 55 warnings (baseline), `build-only` + `test:smoke` OK; common 67 passed + 1 known environmental failure (`upgrade.test.ts`, Git Bash `tar`); common integration 14 suites PASS, 186 passed + 6 skipped, `sftp` 17/17.
  - Results 2026-12-13, Linux test server (Debian 13, Node 26, root, Docker; fresh `npm ci` via `install-and-test.sh`): common 68 passed; daemon 414 passed, none skipped (the `/proc/self/fd`, FIFO, descriptor-leak and real OpenSSH `sftp -b` cases ran); panel 265 passed; frontend 314 passed, `type-check` clean; common integration 14 suites PASS, 197 passed + 1 skipped (Docker cases ran).
- [x] 6.3 Deploy to the remote test server per `.local/remote-test-server.md` and check WinSCP upload/download/resume and OpenSSH `sftp -b` against the deployed daemon; clean up and record the results here
  - Results 2026-12-13: deployed with `build.bat` (Linux `daemon/lib` untouched; services active, web 200); temporary instance (run-as `nobody`), the admin's SFTP password generated through `POST /api/auth/sftp_password` (`unsyncedNodes: []`).
  - WinSCP 6.7.2 (`WinSCP.com` script from this Windows machine over the public network): uploaded the first 5 MiB of a 20 MiB file, then `put -resume` of the full file (the daemon's session summary counts 20,971,520 upload bytes in total, so only the missing 15 MiB were sent), downloaded it back with an identical SHA-256, then mkdir, rename, delete and rmdir; exit 0. Download ran at ~670 KB/s, which is this server's outbound bandwidth (plain HTTP downloads from the same server measured 760–800 KB/s; the node has no SFTP rate limit).
  - OpenSSH 10.0 `sftp -b` on the server against the public address: put 3 MiB, get, `ls -l`, rm; the client exited with status 0 by itself (a hang would have ended with the 60 s timeout's 124); SHA-256 of upload and download identical. A second batch created a directory and a file: both owned by `nobody:nogroup` (modes 755 and 644).
  - Cleanup: the admin's SFTP password disabled (`unsyncedNodes: []`, the admin's user file has no hash, port 24446 closed), the test instance deleted, the local copies of the admin and SFTP passwords and the transfer files deleted; WinSCP ran with `/ini=nul`, so no site or host key was stored.

## 7. Await the sync only when SFTP access changes (design D7)

Decided with the user on 2026-12-13: admin user edits waited for the sync on every edit, also edits unrelated to SFTP.

- [x] 7.1 Panel: `sftpAccessKey(user)` (permission level + assigned instances, empty without an SFTP password); the admin edit awaits `syncSftpNow()` only when the key changes, user deletion only when a deleted user had an SFTP password; unit tests for the key; finish with `cd panel && npm test`
- [x] 7.2 Integration suite: the ban case still closes the session before the edit returns; rebuild panel and run the `sftp` suite on its own
- [x] 7.3 Deploy to the remote test server and time admin edits (unrelated edit, ban / unban, delete) before and after the change on the server itself; record the numbers here and in design D7
  - Results 2026-12-13, measured on the server itself against `127.0.0.1:23333` (panel and its only node on the same host), 20 rounds each, throwaway users created and deleted by the script:
    - Before (every edit awaited the sync): edit without SFTP change median 3.5 ms (p90 4.4); ban / unban median 3.2 ms (p90 4.5); delete 4.9 ms.
    - After, user without an SFTP password (nothing awaited): edit 2.5 ms (p90 3.3); ban / unban 2.5 ms (p90 3.6); delete 4.4 ms.
    - After, administrator with an SFTP password: edit without SFTP change 2.4 ms (p90 2.8, not awaited); permission 10 <-> 1 median 3.4 ms (p90 6.3, awaited); delete 3.2 ms (awaited).
    - The awaited push costs about 1 ms here because the node is local; with remote nodes it costs the slowest node's round trip, and up to the 6-second request timeout for a connected node that does not answer.
  - Cleanup: no throwaway user and no SFTP password hash left on the server, port 24446 closed, the timing script removed.

## 8. Rename across file systems (design D12)

Decided with the user on 2026-12-13 after confirming on the test server (tmpfs mounted in a workspace) that the hardened rename failed with "Cannot rename across file systems" where the shipped `FileManager.move` succeeded.

- [x] 8.1 `WorkspaceFs.rename` falls back to a verified copy + delete on `EXDEV` (files, links, directory trees; special files abort; rollback on failure); unit tests that force `EXDEV` (runs on every platform) for a file, a tree with nested directories and links, the FIFO rollback case and a target link leading outside; finish with `cd daemon && npm test`
- [x] 8.2 On Linux as root, tests with a real tmpfs mounted in the workspace: SFTP rename of a file and of a tree out of the mount and into it keeps contents, mode, mtime and owner; run them on the Linux test server
- [x] 8.3 Deploy to the remote test server, mount a tmpfs in a test instance's workspace and move a file and a directory out of it with WinSCP; clean up and record the results here
  - Results 2026-12-13: tests of 8.1/8.2 on the Linux test server: 35 passed (forced EXDEV in both verification modes, real tmpfs mount as root); with the EXDEV fallback removed 7 of them fail, with the rollback removed 2 fail. Local Windows: daemon 402 passed + 11 skipped; root `knip` shows only the pre-existing operation-log types (`mount` / `umount` added to the daemon's `ignoreBinaries` for the mount test).
  - Deployed with `build.bat` (Linux `daemon/lib` untouched; services active, web 200). In a temporary instance (run-as `nobody`, workspace on ext4) a tmpfs was mounted on `mnt/` holding a 3 MiB `a.bin` (mode 640, owner `nobody:nogroup`, mtime 2020-01-02 03:04:05) and a tree `tree/sub/f.txt` + link `tree/link -> sub/f.txt`. WinSCP 6.7.2 (`WinSCP.com`, public network): `mv /mnt/a.bin /a.bin` and `mv /mnt/tree /tree`, exit 0. Afterwards `a.bin` is on ext4 with the same SHA-256, mode 640, owner `nobody:nogroup` and mtime; the tree and the link (still `sub/f.txt`) are there; `mnt/` is empty.
  - Cleanup: tmpfs unmounted, instance deleted, the admin's SFTP password disabled (no user has a hash, port 24446 closed), local password copies deleted, no WinSCP site stored.

## 9. Second review fixes (design D1, D3, D7–D14)

Decided with the user on 2026-12-13: fix every finding of the second independent review (N1–N9), the informational items taken up in design D9, D12, D13 and D14, and the test gaps. The accepted residuals are listed in the design's Risks. The reviewer's probes are in the session scratchpad (`secreview2`, Linux variants in `secreview2/linux`); if it was cleared, rebuild them from the review report.

- [x] 9.1 Open path (D1, N1, N9). In `workspace_fs.ts` every open follows the same steps:
  1. `O_PATH | O_NOFOLLOW` through the verified parent.
  2. `fstat` type check; a link is resolved inside the workspace, at most once more.
  3. Reopen through `/proc/self/fd/<pathfd>` with `O_NOCTTY | O_NONBLOCK`.

  Also:
  - Creation uses `O_CREAT | O_EXCL`, with a bounded retry on `EEXIST`.
  - `stat` reads the `O_PATH` descriptor.
  - READDIR follows links through the same resolution.
  - The fallback is as in D1.

  Tests:
  - An outside FIFO held by a writer child is never opened by read, set-stat or stat through a link (Linux, macOS).
  - A character device made with `mknod` in the workspace (Linux, root) is refused for read and set-stat, and stat reports it without opening it.
  - A `setsid` child calling the helper on a pty slave, through a link and as a device node, keeps `tty_nr` 0 and survives the pty master closing (Linux, root, `python3`; skipped otherwise).

  Add the binaries the tests run to the daemon's knip `ignoreBinaries` if knip reports them. Finish with `cd daemon && npm test`.

- [x] 9.2 `file_ownership.ts` uses the same `O_PATH`-then-reopen path and skips anything but regular files and directories. Unit test with a device node (Linux, root). Finish with `cd daemon && npm test`.
- [x] 9.3 Set-stat is refused when the verified real path is the workspace root (D10, N7). Test with a link `self -> .`: the root's mode and times stay unchanged. Finish with `cd daemon && npm test`.
- [x] 9.4 Batched listings (D3, N6). A directory handle keeps its verified descriptor and an `fs.Dir`. READDIR reads up to 128 entries. CLOSE and session end close both.

  Tests:
  - A 20,000-entry directory is listed completely, in batches.
  - Introspection reports at most one batch held per handle.
  - Directory handles are closed at session end (descriptor count on Linux).

  Finish with `cd daemon && npm test`.

- [x] 9.5 Flow control (D3, N2, N3).
  - Unsent bytes are `_buffer` plus the socket's `writableLength`.
  - A window overrun closes the session.
  - The socket's `drain` event wakes a blocked session.
  - The `_buffer` re-check backs off from 20 ms to 1 s.
  - The ssh2-internals test also covers `incoming.window` and `_client._sock`.

  Tests:
  - A large window with a paused socket keeps unsent bytes below the bound (`flowState`).
  - A window overrun closes the session.
  - Slow WRITEs (injected) keep the window withheld and queued write bytes below 4 MiB + 2 MiB.

  Finish with `cd daemon && npm test`.

- [x] 9.6 Per-user budget and limits (D3, D8).
  - A 16 MiB budget is shared by a user's sessions on the node.
  - At most 32 sessions per user on the node, across instances.
  - At most four open session channels per connection (the plan said one; see design D8).

  Tests:
  - Two sessions of one user share the budget while another user's session is served.
  - The 33rd session across two instances is refused.
  - A fifth open session channel is rejected.

  Finish with `cd daemon && npm test`.

- [x] 9.7 Quota (D9, N4).
  - Add `measureWorkspaceBytes()` to `disk_limit_service.ts`.
  - `SftpQuota`:
    - takes the limit from `docker.maxSpace` in bytes;
    - measures usage itself: it awaits the first value, refreshes in the background after 45 s, and deduplicates concurrent measurements;
    - reserves growth before a write and releases it on failure;
    - is off on Windows and for the global instance.
  - The stop tasks and `getCheckDefaultValue` store bytes.

  Tests:
  - An upload below the limit after `InstanceDiskCheckTask.stop()` succeeds.
  - A stopped instance near its limit refuses (Linux, real `du`).
  - 64 concurrent writes add at most the remaining quota.
  - The quota is off on Windows.

  Finish with `cd daemon && npm test`.

- [x] 9.8 Cross-file-system move limits (D12, N5).
  - Quota reservation per chunk.
  - Depth 64 and 100,000 entries.
  - Two copies per daemon.
  - Abort on session end, with rollback.
  - A target inside the source is refused.
  - Only copied entries are removed.

  Forced-`EXDEV` tests on every platform, one per rule: sparse file and hard links charged, both limits, a move into itself, abort, a new source file kept. Finish with `cd daemon && npm test`.

- [x] 9.9 On Linux as root, tmpfs tests for 9.8:
  - A sparse file and 100 hard links against a small quota.
  - A 1,500-deep tree is refused.
  - A move into a mount below is refused without copying.
  - A disconnect during a large copy rolls back.
  - Eight concurrent deep moves stay below 300 descriptors.

  Run them on the Linux test server.

- [x] 9.10 Rename without overwrite (D13): `link` + `unlink` for regular files (and links on Linux), with the fallback on `EPERM` / `ENOTSUP` / `EOPNOTSUPP` / `ENOSYS` / `EMLINK`. Tests: a hook creates the target between the check and the rename, and nothing is overwritten; the fallback path. Finish with `cd daemon && npm test`.
- [x] 9.11 Diagnostics (D14): one warning when `/proc/self/fd` is unavailable, one when `fs.protected_hardlinks` is `0`. Tests with injected probes. Finish with `cd daemon && npm test`.
- [x] 9.12 Daemon sync validation (D7).
  - A malformed payload applies a disabled sync and answers with an error.
  - Invalid entries are dropped and counted in the response.
  - The panel logs a warning when entries were rejected.

  Tests in daemon and panel. Finish with `cd daemon && npm test` and `cd panel && npm test`.

- [x] 9.13 Panel retry and edit atomicity (D7).
  - Retry with 5 s → 60 s backoff while the node stays connected; a newer push supersedes it, and a disconnect stops it.
  - `UserSubsystem.edit` validates before changing anything.
  - Admin edit and delete keep responding `true` and log failed nodes.

  Unit tests with fake timers, and an edit with an invalid instance list. Finish with `cd panel && npm test`.

- [x] 9.14 Mutation runs: for each gate listed in design D11, remove it temporarily, run the matching test, confirm it fails, and restore it. Record the results here.
  - Results 2026-12-13. Each gate was replaced by a no-op in place, the matching tests run, and the file restored by a script (sources checked unchanged afterwards).
  - **Daemon on the Linux test server, as root** (all `/proc`, FIFO, terminal and tmpfs cases run). Detected, i.e. the matching tests failed:
    - **Open path:** `O_PATH` lookup replaced by a real open; type check before the open; `O_NOCTTY` together with the type check; root set-stat by real path; ownership sync through `O_PATH`.
    - **Listings:** batched listings; directory handles closed at session end.
    - **Quota:** reservation; measurement of a stopped instance (real `du`); stop task storing bytes (N4).
    - **Rename and sync:** rename by `link` + `unlink`; a malformed sync disables SFTP; a user listed twice gets nothing.
    - **Flow control:** socket-buffer gating; window-overrun close; write-data gating; per-user budget; sessions counted per user; session channel cap.
    - **Cross-file-system move, forced `EXDEV` in both modes:** quota charge, depth limit, entry limit, move into itself, cancellation, copies per daemon, removal of copied entries only.
    - **Cross-file-system move, real tmpfs:** copies per daemon (descriptor peak), depth limit, cancellation on disconnect, quota charge.
  - **Not detected: `O_NOCTTY` alone.** It is defence in depth: the type check refuses terminals before any open, so the terminal test cannot tell. With both removed, the test fails (the probe takes the pty and is killed by SIGHUP).
  - **Daemon on Windows** (forced `EXDEV`, flow control, sessions, channels): the same gates detected. One test needed fixing first: the flow-control and budget tests passed with their gate removed, because they read the gated value itself and the writes stayed under the per-session limits. They were rewritten to measure independently (queued requests; 200 KiB writes) before all gates were detected.
  - **Panel on Windows.** Detected: retry of a failed push to a connected node; retry delay cap; edit validation before any change. Not detected: the node-disconnected check in the retry timer. `syncOne` already returns without a new retry for a node that is not connected, so removing the check changes nothing observable.
- [x] 9.15 Integration suite.
  - The existing `sftp` cases pass.
  - Add a case that uploads to a stopped instance with a disk limit (Linux; skipped on Windows).
  - Rebuild panel and daemon, run the `sftp` suite, and update the count in `docs/integration-test-framework.md`.
  - Results 2026-12-13: `sftp` 17 passed + 1 skipped locally (the new Linux-only case), 18 passed on the Linux test server; the count in the docs is 18.
- [x] 9.16 Re-run the second reviewer's probes (Windows, and Linux as root) against the fixed code, and record before/after numbers here.
  - Results 2026-12-13. "Before" is the second reviewer's run; "after" is the same probes against the fixed code.
  - Probe changes: paths only. The quota probes now set the disk limit the way the hardened daemon reads it (`docker.maxSpace` and the measured usage), with the same intent: 50 MiB above the usage. Two log filters were widened to show the close.
  - **Open path (N1), Linux, `nobody` swapping `a` with a link to a root-only directory:** 3.3 million swaps, 98,680 requests.
    - Before: the daemon opened the outside FIFO 4,436 times in 18 s.
    - After: 0 opens of it, 0 outside reads. Nothing planted, created, renamed, removed or truncated outside.
  - **Controlling terminal (N1), Linux, session leader:**
    - Before: the probe took the pty (`tty_nr` 0 → 34818) and was killed by SIGHUP (129).
    - After: refused (`EACCES` through a link to `/dev/pts`, `ENOTREG` as a device node in the workspace). `tty_nr` stays 0, and the process survives the hangup and exits 0.
  - **Ownership sync under a parent swap, Linux:** the outside file stays `root:root` after 1,698 syncs and 3,610 refusals under 3.09 million swaps (before: also unchanged).
  - **Handles and descriptors (H2), both platforms:** 64 opened and 436 refused; 0 descriptors left after the sessions.
  - **Huge window and a stalled socket (N2):**
    - Before: 768 MiB (Linux) / 513 MiB (Windows) in the socket buffer, and the session stayed open.
    - After: peak 2 MiB (Linux) / 3 MiB (Windows), and the session closed at 2048 queued requests.
  - **Client ignoring the window, 1,500 × 250 KiB WRITEs (N3):**
    - Before: 488 MiB (Linux) / 232 MiB (Windows) of WRITE data held, 1,936 queued, no close.
    - After, both platforms: closed ("the client sent more data than its window allows"); 6 MiB held by the 24 requests already running.
  - **Upload to a stopped instance with a 10 GB limit (N4), Windows:**
    - Before: every upload after the stop failed.
    - After: `storageLimit` is 10,737,418,240 after the stop, and the upload succeeds.
  - **Cross-file-system move, real tmpfs, Linux (N5):**
    - Quota, 1 GiB sparse file and 100 hard links against a 50 MiB headroom. Before: 1,125 MiB written. After: both moves refused, `du` unchanged at 1 MiB, sources intact.
    - Descriptors. Before: 8 concurrent 1,500-deep moves peaked at 23,941 descriptors. After: 16 such moves were refused at depth 64, the peak was 224 above the baseline, and a parallel session's 305 opens all succeeded.
    - Into a mount below itself. Before: about 2,000 inodes and 2,648 descriptors until `ENAMETOOLONG`. After: refused at once, nothing created.
  - **Directory listing, 8 handles on 100,000 entries (N6), Linux:** before 213 MiB of heap, after 9 MiB.
  - **Set-stat on the root through `self -> .` (N7), Linux:** before, mode 700 and mtime 1000 were applied. After: refused (permission denied), mode 755 unchanged.
  - **Original probes:**
    - Stalled READs (H3): memory growth about 0; the probe's own "growth > 0" assertion fails, as intended.
    - Path swap on Windows (H1): 0 escaped reads, nothing planted (before 1–8 reads).
  - **Accepted residuals (design Risks), unchanged in kind:**
    - Unauthenticated slots: 8 addresses held 125 of 128 slots, and 0 of 10 legitimate logins succeeded meanwhile (before: 126, 1 of 10).
    - Windows fallback, directory-entry ops under a swap: 54 RENAMEs landed outside in 25 s (before: 10 in 18 s). No mkdir, create, removal or truncation landed outside.
- [x] 9.17 Full test loop locally (`mcsmanager-test` skill) and on the Linux test server (`install-and-test.sh`). Record the results here.
  - **Local Windows (Node 26):**
    - daemon 431 passed + 22 skipped (Linux-only cases).
      - The first loop had 1 failure: "refuses public-key login". The test client could not parse its own key, because ssh2 1.16 cannot parse about 0.4 % of the ed25519 keys it generates (12 of 3000, measured).
      - The harness now generates until the key parses. The rerun passed.
    - panel 276 passed; frontend 314 passed; `type-check` clean.
    - common 67 passed + 1 known environmental failure (`upgrade.test.ts`, Git Bash `tar`).
    - common integration: all 15 suites pass, 187 passed + 12 skipped.
      - `security_instance` failed once in the loop: an instance's echo did not reach the output log within 15 s. The suite passed alone (7/7).
      - The suites after it were run one by one.
  - **Linux test server** (Debian 13, Node 26, root, Docker; fresh install in a directory of its own, `/root/mcsm-sftp-full`, by the steps of `install-and-test.sh`):
    - common 68 passed; daemon 478 passed, none skipped; panel 276 passed; frontend 314 passed, `type-check` clean.
    - common integration: 15 suites pass, 198 passed + 1 skipped (`sftp` 18, Docker cases ran). The deployed services were stopped under the lock and are active again.
- [x] 9.18 Deploy to the remote test server per `.local/remote-test-server.md`. Check:
  - WinSCP upload, download and resume;
  - OpenSSH `sftp -b`;
  - a cross-file-system move on a tmpfs mount;
  - an upload to a stopped instance with a disk limit.

  Clean up and record the results here.
  - Results 2026-12-13.
  - **Deploy:** with `build.bat`; the Linux `daemon/lib` was left untouched; services active, web 200.
  - **Temporary instance:** created on the local daemon, run-as `nobody`, start command `sleep 600`, disk limit 1 GB. It was started and stopped. After the stop the daemon reports `storageLimit` 1,073,741,824 (bytes; before the fix it was 1).
  - **SFTP password:** the admin's, generated through `POST /api/auth/sftp_password` (`unsyncedNodes: []`). Port 24446 listened, and no confinement warning was logged: `/proc` is available and `fs.protected_hardlinks` is 1.
  - **WinSCP 6.7.2** (`WinSCP.com` from this Windows machine over the public network), all on the stopped instance with the disk limit:
    - Uploaded 5 MiB of a 20 MiB file, then `put -resume` of the whole file. The session summary counts 20,971,520 upload bytes, so only the missing part was sent.
    - Downloaded it back with an identical SHA-256.
    - mkdir, rename, delete and rmdir; exit 0.
  - **OpenSSH `sftp -b`** on the server against the public address: put 3 MiB, get, `ls -l`, rm. The client exited 0 by itself, and the SHA-256 of upload and download are identical.
  - **Cross-file-system move:**
    - Setup: a tmpfs mounted on the instance's `mnt/`, holding a 3 MiB `a.bin` (mode 640, `nobody:nogroup`, mtime 2020-01-02 03:04:05) and `tree/sub/f.txt` with the link `tree/link -> sub/f.txt`.
    - WinSCP `mv /mnt/a.bin /a.bin` and `mv /mnt/tree /tree`: exit 0.
    - `a.bin` is on ext4 with the same SHA-256, mode, owner and mtime; the tree and the link are intact; `mnt/` is empty.
  - **Cleanup:**
    - tmpfs unmounted; the admin's SFTP password disabled (`unsyncedNodes: []`, no user file holds a hash, port 24446 closed); the instance deleted.
    - The server-side helper scripts and `/root/mcsm-sftp-dev` and `/root/mcsm-sftp-full` removed.
    - Local copies of the admin and SFTP passwords and the transfer files deleted. WinSCP ran with `/ini=nul`, so no site or host key was stored.

## 10. Third review fixes (design D2, D3, D8–D13, D15)

Decided with the user on 2026-12-16: delete the SFTP quota and the per-user budget, keep the cross-file-system move and fix it, 10 sessions per user, the merge bar of D15, and only the tests named here instead of the full loops. Sections 1–9 describe earlier rounds; where they mention the quota, the budget or 32 sessions, this section replaces them.

The probes are in the session scratchpad: the reviewer's in `review3/probes`, the ones for F10–F12 in `plan10/probes`. Linux runs use a directory of their own, `/root/mcsm-sftp-round3`, with the dependencies copied from `/opt/mcsmanager-test-src`.

- [x] 10.1 Delete the quota (D9; F2, F8).
  - Remove `quota.ts`, its calls in `sftp_handler.ts` and `workspace_fs.ts` (`reserve` / `release`), `quotaOptions`, and `measureWorkspaceBytes()`; restore `checkDiskNow()` to its form at HEAD apart from the bytes in the default value.
  - Remove the quota tests and the harness fields `usage` and `maxSpaceOf`, and the integration case for a stopped instance with a disk limit (the `sftp` count in `docs/integration-test-framework.md` goes back to 17).
  - Finish with the SFTP and `disk_limit_service` tests.
  - Done 2026-12-16. `sftp` integration count is 17 again.
- [x] 10.2 Delete the per-user budget and lower the session limit (D3, D8; F7).
  - Remove `flow_budget.ts`, `userBufferBytes` and `readBytes`; `maxSessionsPerUser` becomes 10.
  - Tests: the 11th session across two instances is refused; a slow session of a user does not block that user's other sessions.
  - Done. Test names: "counts a user's sessions across instances", "a stalled session of a user does not slow down that user's other sessions".
- [x] 10.3 SSH layer limits (D3; F10, F11).
  - `algorithms` with no compression and only elliptic-curve key exchanges.
  - Close on a re-exchange before login, on more than 60 per minute after it, and on one unfinished for 2 minutes. Close after 20 login requests.
  - Tests: a client offering only `zlib`, and one offering only a Diffie-Hellman group, are refused; a second key exchange before login closes the connection; a 50 MiB transfer with a re-exchange in the middle completes; 21 `none` requests close the connection.
  - Done, `unread_output.test.ts`, describe "cost of the SSH handshake".
- [x] 10.4 Input gate and key re-exchange in the scheduler (D3; F1, F12).
  - Pause the raw socket after 64 KiB (before login) or 256 KiB (after it) of input while output is unsent; resume on `drain`.
  - No SFTP request starts while a key exchange is in progress. `EXTENDED` goes through the queue.
  - Tests, each measuring the buffers independently of the gate: floods of login requests, global requests, channel requests and extended requests by a client that does not read; 1,900 reads followed by an unfinished key exchange; a client that reads slowly, about 200 KiB/s, still completes a 20 MiB download.
  - Done, `unread_output.test.ts`. The slow download is 8 MiB at no more than 64 KiB per 20 ms (4 s) instead of 20 MiB at 200 KiB/s, which would take 100 s in every run.
  - Uploads and slow downloads in parallel on one connection with a large window, also with the gate set to 1 byte (Linux probe): 27 runs of 60 MiB, every file intact.
- [x] 10.5 Complete writes (D10; F3). One helper for WRITE and the copy. Tests: an injected short write is completed; a write without progress fails; on Linux as root, a full tmpfs fails the WRITE.
  - Done: "repeats short writes until every byte is written, and fails without progress", "a write that does not fit on the disk fails" (Linux, root).
- [x] 10.6 No effect after the session ended (D2; F6). Tests: revocation while writes wait for the transfer rate, while writes are queued on a handle, and while a MKDIR, OPEN with truncation, and RENAME wait before their effect: nothing changes on disk, and the descriptors are closed.
  - Done, describe "requests waiting when the session ends".
- [x] 10.7 Cross-file-system move (D12; F4, F5). Tests with forced `EXDEV` on every platform and a real tmpfs on Linux as root:
  - a file replaced, and one appended to, during the copy: the move fails, the source has the new version, the target is gone;
  - the same inside a tree: the changed entry stays in the source;
  - a foreign file and a 1,500-level tree moved into the target, then a cancelled move: both survive, and the descriptor count stays below 300 above the baseline.
  - Done in `workspace_fs.test.ts`, also "a rollback keeps a file that replaced the copy". The 1,500-level tree on a real tmpfs was run as a Linux probe, not kept as a test: descriptor peak +6 (+1,502 before), all 1,501 foreign directories and the foreign file survive, the copied file is gone, the source is kept.
- [x] 10.8 Smaller fixes (F9): refuse the second SFTP subsystem; names ending in ` (deleted)` in `fd_path.ts`; `EISDIR` from `link` on Windows falls back to `rename`. One test each.
  - Done, one test each.
- [x] 10.14 Channel packet size (D3; F13, added during implementation). Refuse the SFTP subsystem below 1 KiB. Test: sizes 0 and 1 are refused.
  - Done. Old code on Linux: size 0 never returned to the event loop (killed after 45 s); size 1 used 20.1 s of CPU in 20 s. Now both are refused.
- [x] 10.15 One chunk of input per event loop turn (D3; F14, added during implementation). Test: at most 128 KiB of one connection's input between two turns.
  - Done. Longest event loop block under global request floods: 860 → 50 ms with one session, 2,466 → 304 ms with ten. Upload 137–149 MiB/s and download 126–131 MiB/s before and after.
- [x] 10.9 Tests for the four gates the reviewer could remove unnoticed (D11): `drain` wake-up, retry while ssh2 holds replies, OPENDIR finishing after the session ended, freed channel slot. Then remove each gate of 10.3–10.9 once on Linux, confirm that its test fails, restore it, and record the results here.
  - Results 2026-12-16, Linux, final code: 29 gates removed one at a time, each detected.
    - 27 by the assertion of the test meant for it.
    - The input gate: the run did not end within 4 minutes and was killed; in the earlier runs the flood tests failed by assertion.
    - The channel packet size: the test run failed without naming a test, because the daemon code loops forever inside the test process.
    - A first pass let seven through (`EXTENDED`, `drain` wake-up, wake-up after a key exchange, retry, WRITE and attributes after the session ended, rollback identity). Their tests were rewritten or added.
- [x] 10.10 Test runs. No full loops.
  - Daemon, on Windows and on Linux as root: `vitest run src/service/sftp src/routers/__test__/sftp_router.test.ts src/service/__test__/disk_limit_service.test.ts src/tools/__test__/file_ownership.test.ts`, and the daemon type check on Windows.
  - Integration: the `sftp` suite alone, once, on Linux, holding `/tmp/mcsm-integration.lock`.
  - Not run, because nothing they cover changes in this round: the panel, frontend and common unit tests, the other daemon tests, and the other 14 integration suites. They last passed on 2026-12-13 with section 9 in place.
  - Results 2026-12-16, final code. Because 10.16 changes a function the browser file manager shares, all of `src/tools` and `src/service/__test__`, `file_router.security.test.ts` and the `files` and `security_files` integration suites were added.
    - Linux, root: 378 passed, 2 skipped. Windows: 325 passed, 25 skipped. Daemon type check clean.
    - Integration: `sftp` 17 passed; `files` 14 passed, 1 skipped; `security_files` 11 passed.
    - `sftp_handler.test.ts` failed once on Windows earlier that day (1 of 39 tests). The name of the test was not captured and the cause is unknown; the 9 runs after it and the final run passed.
- [x] 10.11 Probes on Linux, before and after. Pass criteria:
  - login, global, channel and extended request floods, and the unfinished key exchange: at most 32 MiB of growth per connection after garbage collection, and no abort with a 160 MiB heap;
  - 10 stalled sessions of one user: at most 256 MiB;
  - compression and the 8192-bit group refused;
  - the confinement race: nothing outside read or changed.
  - Results 2026-12-16, current code (before → after):
    - retained per connection after garbage collection: login flood 416 MiB in 4 s → 0.8 MiB (connection closed), global flood 432 MiB → 3.9 MiB, extended flood → closed, below 1 MiB;
    - 160 MiB heap: abort → no abort in the three floods;
    - unfinished key exchange: 52 MiB in ssh2's queue → 2 MiB;
    - 10 stalled sessions: 141 MiB held, peak +173 MiB; the 11th login refused;
    - `zlib`, group 14 and group 18 refused; repeated key exchange before login closed;
    - confinement race: 2.77 million swaps, 204,696 operations, 0 outside reads, outside unchanged.
- [x] 10.12 Deploy to the test server per `.local/remote-test-server.md` and check the changed SSH layer with real clients: WinSCP upload, resume, download and move on a tmpfs mount; OpenSSH `sftp -b`, also with `-C` (compression requested) and with a low `RekeyLimit`. Clean up.
  - Results 2026-12-16 (the new `daemon/app.js`; the panel is unchanged and was not replaced):
    - WinSCP 6.7.2 over the public network: 5 MiB uploaded, resumed to 20 MiB (20,971,520 upload bytes in total), downloaded with an identical SHA-256, mkdir, rename, delete, rmdir; `mv` of a file and a tree out of a tmpfs mount, hash, mode, owner and mtime kept.
    - OpenSSH `sftp -b`: plain; `-C` (negotiated `compression: none`); `RekeyLimit=5M` with 60 MiB each way (24 KEXINIT): all exit 0 with identical hashes.
    - Cleaned up: tmpfs unmounted, instance deleted, SFTP password disabled, port 24446 closed, local password copies deleted.
- [x] 10.13 Last independent review, limited to the four kinds of D15. Fix blocking findings with a test each and check only those again; put the rest under "Deferred". Then hand over to the user.
  - Done. One blocking finding (F15, daemon stall), fixed in 10.16; none of the other three kinds. The re-check found a hole in the first fix (absolute links). It was closed the way the reviewer proposed and measured by the author; the reviewer did not look at it again.
- [x] 10.16 Cost of path checks (D3; F15, from the last review). Linear resolver with at most 1,000 components and 40 links, SFTP path limits, at most 10 ms per event loop turn spent on starting requests, and `ENAMETOOLONG` refused. Tests in `unread_output.test.ts` (describe "path checks") and `path_link_check.test.ts`.
  - Longest block: 64 STATs through links 19,967 → 25 ms; absolute link chain 7,761 → 36 ms, 150 ms with ten sessions; the most expensive allowed paths with ten sessions about 230 ms.
  - 1,307,600 random paths: no difference from the previous resolver; the 45,233 existing ones equal to the kernel.
  - Removing one line at a time on Linux: 7 of 8 detected. The eighth, the early exit when a link expands beyond the limit, changes no result, because the step limit refuses the same paths later.

### Deferred

Findings that do not meet the merge bar of D15.

- About 0.2 % of the host keys ssh2 generates cannot be parsed. The daemon parses a key before saving it, so a bad one is generated again at the next sync.
- Reported by the reviewer from reading the code, not demonstrated:
  - a pure download below about 10 KB/s may be closed by the keepalive while its input is paused;
  - a cross-file-system move that takes longer than 30 minutes is ended by the idle timer and rolled back, with the source intact;
  - small queued requests could keep larger input chunks in memory with ssh2's optional native crypto, which is not installed.

## Workflow follow-up

- Commit, archive with `/openspec-archive-change`, and merge `feat/sftp-support` into `master` only on the user's instruction, each on its own.
- Separate change: the browser file manager's own check-then-use window (see proposal, out of scope).
