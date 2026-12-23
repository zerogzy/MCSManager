# Spec Delta

## MODIFIED Requirements

### Requirement: Schedule Limits and Naming
The daemon SHALL enforce at most 8 schedule tasks per instance, at most 10 actions per task, and an interval between 3 and 2147483 seconds (the longest delay the timer supports, about 24.8 days) for interval schedules. Task names SHALL be filename-safe and unique within the instance, and a registration with a duplicate name SHALL be rejected.

#### Scenario: Task budget is enforced
- **WHEN** a ninth schedule task is registered for an instance that already has eight
- **THEN** the registration is rejected

#### Scenario: Sub-minimum interval is rejected
- **WHEN** an interval schedule is registered with an interval below 3 seconds
- **THEN** the registration is rejected

#### Scenario: Over-long interval is rejected
- **WHEN** an interval schedule is registered with an interval above 2147483 seconds, or with a value that is not a whole number of seconds
- **THEN** the registration is rejected with a localized error and no timer is started

#### Scenario: Duplicate name is rejected
- **WHEN** a schedule is registered with a name already used in that instance
- **THEN** the registration is rejected and the existing task is unchanged

## ADDED Requirements

### Requirement: Schedule Trigger Validation
The panel and the daemon SHALL each validate a schedule's trigger with the same rule before acting on it, and SHALL reject an invalid trigger with a localized error. The trigger type MUST be interval, daily cycle, or specified time; interval triggers follow Schedule Limits and Naming and cron triggers follow Cron Trigger Format.

#### Scenario: Unknown trigger type is rejected
- **WHEN** a schedule is registered with a trigger type other than interval, daily cycle, or specified time
- **THEN** the registration is rejected with a localized error

### Requirement: Cron Trigger Format
A cron trigger MUST be at most 100 characters and MUST have exactly six fields (second, minute, hour, day of month, month, day of week) separated by single spaces. Each field MUST be non-empty and use only digits and `*` `,` `-` `/`, the seconds field MUST NOT be `*`, and every value MUST be in range for its field.

#### Scenario: Frontend cycle and specified-time formats are accepted
- **WHEN** a schedule is registered with `8 19 14 * * 1,2,3` (daily cycle) or `5 4 13 25 12 *` (specified time)
- **THEN** both the panel and the daemon accept it

#### Scenario: Malformed expression is rejected by the panel
- **WHEN** a schedule registration reaches the panel with a cron trigger that has five or seven fields, letters such as `MON`, a double space, more than 100 characters, or an out-of-range value such as `61`
- **THEN** the panel rejects it with a localized error and does not forward it to the daemon

#### Scenario: Daemon validates independently of the panel
- **WHEN** the daemon receives a registration with an invalid trigger directly over its protocol
- **THEN** the daemon rejects it with the same localized error and stores nothing

#### Scenario: Expansion attack is rejected before parsing
- **WHEN** a cron trigger consisting of a field such as `*,*,*,…` repeated to hundreds of kilobytes is registered
- **THEN** it is rejected by the length rule before any expression parser runs, and daemon memory does not grow with the input size

### Requirement: Cron Trigger Timing
A cron trigger SHALL fire in the daemon's local time zone at every second matching all six fields. Day of week `0` and `7` SHALL both mean Sunday. When both day of month and day of week are restricted, a day SHALL match if either field matches. A date that never occurs (such as 31 February) SHALL be accepted and SHALL never fire. A fixed-time trigger whose time falls in a daylight-saving gap SHALL fire once that day, at the first valid time after the gap.

#### Scenario: Weekday cycle fires on the selected days
- **WHEN** a daily-cycle trigger `0 0 12 * * 1,3,7` is registered
- **THEN** it fires at 12:00:00 local time on Mondays, Wednesdays and Sundays only

#### Scenario: Day of month and day of week combine with OR
- **WHEN** a trigger `0 0 0 13 * 5` is registered
- **THEN** it fires at midnight on every 13th of the month and on every Friday

#### Scenario: Impossible date never fires
- **WHEN** a specified-time trigger for 31 February is registered
- **THEN** the registration succeeds and the task never fires

#### Scenario: Time inside a daylight-saving gap
- **WHEN** a fixed-time trigger at 02:30:30 meets a day on which local time jumps from 02:00 to 03:00
- **THEN** it fires once that day, at 03:00:00

### Requirement: Invalid Stored Schedules Are Skipped at Boot
When the daemon loads stored schedule tasks at startup, a task whose trigger fails Schedule Trigger Validation SHALL be skipped with one warning log line naming the instance, the task and the reason. The daemon SHALL keep starting and SHALL load the remaining tasks, and it MUST NOT modify or delete the skipped task's stored file.

#### Scenario: Invalid stored task does not stop the daemon
- **WHEN** the daemon starts with a stored task whose cron trigger is malformed or over-long, next to valid stored tasks
- **THEN** a warning is logged for the invalid task, the valid tasks are registered, and startup completes

#### Scenario: Skipped task file is preserved
- **WHEN** a stored task is skipped at startup
- **THEN** its stored file still exists with unchanged content after startup
