# Tasks

## 1. Shared schedule trigger validator

- [x] 1.1 Add `common/src/schedule_trigger.ts` (type, interval 3..2147483 as `^[0-9]{1,7}$`, cron length ≤ 100, six single-space fields, field whitelist, seconds not `*`, per-item grammar and field ranges) and export it from `common/src/index.ts`; verify with a common unit test that covers every frontend shape, each rejection branch, and a multi-hundred-kilobyte `*,*,…` string rejected in under 50 ms (`cd common && npm test`, PowerShell)
- [x] 1.2 Add the new `TXT_CODE_schedule_trigger.*` keys to all 12 `languages/*.json` files with matching placeholders; verify with a test or script that every key exists in all 12 files

## 2. Daemon schedule validation and boot behavior

- [x] 2.1 Call the shared validator at the start of `registerScheduleJob` (map the result through `$t`), remove the inert `isNaN(...) && ... >= 0` loop, and keep the existing duplicate/limit checks; verify with daemon tests: valid frontend shapes register, invalid shapes and interval > 2147483 s throw without storing or starting a timer (`cd daemon && npm test`)
- [x] 2.2 Make the boot loop log one localized warning per invalid stored task and continue, never deleting or rewriting the record; verify with a daemon test that seeds valid and invalid `TaskConfig` files, re-imports the subsystem, and asserts registered tasks, the warning, and byte-identical skipped files
- [x] 2.3 Add the regression test with the expansion attack string: rejected at validation, heap growth bounded (measured with `process.memoryUsage().heapUsed` around the call, after `global.gc` when available), nothing stored

## 3. Scheduler library replacement

- [x] 3.1 With `node-schedule` still installed, add the fixture generator and commit the generated next-run fixture (zones, start instants, expression set per design.md §3), plus a daemon test that checks the fixture against `croner` (known daylight-saving gap runs asserted separately); verify `cd daemon && npm test`
- [x] 3.2 Replace `node-schedule` with `croner` in `system_instance_control.ts` (`new Cron`, `stop()`), remove the unused `taskJobMap`, remove `node-schedule` and `@types/node-schedule` from `daemon/package.json`, remove the generator; verify `npm ci` under strict allow-scripts, `npm ls cron-parser node-schedule` empty, daemon tests and type check pass, and `npm audit` no longer lists GHSA-r9w7-75q6-r884

## 4. Panel schedule validation

- [x] 4.1 Validate `type`/`time` in `POST /api/protected_schedule` with the shared validator before forwarding; verify with a panel unit test that invalid triggers are rejected with the localized message and the remote request is never sent (`cd panel && npm test`)

## 5. Request paths

- [x] 5.1 Key `speedLimit` on `ctx.path`; verify with a panel test that a repeat request with a different `Host` (including `evil/x?`) inside the window is rejected
- [x] 5.2 Take the multipart upload key from `ctx.path` in `daemon/src/middlewares/precheck.ts`; verify with a daemon test comparing old and new key extraction over plain, query-string, trailing-slash, encoded-character and missing-`Origin` inputs, and that a live key passes while an unknown key is refused

## 6. Java runtime download parameters

- [x] 6.1 Validate `name` (supported distribution) and `version` (`^[0-9]{1,3}(\.[0-9]{1,5}){0,3}$`) in the panel route and in the daemon handler before any directory or record is created, and add the daemon containment check for the install directory; verify with panel and daemon tests that path-like values are rejected and nothing is created under the Java data directory

## 7. Integration checks

- [ ] 7.1 Run the full gate: type checks, root `npm run lint -- --max-warnings 0`, four unit suites (common in PowerShell), frontend `build-only` + `test:smoke`, `cd common && npm run test:integration:build`; verify all exit 0

## Workflow follow-up

- Archive the change (sync deltas into `openspec/specs/`) after the gate passes.
