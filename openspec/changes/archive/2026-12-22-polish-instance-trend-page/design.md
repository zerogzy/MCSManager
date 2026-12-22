# Design

## Context

See proposal.md for motivation. The facts below were established by replaying the project's own chart builder with 75 real rows exported from the test server, and by reading the code.

- `trendChartOptions.ts` puts one point in the middle of each bucket. It breaks a line only if a stopped period lies completely between two neighbouring points. With 5 to 120-minute buckets a stop usually begins or ends inside a bucket, so the test fails and the line runs through the band. `cumulative()` has the same flaw (`p.to <= b.t`).
- Half a bucket (30 seconds at 1 minute) is missing at both edges of a band and at the right end of the chart, because points sit in bucket middles.
- ECharts forces axis snapping for `trigger: "axis"` on a time axis. `axisPointer.snap: false` in our option has no effect. Inside a band the pointer therefore jumps to the nearest edge point. The formatter receives the snapped time, not the pointer's time.
- The collector books everything a container moved during a gap on the first row after it, with `seconds` holding the real gap length. One real row on the test server covers 323,516 seconds.
- The store already has `mem_bytes` and `mem_limit` for every row; only the query does not return them.
- The feature is not on `master`, so no released node answers history queries without the new fields.

The layout, icons, colours and hover behaviour below were chosen by the user from interactive mockups. The mockups are not part of the repository; this document holds what the implementation needs from them.

## Goals / Non-Goals

**Goals:**

- Chart geometry that is exact by construction: it starts from the stopped periods, not from neighbouring buckets.
- Geometry and hover rules as pure functions that are tested without a chart.

**Non-Goals:**

- No change to the database schema, the collector, stored rows, the panel, access rules, retention, zoom, drag or auto-refresh.
- No distinction between "stopped" and "not recorded". One grey "not running" state stays the rule.
- No extra line with stop and restart times in the tooltip. The user decided against it.

## Decisions

### D1. Exclude gap traffic in the query, not in the collector

The bucket query gains the previous row's time and container for every row (`LAG(ts)`, `LAG(container_id)`), starting at the newest row before `from`, as the stop query already does. A row *spans a stop* when `ts - prev_ts > MINUTE_MS + TREND_GAP_MS` and the container id is the same. For such a row, `rx`, `tx` and `seconds` are left out of the sums. CPU and memory of the row still count.

- The condition uses the same gap constant as `findStoppedPeriods`, so grey bands and excluded traffic cannot disagree.
- `seconds > 180` alone is not used: sampling jitter makes a 2-minute gap read 181 to 184 seconds, which would drop traffic without a grey band.
- The oldest stored row has no previous row, for example after the 30-day pruning removed the rows before a gap. It spans a stop when its own `seconds` exceed 210, halfway between the longest ignored gap (about 180) and the shortest stop (about 240). A new container's first row has 60.
- A new container's first row has another container id, so its traffic counts.
- Alternative: drop the traffic in the collector. Rejected: it would not fix existing history, and the raw value would be lost.
- A bucket in which every traffic row is excluded reports `null`, like a bucket without network statistics.

Only constants and bound parameters go into the SQL, as today.

### D2. Memory amounts

`TrendBucket` gains `memBytes` (`AVG(mem_bytes)`) and `memLimit` (`MAX(mem_limit)`). The frontend types gain the same required fields. The memory chart's subtitle is `100% = <limit>` with the limit of the newest bucket in the range; it is language-neutral and needs no i18n key. It is omitted when the limit is 0.

`trendFormat.ts` gains `formatMemory(bytes)`: 1024-based, B to TB, at most two decimals, no trailing zeros ("4 GB", "2.04 GB", "506 MB"). `tools/memory.ts` is not reused because it prints "GiB" with fixed decimals. Traffic and speed stay decimal. `InstanceTrendList.vue` uses `formatMemory` for the limit.

### D3. Geometry from running spans

New pure module `frontend/src/widgets/instanceTrend/trendGeometry.ts`:

1. **Running spans** = `[max(from, recordingSince), to]` minus the stopped periods.
2. Each bucket is cut to the spans it overlaps. A bucket that straddles a stop belongs to both sides.
3. **Speed, CPU, memory**: per span, the first point sits on the span's start and the last on its end. Between them is one point in the middle of each bucket part. The edge points repeat the nearest known value of that span. A span without any known value draws nothing.
4. **Traffic**: per span, from the running total at its start, adding each bucket part at the part's end. A bucket that straddles a stop is split by the length of its parts. A bucket that overlaps no span is added to the nearest span, so the last value always equals the summary total.
5. **Breaks**: a `null` point at the *same time* as the span's last point. A `null` in the middle of the band would itself attract the pointer.
6. **Crossing**: for each pair of neighbouring spans that both draw a line, a separate two-point series in the line's colour with `opacity: 0.35`, width 2, solid. All crossings of one line share one series with breaks between them, so many stops do not add many series. Bands at the start or end of the range have only one neighbour, so they get none.

Every point carries the index of its bucket, so the tooltip can show the memory amount of exactly the plotted point.

Alternative: keep the point-based builder and loosen its comparison. Rejected: lines would still stop half a bucket before the band.

### D4. Hover

The chart sets `tooltip.triggerOn: "none"`. `TrendChart.vue` listens to the chart's own `mousemove`, `click` and `globalout` events, so touch keeps working. It computes the moment to show and dispatches `showTip` at that moment's pixel.

`hoverTime(time, edges, msPerPixel)` in `trendGeometry.ts` returns that moment:

| Pointer position | Moment shown |
| --- | --- |
| outside every stopped period | unchanged; the chart snaps to the nearest point |
| within `min(24 px, 40% of the band)` of an edge with a line | that edge |
| band narrower than 24 px | the nearer edge with a line |
| elsewhere in the band | the pointer's time, "not running" |

"Edge with a line" means a span with known values ends or starts there. The start and end of the range are not such edges.

An invisible helper series (no name, no symbol, opacity 0) holds points inside each band, spaced one thousandth of the visible window apart. In the middle of a band the pointer snaps to them, so the crosshair follows the pointer and no marker shows. The formatter recognizes this series and prints "not running". The total number of helper points is capped at 1,000 by that spacing.

A second invisible series covers running time without any value, such as speed without network statistics, and reads "no data" there. Time before recording refers to the first value after it. Without these two rules the pointer would snap to a stopped period far away.

The formatter takes its time from the snapped point, so crosshair, marker and text always agree. The tooltip is placed next to the pointer, not next to the snapped edge, and flips at the chart's border.

With `triggerOn: "none"` ECharts does not show the tooltip again after an update. The chart remembers the last pointer position and repeats it after each render, and forgets it on `globalout`.

Tooltip HTML contains only i18n texts, formatted numbers and constant colours. Instance names or other user input must never be added to it without escaping.

### D5. Colours, theme and axis floor

- Download `#257de0`, upload `#f47230` (unchanged), CPU `#13a8a8`, memory `#8b5cf6`.
- `buildTrendChartOption` gains a `dark` flag and the chart's width. `dark` sets legend, axis and tooltip colours. `TrendChart.vue` reads `isDarkTheme` from `useAppConfigStore` and renders again when it changes.
- The band label shows only when the band is at least 48 px wide and has room for the label, whose width differs between languages (70 px in English). The chart renders again when its width changes.
- For traffic and speed, `yAxis.max` is 1000 when the visible maximum is below 1000, otherwise automatic.

### D6. Page structure

- Header in `InstanceTrend.vue`: icon-only 32 px back button with tooltip and `aria-label`, `LineChartOutlined`, the name as a level-4 title, a status tag with the same three states and icons as `Terminal.vue` (green running, busy, plain), a purple "Docker" tag, `TrendHelp`, and the range control at default size.
- `TrendHelp.vue`: a 32 px square button with a mouse icon and an `a-popover` on hover and focus.
- `TrendSummary.vue`: the four cards (`--color-gray-2` background, `--color-gray-3` border, 6 px radius, as `InnerCard.vue`), 42 px icon with 11 px radius, label above a 22 px number with a smaller unit. Four columns, two below 860 px container width. Gradients are fixed colour pairs, not `color-mix`, which older browsers lack.

Icons are inline SVG, 24 x 24, `currentColor` on the gradient:

| Icon | Content |
| --- | --- |
| Cloud (filled) | `M6.9 18.8a5.2 5.2 0 0 1-.9-10.32 6.5 6.5 0 0 1 12.4 1.25 4.6 4.6 0 0 1-.8 9.07z` |
| Down arrow (card colour, stroke 1.8) | `M12 9.8v5.6M9.7 13.2l2.3 2.3 2.3-2.3` |
| Up arrow (card colour, stroke 1.8) | `M12 15.5V9.9M9.7 12.2 12 9.9l2.3 2.3` |
| CPU (stroke 1.8) | rect 5.5,5.5 13x13 r2.5; rect 9.5,9.5 5x5 r1; `M9.5 5.5v-3M14.5 5.5v-3M9.5 21.5v-3M14.5 21.5v-3M5.5 9.5h-3M5.5 14.5h-3M21.5 9.5h-3M21.5 14.5h-3` |
| Memory (stroke 1.8) | `M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v8.5h-19V8A1.5 1.5 0 0 1 4 6.5z`; `M7 10v3M12 10v3M17 10v3M6 16.5v3M10 16.5v3M14 16.5v3M18 16.5v3` |
| Mouse (stroke 1.7) | rect 6.5,3 11x18 r5.5; `M12 7v3.5` |

### D7. Texts

`TXT_CODE_instanceTrend.chartHelp` is removed from all 12 languages. `TXT_CODE_instanceTrend.notRunningTip` is reused for the grey band. New keys:

| Key | zh_CN | en_US |
| --- | --- | --- |
| `helpTitle` | 图表怎么操作 | Using the charts |
| `helpWheel` | 滚轮 | Wheel |
| `helpWheelText` | 放大、缩小，每张图各自缩放 | Zoom in or out, each chart on its own |
| `helpDrag` | 拖动 | Drag |
| `helpDragText` | 前后移动时间，最早到 30 天前 | Move in time, back to 30 days ago |
| `helpDblClick` | 双击 | Double-click |
| `helpDblClickText` | 还原 | Reset |

### D8. Review loop

Independent agents review the new code; the author does not review their own work. This section is the contract for task groups 5 to 7.

- **Scope**: the commits of this change, `git diff ae4bff8c..HEAD -- . ':!openspec'` in this worktree, and nothing else. Everything is committed before a round starts, so all agents see the same state. Older code is read only to understand the diff. Problems that the diff neither adds nor makes worse are not reported.
- **Reviewers**: fresh agents that get the diff, the spec delta and this design, but not the author's opinion. They change no files. Each one covers security and correctness for its part: one takes the daemon query and the data path, the other takes the frontend.
- **What to look for**: unvalidated input reaching SQL or HTML, access to history without the existing checks, unbounded memory, rows or points, leaked listeners and timers, races between refresh, zoom, drag and hover, wrong totals or times, and deviations from the spec.
- **Findings** need a concrete failure scenario. Each one is confirmed against the code, then fixed or rejected with a reason, and both are recorded in `tasks.md`.
- **Tests**: while coding, reviewing and fixing, only the test files that belong to the changed code run. All suites run once at the end.
- **Loop**: review, fix, review again with new agents. The loop ends when a round has no finding left to fix. If the final full run fails, the fix goes through one more review of that fix, and then the full run is repeated.

## Risks / Trade-offs

- [Driving the tooltip ourselves relies on ECharts actions (`showTip`, `hideTip`, `updateAxisPointer`)] → They were exercised in the mockup with ECharts 5.6.0, which the project uses. A real-browser check walks the pointer across a band (task 4.3).
- [An unrecorded minute inside a container's long gap hides real traffic from the totals] → Wanted: the user decided that traffic in a grey band does not count. The raw value stays in the database.
- [Window functions over up to 43,200 rows per query] → `findStoppedPeriods` already does the same scan. Task 1.1 measures a 30-day query before and after.
- [Splitting a bucket that straddles a stop is an approximation] → Only the shape inside one bucket is affected; totals stay exact.

## Migration Plan

Deploy daemon and panel together. There is no data migration, and existing history benefits at once. To roll back, deploy the previous build; the database stays compatible.
