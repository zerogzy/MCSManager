# Tasks

"Daemon suite", "panel suite" and "common suite" mean `npm test` and `npm run typecheck` in that module (`cd <module> && npm test && npm run typecheck`); "frontend suite" means `npm run type-check && npm run lint -- --max-warnings 0 && npm test` in `frontend`. "Docker and lifecycle suites" are the two real-Docker suites of the `mcsmanager-test` skill, run on Linux. "Component tests" means `sudo daemon/native/hide-hardware/test.sh` on Linux, added in 1.1. New UI text goes to `zh_CN.json` and `en_US.json` as described in AGENTS.md §7 and §11.2. Pushing a branch, starting a GitHub workflow and publishing a release need the user's consent each time.

## 1. Component: build and programs

- [x] 1.1 Create `daemon/native/hide-hardware/` with the license, the reduced kernel type header, the pinned build container and libraries (design D2), a component that only prints its version, and `test.sh`. Verify: two builds in different directories give the same hash, the file is static and runs on Debian 13, and the daemon suite passes.
- [x] 1.2 Add the shared parts: container lookup for both cgroup name forms, the single map (design D3), attaching with four copies depending on the preemption mode (design D5), pinning. Verify with component tests for both name forms, an unregistered neighbour, reuse of pins by a second process, and the choice of copies for `none`, `voluntary`, `full`, `lazy` and an unreadable mode; then the daemon suite.
- [x] 1.3 Add the programs for `sysinfo`, `sched_getaffinity`, `statfs` and `fstatfs` in 64 and 32 bit, with the core mask, the load and the changed `mem_unit`. Verify with component tests in both widths, including a 12 GB limit seen from 32 bit and cores pinned to 2 and 3; then the daemon suite.
- [x] 1.4 Add the rewriting of `/proc/<pid>/{status,stat,statm}`: cores, swap, resident memory with swapped pages and capped at the limit. Verify with component tests: byte-by-byte reads, a process above the limit, digits growing, values equal in all three files, output of `ps` and `top` parses; then the daemon suite.
- [x] 1.5 Add `smaps_rollup`, `oom_score` and `/proc/uptime`, and the refused files (`smaps`, `numa_maps`, `pagemap`, `softnet_stat`, `/proc/net/stat/*`, `rps_cpus`, `xps_cpus`). Verify with component tests that a registered process sees the replaced values or a refusal and an unregistered one sees neither; then the daemon suite.
- [x] 1.6 Add the network queue counts, the refused `ethtool -l` query and the core binding check with the real mask. Verify with component tests (`ip -d link`, `ethtool -l`, `taskset` to a shown, a hidden and a missing core, pinned set 2 and 3); then the daemon suite.
- [x] 1.7 Add the single request limit (design D6). Verify with component tests: the largest request equals the limit, requests below it and address space reservations pass, no limit means no restriction; then the daemon suite.
- [x] 1.8 Add the line protocol, `register`, `update`, `unregister`, `list`, `sweep`, and the writing of older map versions (design D3). Verify with component tests for malformed lines, invalid IDs and numbers, end of stdin, and two versions side by side; then the daemon suite.
- [x] 1.9 Add `check` without attaching and the self-test inside `prepare` (design D8). Verify with component tests that a deliberately left out program makes the self-test fail with the reason `kernel` and leaves no pins, and that a kernel in lockdown is reported as `lockdown` (simulated); then the daemon suite.

## 2. Component: delivery

- [x] 2.1 Split `BackupComponent` into a reusable base and the restic part, without changing behaviour. Verify that the existing component tests pass unchanged, and the daemon suite.
- [x] 2.2 Add `component_release.json`, the hiding component on top of the base with the hourly retry, and the hash check before every launch. Verify with unit tests against a local HTTP server (success, unreachable, altered file deleted and never executed, wrong version replaced, not downloaded on an unsupported platform) and the daemon suite.
- [x] 2.3 Add `scripts/fetch-hide-hardware.mjs` including the mode that records a locally built file, and the check that changed sources need a new version. Verify that a changed hash exits non-zero and leaves no file, that the version check fails and passes as intended, and the daemon suite.
- [x] 2.4 Add the workflow `hide-hardware.yml` that builds and publishes the component without making it the latest release, and skip its tags in `release.yml` and `docker.yml`. Verify with `actionlint` and a dry run of the publishing step, then the daemon suite.
- [x] 2.5 Add the component and its license to the Linux packages in `release.yml`, to the license section of `README.md` and to `docs/build-production.md` and the `mcsmanager-build` skill. Verify by running the packaging steps locally: contents match the release-artifacts spec, the update package still rejects `lib/`; then the daemon suite.

## 3. Daemon: service

- [x] 3.1 Add the cheap support checks with reason codes and the stored result of `check` (design D8). Verify with unit tests for every code, for the order, and for a new kernel release that repeats the check; then the daemon suite.
- [x] 3.2 Add the child process client: requests with time limit, restart with growing delay, clean end with the daemon. Verify with unit tests using a fake component (crash, silence, garbage output) and the daemon suite.
- [x] 3.3 Add the calculation of cores, core numbers and used memory from the instance settings and the cgroup files (design D4, D6). Verify with unit tests: 150% gives 2, pinned cores, limit above the machine, only one limit set, `swapcached`, usage above the limit, a cgroup that still reports `max`; then the daemon suite.
- [x] 3.4 Add the text of all replaced files with fixed line lengths and counters that never run backwards. Verify with unit tests on recorded host files (compressed swap device removed, swap entries 0, length never shrinks over 1000 random refreshes) and the daemon suite.
- [x] 3.5 Add the state directory: own tmpfs with fixed size and inode count, shared CPU folders, writing in place. Verify with unit tests, and on Linux as root that a reader running during 10,000 writes never sees a truncated file or a moved line; then the daemon suite.
- [x] 3.6 Add the allow list, the constant with Docker's defaults, administrator mounts and the longer list for devices (design D4). Verify with unit tests on a recorded directory tree, including an unknown entry, a mount onto `/proc/meminfo` and one onto `/sys/fs/cgroup`; then the daemon suite.
- [x] 3.7 Join the parts in the service: prepare, register, refresh spread over the second, unregister, list of instances that are not hidden, state for the node. Verify with unit tests using the fake component, including one failing instance next to a working one, and the daemon suite.

## 4. Daemon: integration

- [x] 4.1 Add the hiding to container creation with the wait of at most 10 seconds and the repeat without hiding, and the cleanup in `onStop` (design D7). Verify with unit tests for each failing step, for an error that is not caused by the hiding, and that nothing is printed to the terminal; then the daemon suite and the Docker and lifecycle suites.
- [x] 4.2 Add the start of the service before instances load, the reconciliation with running containers, the wait before `autoStart`, and the removal of pins when nothing uses them. Verify on Linux: restart the daemon with a running hidden instance, end a container while the daemon is stopped, switch off with and without running instances; then the daemon suite and the Docker and lifecycle suites.
- [x] 4.3 Add `hideHostHardware` to the config and the node interfaces, `docker.showHostHardware` to the instance settings and shared types, and the feature name (design D10). Verify with unit tests (default off, missing values, regular user's value ignored, turning on starts the preparation) and the daemon, panel and common suites.
- [x] 4.4 Correct the memory figures in `docker_stats.ts` (design D11). Verify with unit tests on recorded statistics for cgroup v1 and v2, without a limit, with a limit above the machine and for a hidden instance; then the daemon suite.
- [x] 4.5 Check which capabilities the panel can grant let an instance undo or bypass the hiding, and record the list for the text in 6.2. Verify by trying each of them in a hidden container on Linux; add the result to `design.md`, then run the daemon suite.

## 5. Reduced Docker settings for regular users

- [x] 5.1 Add the allow list function in `common` and use it in `GET /api/instance`, `getInstancesByUuid` and `stream/detail` (design D12). Verify with unit tests per place and role, that the shared list has exactly six fields, and the common, panel and daemon suites.
- [x] 5.2 Check the pages of a regular user and the saving of settings by an administrator against the reduced data. Verify with an integration test that an administrator's save keeps every Docker setting and a regular user's change of the environment keeps the rest; then `cd common && npm test` and the Docker and lifecycle suites.

## 6. Frontend

- [x] 6.1 Add the switch to the node settings with the reasons for every code, for a node without the feature, and for "on but unsupported" (design D13). Verify with component tests for each case and the frontend suite.
- [x] 6.2 Add the switch to the instance settings: hidden in the template editor and for other instance types, greyed out with a reason for a node that is off or unsupported and for privileged instances, and the text for the capabilities of 4.5. Verify with component tests for each case and the frontend suite.
- [x] 6.3 Add the entry on the node card with the number and names of instances that are not hidden. Verify with component tests that it is absent when the switch is off or everything works, and the frontend suite.
- [x] 6.4 Run `npm run build-only && npm run test:smoke` in `frontend` and look at the three places in a desktop and a phone width, next to the approved mock-up. Verify that no text is cut off, then run the frontend suite.

## 7. Leak tests

- [x] 7.1 Add the scan as an automatic test against a real daemon and container: known host numbers in every readable file under `/proc` and `/sys`, 64 and 32 bit system calls, the common commands, Java 8 to 25, and Docker's own default mask list. Verify that it passes with hiding and fails when any single file, mask or program is left out; then the daemon suite.
- [x] 7.2 Add the tests over time: 24 starts with an unlucky refresh, concurrent readers with at least 500,000 reads per place in each preemption mode the kernel allows, a daemon restart and a killed component meanwhile. Verify that no real value is returned; then the daemon suite.
- [x] 7.3 Add the software check: Minecraft servers on Java 8, 17, 21 and 25, 32-bit SteamCMD, MongoDB 8, MySQL 8, Redis, .NET 8, Node.js 26, with and without pinned cores. Verify that each starts, does its work and reports the shown memory and cores; then the daemon suite.
- [x] 7.4 Add the CI job that builds the component from the checked-out sources and runs 7.1, 7.2 and the quick part of 7.3 as root. Verify with a run on a pushed branch that it passes, tests really ran instead of being skipped, and it ends within 30 minutes; then the daemon suite.
- [x] 7.5 Add the workflow with virtual machines on Debian 13 and Ubuntu 24.04 that differ only in memory, cores or swap space, and compare everything readable (design D14). Verify that no difference is related to the three and that a leak put in on purpose is found; then the daemon suite.

## 8. Release preparation and integration

- [x] 8.1 Write `docs/hide-host-hardware.md`: what is hidden and what is not, supported systems, reasons and what to do, `-Xms` above the limit, tools without data, the kernel log line, untested cases, removal by hand; link it from `README.md`. Verify that each command in it works as written, then run the daemon suite.
- [x] 8.2 Publish the first component version, record its hash, and check that the update source still points at the last MCSManager release. Verify that `fetch-hide-hardware.mjs` gets the published file and that no release or image build started; then the daemon suite.
- [x] 8.3 Deploy to the test server as described in `.local/remote-test-server.md`. Verify there: a node updated in place downloads the component, the switch works from the browser as administrator, a regular user sees none of it, a real Minecraft instance runs hidden for several hours, automatic start after a restart of the service, and the measured cost per file open and memory request with and without hidden instances; then the daemon suite.
- [x] 8.4 Run all suites with the `mcsmanager-test` skill. Verify that all pass and report the counts.

## Workflow follow-up

- Remind the user that a restart of the test server itself, needed to see the start after a reboot, is theirs to approve.
- Archive the change after the user has accepted it.
