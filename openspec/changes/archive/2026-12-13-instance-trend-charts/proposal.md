# Proposal

## Why

Administrators can see an instance's CPU, memory, network speed and total traffic only as live numbers on the terminal page. These numbers vanish when the instance stops or the daemon restarts, so there is no way to answer "how much traffic did this server use yesterday" or "when did memory start climbing". The Docker stats task already samples every Docker instance every 4 seconds, so the data exists; it is just never kept.

## What Changes

- **Daemon: keep a 30-day per-minute history for Docker instances.** The existing Docker stats task feeds each sample into a new collector. Once a minute the collector writes one row per running Docker instance to a local SQLite database (Node's built-in `node:sqlite`, no new dependency). A row holds average CPU, average memory, traffic sent and received in that minute, and the raw cumulative counters and container id used to compute it. Rows older than 30 days are pruned. The retention period is fixed in this change.
- **Traffic stays correct across restarts.** Each minute's traffic is the difference between cumulative counters. After a daemon restart, the first sample is compared with the last stored row, so traffic during the restart is not lost. When the container id changes (a new container started from zero), the new container's counter is used as is, so a restart never produces a negative or inflated value.
- **Daemon query API.** A new daemon event returns one instance's history for a time range, merged into buckets of 1, 5, 30 or 120 minutes, together with the stopped periods longer than 2 minutes and the time recording started. Deleting an instance also deletes its history.
- **Panel API.**
  - A history endpoint on the owner-gated `protected_instance` router. It allows administrators now and is controlled by a new `SystemConfig` flag (default off) for regular users, so opening it to users later is a configuration change, not a code change.
  - An administrator listing endpoint that merges instances from all online nodes into one list, ordered by node (in node management page order), then status, then name, and paginated. Offline nodes are left out.
  - Nodes report support for the feature through a capability flag in `info/overview`, so the panel can tell an outdated node apart.
- **Frontend: an "Instance Trends" section on the Data Monitor page.**
  - A paginated instance list (10 per page by default, all nodes by default) with name, status, type, CPU, memory, current speed and node columns. Long names are truncated with a full-name tooltip. Non-Docker instances are listed but disabled.
  - Clicking an instance opens a sub-page (`/overview/instance_trend`) with range presets (1 hour, 6 hours, 24 hours, 7 days, 30 days, default 6 hours) and a custom range picker limited to the last 30 days, with a confirm button.
  - The sub-page shows four summary numbers and four line charts: cumulative traffic within the range, upload and download speed, CPU usage, and memory usage.
  - Charts plot real time on the x-axis and draw smooth curves through the per-bucket averages. They mark stopped periods with a grey band and a dotted bridge, and support per-chart wheel zoom (refetching finer data), drag panning up to 30 days back, and double-click reset.
- **Existing layouts gain the new card.** A one-time, idempotent layout migration appends the Instance Trends card to existing Data Monitor layouts. The sub-page is added by the existing missing-page merge.
- **i18n.** All new user-facing text goes through i18n keys in `languages/`.
- No change to the existing live stats, the terminal page, or existing endpoints. No breaking changes.

## Capabilities

### New Capabilities

- `instance-resource-trends`: Recording, storing, querying and presenting per-instance resource history (CPU, memory, network traffic and speed) for Docker instances. Covers the per-minute collection and counter rules, retention, the daemon and panel query contracts, the access rule and its regular-user flag, the merged instance list, and the Data Monitor trend views and their chart behavior.

### Modified Capabilities

- `instance-management`: "Instance Creation and Deletion" also removes the instance's resource history when the instance is deleted.

## Impact

- **Daemon**:
  - `daemon/src/entity/commands/task/docker_stats.ts` feeds samples to the collector.
  - New trend service: collector, SQLite store, pruning and query.
  - New router events.
  - `daemon/src/service/system_instance.ts` deletes history on instance removal.
  - `info/overview` gains a capability flag.
  - New data file under `daemon/data/`.
- **Panel**:
  - New `SystemConfig` flag.
  - History endpoint on `instance_operate_router.ts`.
  - Merged listing endpoint.
  - Node capability cache.
  - Layout migration and default layout entries in `frontend_layout.ts`.
- **Frontend**:
  - New list card and trend page widgets.
  - New route `/overview/instance_trend`.
  - New hooks for data loading and chart viewport state.
  - A rate and byte formatter separate from the existing terminal-page formatter.
  - Card registration in `frontend/src/config/index.ts`.
- **Languages**: new keys.
- **Dependencies**: none added. `node:sqlite` is built into Node 26. A spike task first confirms that it loads in the webpack bundle (`BUNDLE=1`) on the Linux test server.
- **Tests**:
  - Daemon unit tests for the collector, counter rules, bucketing, gap detection, pruning and deletion.
  - Panel unit tests for the access rule and merged pagination.
  - Frontend tests for formatters, list and chart behavior.
  - An integration suite for the endpoints' authorization.
- **Disk**: about 43,200 rows per Docker instance at full retention, measured at about 6 MB per instance (see design.md §1).
