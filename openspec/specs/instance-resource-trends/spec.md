# instance-resource-trends Specification

## Purpose

Keeps a 30-day per-minute history of CPU, memory and network usage for Docker-backed instances. Administrators can review it as trend charts from the Data Monitor page. A configuration flag can later open the same view to regular users for the instances they own.

## Requirements

### Requirement: Per-Minute Resource Recording
While a Docker-backed instance runs, the daemon SHALL record one history row per minute. The row SHALL hold the minute's average CPU usage, average memory usage and memory limit, plus the bytes received and sent during that minute. CPU usage SHALL use the live-stats unit, where 100 means one fully used core. Instances that are not Docker-backed SHALL NOT be recorded. No rows SHALL be written while an instance is not running.

#### Scenario: A running Docker instance gains one row per minute
- **WHEN** a Docker-backed instance runs for ten minutes
- **THEN** its history holds ten rows, one per minute, each with average CPU, average memory and that minute's traffic

#### Scenario: Host-process instances are not recorded
- **WHEN** an instance whose process backend is not Docker runs
- **THEN** no history row is written for it

#### Scenario: A stopped instance writes nothing
- **WHEN** a Docker-backed instance is stopped for an hour
- **THEN** no history rows exist for that hour

### Requirement: Traffic From Cumulative Counters
Each row's traffic SHALL be the difference between the container's cumulative byte counters at the end of the minute and at the previous stored sample. If the container id changed since that sample, the row SHALL instead use the new container's counter as is. A row's traffic SHALL never be negative. After a daemon restart, the first sample SHALL be compared with the last stored row, so traffic during the restart is kept.

#### Scenario: Normal minute
- **WHEN** the cumulative sent counter goes from 5,000 MB to 5,005 MB within one minute of the same container
- **THEN** that minute's row records 5 MB sent

#### Scenario: Container restarted
- **WHEN** the last stored row came from container A at 5,000 MB sent, and the next sample comes from a new container B reporting 30 MB sent
- **THEN** the new row records 30 MB sent and no negative or inflated value is stored

#### Scenario: Daemon restarted while the container kept running
- **WHEN** the daemon restarts, the container keeps running with the same id, and its counter advanced by 12 MB while the daemon was down
- **THEN** the first row after the restart includes those 12 MB

### Requirement: Instances Without Network Statistics
When Docker reports no network statistics for an instance, the daemon SHALL still record CPU and memory, and SHALL store that row's traffic as unknown rather than zero. This happens, for example, under the `host` network mode. While an instance uses the `host` network mode, the trend page SHALL show "network traffic cannot be measured in this network mode" in place of the traffic and speed charts, and SHALL still show the CPU and memory charts.

#### Scenario: Host network instance
- **WHEN** a Docker instance using the `host` network mode is opened on the trend page
- **THEN** the traffic and speed charts are replaced by the "cannot be measured in this network mode" message, and the CPU and memory charts show data

### Requirement: Thirty-Day Retention
The daemon SHALL keep history for 30 days and SHALL periodically delete rows older than that. The retention period SHALL NOT be configurable in this release.

#### Scenario: Old rows are pruned
- **WHEN** a row is older than 30 days
- **THEN** it is deleted at the next pruning pass and is never returned by a query

### Requirement: History Query
The daemon SHALL return one instance's history for a time range that lies within the last 30 days, grouped into buckets of 1, 5, 30 or 120 minutes. Within a bucket, traffic SHALL be summed, CPU and memory averaged over the minutes that have data, and speed computed as traffic divided by the seconds covered. The response SHALL list stopped periods longer than 2 minutes and the time recording began. Invalid input SHALL be rejected.

#### Scenario: Bucketed query
- **WHEN** 24 hours of history is requested with 5-minute buckets
- **THEN** each returned bucket holds the summed traffic, the averaged CPU and memory, and the average speed of its 5 minutes

#### Scenario: Invalid range is rejected
- **WHEN** a query's start is later than its end, lies more than 30 days in the past, or uses a bucket size other than 1, 5, 30 or 120 minutes
- **THEN** the query is rejected with an error and no history is returned

#### Scenario: Recording start is reported
- **WHEN** history is requested for a range that begins before the instance was created or before this daemon began recording
- **THEN** the response reports the time recording began for that instance

### Requirement: Short Collection Gaps Are Ignored
A period without rows that lasts 2 minutes or less SHALL be treated as continuous data, not as a stopped period. Such gaps happen, for example, during a daemon restart. A period without rows longer than 2 minutes SHALL be reported as a stopped period, whatever its cause.

#### Scenario: Daemon restart gap
- **WHEN** one minute of rows is missing because the daemon restarted
- **THEN** no stopped period is reported for it and the charts draw the line straight through

#### Scenario: Long gap
- **WHEN** no rows exist for 20 minutes
- **THEN** a stopped period covering those 20 minutes is reported

### Requirement: Trend Access Rule
The panel SHALL serve an instance's history only to users who own the instance, where administrators own every instance. A non-administrator owner SHALL additionally require the system setting that allows regular users to view instance trends. That setting SHALL default to off. The rule SHALL be enforced by the panel on every history request, independent of what the frontend shows.

#### Scenario: Administrator
- **WHEN** an administrator requests the history of any instance
- **THEN** the history is returned

#### Scenario: Regular user while the setting is off
- **WHEN** a regular user requests the history of an instance assigned to them and the setting is off
- **THEN** the request is refused with 403

#### Scenario: Regular user while the setting is on
- **WHEN** the setting is on and a regular user requests the history of an instance assigned to them
- **THEN** the history is returned

#### Scenario: Instance not owned
- **WHEN** a regular user requests the history of an instance not assigned to them, whatever the setting
- **THEN** the request is refused with 403

### Requirement: History Removed With the Instance
When an instance is deleted, the daemon SHALL delete all of its history.

#### Scenario: Delete instance
- **WHEN** a stopped Docker instance with recorded history is deleted
- **THEN** none of its history rows remain

### Requirement: Node Capability Reporting
A daemon that supports resource history SHALL report it as a capability in its overview response. The panel SHALL treat a connected node that does not report the capability as outdated. The panel SHALL NOT send history queries to an outdated node.

#### Scenario: Outdated node
- **WHEN** a connected node runs a daemon version without the capability
- **THEN** its instances appear in the instance trend list marked "node version too old, please upgrade" and cannot be opened

### Requirement: Merged Instance Trend List
The panel SHALL give administrators one paginated instance list covering all nodes or one chosen node. The list SHALL be ordered by node order, then status (running first), then name. It SHALL be filterable by status and by case-insensitive name substring. The page size SHALL default to 10, with 20 and 50 also allowed. Each entry SHALL carry its node, status, backend type, network mode and current CPU, memory and speed.

#### Scenario: All nodes, ordered by node
- **WHEN** the list is requested for all nodes, and node A has 3 instances and node B has 2
- **THEN** A's three instances come first and B's two follow, each node's instances ordered with running ones first and then by name

#### Scenario: Pages cross node boundaries
- **WHEN** node A has 12 instances and node B has 5, and page 2 is requested with a page size of 10
- **THEN** the page holds A's last 2 instances followed by B's 5, and the total is 17

### Requirement: Offline Nodes in the Trend List
The instance trend list SHALL leave out nodes that are offline: they contribute no entries and no notice, and the total counts only reachable nodes. Opening a trend page for an instance whose node goes offline SHALL show "node offline" in place of the charts.

#### Scenario: One node offline
- **WHEN** node B is offline and the list is requested for all nodes
- **THEN** the list shows only the instances of the online nodes, with no entry or notice for node B

#### Scenario: Node goes offline while its trend page is open
- **WHEN** the node of the instance being viewed goes offline
- **THEN** the trend page shows "node offline" instead of the charts

### Requirement: Data Monitor Instance Trends Section
The Data Monitor page SHALL contain an Instance Trends section listing instances with the columns name, status, type, CPU, memory, current speed and node. Overlong names SHALL be cut with an ellipsis, with the full name on hover. Non-Docker instances SHALL be listed but disabled with "not supported". Clicking a Docker instance SHALL open its trend page. Current values SHALL refresh every 5 seconds.

#### Scenario: Long instance name
- **WHEN** an instance name is longer than its column
- **THEN** the name is cut with an ellipsis, the other columns stay aligned, and hovering the name shows it in full

#### Scenario: Non-Docker instance
- **WHEN** a host-process instance appears in the list
- **THEN** its row is shown disabled with "not supported" and does not open a trend page

#### Scenario: Default view
- **WHEN** the section is first shown
- **THEN** it lists all nodes, 10 entries per page

### Requirement: Trend Page Time Range
The trend page SHALL offer range presets of 1 hour, 6 hours, 24 hours, 7 days and 30 days, defaulting to 6 hours. It SHALL also offer a custom range. The custom picker SHALL disable dates and times outside the last 30 days or in the future. It SHALL apply a range only when the user confirms, and cancelling SHALL change nothing. Choosing any range SHALL reset every chart's zoom.

#### Scenario: Default range
- **WHEN** a trend page opens
- **THEN** the 6-hour preset is selected and all charts show the last 6 hours

#### Scenario: Out-of-range dates cannot be picked
- **WHEN** the custom picker is open
- **THEN** dates older than 30 days and future dates are greyed out and cannot be selected, and on the earliest allowed day the start time cannot be set earlier than 30 days ago

#### Scenario: Custom range needs confirmation
- **WHEN** the user picks dates and times in the custom picker
- **THEN** the charts do not change until the user presses confirm, and pressing cancel leaves the previous range in place

### Requirement: Trend Summary Numbers
The trend page SHALL show four summary numbers for the selected range: total download traffic, total upload traffic, average CPU usage and average memory usage. Each number SHALL have its own card with an icon, and CPU and memory cards SHALL use the colour of their chart. The memory card SHALL show only the percentage.

#### Scenario: Summary follows the range
- **WHEN** the range changes from 6 hours to 24 hours
- **THEN** the four numbers are recomputed for the 24-hour range

#### Scenario: Memory card
- **WHEN** the average memory usage is 2.04 GB of 4 GB
- **THEN** the memory card reads "51%" and shows no byte amounts

### Requirement: Trend Charts
The trend page SHALL show four line charts: traffic, upload and download speed, CPU usage, and memory usage. Charts SHALL use real time on the horizontal axis. They SHALL draw smooth curves through the per-bucket averages that never overshoot the plotted values, and SHALL plot no peak values. The traffic chart SHALL show cumulative download and upload from the start of the selected range.

#### Scenario: Cumulative traffic
- **WHEN** the selected range is the last 6 hours
- **THEN** the traffic chart starts at zero on the left edge and its right end equals the range's total download and upload traffic

### Requirement: Chart Axes and Units
Traffic and speed values SHALL use decimal units (1 KB = 1000 B). Speeds SHALL be shown in B/s below 1 KB/s, in KB/s below 1 MB/s, in MB/s below 1 GB/s, and in GB/s from 1 GB/s. Every traffic and speed axis tick SHALL carry its own unit, and these axes SHALL top out at 1 KB (or 1 KB/s) or more. The CPU axis SHALL top out at the instance's configured CPU limit, or, without a limit, at the visible maximum rounded up to the next multiple of 100. The memory axis SHALL be fixed at 0 to 100%.

#### Scenario: Speed units
- **WHEN** speeds of 500 B/s, 1,500 B/s, 2,500,000 B/s and 3,200,000,000 B/s are displayed
- **THEN** they read 500 B/s, 1.50 KB/s, 2.50 MB/s and 3.20 GB/s

#### Scenario: Nearly idle instance
- **WHEN** the highest visible speed is 0.02 B/s
- **THEN** the speed axis runs from 0 to 1 KB/s and no two ticks have the same label

#### Scenario: CPU axis with a limit
- **WHEN** the instance's CPU limit is 400 (four cores)
- **THEN** the CPU axis runs from 0% to 400%

#### Scenario: CPU axis without a limit
- **WHEN** the instance has no CPU limit and the highest visible CPU value is 230%
- **THEN** the CPU axis runs from 0% to 300%

### Requirement: Stopped and Unrecorded Periods
Stopped periods SHALL be drawn as a grey band labelled "not running"; a band too narrow for the label SHALL be drawn without it. The band SHALL be crossed by a pale solid line that joins the two edges, which for traffic is flat. A band that touches the start or end of the range SHALL have no line in it. Time before recording began for the instance SHALL be left blank and labelled "no record before this", with no grey band.

#### Scenario: Instance stopped for 20 minutes
- **WHEN** the selected range contains a 20-minute stopped period
- **THEN** that period shows a grey "not running" band, a pale solid line crosses it in every chart, and the traffic line has the same value at both edges

#### Scenario: Short stop in a long range
- **WHEN** a stopped period is only a few pixels wide
- **THEN** it is still crossed by one continuous pale line, and the band has no label

#### Scenario: Stopped at the start of the range
- **WHEN** the instance was stopped from before the range until the middle of it
- **THEN** the grey band has no line in it, and the traffic line starts at zero on the band's right edge

#### Scenario: Feature installed recently
- **WHEN** the 30-day range is selected and recording began 3 days ago
- **THEN** the first 27 days are blank and labelled "no record before this"

### Requirement: Chart Hover
Hovering a chart SHALL show a vertical crosshair and a tooltip with the date and time and that chart's values at the nearest point. Hovering SHALL affect only the chart under the pointer. The crosshair, the value markers and the tooltip's time SHALL always refer to the same moment. In the middle of a stopped period the tooltip SHALL say the instance was not running.

#### Scenario: Hover one chart
- **WHEN** the pointer rests on the speed chart
- **THEN** only the speed chart shows a crosshair and a tooltip with the date, time, download speed and upload speed

### Requirement: Chart Zoom
Each chart SHALL zoom independently. Wheel up SHALL zoom in around the pointer, and wheel down SHALL zoom out, down to the selected range. A chart SHALL be zoomable to at least 15 minutes. After zooming, it SHALL reload finer buckets for its visible span. At either limit, a brief notice SHALL appear near the top of that chart. Double-clicking a chart SHALL reset its zoom. Changing range, reloading or reopening the page SHALL reset all zooms.

#### Scenario: Zoom one chart
- **WHEN** the user scrolls up over the CPU chart
- **THEN** only the CPU chart zooms in and loads finer data, and the other three charts are unchanged

#### Scenario: Zoom limit notice
- **WHEN** the user scrolls down over a chart that already shows the full selected range
- **THEN** a brief "already zoomed out fully" notice appears near the top of that chart and the view does not change

### Requirement: Chart Panning
Dragging a chart horizontally SHALL move its time window, but never before 30 days ago or after the current time. A brief notice SHALL appear when either bound is reached. When a drag moves past the selected range, the selected range itself SHALL move. The range control SHALL then switch to custom, or back to the matching preset when the range again ends at the current time. Charts showing the whole range SHALL follow, and zoomed charts SHALL stay put.

#### Scenario: Dragging past the range
- **WHEN** the 6-hour preset is selected and the user drags the speed chart two hours back
- **THEN** the range control switches to custom showing the new start and end, the summary numbers update, and charts showing the whole range move with it

#### Scenario: Dragging back to now
- **WHEN** a dragged range of 6 hours is moved until it ends at the current time
- **THEN** the range control switches back to the 6-hour preset

#### Scenario: Dragging beyond the bounds
- **WHEN** the user keeps dragging past the point 30 days ago
- **THEN** the window stops at that point and a brief notice says the start of the 30-day history was reached

### Requirement: Trend Auto-Refresh
While a preset range is selected, the trend page SHALL refresh its data once a minute. It SHALL skip refreshes while a custom range is selected, while any chart is zoomed, and during a drag.

#### Scenario: Preset range refreshes
- **WHEN** the 1-hour preset is selected and no chart is zoomed
- **THEN** the charts gain the newest minute's data within a minute without user action

#### Scenario: Zoomed chart does not jump
- **WHEN** a chart is zoomed in
- **THEN** the page does not auto-refresh until the zoom is reset

### Requirement: Instance Trends Card in Existing Layouts
New installs and reset layouts SHALL include the Instance Trends card at the end of the Data Monitor page. Existing saved layouts SHALL receive it once, appended at the end. If an administrator later removes the card, it SHALL NOT be added again. The card SHALL also be available in the add-card pool.

#### Scenario: Upgrade of an existing install
- **WHEN** a panel with a saved custom layout starts the new version for the first time
- **THEN** the Data Monitor page gains the Instance Trends card at its end and the other cards are unchanged

#### Scenario: Removed card stays removed
- **WHEN** an administrator removed the card and the panel restarts
- **THEN** the card is not added back

### Requirement: Trend Page Header
The trend page's header SHALL show a back button, the instance name, its status and type as tags, a chart help button and the range control. A running instance's status tag SHALL be green. Overlong names SHALL be cut with an ellipsis, with the full name on hover. On narrow screens the header SHALL wrap without horizontal scrolling of the page.

#### Scenario: Running Docker instance
- **WHEN** the trend page of a running Docker instance opens
- **THEN** the header shows the back button, the instance name, a green "running" tag, a "Docker" tag, the help button and the range control

#### Scenario: Stopped instance
- **WHEN** the instance is stopped
- **THEN** the status tag shows its current status and is not green

#### Scenario: Back
- **WHEN** the user presses the back button
- **THEN** the Data Monitor page opens

### Requirement: Chart Help
The help button SHALL open an explanation on hover and on keyboard focus: the wheel zooms each chart on its own, dragging moves in time back to 30 days ago, double-clicking resets, and a grey band means the instance was not running. The page SHALL NOT show this text permanently.

#### Scenario: Hover the help button
- **WHEN** the pointer rests on the help button
- **THEN** a small card explains wheel, drag, double-click and the grey band

#### Scenario: Keyboard
- **WHEN** the help button receives keyboard focus
- **THEN** the same card opens

### Requirement: Traffic Across Stopped Periods
Traffic that a container moved between the last row before a stopped period and the first row after it SHALL NOT count toward any bucket's traffic or covered seconds in a history query. Stored rows SHALL keep the full value. Traffic of a new container started after the stop SHALL count.

#### Scenario: Daemon down while the container kept running
- **WHEN** no rows exist for 20 minutes, the container is the same before and after, and its counters advanced by 300 MB in that time
- **THEN** the query reports the stopped period and no bucket contains those 300 MB

#### Scenario: New container after a stop
- **WHEN** an instance was stopped for 20 minutes and its new container reports 30 MB in its first minute
- **THEN** those 30 MB count in that minute's bucket

#### Scenario: Short gap
- **WHEN** one minute of rows is missing because the daemon restarted, and the container kept running
- **THEN** the traffic of that gap still counts, because no stopped period is reported for it

### Requirement: Dark Theme Charts
In the dark theme, the charts' legend and tooltip SHALL use light text on a dark background. Switching the theme while the page is open SHALL update the charts.

#### Scenario: Legend in the dark theme
- **WHEN** the trend page is shown in the dark theme
- **THEN** the "download" and "upload" legend texts are light and readable

#### Scenario: Switch theme
- **WHEN** the user switches from light to dark while the trend page is open
- **THEN** the charts' legend and tooltip change without reloading the page

### Requirement: Exact Line Edges
In every range and at every bucket size, a chart's lines SHALL end exactly where a stopped period begins and start again exactly where it ends. They SHALL begin at the start of the range, or where the instance first ran inside it, and SHALL reach the right edge while the instance is still running. The traffic line's last value SHALL equal the range's total.

#### Scenario: Stop not aligned with the buckets
- **WHEN** the 24-hour range with 5-minute buckets contains a stop from 17:02 to 17:45
- **THEN** every line ends at 17:02 and begins again at 17:45, with no full-strength line inside the band

#### Scenario: Running until now
- **WHEN** the instance is running and the range ends at the current time
- **THEN** all lines reach the right edge of the chart without a gap

#### Scenario: Traffic total
- **WHEN** a 30-day range contains several stops
- **THEN** the traffic line's last values equal the download and upload totals in the summary cards

### Requirement: Hover Around Stopped Periods
Hovering a stopped period near one of its edges SHALL show the values at that edge: up to 24 pixels from each edge, but at most 40% of the band. Only the rest of the band SHALL say the instance was not running, without a value marker. A band narrower than 24 pixels SHALL always show the values of the nearer edge. An edge that is only the start or end of the range SHALL NOT count as an edge.

#### Scenario: Just inside a stopped period
- **WHEN** an instance stopped at 17:02 and the pointer is a few pixels inside the left edge of the band
- **THEN** the tooltip shows 17:02 with the last values before the stop, and the crosshair and markers sit on that edge

#### Scenario: Middle of a stopped period
- **WHEN** the pointer is in the middle of a band 60 pixels wide
- **THEN** the tooltip shows the time under the pointer and says the instance was not running, with no value marker

#### Scenario: Band at the edge of the range
- **WHEN** the pointer is anywhere in a band that touches the start of the range, except near its right edge
- **THEN** the tooltip says the instance was not running

#### Scenario: Very narrow band
- **WHEN** a 43-minute stop is 15 pixels wide in the 24-hour range and the pointer moves across it
- **THEN** the tooltip changes from the last values before the stop to the first values after it, and never says "not running"

### Requirement: Memory Amounts
The history query SHALL return, per bucket, the average memory amount and the memory limit. Displayed amounts SHALL use 1024-based units with at most two decimals and no trailing zeros. The memory chart's title SHALL state the amount that 100% stands for. The memory chart's tooltip SHALL show the amount, the limit and the percentage on one line. The instance trend list SHALL show the memory limit in the same units.

#### Scenario: Query
- **WHEN** a bucket covers two minutes that used 1 GiB and 2 GiB of a 4 GiB limit
- **THEN** it reports 1.5 GiB used, a 4 GiB limit and 37.5%

#### Scenario: Memory chart title
- **WHEN** the instance's memory limit is 4 GiB
- **THEN** the memory chart's title states "100% = 4 GB"

#### Scenario: Memory tooltip
- **WHEN** the pointer rests on a point where the instance used 2.04 GB of 4 GB
- **THEN** the tooltip shows "2.04 GB / 4 GB" and "51%" on one line

#### Scenario: List
- **WHEN** a running instance uses 25% of a 4 GiB limit
- **THEN** its memory column in the instance trend list reads "25% / 4 GB"
