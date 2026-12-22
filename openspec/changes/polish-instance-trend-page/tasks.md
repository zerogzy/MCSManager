# Tasks

Test rule for this change, set by the user: while coding, reviewing and fixing, run **only** the test files named in the task. The full suites run once, in group 7.

Commit rule, set by the user: commit on `feat/instance-trend-charts` without asking, so that reviews work on commits. Never push, and never touch `master`.

- First commit the plan (`openspec/changes/polish-instance-trend-page/`) on its own.
- Then one commit per finished task group, with its tests and the ticked tasks. Stage the files of that group by name.
- Each review round's fixes are separate commits that name the finding. Do not amend or rebase commits that were already reviewed.
- Group 5 records the reviewed commit here, so group 6 can look at the fixes alone.

## 1. Daemon query

- [x] 1.1 Leave out traffic that spans a stopped period (design D1) in `daemon/src/service/instance_trend/trend_query.ts`. Tests in `trend_query.test.ts`: same container across a 20-minute gap counts nothing; a new container after the gap counts; a 1-minute and a 2-minute gap still count, also with 184 recorded seconds; the gap began before `from`; a bucket with only excluded traffic is `null`; CPU and memory of that minute still count. Measure a 30-day query over 43,200 rows before and after and record both times here. Verify with `cd daemon && npx vitest run src/service/instance_trend`
  - Result: `npx vitest run src/service/instance_trend` in `daemon`: 4 files, 51 tests passed (for 1.1 and 1.2 together). `npx tsc --noEmit` clean.
  - 30-day query with 120-minute buckets over 43,200 rows of one instance (three instances in the database), esbuild bundle on Node 26.3.0, Windows, median of 40 runs, best of three rounds because the machine was busy: before 60.5 ms (max 67.8), after 96.6 ms (max 120.8).
- [x] 1.2 Return `memBytes` and `memLimit` per bucket (design D2). Test the 1 GiB + 2 GiB of 4 GiB scenario. Verify with `cd daemon && npx vitest run src/service/instance_trend`

## 2. Chart geometry and hover

- [x] 2.1 Add `formatMemory` to `trendFormat.ts` and the new bucket fields to `services/apis/instanceTrend.ts`; use `formatMemory` for the list's memory limit. Tests: "4 GB", "2.04 GB", "506 MB", 0; the list reads "25% / 4 GB" for 4 GiB. Verify with `cd frontend && npx vitest run src/tools/__test__/trendFormat.test.ts src/widgets/__test__/InstanceTrendList.test.ts`
- [x] 2.2 Add `trendGeometry.ts` with running spans, line points, breaks and crossings (design D3). Tests: a 17:02 to 17:45 stop with 1, 5, 30 and 120-minute buckets ends and starts exactly at the edges; lines reach the right end; bands at the start and end of the range have no line; several stops; recording that began inside the range; a span whose first minute has no speed; the traffic line's last value equals the bucket totals in every case. Verify with `cd frontend && npx vitest run src/widgets/instanceTrend/__test__/trendGeometry.test.ts`
- [x] 2.3 Add `hoverTime` to `trendGeometry.ts` (design D4). Tests: both edges and the middle of a 60 px band, the 40% limit, a 15 px band, bands at the start and end of the range, a band from the start of recording, outside every band. Verify with `cd frontend && npx vitest run src/widgets/instanceTrend/__test__/trendGeometry.test.ts`
- [x] 2.4 Rebuild `trendChartOptions.ts` on the geometry: pale solid crossing, helper series, colours, dark flag, axis floor, label threshold, tooltip from the snapped point with memory on one line (design D3 to D5). Replace the tests for dotted bridges and bucket-middle endpoints; keep the tests of rules that did not change. Verify with `cd frontend && npx vitest run src/widgets/instanceTrend/__test__/trendChartOptions.test.ts`
- [x] 2.5 Wire hover, theme changes, width changes and the repeat after a render into `TrendChart.vue`, and remove every listener on unmount. Tests with the mocked chart: pointer near an edge dispatches the edge, pointer in the middle dispatches its own time, leaving hides the tooltip, a data refresh under a resting pointer shows the tooltip again, a theme change renders again, unmount leaves no listener. Verify with `cd frontend && npx vitest run src/widgets/instanceTrend/__test__/TrendChart.test.ts`
  - Result for group 2, run in `frontend` with the five test files named in 2.1 to 2.5: 5 files, 85 tests passed. `--testTimeout 30000` was used because another project's checks kept the machine busy; with the default 5 s the first test of `InstanceTrendList.test.ts` had timed out once (11.5 s) without a failed assertion.
  - A minute that has no known speed is skipped instead of breaking the line, as design D3 says ("the nearest known value").

## 3. Page

- [x] 3.1 Add the seven help texts to all 12 `languages/*.json` and remove `chartHelp` (design D7). Verify with a script that all 12 files have the same keys, and with `cd frontend && npx vitest run src/lang`
- [x] 3.2 Add `TrendHelp.vue` and the new header in `InstanceTrend.vue`; give `TrendRangeControl.vue` its default size (design D6). Tests: the status tag is green only while running, the help card opens on focus, the back button goes to the Data Monitor page, the permanent help text is gone. Verify with `cd frontend && npx vitest run src/widgets/instanceTrend/__test__/InstanceTrendPage.test.ts`
- [x] 3.3 Add `TrendSummary.vue` with the four icon cards and pass the memory subtitle to the chart (design D2, D6). Tests: four values, "—" without data, the memory card shows no byte amount, the subtitle reads "100% = 4 GB" and is missing when the limit is 0. Verify with `cd frontend && npx vitest run src/widgets/instanceTrend/__test__/InstanceTrendPage.test.ts`
  - Result for group 3: all 12 language files have the same 3,399 keys (checked with a script), seven `help*` keys each, no `chartHelp` left. `npx vitest run src/widgets/instanceTrend/__test__/InstanceTrendPage.test.ts src/lang` in `frontend`: 2 files, 25 tests passed. `src/hooks/__test__/useInstanceTrend.test.ts` got the two new bucket fields in its fixture: 7 tests passed.

## 4. Check the result before the review

- [x] 4.1 Run `cd frontend && npm run type-check`, and ESLint and Prettier on the changed files only; 0 errors and 0 warnings, as before this change
  - Result: type-check clean; ESLint on the changed files 0 errors and 0 warnings; Prettier clean on every changed `.ts` and `.vue` file.
- [x] 4.2 Run `openspec validate polish-instance-trend-page --strict` and compare every scenario of the spec delta with a test or with task 4.3; list scenarios without either here
  - Result: valid. Every scenario of the spec delta has a unit test or was seen in task 4.3; none is without either. Only seen in the browser, not in a unit test: header wrapping without horizontal scrolling, the 32 px square buttons, the "no second line in the band" look, and the theme switch on the real page (the chart's own reaction to it also has a unit test).
- [x] 4.3 Open the real page in a real browser with stubbed API data (one stop of 43 minutes, one stop at the start of the range, a nearly idle instance). Take screenshots at 1280 and 400 px in both themes for 1 hour, 6 hours, 24 hours and 30 days. Move the pointer pixel by pixel across a wide and a narrow band in all four charts and record where the text changes. Expect no script error, no horizontal scrolling, and crosshair, marker and text in agreement. The script stays outside the repository
  - Setup: the real page from the Vite dev server in Chrome, API stubbed with the project's own `queryTrend` on a generated database. 1 hour, 6 hours, 24 hours and 30 days, 1280 and 400 px, light and dark, plus a nearly idle instance: 18 page loads, no script error, no horizontal scrolling. Also one 92-character name in German at 400 px: cut with an ellipsis, no horizontal scrolling.
  - Pointer walk, every pixel of the plot, light theme, four charts x two widths x four ranges = 32 walks: 0 places where the text, the crosshair and the marker disagreed. A very first run had one loading error while Vite was still optimizing dependencies; it did not come back.
  - Where the text changes (traffic chart, 1280 px). 6 hours, band 59.9 to 117.2 px at the start of the range: "not running" until 94, 17:49 (right edge) from 95. Band 294.9 to 353.7 px (43 minutes): 19:59 (left edge) from 295, "not running" 319 to 330, 20:42 (right edge) from 331. 24 hours, the same stop is 15 px wide (335.0 to 350.0): left edge until 342, right edge from 343, never "not running". 30 days: 0.5 px wide, never "not running".
  - After zooming with the wheel under a resting pointer the tooltip stayed and was correct. After leaving the chart it was hidden. The nearly idle axes read 0, 200, 400, 600, 800 B, 1 KB (and B/s). Switching the theme changed legend and tooltip without a reload. The help card opened on hover and on keyboard focus.
  - Found and fixed here: the header buttons were 40 px high, the summary texts were centred by an outer layout, and the hidden range picker took a line of its own at 400 px.

## 5. First independent review

- [x] 5.1 Check that the working tree is clean, record the current commit here as the reviewed commit, then start two fresh review agents in parallel under the contract in design D8: one for the daemon query and the data path, one for the frontend. Record every finding here with its severity and failure scenario
  - Reviewed commit of the first round: `1a7ee8a5705eae4e77a309fccdee1f628695517b` (working tree clean).
  - D1, medium, reproduced by the reviewer: once the 30-day pruning deleted the row before a gap, `LAG` was NULL and the gap's whole traffic (50 GB in the example) counted again, although the grey band was still reported.
  - D2, low, reproduced: if the first row after a gap has no network counters, the collector books the gap's traffic on the second row, which is not excluded.
  - D3, low: the Turkish drag help said "move forward in time, up to 30 days ago".
  - F1, medium, reproduced: a running span without network statistics has no points, so on the speed chart the pointer snapped to a grey band hours away and said "not running".
  - F2, low, reproduced: the same from the blank "no record before this" area, when the instance did not run right after recording began.
  - F3, low, reproduced: every stop added one series per line (2,160 stops: 4,322 series, a wheel step took 387 to 893 ms instead of 98 to 265 ms).
- [x] 5.2 Confirm each finding against the code, then fix it with a test that fails without the fix, or reject it with a reason. Record the result next to the finding. Run only the test files of the code that changed, then commit the fixes
  - D1 fixed: without a previous row, the row's own `seconds` decide (more than 210). Design D1 updated. New test failed before the fix.
  - D2 rejected: Docker would have to omit the network block in the last sample of exactly the first minute after a gap, while the same container keeps running. Design D1 defines the rule by neighbouring rows so that it cannot disagree with the grey band; following the traffic further would need the collector's history in the query.
  - D3 fixed ("Zamanda gezin").
  - F1 and F2 fixed: running time without values has its own invisible points and reads "no data"; time before recording shows the first value after it. Design D4 updated, four new tests. Seen in Chrome with pixel walks over all four charts: 0 mismatches.
  - F3 fixed: all crossings of a line share one series with breaks. Design D3 updated, new test with 100 stops.
  - Test files run: `src/service/instance_trend` in `daemon` (4 files, 53 tests passed); `trendGeometry`, `trendChartOptions` and `TrendChart` in `frontend` (3 files, 76 tests passed). Type-check and ESLint clean.

## 6. Second independent review

- [x] 6.1 Start two new agents that did not take part in group 5. They review the whole change again (`git diff ae4bff8c..HEAD`) and check every fix from 5.2 (`git diff <reviewed commit>..HEAD`). Record the findings here
  - Round 2 reviewed commit: `ac331425ee5a20a9ec182c2b0631257335c114cf` (working tree clean except this file).
  - Round 2 findings. Both reviewers confirmed the fixes of round 1 and had no new argument on D2. No high or medium finding.
  - D4, low, reproduced: after the fix for D1, the test for a gap that began before the range no longer noticed a missing lookback.
  - F4, low, reproduced: with both lines switched off in the legend, the pointer snapped to a far stop and said "not running".
  - F5, low, reproduced: the "Not running" label is about 70 px wide in English (Russian 68, German 61), wider than the 48 px threshold, and ran over the band's edges.
  - Round 3 reviewed commit: `160f43c8dbfb926f4730d167885b05a3cc73e46d` (working tree clean except this file).
  - Round 3 (two new agents, whole change plus all fixes): no finding to fix. Daemon: 4,800 random queries against an independent calculation, 0 mismatches; eight of nine deliberate code breaks caught by tests (the ninth, `MAX` against `MIN` of a memory limit that changes inside one bucket, is not tested and matches design D2). Frontend: 960 random geometries and 25,279 pixels in a real browser, 0 mismatches.
- [x] 6.2 Handle the findings as in 5.2. If anything had to be fixed, repeat 6.1 with new agents, until a round has no finding left to fix. Record each round here
  - D4 fixed: one more test. It fails when the lookback is removed (tried), and passes with it. `src/service/instance_trend`: 54 tests passed.
  - F4 fixed: no tooltip while every line is switched off; a render switches them on again. New test, and seen in Chrome.
  - F5 fixed: the label also needs room for its own width. Design D5 updated, new test, seen in Chrome in English.
  - Test files run: `trendChartOptions` and `TrendChart`, 39 tests passed. The pixel walk of 4.3 was repeated: 32 walks, 0 mismatches.

## 7. Full test run

- [x] 7.1 Run everything once: `npm test` in `common`, `daemon`, `panel` and `frontend`; `npm run type-check` and `npm run lint` in `frontend` (no new warning); build `common`, `panel`, `daemon` and `frontend`; `npm run test:smoke`; `cd common && npm run test:integration`; `npm run knip`. Record the counts here, including skipped suites and why
  - Full run on Windows, Node 26.3.0, commit `4cdde70b`. Unit tests: `common` 68 passed; `daemon` 515 passed, 25 skipped (one file needs Docker or Linux); `panel` 315 passed; `frontend` 447 passed.
  - `frontend`: type-check clean; lint 0 errors, 55 warnings (the known baseline, none in a trend file); builds of all four packages and `test:smoke` passed (24 chunks, no import cycle).
  - Integration: 15 suites passed, 195 tests passed, 6 skipped. The `docker` suite was skipped (no Docker on Windows); so were five tests of `java_container` (same reason) and `download_from_url` (a placeholder).
  - The first start came from Git Bash and had two failures outside the changed code: `common/upgrade.test.ts` picked up GNU tar, which reads `C:` as a host name, and in the `instance` suite the PTY instance did not start, which stopped the runner there. Started from PowerShell with the same code and the same builds, `common` and all integration suites passed. The reason for the tar failure is proven by its message; why the PTY did not start from Git Bash was not examined further.
  - `npm run knip` exits 1 because of its long list of existing entries. New because of this change: only the exported type `TrendPoint`, kept because it describes the points in the exported geometry types.
- [x] 7.2 If 7.1 fails because of this change: fix it, run the matching test files, commit the fix, let a fresh agent review that commit under design D8, then run 7.1 again. Repeat until 7.1 passes. Record each round here
  - Not needed: no failure of 7.1 came from this change.

## 8. Test server

- [x] 8.1 Deploy the committed state to the test server as described in `.local/remote-test-server.md`: hold `/tmp/mcsm-integration.lock`, keep the server's `daemon/lib`, make a backup first. Check that both services are active, the logs have no errors, the outside addresses answer 200, and a new minute is recorded
  - Deployed the state of `3c6e8714` on 2026-12-16 at 15:32 UTC, holding the lock. Backup: `/opt/mcsmanager-backup-trend-20261216-153219` on the server.
  - Both `app.js` files have the same sha256 as the local build, and the three files in `daemon/lib` are unchanged. Both services are active, ports 23333 and 24444 answer 200 from outside, and both current logs contain no error line.
  - The minute 15:32 and the ones before it are in the database. Restarting the daemon interrupted `eee` for a moment at about 15:32.
- [x] 8.2 Open the trend page of the real instance `eee` in a browser and compare it with this spec in 6 hours, 24 hours and 30 days: the grey band, the lines at its edges, the right end, hover near the edges, traffic totals without the traffic of the 4-day gap, and memory amounts. Record what was seen here and leave the page for the user to check
  - Checked in Chrome at 1280 px on the test server, with the pointer moved over every pixel column of all four charts in all three ranges. No script errors.
  - 6 and 24 hours: the band reaches from the start of the range to 11:44 UTC and has no line in it. The lines start at its right edge and reach the right end of the chart.
  - 30 days: "no record before this", a 1.1-day band without room for the label, 65 minutes of running time, then the gap of almost 4 days with the label and a pale line across it, flat for traffic.
  - Hover: up to 24 px inside a band the tooltip shows the values at its edge (01:53 and 19:44 local time); in the middle it says "not running". Over "no record before this" it shows the first value after it (design D4).
  - Traffic compared with the database: 2,119 B down and 126 B up in 6 and 24 hours, 4,238 B and 252 B in 30 days. The 4,074 B in the row after the gap (323,516 seconds) are in none of them; the stored row still has them.
  - Memory: "100% = 2 GB" in the title, "214.18 MB / 2 GB" and "10.5%" in the tooltip. Before 12:39 UTC on 16 December the container had a limit of 5.79 GB, and the tooltip shows that limit there.
  - Not seen with real data: a band whose left edge lies inside the 6 or 24 hour range. `eee` has no such stop; the checks with made-up data in group 4 cover it.

## Small changes after the user's check (outside the plan)

- 2026-12-22: opening a trend page from the instance trend list kept the list's scroll position, so the page opened in the middle of the charts.
  - First attempt (`e93506ac`): the list scrolled the window to the top after the navigation. Its unit test passed, but in Chrome on the test server the page still opened at 412 px: the window never scrolls here. The app scrolls inside `#app-mount-point` (`overflow: auto` in `index.html`), or the main area in the sidebar layout. Reverted.
  - Fix: when the trend page mounts, it scrolls every container above it back to the top (`scrollContainersToTop` in `tools/dom.ts`). A new page test checks it and fails without the change (1275 instead of 0). Type check and lint of the changed files pass.

## Workflow follow-up

- The user checks the page on the test server.
- After the user has approved the result, archive the change, sync the spec and commit that. Do not push or touch `master` without a separate request.
