# Tasks

## 1. Spike: `node:sqlite` in the production bundle

- [x] 1.1 Add a throwaway daemon module that opens a `node:sqlite` file database, creates the design's `samples` table, inserts 43,200 rows for one instance and runs a bucketed `GROUP BY` and a `LAG` gap query. Build the daemon with `BUNDLE=1` and run the bundle on the Linux test server with `/opt/mcsmanager/node/bin/node` (v26.14.0). Verify that the module loads with no flags. Record any stability warning, the file size, and the query times in design.md §1. Remove the throwaway module afterwards. If loading fails, switch design.md §1 to the JSONL fallback before starting group 2.

## 2. Daemon: storage and collection

- [x] 2.1 Add the trend store (`daemon/src/service/instance_trend/`). It opens `data/InstanceTrend/trend.db` in WAL mode and creates the `samples` and `meta` tables. It writes `recording_started_at` once, upserts rows, and loads an instance's newest row. On a corrupt or unwritable file it renames the file to `trend.db.corrupt-<ts>` and logs the error; if the store still cannot open, it disables itself without throwing. Verify with unit tests (fresh open, reopen keeps `recording_started_at`, upsert on duplicate minute, corrupt-file recovery) and `cd daemon && npm test`.
- [x] 2.2 Add the minute aggregator and the traffic counter rules from design.md §2: same container delta clamped at 0, new container takes its counter as is, missing network block gives `NULL` traffic and keeps the previous counters, and after a restart the previous counters are reloaded from the newest stored row. `seconds` is the real time between readings, or 60 for a new container. Verify with unit tests for each rule, including the spec scenarios (5,000→5,005 MB gives 5 MB; container A at 5,000 MB then B at 30 MB gives 30 MB; 12 MB advanced while the daemon was down is kept) and `cd daemon && npm test`.
- [x] 2.3 Feed `DockerStatsTask.updateStats` samples (container id, CPU, memory bytes, limit and percent, cumulative rx/tx or `undefined`) into the collector. Add the daemon-wide minute-boundary timer that writes all due rows in one transaction, and close the timer and database on daemon exit. Live `instance.info` behavior stays unchanged. Verify with unit tests: samples within one minute give one row with averaged CPU and memory; a stopped instance writes nothing; accumulators are cleared after flush. Then run `cd daemon && npm test`.
- [x] 2.4 Add pruning of rows older than 30 days at start-up and hourly. Verify with a unit test using fake timers, where a 31-day-old row is removed and a 29-day-old row is kept, and `cd daemon && npm test`.
- [x] 2.5 Delete the instance's rows in `InstanceSubsystem.removeInstance`, with or without file removal. Verify with a unit test (rows gone after delete, other instances untouched) and `cd daemon && npm test`.

## 3. Daemon: query and capability

- [x] 3.1 Add `daemon/src/routers/instance_trend_router.ts` with event `instance_trend/query`. It validates its input (integers, `from < to`, within 30 days, `to` clamped to now, bucket in {1, 5, 30, 120}, at most 2,000 buckets) and returns `buckets` (summed traffic, averaged CPU and memory, `seconds`), `stoppedPeriods` for gaps over 2 minutes (counting the row just before `from`), `recordingSince` and `networkMode`. Register the router. Verify with unit tests for each validation error, bucket aggregation, a 1-minute gap that is not reported, a 20-minute gap that is reported, and `recordingSince` using the instance creation time. Then run `cd daemon && npm test`.
- [x] 3.2 Add `features: ["instance-trend"]` to the `info/overview` response, and disable it when the store is disabled. Verify with a unit test and `cd daemon && npm test`.
- [x] 3.3 Because `docker_stats.ts` changed, run the daemon suite and the Docker and instance lifecycle suites on the test server, following the `mcsmanager-test` skill. Verify that all pass with the same counts as the baseline in `.local/remote-test-server.md` plus the new tests.

## 4. Panel

- [x] 4.1 Add `SystemConfig.allowUserInstanceTrend` (default `false`), accept it in `PUT /overview/setting`, and add `canViewInstanceTrend(user)`, which returns true for an administrator or when the flag is on. Verify with unit tests for admin, user with the flag off, and user with the flag on, and `cd panel && npm test`.
- [x] 4.2 Cache `supportsTrend` on `RemoteService`: after each successful `auth`, request `info/overview` once and read `features`; clear the value on disconnect. Verify with unit tests (capable node, old node without `features`, reset on disconnect) and `cd panel && npm test`.
- [x] 4.3 Add `GET /api/protected_instance/trend` (behind the router's existing ownership middleware). It applies `canViewInstanceTrend`, validates `from`, `to` and `bucket`, refuses nodes without `supportsTrend`, and forwards to `instance_trend/query`. Verify with unit tests for the 403 paths and validation errors, and `cd panel && npm test`.
- [x] 4.4 Add administrator-only `GET /api/service/instance_trend_list` with the two-step merged pagination from design.md §6. It returns entries ordered by node, then status, then name, with `daemonId`, `nodeName`, `supportsTrend` and instance detail, and leaves offline nodes out. Page size defaults to 10 and allows 20 and 50. Verify with unit tests for slice mapping (the spec case: node A with 12, node B with 5, page 2 of 10 gives A's last 2 and B's 5), an offline node left out of entries and total, a timed-out node left out, node order matching the node management page, and filters. Then run `cd panel && npm test`.
- [x] 4.5 Add the named layout migrations (`overview-instance-trend-card`, `overview-instance-trend-page`) with `panel/data/layout_migrations.json`. `setFrontendLayoutConfig` marks all migrations applied. Add both cards to the default layout. Verify with unit tests (saved layout gains the card once, a removed card is not re-added, a fresh default contains it, a reset layout contains it) and `cd panel && npm test`.
- [x] 4.6 Add integration suite `common/test/integration/suites/instance_trend.test.ts` and register it in `run.mjs`. Read `docs/integration-test-framework.md` first. The suite covers: an admin reads history; an assigned user is refused with 403 while the flag is off and allowed while it is on; a non-owner is refused with 403; the list endpoint is refused with 403 for a user; deleting the instance leaves no history. Verify that `cd common && npm run test:integration` passes.

## 5. Frontend: shared pieces

- [x] 5.1 Add `frontend/src/tools/trendFormat.ts` (decimal units, B/s below 1 KB/s, then KB/s, MB/s and GB/s, per-tick labels with their own unit, byte totals). Verify with unit tests for the spec's unit scenario (500 B/s, 1.50 KB/s, 2.50 MB/s, 3.20 GB/s) and tick labels, then run `cd frontend && npm run type-check && npm test`.
- [x] 5.2 Add API service definitions for both endpoints and a `useInstanceTrend` hook. The hook chooses the bucket from the visible span (≤6 h: 1 minute, ≤24 h: 5, ≤7 d: 30, otherwise 120) and computes the summary numbers from the range response. Verify with unit tests for bucket selection and summary computation, then run `cd frontend && npm run type-check && npm test`.
- [x] 5.3 Add the `useTrendViewport` composable. It provides wheel zoom around the pointer, a 15-minute minimum and the selected range as maximum, and drag panning bounded by 30 days ago and now. Dragging past the range moves the range, switches to custom, and switches back to the matching preset at the current time; charts showing the whole range follow it. Double-click resets the view. Limit events drive the notices. Verify with unit tests for every rule in the spec's zoom and panning scenarios, then run `cd frontend && npm run type-check && npm test`.

## 6. Frontend: Instance Trends list card

- [x] 6.1 Add `InstanceTrendList.vue` and register it in `LAYOUT_CARD_TYPES` and the add-card pool. It uses `a-table` with fixed columns (name with ellipsis and tooltip, status, type, CPU, memory, current speed, node, action) and `a-pagination` like `InstanceList.vue` (default 10; options 10, 20, 50). It provides a status filter, a name search and a node select defaulting to all nodes. Non-Docker rows show "not supported", outdated nodes show "node version too old, please upgrade", and offline nodes are absent. A 5-second refresh pauses while the tab is hidden. Add i18n keys. Verify with component tests (columns, a truncated long name, disabled rows, pagination) and run `cd frontend && npm run type-check && npm run lint -- --max-warnings 0 && npm test && npm run build-only && npm run test:smoke`.

## 7. Frontend: trend page

- [x] 7.1 Add route `/overview/instance_trend` and the `InstanceTrend` card. The card has a header (back, name, status), presets defaulting to 6 hours, and an `a-range-picker` with `show-time`, `disabledDate` / `disabledTime` for the 30-day bound and the future, no clear button, and confirm to apply. Add the four summary numbers. Add i18n keys. Verify with component tests (default 6 hours, greyed dates, cancel changes nothing, confirm applies, summary follows the range), then run `cd frontend && npm run type-check && npm run lint -- --max-warnings 0 && npm test && npm run build-only && npm run test:smoke`.
- [x] 7.2 Add the four ECharts charts. They use time axes and smooth monotone lines without peaks. Traffic is cumulative from the range start, and traffic and speed axes put a unit on every tick. The CPU axis tops out at the configured limit, or the visible maximum rounded up to a multiple of 100; the memory axis is fixed at 0–100%. Grey "not running" bands come with dotted bridges and a flat traffic line. The area before recording began is blank and labelled "no record before this". The host network message replaces traffic and speed. The node offline state replaces the charts. Hover is per chart. Add i18n keys. Verify with component tests on the generated ECharts options for each rule, then run `cd frontend && npm run type-check && npm run lint -- --max-warnings 0 && npm test && npm run build-only && npm run test:smoke`.
- [x] 7.3 Wire `useTrendViewport` into the charts. Zoomed charts make their own debounced fetches. Add the limit notice pill (top centre, about 0.7 s) and the once-a-minute auto-refresh, skipped for custom ranges, zoomed charts and drags. Verify with component tests (zooming one chart leaves the others unchanged, the notice at a limit, the switch to custom and back, no refresh while zoomed), then run `cd frontend && npm run type-check && npm run lint -- --max-warnings 0 && npm test && npm run build-only && npm run test:smoke`.

## 8. Integration, documentation and deployment check

- [x] 8.1 Fill the new keys in the other language catalogs under `languages/` following the project convention, and run `npm run sort-lang-keys`. Verify that every catalog is valid JSON and the frontend tests pass.
- [x] 8.2 Document the new runtime files (`daemon/data/InstanceTrend/`, `panel/data/layout_migrations.json`) in the data-layout section of `.agents/skills/mcsmanager-build/SKILL.md` and `docs/build-production.md`. Verify that both mention the files and that the description of what each file holds matches design.md.
- [x] 8.3 Run every suite in one pass with the `mcsmanager-test` skill (common, daemon, panel, frontend, frontend type-check and lint, the frontend built-bundle smoke test, integration). Verify that all pass, and report the counts.
- [x] 8.4 Build with `BUNDLE=1` and deploy to the test server following `.local/remote-test-server.md`, keeping the server's Linux `daemon/lib`. With a real Docker instance, check that:
  - one row is written per minute;
  - restarting the instance gives correct traffic, with no negative value or spike;
  - restarting the daemon while the container runs loses no traffic and shows no grey band;
  - a `host` network instance shows the message;
  - the list, the trend page, zoom, pan, the custom range and the auto-refresh work in a browser;
  - an existing saved layout gains the card once.

  Report what was observed.

## Workflow follow-up

- After review and the checks above, archive the change with the `openspec-archive-change` skill, so the specs are synced into `openspec/specs/`.
