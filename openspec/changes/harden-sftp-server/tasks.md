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

## Workflow follow-up

- Archive with `/openspec-archive-change` after review; merging `feat/sftp-support` into `master` only on the user's instruction.
