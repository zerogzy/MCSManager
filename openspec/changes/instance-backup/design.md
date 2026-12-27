# Design

## Context

See proposal.md for motivation. Constraints that shape the approach:

- The daemon owns instance files and runs schedules, also while the panel is offline. So backups run on the daemon, and the daemon needs the storage settings on disk.
- The panel waits 6 seconds for a daemon answer by default (`panel/src/app/service/remote_command.ts:36`), and there is no push channel to the browser except the terminal. Everything longer must start in the background and be polled.
- Instance state is in memory only. `BUSY` plus `asynchronousTask` already block start, delete, reinstall and file management changes. `instance.info` is rebuilt when a process exits, so it cannot carry backup state.
- `daemon/lib` holds bundled binaries. Self-update replaces only `app.js`, so an updated node has no new binary.
- Instance processes inherit the daemon's `process.env` (`daemon/src/entity/instance/instance.ts`, `generateEnv`).

Measurements quoted below were made on 2026-12-26 on the Linux test server with restic 0.20.0 and the user's rustfs over the LAN, unless marked "from source" (read in the restic or project source, not executed).

## Goals / Non-Goals

**Goals:**

- One place in the daemon that starts restic, and one queue that decides when.
- Every rule that protects data (scope, link checks, unfinished restore, retention order) is enforced in the daemon. The panel adds permissions, the frontend adds explanations.
- No new npm dependency.

**Non-Goals:**

- S3 storages that need virtual-host addressing or a region other than `us-east-1`. Only rustfs is tested.
- TLS certificates the system does not trust.
- Limits for CPU or upload rate. The runner lowers the process priority; more is added only if measurements on a real game server call for it.
- Verification on Windows. The feature is not disabled there; problems are recorded in `docs/maintenance/windows-known-issues.md`.

## Decisions

### D1. restic as the engine, one unencrypted repository per instance

restic gives deduplication, complete restore points, in-place restore with deletion, and progress output. The repository lives at `<bucket>/<folder>/<instanceId>/` and is used with `--insecure-no-password`.

- One repository per instance keeps usage, limit, locks and deletion independent. The cost is no deduplication between instances.
- Alternatives: archives per backup (every backup stores everything again), kopia or rclone (a second state store, or no restore points). Encryption was rejected by the user: the storage is their own, and a lost password would lose all backups.

Fixed arguments: `--host mcsmanager` and `--group-by host` (so a changed scope or a recreated container still finds the previous backup), `--cache-dir data/BackupCache`, `-o s3.bucket-lookup=path`, `--pack-size 4`, `--json` where supported.

### D2. Reclaim everything at once, with 4 MiB packs

The user wants the smallest possible storage use, so every deletion runs `forget <ids> --prune --max-unused 0`. The cost was measured with a 1.5 GiB instance that adds 140 MiB per day and keeps 7 backups:

| Setting | Time per deletion | Downloaded / uploaded | Occupied |
| --- | --- | --- | --- |
| default packs (16 MiB), `--max-unused 0` | 34–46 s | 640–730 / 630–715 MiB | 2361 MiB |
| default packs, `--max-unused 5%` (steady state) | 16–19 s | 200–280 / 190–280 MiB | 2481 MiB |
| **4 MiB packs, `--max-unused 0`** | **22–25 s** | **180–235 / 170–225 MiB** | **2361 MiB** |

4 MiB packs cost four times as many objects (509 instead of 164 here), which is no problem for the storage.

### D3. A small S3 client in the daemon

restic cannot delete a repository (only the snapshots; 608 bytes of `config` and `keys` remain), cannot report leftovers of failed backups, and takes 820 seconds to give up on an unreachable storage. The daemon therefore gets a client of about 150 lines (SigV4 with `node:crypto`, `fetch`) with three calls: `ListObjectsV2`, `DeleteObjects`, and a one-key list as connection test with a 3-second limit. It is used for the connection test, the occupied space, and removing everything of an instance (when the instance is deleted, all backups are cleared, or the last backup is deleted). It deletes `snapshots/`, `index/`, `data/` and then the rest, so an interrupted deletion never leaves a backup in the list whose data is gone. Alternative: `@aws-sdk/client-s3`, which adds a large dependency tree to the bundle for three calls.

`restic init` creates a missing bucket (from source, `internal/backend/s3/s3.go:231`), so the connection test always runs before it.

### D4. Backup commands

Each run uses the physical workspace path as the working directory, and stores paths relative to it, so a moved workspace does not matter.

- Whole workspace: `backup .` with one `--exclude <absolute escaped path>` per excluded item.
- Selected items: `backup --files-from-raw -` with NUL-separated relative paths on stdin. `--files-from-verbatim` breaks on names with a line break.
- One tag carries the operation ID, the trigger and the scope as base64url JSON (restic splits tags at commas). The snapshot's own `paths` and `excludes` are absolute, so they would be wrong after the workspace moved. The tag is one process argument, which Linux limits to 128 KiB; a scope whose tag exceeds 100 KiB is refused.
- For "selected items" the tag holds only the items that existed. Otherwise a later restore in the default mode would delete an item that was created after the backup.

Success is decided by the exit code only. In 8 backups of a directory that changed constantly, stderr contained up to 5 `lstat … no such file` errors while the exit code was 0. Exit code 3 means that a file could not be read and that restic still made a snapshot. The daemon then repeats the backup once; on a second code 3 it removes both snapshots and reports the file named in the last error line. Scope items that do not exist are filtered out first, because restic also answers them with code 3.

restic refuses to make an empty snapshot. An empty or missing workspace, or one with every file excluded, is therefore reported as "selected files do not exist".

Exit code 11 (repository locked) removes the lock and repeats the command once: this node is the only user of the repository and runs one task at a time.

Before each run every scope item is checked component by component with `lstat`: a link in the middle is refused, and the backup fails with the reason "a file could not be read" and the item. Measured: restic does read the target when a selected path passes through a link, while a link found inside a folder is stored as a link.

### D5. Restore commands

Always into the current workspace, so unchanged data is not transferred again.

| Case | Arguments |
| --- | --- |
| Whole backup, scope "whole workspace" | `--exclude <item>` per excluded item |
| Whole backup, scope "selected" | `--include <item>` per scope item |
| Selected items | `--include <item>` each, plus `--include '!<item>'` for each excluded item below them |
| Default mode | additionally `--delete` |

- `--include` and `--exclude` cannot be combined (restic refuses), but a negated include has the same effect and was verified, as were the three cases above.
- Patterns are anchored with `/`, and `\ * ? [` are escaped (on Windows, where a backslash separates folders, only `[` as `[[]`). With escaping, all 19 difficult names tested were restored exactly; without it 5 were wrong. `--include-file` is not used: it fails for a trailing space, `$` and line breaks.
- 3000 `--include` arguments worked. The daemon refuses a selection above 1 MiB of arguments and asks to select folders instead.
- Selected items are looked up in the backup with `ls` first. An item the backup does not contain would otherwise be deleted by the default mode.
- Before writing, the parents of every restored item are checked with `lstat`; a link is refused. Measured: restoring one deep file through a linked parent writes outside, while restoring whole folders replaces the link.
- If a folder is replaced by a link while restic is writing, restic does write outside (3 of 3 tries). This needs someone who can create links in the workspace during a restore. The panel offers no such way at that time: the instance is stopped, file management and extraction are blocked by `BUSY`, and SFTP refuses to create links. Shell access to the node is outside this boundary.

### D6. One queue per node, one task per instance

`BackupService` holds a first-come queue with one worker. Tasks are backup, restore, delete, purge (all data of an instance). It checks the storage first, runs `unlock --remove-all` when the previous task on that repository ended abnormally, then starts restic.

- A restore takes `BUSY` and `asynchronousTask` when it is accepted, so all existing checks apply. Its `stop` does nothing, so kill and the generic stop cannot end it.
- A backup keeps the instance state unchanged, because it also runs while the instance runs. Reinstall, update, workspace change and delete ask `backupService.isActive(instanceId)`.
- `restic --retry-lock` is not used for waiting: after an 87-second deletion a waiting backup started only 50 seconds later. The queue makes locks irrelevant.
- `ls` and `snapshots` run with `--no-lock` outside the queue, at most 2 at a time. They work while a deletion runs (measured).

### D7. Runner

`spawn` with an argument array, no shell. The environment is an explicit list (`PATH`, `HOME`, temp and cache directory, `RESTIC_PROGRESS_FPS`, `AWS_*`), so neither do instance processes see the keys nor does restic pick up foreign variables. stdout is parsed line by line; stderr is kept up to 64 KiB. Progress is any change in the counters of the JSON status or of the prune text lines (`x / y packs repacked`, one per second when `RESTIC_PROGRESS_FPS` is set). Five minutes without a change: `SIGINT`, 10 seconds later `SIGKILL`. `SIGINT` ends restic within 0.2 seconds and leaves no lock (measured). The existing `ProcessWrapper` is not used, since it mixes both streams and hides the exit code.

The error class is derived from the exit code, the connection test and known texts. The original text goes to the node log after the keys are masked.

### D8. State on the node

One JSON file per instance, `data/InstanceBackup/<instanceId>.json`: scope, kept number, limit, storage location, list of backups, occupied bytes, leftover flag, last failure, unfinished restore, the locations that hold data of the instance, and the running operation (kind, operation ID, process ID).

- Separate from `InstanceConfig`, because administrators send that object as a whole through `instance/update`, it is returned by every list call, and a `null` in it prevents the instance from loading. The file still uses `StorageSubsystem`, so its fields have non-null defaults.
- The limit is stored as 0 when unset and means "the default in code"; the API never accepts 0.
- The storage is the truth and the file is a cache. After each task, on the first access after a start, and on "refresh", the daemon compares it with `snapshots --json`. A snapshot with the operation ID of an interrupted backup is removed; an unknown complete one is added, with trigger and scope taken from its tag.
- The location (bucket and folder) is part of the file. When it differs from the current settings, the list is rebuilt from the new location. This also covers changing the bucket back.

### D9. Unfinished restore

The mark is written to disk before restic starts and removed after success, so a crash cannot lose it. A connection test directly before keeps an unreachable storage from setting it. It stores the covered area as include and exclude lists. A later restore A covers B when each include of B lies in an include of A, and each exclude of A that lies in B is also excluded in B.

Start is refused at one place, `AbsStartCommand.exec`, which all start paths use (manual, batch, schedule, auto start, auto restart). `DockerTakeoverCommand` is exempt because it only attaches to a running container, and its failure would stop the loop for all others. Restart checks before stopping anything.

### D10. Order of retention and limit

Check "occupied ≥ limit" → back up → delete the oldest beyond N → measure the occupied space. Deleting first would lose a backup when the new one fails. Estimating first would refuse every backup of an instance whose steady state is just below the limit. If the deletion fails, the backup still counts as successful; the surplus entry stays visible and the next task deletes it.

### D11. Deleting an instance

Removing the data can take longer than 6 seconds, so the panel drives two steps:

1. `instance/delete` answers with three lists: `instances` (removed now, those without data in the storage), `purging`, and `refused` with a reason code.
2. For `purging`, the daemon holds the instance `BUSY` and removes everything below its folder. The panel polls every 3 seconds and then sends `instance/delete` again, which now removes the instance; only then does the panel clear assignments and write the log.

If the panel or the daemon stops in between, the instance still exists and can be deleted again. Alternative: the daemon removes the instance by itself, which would leave stale user assignments when the panel misses the result. An older panel ignores the new lists and needs a second click.

### D12. Settings, distribution and secret

- Panel fields in `SystemConfig`: `backupS3Endpoint`, `backupS3Bucket`, `backupS3Prefix`, `backupS3AccessKey`, `backupS3SecretKey`, `allowUserBackup` (default `false`). The five storage fields are written only by their own route, so saving another tab cannot clear them. Reads blank the secret and add `backupS3SecretSet`. `config_diff` also masks access keys.
- Push: event `backup/storage`, full replacement, on `authenticated`, after saving, and with the retry pattern of `panel/src/app/service/sftp/sync.ts`. It does not use `info/setting`, where empty means "unchanged".
- Node: `data/BackupStorage/storage.json`, mode 0600.
- Test: event `backup/storage_test` with the values from the form, or without values for the stored ones.

### D13. Interfaces

Daemon events under `backup/`: `status`, `settings`, `create`, `cancel`, `list_files`, `restore`, `delete`, `clear`, `dismiss`, `purge_status`, `summary`, `storage`, `storage_test`, `component_download`. Starting calls answer at once. `settings`, `restore` and `delete` also return what the operation log needs (the settings before and after, the time of the backup). `summary` tells the delete dialogs for a list of instances how many backups each has in the configured storage and whether data remains elsewhere.

Panel routes for the storage and the summary are under `/api/backup` (administrators only). Panel routes under `/api/protected_backup` follow `schedule_router`: ownership check in `router.use` from the query, `ROLE.USER`, validators, `speedLimit(3)` for writes, and `speedLimit(0.1)` without the session limit for `status`. The rules "may use backups" and "may pick files" are two pure functions, like `canViewInstanceTrend`. Changing the limit, `clear` and `component_download` need `ROLE.ADMIN`.

`status` answers everything the page needs in one call: storage, component, task with progress and queue position, list, occupied space, settings, last failure, unfinished restore. The page polls it every 3 seconds. The connection test result is cached for 5 seconds per node.

Reasons travel as codes; the frontend holds the texts. The daemon reports the feature `instance-backup`, and `RemoteService` caches `supportsBackup` like `supportsTrend`.

Failures of a backup are stored. Failures of a restore or deletion are kept in memory and returned by `status` until the next task, because the page only has to answer the user who just started it.

The flags `restoring`, `restoreUnfinished` and `deleting` (the backups of the instance are being removed, see D11) are added to the five places that build instance data by hand (four in `Instance_router.ts`, one in `stream_router.ts`) through one helper, and to the user list in `instance_service.ts`.

### D14. Schedules

`common/src/schedule_trigger.ts` gets a second function that validates actions and the 10-minute rule, used by panel and daemon. For cron triggers it requires single numbers for second and minute, which the editor always produces and which limits them to once an hour.

The `backup` action calls a function that never throws, waits for the end, and records failures itself. An instance that is still stopping or starting is waited for, at most 10 minutes (then the backup is skipped), because the `stop` action does not wait for the process and "stop, backup, start" is the recommended order. After waiting, the chain continues only if the instance still is the same object in `InstanceSubsystem`. Tasks with a backup get a "running" flag, so a new firing cannot start the server in the middle of the previous "stop, backup, start".

### D15. The restic binary

`daemon/src/service/backup/restic_release.json` holds the version and, per platform, the upstream file name and two SHA-256 values (archive and binary). Two consumers:

- `scripts/fetch-restic.mjs --out <dir> --platform <list>`: used by `release.yml`, `test.yml`, `daemon.dockerfile`, `install-dependents.bat` and developers. It also copies the license text, which is kept in the repository.
- The daemon at start, and when it notices that the file is gone while it runs: if `lib/restic_<os>_<arch>` is missing or does not match the hash, it downloads the upstream file from the restic release on GitHub in the background (three attempts, because about half of the connections from the test server to GitHub failed on 2026-12-26), verifies it, extracts it with the bundled 7z, verifies the result, sets the mode, and moves it into place.

Checked on the test server: the bundled 7z extracts the upstream `.bz2` to the expected binary; the archive is 12.6 MB, the binary 39 MB; the download took 2.4 seconds. Linux and Windows packages get only their own binaries. The binary is not part of `checkDependencies()`, which would stop the daemon. Alternative: putting it into the update packages, which would make them ten times larger and force all platforms on every node.

A new restic version needs a security reason, a new version line and new hashes; nodes replace the binary at the next start.

### D16. Shutdown and start

Shutdown stops the queue, sends `SIGINT` to restic, waits up to 10 seconds and then kills it, in both exit paths of `app.ts`. At start, if a state file contains a running operation, the daemon kills that process when its command line (`/proc/<pid>/cmdline`) is really the restic binary. An interrupted backup becomes a failure; an interrupted restore is already marked.

### D17. Frontend

- Route `/instances/terminal/backup`, card `InstanceBackup`, default layout entry, and a layout migration. Without the migration the page is empty on panels with a saved layout.
- A new `FilePicker` component with an injected data source, used for the scope (existing file list endpoint) and for browsing a backup. `useFileManager` clears the selection on each navigation and is bound to its own endpoints, so it is not reused.
- A small wrapper for "disabled button with a reason": tooltip on hover, and on touch devices a message on tap.
- The start buttons in `Terminal.vue`, `Shortcut.vue` and `InstanceLine.vue` are hidden today when unavailable. For the two backup states they become disabled with the reason.
- The delete dialogs ask for the number of backups and the storage state when they open.
- The instance list follows instances that are being deleted (every 5 seconds) and refreshes when one is gone or was kept.
- Editing a schedule deletes the old one first, so the editor checks the permission, the node and the 10-minute minimum before that. Without a storage the backup action cannot be newly chosen, but an existing schedule that has it can still be saved.
- The backup table has eight rows per page and always takes the height of a full page, so the card keeps its size with few or no backups.
- The results of the connection test are one `message` with a fixed key at the top of the page, not a table: test and save leave nothing on the page. A pure function turns the results of all nodes into one sentence.
- On a phone the backup table shows trigger and size below the time, so the buttons need no sideways scrolling.

### D18. Tests

Unit tests in the daemon run the real restic against a repository in a temporary directory, so they need no storage. The integration suite `backup` starts a pinned rustfs container and follows the skip rule of the Docker suite (Linux with Docker). CI never uses the user's test bucket. A missing restic binary fails the tests instead of skipping them.

## Risks / Trade-offs

- [Any program that runs as the daemon's user can read the storage key and the unencrypted backups of all nodes; this includes instances without Docker and without a run-as user] → Accepted by the user. The settings page advises a separate bucket and key; `docs/backup.md` explains it.
- [Between panel and node the key travels in plain text when the node has no TLS] → The same is true for the node key today; `docs/backup.md` says so.
- [When a node is lost, its instance IDs are lost, and the panel cannot restore the backups elsewhere] → Accepted by the user. `docs/backup.md` describes a manual restore with restic.
- [Copying a node's data directory to a second node makes two daemons use one repository] → Documented as unsupported.
- [Files are copied one after another while a server runs, so files that belong together can come from different moments] → Accepted by the user; "stop, backup, start" in a schedule avoids it.
- [First backup of 1.5 GiB used up to 454 MiB of memory] → One task per node, lower priority. Memory with several million files is unknown.
- [Damaged data in the storage can break several backups, since they share data] → Restore reports it as unfinished; an administrator can clear all backups and start again.
- [On Windows, locked files may make every backup of a running server fail, and restic cannot be interrupted, only killed] → Recorded as a known issue.
- [The daemon does not run as root and the workspace holds files of another user] → Measured on 2026-12-26 on Linux as uid 12345 with files of uid 23456, in both modes: readable foreign files are backed up. A restore that has to change one of them, or to write into a foreign folder, fails and leaves the "restore unfinished" mark, so it is never reported as complete; the page shows "unknown error" and the node log has the details. Foreign files that no longer exist are restored with the daemon's user as owner.
- [Load on a running server] → Measured on 2026-12-26 on the test server (6 cores, storage in the LAN) while a Cuberite server ran: 512 MiB of new data took 22 s with 22 MB/s upload on average (50 at most), restic used 27 % of one core on average (86 % at most) and 288 MiB of memory at most; the server stayed at 20 ticks per second.
- [An instance deletion waits in the node queue behind a long backup] → The list shows it as being deleted; the wait has no time limit.

## Migration Plan

1. Release as usual. Existing instances get the defaults; nothing runs until an administrator configures the storage.
2. Updating only the panel: old nodes show "node must be upgraded" on the backup page.
3. Updating only a node: it fetches restic at start; without network access it runs without backups.
4. Rollback: older versions ignore the new data directories. A schedule with a `backup` action still loads and skips that action (from source, `system_instance_control.ts`). An unfinished-restore mark is not enforced by older versions.
