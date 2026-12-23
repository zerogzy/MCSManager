# Design

## Context

See proposal.md - Why. Current state that shapes the approach:

- Schedules: the panel route `POST /api/protected_schedule` (`ROLE.USER` plus instance ownership) only checks that `time` is a string and forwards it to the daemon's `schedule/register`. The daemon (`system_instance_control.ts`) rejects a seconds field equal to `*`, then runs `isNaN(x) && Number(x) >= 0` over the first three fields, which is never true, then calls `node-schedule`'s `scheduleJob(time, cb)`. `node-schedule` 2.0.0 parses with `cron-parser` 3.5.0 (`parseExpression`), whose field expansion is unbounded; if parsing throws, `scheduleJob` returns `null` and the task is still stored but never fires. Interval tasks use `setInterval(cb, seconds * 1000)`; Node clamps any delay above 2^31-1 ms to 1 ms (verified on Node 26: a 99999999-second interval fired 15 times in 200 ms).
- At boot the daemon loads every stored `TaskConfig` record and calls `registerScheduleJob(config, false)` inside a bare `try {} catch {}`, so failures are silent.
- The frontend generates only two cron shapes: daily cycle `s m h * * <non-empty subset of 1..7, comma-joined>` and specified time `s m h dd MM *` (dayjs values, so `s`,`m` 0-59, `h` 0-23, `dd` 1-31, `MM` 1-12, Sunday is `7`).
- `common/src` is compiled into both panel and daemon bundles, so one validator can serve both ends without a new package.
- The panel's `speedLimit` builds its key from `ctx.URL.pathname`; Koa computes `ctx.URL` from the `Host` header, so `Host: x/1?` yields a different pathname. The daemon's `uploadFileCheckMiddleware` computes the key from `new URL(ctx.origin + ctx.url).pathname`.
- `java_manager/download` builds `fullname = name + "_" + version` and immediately creates `<javaDataDir>/<fullname>` and a storage record `JavaData/<fullname>` before the download URL is even known; neither value is validated.

## Goals / Non-Goals

**Goals:**
- Close the schedule DoS on both ends with a bounded, grammar-level check that never runs an expression parser on unbounded input.
- Replace `node-schedule`/`cron-parser` with a maintained parser whose memory is bounded, keeping next-run times identical for everything the frontend can produce, and make the one unavoidable difference explicit.
- Never let an old stored task stop the daemon or lose user data.
- Remove `Host`/`Origin` from the two request-path computations, and stop path-like Java download parameters.

**Non-Goals:**
- Koa 3 (deferred, see the dependency audit). This change only removes one Koa 3 blocker (`ctx.origin`).
- Supporting intervals longer than about 24.8 days (they never worked: they fired every millisecond). They are rejected instead.
- Changing the frontend schedule dialog or the stored record format.

## Decisions

### 1. One trigger validator in `common`, mapped to i18n keys by each side
`common/src/schedule_trigger.ts` exports a pure function that returns either `null` or `{ key, params }` where `key` is a `TXT_CODE_` catalog key. Panel and daemon call `$t(key, params)` themselves (common has no i18n runtime). The cron grammar is checked in this order so no step is ever proportional to a large input: type → length (≤ 100) → exactly six fields split on a single space → per-field whitelist `^[0-9*,/-]+$` → seconds field not `*` → each comma item is `*`, `*/n`, `a`, `a-b`, `a/n` or `a-b/n` with numbers in the field's range (second/minute 0-59, hour 0-23, day 1-31, month 1-12, weekday 0-7), `a ≤ b` and `n ≥ 1`. Intervals must match `^[0-9]{1,7}$` with value 3..2147483.
- Alternative: let the parser reject bad input. Rejected: the parser is exactly what must not see unbounded input, and the panel does not ship a parser.
- Alternative: validate only in the daemon. Rejected: the panel would still accept and log a 10 MB string, and the user asked for both ends.
- Existing messages are reused where they already fit (`TXT_CODE_ec96e2bf` interval below 3 s, `TXT_CODE_6b77cd52` wildcard seconds); new keys cover the rest.

### 2. `croner` replaces `node-schedule`
`croner` 11 has no dependencies, ships a CommonJS build and types, supports the six-field seconds-first form, treats weekday `0`/`7` as Sunday and ORs day-of-month with day-of-week by default (`legacyMode`/`domAndDow` default), and bounds its own pattern parsing. By default it rejects a numeric start with a step (`a/n`, e.g. `5/20`), which `cron-parser` accepted as `5,25,45` and the trigger rule allows, so the daemon passes `sloppyRanges: true` (the rule already rejects the bare `/n` form that option also allows) and states `domAndDow: false` explicitly; both live in one `SCHEDULE_CRON_OPTIONS` constant used by the scheduler and the fixture test. The daemon creates `new Cron(time, SCHEDULE_CRON_OPTIONS, callback)` and cancels with `stop()`. `taskJobMap` (typed with `schedule.Job`, never used) is removed.
- Alternatives: `cron@5` (depends on `luxon`), `toad-scheduler` (wraps `croner`), keeping `node-schedule` with input checks only (`npm audit` keeps reporting it, upstream has no fixed release), overriding `cron-parser` to 5.x (not possible: `node-schedule` requires `cron-parser/lib/date` and calls `parseExpression`, both gone in 5.x).

### 3. Next-run equivalence is pinned by a fixture captured from the old library
Before removing `node-schedule`, a generator runs `cron-parser` 3.5.0 exactly the way `node-schedule` 2.0.0 does (`parseExpression(spec, { currentDate, tz })` then `next()`), over: every weekday subset of the cycle shape at several times of day (including `02:30:30`, inside spring-forward gaps, and `01:00:00`, inside fall-back overlaps), every day/month of the specified shape at several times, plus extra expressions with both day fields restricted, ranges and steps; for several start instants and the zones `Asia/Shanghai`, `UTC`, `America/New_York`, `Europe/Berlin`, `Australia/Sydney`. The results go into a committed JSON fixture; the generator is committed in the same commit and removed when the dependency goes away. The daemon test then asserts that `croner` produces exactly the fixture's runs.
- Pre-implementation measurement (37,560 sequences of six runs each): every difference sits on the day local time springs forward, for a fixed time inside the skipped hour. `cron-parser` moves such a run forward by the gap length (`02:30:30` → `03:30:30`); `croner` runs at the first valid time after the gap (`03:00:00`, same as Vixie cron). `croner` has no option to reproduce the old behavior. The test therefore asserts the old value for every other run; for a differing run it asserts that croner's run is exactly a forward offset transition in that zone, that the requested local time lies inside the skipped interval, and that the old value equals croner's run plus the requested time's distance into the gap. It also pins the number of such runs in the fixture (206), so a future change on either side fails the test.
- Never-occurring dates: `cron-parser` throws, which made `node-schedule` return `null` (stored, never fires); `croner` returns no next run. The fixture records both as "no runs".

### 4. Boot skips invalid stored tasks with a warning
The boot loop validates each stored record with the shared validator before registering it. On failure (validation or any other registration error) it logs one `warn` line through `$t` with instance, task name and reason, and continues. It never calls `StorageSubsystem.delete`/`store` for that record. The legacy action migration still runs first, unchanged.

### 5. Request paths come from `ctx.path`
- `speedLimit` keys on `ctx.path`. `ctx.path` is the raw path of the request line, independent of headers.
- The multipart gate takes the last non-empty segment of `ctx.path`. For well-formed requests this equals the old result: both keep percent-encoding as sent and both drop the query string. Inputs where they differ cannot carry a live key: the old WHATWG URL normalization resolved `.`/`..` segments and turned `\` into `/`, so for example `/x/KEY/.` used to yield `KEY` and now yields `.` and is refused. Upload routes (`/upload/:key`, `/upload-piece/:id`) match on the same `ctx.path`, so the gate and the router now read the same thing. Tests compare the old and new computations over a table of inputs.

### 6. Java download parameters are whitelisted, and the directory is contained
`name` must be a supported distribution (`zulu`, the only value `getJavaDownloadUrl` handles). `version` must match `^[0-9]{1,3}(\.[0-9]{1,5}){0,3}$`. Both checks run in the panel route and again at the top of the daemon handler, before `addJava`. The daemon additionally resolves the install directory and refuses it unless it is strictly inside `javaDataDir` (defense in depth for future distributions).

## Risks / Trade-offs

- [A task created through the API with a shape the frontend never generates (letters, `?`, seven fields, over 100 characters) is now rejected, and if stored it is skipped at boot] → the skip is logged with the reason, the file is kept, and recreating the task through the UI fixes it.
- [Daylight-saving gap: a fixed-time task inside the skipped hour now fires at the end of the gap instead of the same offset after it, once a year, only in zones with daylight saving] → pinned by test and documented in the spec; zones without daylight saving (for example Asia/Shanghai) are fully identical.
- [Intervals above about 24.8 days are now rejected] → they previously fired every millisecond, so no working configuration is lost.
- [`ctx.path` keeps raw characters that a client sends unencoded, where the URL parser used to percent-encode them] → upload keys are generated hex strings, so no live key contains such characters.

## Migration Plan

No data migration. Deploy panel and daemon together as usual; a newer daemon with an older panel still validates on its own. Rollback is a plain revert: stored records are never rewritten by this change.
