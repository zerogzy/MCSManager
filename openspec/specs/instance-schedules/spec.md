# instance-schedules Specification

## Purpose

Defines per-instance scheduled task automation: timed or cron-triggered action lists (start, stop, restart, kill, command, delay) with bounded counts and recurrence budgets. Schedules let administrators and assigned users automate routine instance operations without external tooling.

## Requirements

### Requirement: Schedule Task Model
The daemon SHALL represent a schedule task as a named record bound to one instance, carrying a numeric trigger type (1 = interval, 2 = daily cycle, 3 = specified time), a trigger value, a recurrence count, and an ordered list of actions, where each action has a type (delay, start, stop, restart, command, kill, backup) and a payload; the backup action has no payload. The two non-interval trigger types carry cron-style expressions.

#### Scenario: Interval trigger stores seconds
- **WHEN** an interval schedule is registered with a time value
- **THEN** the stored trigger type is interval and the trigger value is the interval in seconds

#### Scenario: Cron triggers store an expression
- **WHEN** a daily-cycle or specified-time schedule is registered
- **THEN** the stored trigger value is the cron expression, whose seconds field MUST NOT be the wildcard form

### Requirement: Legacy Schedule Migration
Legacy single-action schedule records SHALL be migrated to the action-list form at boot.

#### Scenario: Legacy record is migrated
- **WHEN** the daemon starts with a stored schedule that has a single action instead of a list
- **THEN** the schedule is loaded with an action list that holds this action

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

### Requirement: Minimum Interval of Backup Schedules
A schedule that contains a backup action SHALL fire at most every 10 minutes: its interval MUST be at least 600 seconds, and its cron trigger MUST have a single number in the seconds field and in the minutes field.

#### Scenario: Short interval with a backup is rejected
- **WHEN** an interval schedule of 300 seconds with a backup action is registered
- **THEN** the panel and the daemon each reject it with a localized error that states the 10-minute minimum

#### Scenario: Short interval without a backup is accepted
- **WHEN** an interval schedule of 5 seconds with only a command action is registered
- **THEN** the registration succeeds

### Requirement: Schedule Action Execution
When a schedule fires, the daemon SHALL execute its actions sequentially with no enforced gap between known action types. Each action SHALL apply only when its precondition holds: start only from stopped, stop only when running, restart when running or stopped, command only when running, kill always; delay SHALL pause the action chain; backup when the instance is running or stopped.

#### Scenario: Conditional actions skip safely
- **WHEN** a schedule whose first action is stop fires on an already stopped instance
- **THEN** the stop action is skipped and subsequent actions are still evaluated

#### Scenario: Actions run in order
- **WHEN** a schedule with delay, command, and stop actions fires on a running instance
- **THEN** the actions execute in their declared order with the delay honored

#### Scenario: Delay payload is milliseconds
- **WHEN** a delay action fires with a numeric payload
- **THEN** the action chain pauses for that many milliseconds (non-numeric payloads pause zero — current behavior)

### Requirement: Failing Schedule Actions
A backup that fails SHALL be reported on the backup page only, and the remaining actions SHALL still run. An error in any other action SHALL skip the remaining actions of that firing but SHALL NOT unregister the task (current behavior).

#### Scenario: Server starts again after a failed backup
- **WHEN** a schedule "stop, backup, start" fires and the backup fails because the storage is unreachable
- **THEN** the failure appears on the backup page and the instance is started

#### Scenario: A failing action ends the firing
- **WHEN** an action throws during a firing
- **THEN** the remaining actions of that firing are skipped and the task stays registered

### Requirement: Waiting for a Scheduled Backup
The next action after a backup SHALL start only when the backup has ended. A scheduled backup SHALL wait in the node's queue for at most 1 hour and then fail.

#### Scenario: Start waits for the backup
- **WHEN** a schedule "backup, command" fires and the backup takes three minutes
- **THEN** the command is sent after the backup has ended

#### Scenario: Long queue does not keep the server down
- **WHEN** a schedule "stop, backup, start" fires and the backup is still queued after 1 hour
- **THEN** the backup fails with the reason "waited too long in the queue" and the instance is started

### Requirement: Skipped and Interrupted Backup Actions
A backup action SHALL be skipped without a failure when the instance is busy, has an unfinished restore, or already has a backup or restore running or queued. A firing of a schedule that contains a backup SHALL be skipped while the previous firing of the same schedule is still running. When a backup action ends because the daemon is shutting down, the remaining actions of that firing SHALL NOT run.

#### Scenario: Daemon shuts down during a scheduled backup
- **WHEN** the daemon is shut down while a schedule "stop, backup, start" is backing up
- **THEN** the backup ends and the instance is not started

#### Scenario: Previous firing still running
- **WHEN** a schedule "stop, backup, start" with a 10-minute interval fires while its previous firing is still backing up
- **THEN** the new firing does nothing

### Requirement: Recurrence Count Semantics
A recurrence count of -1 (or an empty count on cron triggers) SHALL run the task indefinitely; a count of 1 SHALL delete the task after its execution; any other positive count SHALL decrement by one after each execution and delete the task when the next firing sees the budget exhausted. The decrement SHALL be held in memory only and MUST NOT be written back to the stored record (current behavior: a daemon restart restores the original budget).

#### Scenario: Finite budget expires
- **WHEN** a schedule with count 2 has fired twice in one daemon run
- **THEN** the task is removed and no further execution occurs

#### Scenario: Budget is restored on daemon restart
- **WHEN** a schedule with count 2 fires once and the daemon is restarted
- **THEN** the loaded record still shows count 2 and the task can fire twice more

#### Scenario: Infinite schedule persists
- **WHEN** a schedule with count -1 fires
- **THEN** it remains registered and fires again on the next trigger

### Requirement: Schedule Persistence and Cleanup
The daemon SHALL persist each schedule task as one JSON file per (instance, name) pair through the shared storage subsystem. Deleting an instance SHALL remove all of that instance's schedule tasks.

#### Scenario: Schedules survive daemon restart
- **WHEN** a schedule is registered and the daemon restarts
- **THEN** the schedule is loaded and continues to fire

#### Scenario: Instance deletion purges schedules
- **WHEN** an instance is deleted
- **THEN** all schedule task files for that instance are removed

### Requirement: Schedule Access Control
The panel SHALL expose schedule listing, registration, and deletion only to administrators and users assigned to the target instance, and SHALL validate schedule names against the file-name blacklist before forwarding registration to the daemon. A regular user SHALL be able to register a schedule with a backup action only while regular users may use backups; schedules that already exist SHALL continue to run when that permission is withdrawn.

#### Scenario: Assigned user manages schedules
- **WHEN** a regular user assigned to an instance lists, registers, or deletes a schedule for that instance
- **THEN** the request is accepted and forwarded to the daemon

#### Scenario: Non-owner cannot touch schedules
- **WHEN** a regular user requests schedule operations for an instance they are not assigned
- **THEN** the request is rejected as unauthorized

#### Scenario: Backup action without permission
- **WHEN** backups are not allowed for regular users and a regular user registers a schedule with a backup action
- **THEN** the request is rejected, and the schedule editor shows the action disabled with the reason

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

### Requirement: Schedule Action Validation
The panel and the daemon SHALL each reject a schedule registration that contains an action of an unknown type, with a localized error. The panel SHALL reject a backup action for a node that does not support backups. The daemon SHALL reject a backup action for the global node instance. The schedule list SHALL show the actions of each schedule in order.

#### Scenario: Unknown action is rejected
- **WHEN** a schedule with an action of type `foo` is registered
- **THEN** the registration is rejected and nothing is stored

#### Scenario: Stored schedule with an unknown action still loads
- **WHEN** the daemon starts with a stored schedule that contains an unknown action type
- **THEN** the schedule is loaded, and that action is skipped when it fires
