# Tasks

"Daemon suite", "panel suite" and "common suite" mean `npm test` and `npm run typecheck` in that module; "frontend suite" means `npm run type-check && npm run lint -- --max-warnings 0 && npm test` in `frontend`. New UI text goes to `zh_CN.json` and `en_US.json` as described in AGENTS.md §7 and §11.2.

## 1. Backup component (restic)

- [x] 1.1 Add `daemon/src/service/backup/restic_release.json` (version 0.20.0; per platform linux x64, linux arm64, win32 x64: upstream file, archive SHA-256, binary SHA-256), the restic license text, and `scripts/fetch-restic.mjs` (`--out`, `--platform`), which downloads, verifies, extracts, verifies again and sets the mode (design D15). Verify: it fetches all three platforms into an empty directory, a changed hash makes it exit non-zero and leaves no file, and `cd daemon && npm test` passes.
- [x] 1.2 Use the script in `release.yml` (each package only its own OS), `test.yml`, `daemon.dockerfile`, `install-dependents.bat` and `DEVELOPMENT.md`; add the restic line to the license section of `README.md` and to the prerequisites in `common/test/integration/run.mjs`. Verify: the package layout steps run locally on a `production-code` build give the files required by the release-artifacts spec, the update package script still rejects `lib/`, and `cd common && npm test` passes.
- [x] 1.3 Add the daemon's component service: path constant, hash check at start, background download with the bundled 7z, state `ok | downloading | missing`, manual retry; never blocks or stops the start (backup-storage spec "Backup Component on the Node"). Verify with unit tests against a local HTTP server (success, unreachable, altered file is deleted and never executed, wrong version is replaced) and the daemon suite.

## 2. Daemon: storage access

- [x] 2.1 Add the S3 client (design D3): signed `ListObjectsV2` with paging, `DeleteObjects` in batches of 1000, connection test with a 3-second limit and the results `ok | unreachable | denied | noBucket`. Verify with unit tests against a local HTTP server (signature of a known example, paging, batches, each result, time limit) and the daemon suite.
- [x] 2.2 Add the storage settings store `data/BackupStorage/storage.json` (mode 0600, full replacement, empty means not configured) and the events `backup/storage` and `backup/storage_test`. Verify with unit tests (replace, clear, reload after restart, file mode on Linux, keys absent from log output) and the daemon suite.
- [x] 2.3 Add the restic runner (design D7): explicit environment, line parsing for JSON and prune output, progress detection, 5-minute stall limit, cancel, stderr limit, error classes, key masking, lower priority. Verify with unit tests using the real binary on a temporary repository plus a fake binary for stall, cancel and error classes; one test starts an instance and checks that its environment has no key. Run the daemon suite.

## 3. Daemon: backups

- [x] 3.1 Add the per-instance state store (design D8) with the helper that lists scope, kept number and limit including defaults, and remove the file when the instance is deleted. Verify with unit tests (defaults, limit 0 means 50 GB, damaged file, survives a restart) and the daemon suite.
- [x] 3.2 Add path validation for scope items, selections and browse folders: relative, inside the workspace, no link in the middle, not dropped but refused; refuse the global instance and `/`. Add pattern escaping. Verify with unit tests for every scenario of "Scope and Selection Path Safety" and the 19 names from the measurement, and the daemon suite.
- [x] 3.3 Add the node queue (design D6): first come first served, one worker, one task per instance, position, cancel while queued, separate limit for browsing. Verify with unit tests for the scenarios of "One Task at a Time" and the daemon suite.
- [x] 3.4 Add the backup task (design D4, D10): limit check, scope to arguments, exit code rules with one retry, snapshot removal on failure, retention, reclaiming, occupied space, last failure. Verify with real-restic unit tests on a temporary repository for the scenarios of "Backup Content", "Backup Scope", "Backup Success and Failure", "Retention", "Storage Limit" and "Space Reclamation", and the daemon suite.
- [x] 3.5 Add deleting one backup, clearing all, and rebuilding the list from the storage (missing entry added, interrupted one removed, changed location). Verify with unit tests, including a bucket change and back, and the daemon suite.
- [x] 3.6 Add browsing with paging of 100 entries. Verify with unit tests (nested folders, special names, second page, while a deletion runs) and the daemon suite.

## 4. Daemon: restore and instance rules

- [x] 4.1 Add the restore task (design D5): preconditions including the container check, `BUSY` and task slot from acceptance to the end, parent link check, nested instance check, argument table, both modes. Verify with real-restic unit tests for every scenario of "Restore Preconditions", "Restore Content and Modes" and "Restore Stays Inside the Workspace", and the daemon suite.
- [x] 4.2 Add the unfinished-restore mark (design D9): written before restic starts, coverage rule, dismiss. Refuse start in `AbsStartCommand.exec` (exempt `DockerTakeoverCommand`), restart, update, reinstall and new backups. Verify with unit tests for every scenario of "Unfinished Restore" and the daemon suite.
- [x] 4.3 Make kill and the generic task stop leave a restore running; refuse a workspace change, update, reinstall and delete during a task. Verify with unit tests for the modified instance-management scenarios and the daemon suite.
- [x] 4.4 Add the flags `restoring` and `restoreUnfinished` to the five places that build instance data, through one helper, with the shared type in `common/global.d.ts`. Verify with a unit test per place and the daemon and common suites.
- [x] 4.5 Change `instance/delete` to the three lists `instances`, `purging`, `refused`, add the purge task and `backup/purge_status` (design D11). Verify with unit tests for the scenarios of "Instance Creation and Deletion", including an instance without data while the storage is down, and the daemon suite.
- [x] 4.6 Add the shutdown step in both exit paths and the start recovery (design D16). Verify on Linux with a test that kills the daemon process during a backup and during a restore, then the daemon suite.
- [x] 4.7 Add the `backup/*` router and the feature `instance-backup`. Verify with unit tests for validation errors and for starting calls answering before the task ends, and the daemon suite.
- [x] 4.8 Because instance commands and `Instance_router.ts` changed, run the Docker and instance lifecycle suites from the `mcsmanager-test` skill on Linux. Verify that the counts equal the baseline plus the new tests.
- [x] 4.9 Check restored ownership when the daemon does not run as root: on Linux, back up and restore as an ordinary user a workspace with files of that user and of another user, in both modes. Verify that the files stay usable for the instance process or that the restore reports the failure; record the result in design.md under Risks, and run the daemon suite.

## 5. Schedules

- [x] 5.1 Add the shared validation of schedule actions and the 10-minute rule to `common/src/schedule_trigger.ts`. Verify with unit tests for the interval, cron and unknown-action scenarios, and the common suite.
- [x] 5.2 Add the `backup` action to the daemon: wait for the end, never throw, skip rules, 1-hour queue limit, no overlapping firing, check that the instance still exists. Verify with unit tests with fake timers for every new scenario of "Schedule Action Execution" and the daemon suite.
- [x] 5.3 Validate actions, node support and permission in `schedule_router.ts` of the panel. Verify with unit tests (unknown action, old node, regular user with the switch off) and the panel suite.

## 6. Panel

- [x] 6.1 Add the settings fields and their own read and write route with validation, blank secret with `backupS3SecretSet`, clearing, and masking of access keys in `config_diff`; blank the secret in `GET /overview/setting` too. Verify with unit tests for "Storage Settings", "Secret Key Protection" and "Changing or Clearing the Storage", and the panel suite.
- [x] 6.2 Add the push to nodes with retry, the per-node test result, and `supportsBackup`. Verify with unit tests (on connect, on save, retry, offline node, old node) and the panel suite.
- [x] 6.3 Add the access functions and the `/protected_backup` router with speed limits and codes for offline and old nodes. Verify with unit tests for every scenario of "Backup Access Control" and "Global Node Instance Is Excluded", and the panel suite.
- [x] 6.4 Add the two-step deletion with background polling; clear assignments and write the log only after the instance is really removed; pass `refused` on. Verify with unit tests (success, storage down, old daemon without the lists) and the panel suite.
- [x] 6.5 Add the operation log types in the panel and the frontend (types and display rules). Verify with unit tests for "Backup Audit Logging", and the panel and frontend suites.
- [x] 6.6 Add the backup page to the default layout and a layout migration, and pass the flags through `instance_service.ts`. Verify with unit tests (saved layout gains the page once, a fresh default has it) and the panel suite.

## 7. Frontend

- [x] 7.1 Add the disabled-button-with-reason wrapper (hover, tap on touch devices), the API definitions, and the reason texts by code. Verify with component tests that every reason code has a text, and the frontend suite.
- [x] 7.2 Add `FilePicker` with an injected data source: folders, paging, selection across folders, "only show selected". Verify with component tests and the frontend suite.
- [x] 7.3 Add the backup page: list, storage bar, task progress, queue, failure line, unfinished-restore banner, unavailable states, polling, and the entry behind file management. Use `.local/backup-discussion/backup-ui-mockup-v7-4c1e.html` as the visual reference, without its yellow "files not read" mark. Verify with component tests for "Unavailable States", "Failure Reporting" and the disabled reasons, and the frontend suite.
- [x] 7.4 Add the settings dialog (scope, kept number with the notice, limit for administrators, clear all). Verify with component tests for both roles and for disabled file management, and the frontend suite.
- [x] 7.5 Add browsing and restoring: selection, whole restore, mode, confirmations with "current files are not backed up automatically" and the disk limit warning. Verify with component tests and the frontend suite.
- [x] 7.6 Show the restore states on the terminal page, the instance cards, the node table and the user list; skip marked instances in batch start with a message. Verify with component tests for the four places and the frontend suite.
- [x] 7.7 Change both delete dialogs: number of backups, storage state, what stays in the bucket, instances that cannot be deleted, "being deleted" in the list. Verify with component tests and the frontend suite.
- [x] 7.8 Add the settings tab "Backup": form, switch, test, save with the result per node, confirmation on bucket or folder change, clear. Verify with component tests and the frontend suite.
- [x] 7.9 Add the `backup` schedule action with the disabled states and the 10-minute hint, and show the action order in the schedule list. Verify with component tests and the frontend suite.
- [x] 7.10 Run `npm run build-only && npm run test:smoke` in `frontend` and look at all pages in a desktop and a phone width. Verify that no text is cut off and the page fits, then run the frontend suite.

## 8. Integration and documentation

- [x] 8.1 Add the integration suite `backup` with a pinned rustfs container (read `docs/integration-test-framework.md` first): configure storage, back up, browse, restore whole and partial, retention, unfinished restore blocks start, delete an instance with the storage up and down, access rules, keys absent from logs. Register it in `run.mjs` with the Docker skip rule. Verify with `cd common && npm run test:integration` on Linux, and check that the CI job stays below its 30-minute limit.
- [x] 8.2 Write `docs/backup.md` (setup, rules, consequences of the shared key and of missing encryption, manual restore with restic when a node is lost, unsupported cases), and add the new data directories to `docs/build-production.md` and the `mcsmanager-build` skill, and the Windows notes to `docs/maintenance/windows-known-issues.md`. Verify that the manual restore commands work as written against a test repository, and that `cd common && npm test` passes.
- [x] 8.3 Run all suites with the `mcsmanager-test` skill. Verify that all pass and report the counts.
- [x] 8.4 Ask the user before this step. Deploy to the test server following `.local/remote-test-server.md`, put only the Linux restic into its `daemon/lib`, and use the test storage from `.local/s3-test-server.md`. Check in a browser: configure, back up a running instance, restore, storage unreachable, node restart during a restore, scheduled "stop, backup, start", delete an instance; remove the restic binary once and check the download. Record the load on a running game server during a backup. Empty the test bucket afterwards and report what was observed; `cd daemon && npm test` still passes.
- [x] 8.5 Build the daemon image for amd64 (the user dropped the arm64 check on 2026-12-27) and in it run `restic version`, one backup and one restore. Verify that all succeed and note the change in image size (about 73 MB for the two Linux binaries); `cd daemon && npm test` still passes.

## Workflow follow-up

- After review and the checks above, archive the change with the `openspec-archive-change` skill.
- When the whole feature is finished, remind the user to revoke the test S3 key, and remove it from `.local/s3-test-server.md`.
