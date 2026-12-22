# Proposal

## Why

The instance trend page works, but the first real use on the test server showed that it looks unfinished and that some charts are wrong. In the 24-hour and 30-day ranges, a stop is not recognized: the lines run straight through the grey band and the traffic line bends into a long curve. Hovering near a stop also says "not running" where the user wants the last value. The feature is not on `master` yet, so this is the moment to fix it.

## What Changes

**Chart bugs**

- Lines break exactly at the edges of a stopped period in every range. Today this fails whenever a stop does not line up with the 5, 30 or 120-minute buckets.
- Lines start and end exactly at the band's edges, and reach the right end of the chart while the instance runs. Today there are visible gaps at both places.
- Traffic moved during a stopped period (for example while the daemon was down but the container kept running) no longer counts toward totals, the traffic line or speeds. Today it all lands in the first minute after the gap.
- Near a band's edge, hovering shows the value at that edge. "Not running" appears only in the middle of a band, and the circle and crosshair always match the text. Today one pixel inside the band already says "not running" while the circle still sits on a data point.
- The chart legend is readable in the dark theme, and a nearly idle traffic or speed axis no longer repeats the same tick label.

**Look**

- Header: square back button, icon, large instance name, coloured status tag and Docker tag, matching the terminal page. The line of help text becomes a square button whose popover explains wheel, drag, double-click and grey bands.
- Summary cards: each gets an icon on a solid gradient (solid cloud with an arrow for download and upload, chip for CPU, memory module for memory).
- The CPU and memory charts use the colours of their cards, instead of the download blue.
- A stopped period is crossed by a pale solid line instead of a dotted one, because a short stop left room for only one or two dots and looked like a rendering error.

**Memory amounts**

- The memory chart's tooltip shows the amount, the limit and the percentage on one line, and the chart title states what 100% means. The summary card stays a percentage.
- Memory amounts on the trend page and in the instance trend list use 1024-based units, so a 4 GiB limit reads "4 GB" instead of "4.29 GB".

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `instance-resource-trends`: requirements are added for the page header, chart help, exact line edges, hover around stopped periods, traffic across stopped periods, memory amounts and the dark theme; the rules for summary numbers, axes, stopped periods and hover change.

## Impact

- **Daemon**: `daemon/src/service/instance_trend/trend_query.ts` (two new response fields, one exclusion rule). The database schema, the collector and stored rows do not change, so existing history is shown correctly too.
- **Panel**: no code change. The history route forwards the daemon's response as is, and the access rule is untouched.
- **Frontend**: `frontend/src/widgets/instanceTrend/*`, `frontend/src/widgets/InstanceTrendList.vue`, `frontend/src/tools/trendFormat.ts`, `frontend/src/services/apis/instanceTrend.ts`.
- **Languages**: 12 files in `languages/`; one key removed, a few short keys added for the help popover.
- **Dependencies**: none added.
