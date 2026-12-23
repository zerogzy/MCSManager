# Proposal

## Why

A dependency audit (2026-12-23) found that an ordinary user assigned to an instance can crash the daemon with one schedule request: the cron expression is forwarded unchecked to `node-schedule` → `cron-parser` 3.5.0, whose field expansion is unbounded (GHSA-r9w7-75q6-r884, roughly 30 array elements per input byte, a 10 MB body is accepted), and the daemon's own numeric check is a condition that can never be true. No `node-schedule` release uses a fixed `cron-parser`, so the parser has to be replaced. The same audit found two request-path handlers that trust the `Host` header (the panel's per-path cooldown limiter can be bypassed by varying `Host`, and the daemon's multipart gate builds its URL from `ctx.origin`, which also blocks a future Koa 3 upgrade), and a Java runtime download whose `version` (and `name`) are joined into a filesystem path without validation.

## What Changes

- Schedule cron expressions are validated in both the panel (`POST /api/protected_schedule`) and the daemon (`schedule/register`) with one shared rule from `common`: bounded length, exactly six space-separated fields, a per-field character whitelist, a non-wildcard seconds field. The daemon's inert numeric check is removed. Interval schedules keep their numeric check and are also length-bounded.
- **BREAKING** (API only): a cron expression that the frontend never generates and that fails the new rule (for example a 7-field expression, a name like `MON`, or an over-long list) is now rejected with a localized error instead of being passed to the parser.
- The daemon's scheduler library changes from `node-schedule` (and its `cron-parser`/`luxon` tree) to `croner`. Next-run times are pinned by a fixture captured from the old library for every pattern shape the frontend can generate, across several time zones. The one known difference (a fixed-time task inside a daylight-saving gap) is documented and covered by a test.
- At daemon start, a stored schedule whose expression fails the new rule is skipped with a warning log line; the stored file is kept and the daemon keeps starting.
- The panel's per-user per-path cooldown limiter keys on `ctx.path` instead of `ctx.URL.pathname`, so the `Host` header no longer changes the key.
- The daemon's multipart upload gate takes the upload key from `ctx.path` instead of `new URL(ctx.origin + ctx.url)`.
- The Java runtime download validates `name` (a supported distribution) and `version` (a plain numeric version) in the panel and the daemon, and the daemon refuses any resulting directory that is not inside its Java data directory.
- New user-facing errors are added to all 12 language catalogs.

## Capabilities

### New Capabilities
- `java-runtime-downloads`: the daemon-managed Java runtime list and its download-and-install flow (distribution name, version, install directory containment).

### Modified Capabilities
- `instance-schedules`: cron expression validation (shared rule, both ends), scheduler semantics after the library change, and skipping invalid stored schedules at boot; the "numeric check is inert" note goes away.
- `user-authentication`: the per-path cooldown limiter's key is the request path and is independent of the `Host` header.
- `file-management`: the multipart gate's path tail comes from the request path and is independent of the `Host`/`Origin` headers.

## Impact

- Code: `common/src` (new shared cron validator), `daemon/src/service/system_instance_control.ts`, `daemon/src/routers/schedule_router.ts`, `panel/src/app/routers/schedule_router.ts`, `panel/src/app/middleware/limit.ts`, `daemon/src/middlewares/precheck.ts`, `daemon/src/routers/java_manager_router.ts`, `panel/src/app/routers/java_manager_router.ts`, `languages/*.json` (12 files).
- Dependencies (daemon): add `croner`; remove `node-schedule`, `@types/node-schedule` (and with them `cron-parser`, `luxon`, `long-timeout`, `sorted-array-functions`). Clears GHSA-r9w7-75q6-r884 from `npm audit`.
- Tests: daemon unit tests (validator, boot skip, scheduler equivalence fixture, regression with the attack string), panel unit tests (limiter, schedule and Java validation), daemon precheck tests.
- No data migration. Stored schedule files are never rewritten or deleted by this change.
