# Design

## Context

See proposal.md for motivation and specs/instance-resource-trends/spec.md for the required behavior. The current state that shapes the approach:

- `DockerStatsTask` (`daemon/src/entity/commands/task/docker_stats.ts`) is a per-instance lifecycle task, registered only for Docker instances. While the instance runs, it calls the Docker stats API every 4 seconds and writes CPU, memory, cumulative network counters and rates into `instance.info`. Its CPU value uses 100 = one core: on the test server, 1, 2 and 4 busy loops in a container read 104%, 196% and 393%. It keeps nothing after the instance stops.
- Docker reports no `networks` block for containers in `host` network mode. This was confirmed on the test server: a bridge container reports `eth0`, a host container reports none.
- Each MCSManager start creates a new container (`AutoRemove: true`), so the container id identifies one run, and cumulative counters restart from zero with each new container. A daemon restart does not stop Docker containers: soft shutdown skips Docker by default, and the daemon re-attaches them on boot. The daemon was back on its port in about 1.3 s on the test server.
- The daemon routes socket events through `routerApp`. Events starting with `instance` already pass a middleware that rejects unknown `instanceUuid`s.
- The panel has no stored copy of node instances. Listings are fetched live from each daemon through `instance/select`, which filters, sorts by status and name, and paginates in memory. The existing all-nodes listing pages each node separately.
- Layouts are stored in `panel/data/layout.json`. Upgrades add missing pages only when `versionChange` fires, and never add cards inside an existing page.
- The frontend already depends on ECharts (`useOverviewChart.ts`) and ant-design-vue. The application instance list uses `a-pagination` (`InstanceList.vue:685`).
- Project-wide Node 26. Locally, `node:sqlite` on v26.3.0 created, wrote and read an in-memory table (SQLite 3.53.1). It has not yet been tried inside the webpack bundle or on the server.

## Goals / Non-Goals

**Goals:**
- Reuse the 4-second samples the daemon already takes, with no extra Docker API calls.
- Keep the history next to the instance (on its daemon), so it survives panel restarts and is deleted with the instance.
- Keep every query bounded: a fixed bucket set, a 30-day window and a maximum number of buckets per response.
- Put the access decision in one panel function, so opening the feature to regular users later is a configuration change.

**Non-Goals:**
- Host-process (non-Docker) instances, peak values, Mbps display, export or download of history, and alerts.
- A settings-page toggle and a regular-user entry point. The flag ships now; its UI ships with the user entry later (see Decisions).
- Configurable retention.
- Back-filling history from before this feature was installed.

## Decisions

### 1. Storage: one SQLite database per daemon, via `node:sqlite`

File `daemon/data/InstanceTrend/trend.db`, opened once at daemon start with WAL journal mode. Schema:

- `samples(instance_uuid TEXT, ts INTEGER, seconds INTEGER, cpu REAL, mem_pct REAL, mem_bytes REAL, mem_limit REAL, rx INTEGER NULL, tx INTEGER NULL, rx_total INTEGER NULL, tx_total INTEGER NULL, container_id TEXT, PRIMARY KEY (instance_uuid, ts)) WITHOUT ROWID`
  - `ts`: minute start, UTC epoch ms.
  - `rx` / `tx`: bytes in that minute. `NULL` means unknown, for example in host network mode.
  - `*_total` and `container_id`: the counter readings the delta was computed from.
  - `seconds`: time between those readings, used for speed.
- `meta(key TEXT PRIMARY KEY, value TEXT)`, holding `recording_started_at`, which is written the first time the store opens.

Alternatives:
- Panel-side storage: lost when the panel is down, and every sample would cross the network.
- Daily JSONL files, the pattern `operation_logger` uses: no new engine, but bucketing, gap detection and pruning would be hand-written and slow over 30 days.
- A third-party SQLite package: adds a native dependency.

Because of the Linux/Windows binary split, a spike task (tasks §1) first proves that `node:sqlite` loads under `BUNDLE=1` webpack output on the server. It also records whether Node prints a stability warning and measures disk use for 43,200 rows. If the spike fails, the fallback is daily JSONL with the same service interface.

Spike result (2026-12-11, test server, Node v26.14.0, SQLite 3.54.1, `BUNDLE=1` build):

- Webpack keeps `node:sqlite` as an external built-in (`require("node:sqlite")`), and the bundle loads it with no flags. No stability warning is printed.
- 43,200 rows for one instance (with a few 1-minute gaps and one 21-minute gap) insert in one transaction in about 50 to 65 ms.
- A 30-day query in 120-minute buckets returns 361 buckets in about 12 ms. The `LAG` gap query finds the 21-minute gap and ignores the 1-minute gaps, in about 17 ms.
- File size after a checkpoint: 8.4 MB with the full 64-character container id, 5.8 MB with Docker's 12-character short id. The store therefore keeps the short id (first 12 characters), which is enough to tell two runs of one instance apart. Expect about 6 MB per Docker instance at full retention.
- Bucket alignment must use `ts - (ts % ?)`: JavaScript numbers bind as REAL, so `(ts / ?) * ?` does not truncate.

### 2. Collection: an in-memory minute aggregator fed by `DockerStatsTask`

`DockerStatsTask.updateStats` passes each sample to the collector:

- container id;
- CPU;
- memory bytes, limit and percent;
- cumulative rx/tx, or `undefined` when Docker gives no network block.

The collector keeps one accumulator per instance (sums, count, latest counters). A single daemon-wide timer fires at each minute boundary and writes one row per instance with samples in the closing minute, all rows in one transaction, then clears those accumulators. Entries exist only for instances that sampled during the minute, so the map stays bounded. The timer and the database close on daemon exit.

Traffic rule (spec "Traffic From Cumulative Counters"): the collector remembers the last stored `{container_id, rx_total, tx_total, ts}` per instance. When that is missing from memory, for example after a daemon restart, it loads it from the instance's newest row. Then:

- Same container id: `rx = rx_total_now - rx_total_prev`, clamped at 0.
- Different container id: `rx = rx_total_now`.
- No network block: `rx = NULL`, and the remembered counters stay unchanged.
- `seconds` is the time between the two counter readings, or 60 when the container changed.
- No stored counters at all (the instance's first row): if this daemon started the container after recording began (`instance.startTimestamp >= recording_started_at`), the counter is taken as is, like a new container. Otherwise the container was already running before recording began, for example when the feature is first installed while containers run, and was re-attached. Its counter then holds traffic from before recording, so it only sets the baseline and that row records 0. This keeps the first row from showing months of earlier traffic as one minute.

The reloaded reading time is the end of the stored minute (`ts + 60 s`), because rows do not store the exact reading time.

Why not a separate sampling loop: the task already makes the only Docker call needed. A second loop would double the Docker API load and could disagree with the live numbers.

### 3. Query: SQL bucketing, gaps, and recording start, all in the daemon

New router file `daemon/src/routers/instance_trend_router.ts`, event `instance_trend/query` with `{instanceUuid, from, to, bucketMinutes}`. The `instance` prefix means the existing middleware already rejects unknown instances. Validation:

- integers;
- `from < to`;
- `from >= now - 30 days`, with `to` clamped to now;
- `bucketMinutes` ∈ {1, 5, 30, 120};
- at most 2,000 buckets.

Response:

- `buckets`: `[{t, minutes, rx, tx, seconds, cpu, mem}]`. Traffic is summed, CPU and memory are averaged over rows, and buckets are aligned to UTC multiples of the bucket size.
- `stoppedPeriods`: `[{from, to}]` for gaps over 2 minutes between consecutive rows, including the row just before `from`. This uses a `LAG` window over the minute rows.
- `recordingSince`: `max(meta.recording_started_at, instance.config.createDatetime)`.
- `networkMode`: from the instance config.

The frontend picks the bucket from the visible span: up to 6 h uses 1 minute, up to 24 h 5 minutes, up to 7 d 30 minutes, otherwise 120 minutes. That keeps every chart at about 360 to 720 points.

Why gaps are computed in the daemon: at 30- or 120-minute buckets, short gaps disappear inside buckets. Only the minute rows can tell a 3-minute stop from a 1-minute daemon restart.

### 4. Retention and deletion

- Pruning: `DELETE FROM samples WHERE ts < now - 30d` runs at start-up and hourly. There is no `VACUUM`, because freed pages are reused and the file settles at its steady-state size.
- Deletion: `InstanceSubsystem.removeInstance` calls `trendStore.deleteInstance(uuid)` after the configuration is removed.

### 5. Capability flag

- Daemon: `info/overview` adds `features: ["instance-trend"]`, an array so later features can reuse it.
- Panel: after each successful node `auth`, the panel calls `info/overview` once and caches `supportsTrend` on the `RemoteService`. The cache is cleared on disconnect.

Why not compare version numbers: this fork does not follow upstream version numbering. Also, an unknown socket event gets no reply and would only fail after the request timeout.

### 6. Panel endpoints and access rule

- History: `GET /api/protected_instance/trend?daemonId&uuid&from&to&bucket` on `instance_operate_router.ts`.
  - The router's existing ownership middleware runs first; administrators pass it implicitly.
  - The route then calls `canViewInstanceTrend(user)`: administrator, or `systemConfig.allowUserInstanceTrend === true`. Otherwise it returns 403.
  - It validates the numbers, refuses nodes without `supportsTrend`, and forwards the request.
  - This is the only access check. Route meta and card permissions in the frontend are display only.
- List: `GET /api/service/instance_trend_list?daemonId=all|<id>&page&page_size&status&instance_name`, administrator-only, in `daemon_router.ts`. For all nodes it works in two steps:
  1. Ask each online node for its filtered count. `instance/select` with `pageSize: 1` returns `maxPage`, which equals the count.
  2. Map the requested global slice onto node order, and fetch only the overlapping slices: at most two daemon pages per node, of the requested page size.

  The response has `page`, `pageSize`, `total`, `maxPage` and `data`. Each entry in `data` holds `daemonId`, `nodeName`, `supportsTrend` and the instance detail. Node order follows the order on the node management page (confirmed in discussion); the implementation reads it from the same source that page uses. Nodes that are offline, or that time out during a request, are left out of that response.
- Offline nodes: the panel keeps no instance list for a node, so it cannot list an offline node's instances. The list leaves offline nodes out entirely, with no notice (confirmed in discussion).
- Setting: `SystemConfig.allowUserInstanceTrend = false`, accepted by `PUT /overview/setting`. This change adds no toggle to the settings page: with no regular-user entry point yet, the toggle would have no visible effect. The toggle and the user entry ship together later.

### 7. Frontend

- Charts use ECharts (existing dependency), one instance per chart, with no `echarts.connect`, so hover stays per chart.
  - Line series use `smooth` with `smoothMonotone: 'x'`, so curves never overshoot the data.
  - Time axis.
  - `markArea` draws the grey "not running" bands.
  - Each line has a second, dotted series across stopped periods.
  - A `graphic` element labels the "no record before this" area.
  - Axis label formatters put the unit on every tick of the traffic and speed axes.
- Zoom and pan use a custom composable, `useTrendViewport`, rather than ECharts `dataZoom`. It handles wheel, drag and double-click on the chart element and sets `xAxis.min/max`. `dataZoom` cannot pan past the loaded data, cannot move the page's selected range, and cannot report hitting a limit, and all three are in the spec. A zoomed chart refetches its own buckets, debounced by about 250 ms.
- Data comes from `useInstanceTrend` for the page range, which also feeds the summary numbers, plus per-chart fetches while a chart is zoomed. The page auto-refreshes once a minute under the spec's conditions.
- Formatting lives in a new `frontend/src/tools/trendFormat.ts` (rate, bytes, per-tick labels; decimal units). The terminal page's formatter is left untouched.
- The time range control is `a-radio-group` for the presets plus `a-range-picker` with `show-time`, `disabledDate` / `disabledTime` for the 30-day bound and the future, `allowClear: false`, and confirm-to-apply.
- Limit notices are a small pill at the top centre of the chart, shown for about 0.7 s, as agreed on the mockup.
- List card `InstanceTrendList`:
  - `a-table` with fixed columns and `ellipsis`, which gives the full-name tooltip.
  - `a-pagination` as in `InstanceList.vue`, default 10, with 10/20/50 options.
  - Status filter, name search and node select, defaulting to all nodes.
  - A 5-second refresh that pauses while the browser tab is hidden.
- Trend page: route `/overview/instance_trend` (child of `/overview`, administrator route meta for now). Card `InstanceTrend` reads `daemonId` and `instanceId` from the query string. Both cards are registered in `LAYOUT_CARD_TYPES`, and the list card also in the add-card pool.

### 8. Layout migration that does not depend on `versionChange`

`getFrontendLayoutConfig` runs a small list of named migrations on every read of a saved layout. Applied ids are recorded in `panel/data/layout_migrations.json`.

- `overview-instance-trend-card`: if the `/overview` page has no `InstanceTrendList` card, append one. In every case, mark the migration applied.
- `overview-instance-trend-page`: add the `/overview/instance_trend` page if it is missing.
- `setFrontendLayoutConfig` marks all known migrations applied, because a layout saved by this version already reflects the administrator's choice. A card removed in a saved layout therefore never returns.

Why not rely on `versionChange`: this fork's release flow does not guarantee a version bump, and that path only adds whole missing pages.

### 9. Time zones

Everything is stored and transferred as UTC epoch milliseconds. The browser converts to local time for axes, tooltips and the range picker.

## Risks / Trade-offs

- [`node:sqlite` fails inside the bundle, or prints a stability warning on the server] → Spike first (tasks §1). If it fails, switch to the JSONL fallback before any other task. A warning is documented or suppressed only for that module.
- [Corrupt or unwritable database] → On open failure, log the error, rename the bad file to `trend.db.corrupt-<ts>`, and start fresh. If it still fails, disable collection and report the capability as absent. The daemon never crashes because of trend storage.
- [Daemon down for a long time while containers keep running] → The first row after it returns carries all traffic from the gap, with `seconds` set to the real elapsed time. The cumulative traffic line steps up at the end of the grey band and the speed point averages over the gap. Totals stay correct.
- [The host clock moves backwards] → Writes use upsert on `(instance_uuid, ts)`, so a repeated minute replaces the row instead of failing.
- [Many nodes make the merged list slow] → Each page costs one count call plus at most two fetches per node. All calls run in parallel, and slow nodes time out to "offline" for that request. The 5-second refresh only re-requests the current page.
- [Rollback to an older panel] → The old frontend does not know the `InstanceTrendList` card type and leaves an empty card the administrator can delete. The daemon file is ignored by old daemons.
- [The newest minute is not yet written] → The last data point can lag by up to about 60 s. This is under the 2-minute gap threshold, so no false grey band appears at the right edge.

## Migration Plan

1. Deploy daemon and panel together. Daemons that are not upgraded show as "node version too old" in the list. Nothing else changes for them.
2. On the first start, the daemon creates `data/InstanceTrend/trend.db` and records `recording_started_at`. History begins from that minute.
3. On the first layout read, the panel appends the card and adds the sub-page.
4. Rollback: deploy the previous build. Optionally delete `daemon/data/InstanceTrend/` and `panel/data/layout_migrations.json`, and remove the card from the layout.
