# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: Trend Summary Numbers
The trend page SHALL show four summary numbers for the selected range: total download traffic, total upload traffic, average CPU usage and average memory usage. Each number SHALL have its own card with an icon, and CPU and memory cards SHALL use the colour of their chart. The memory card SHALL show only the percentage.

#### Scenario: Summary follows the range
- **WHEN** the range changes from 6 hours to 24 hours
- **THEN** the four numbers are recomputed for the 24-hour range

#### Scenario: Memory card
- **WHEN** the average memory usage is 2.04 GB of 4 GB
- **THEN** the memory card reads "51%" and shows no byte amounts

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
