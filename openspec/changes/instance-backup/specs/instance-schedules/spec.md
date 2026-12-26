# Spec Delta

## MODIFIED Requirements

### Requirement: Schedule Task Model
The daemon SHALL represent a schedule task as a named record bound to one instance, carrying a numeric trigger type (1 = interval, 2 = daily cycle, 3 = specified time), a trigger value, a recurrence count, and an ordered list of actions, where each action has a type (delay, start, stop, restart, command, kill, backup) and a payload; the backup action has no payload. The two non-interval trigger types carry cron-style expressions. Legacy single-action schedule records SHALL be migrated to the action-list form at boot.

#### Scenario: Interval trigger stores seconds
- **WHEN** an interval schedule is registered with a time value
- **THEN** the stored trigger type is interval and the trigger value is the interval in seconds

#### Scenario: Cron triggers store an expression
- **WHEN** a daily-cycle or specified-time schedule is registered
- **THEN** the stored trigger value is the cron expression, whose seconds field MUST NOT be the wildcard form

### Requirement: Schedule Limits and Naming
The daemon SHALL enforce at most 8 schedule tasks per instance, at most 10 actions per task, and an interval between 3 and 2147483 seconds (the longest delay the timer supports, about 24.8 days) for interval schedules. A schedule that contains a backup action SHALL fire at most every 10 minutes: its interval MUST be at least 600 seconds, and its cron trigger MUST have a single number in the seconds field and in the minutes field. Task names SHALL be filename-safe and unique within the instance, and a registration with a duplicate name SHALL be rejected.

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

#### Scenario: Short interval with a backup is rejected
- **WHEN** an interval schedule of 300 seconds with a backup action is registered
- **THEN** the panel and the daemon each reject it with a localized error that states the 10-minute minimum

#### Scenario: Short interval without a backup is accepted
- **WHEN** an interval schedule of 5 seconds with only a command action is registered
- **THEN** the registration succeeds

### Requirement: Schedule Action Execution
When a schedule fires, the daemon SHALL execute its actions sequentially with no enforced gap between known action types. Each action SHALL apply only when its precondition holds: start only from stopped, stop only when running, restart when running or stopped, command only when running, kill always; delay SHALL pause the action chain; backup when the instance is running or stopped. The next action after a backup SHALL start only when the backup has ended. A backup that fails SHALL be reported on the backup page only, and the remaining actions SHALL still run. A backup SHALL be skipped without a failure when the instance is busy, has an unfinished restore, or already has a backup or restore running or queued. A scheduled backup SHALL wait in the node's queue for at most 1 hour and then fail. A firing of a schedule that contains a backup SHALL be skipped while the previous firing of the same schedule is still running. An error in any other action SHALL skip the remaining actions of that firing but SHALL NOT unregister the task (current behavior).

#### Scenario: Conditional actions skip safely
- **WHEN** a schedule whose first action is stop fires on an already stopped instance
- **THEN** the stop action is skipped and subsequent actions are still evaluated

#### Scenario: Actions run in order
- **WHEN** a schedule with delay, command, and stop actions fires on a running instance
- **THEN** the actions execute in their declared order with the delay honored

#### Scenario: A failing action ends the firing
- **WHEN** an action throws during a firing
- **THEN** the remaining actions of that firing are skipped and the task stays registered

#### Scenario: Delay payload is milliseconds
- **WHEN** a delay action fires with a numeric payload
- **THEN** the action chain pauses for that many milliseconds (non-numeric payloads pause zero — current behavior)

#### Scenario: Server starts again after a failed backup
- **WHEN** a schedule "stop, backup, start" fires and the backup fails because the storage is unreachable
- **THEN** the failure appears on the backup page and the instance is started

#### Scenario: Start waits for the backup
- **WHEN** a schedule "backup, command" fires and the backup takes three minutes
- **THEN** the command is sent after the backup has ended

#### Scenario: Long queue does not keep the server down
- **WHEN** a schedule "stop, backup, start" fires and the backup is still queued after 1 hour
- **THEN** the backup fails with the reason "waited too long in the queue" and the instance is started

#### Scenario: Previous firing still running
- **WHEN** a schedule "stop, backup, start" with a 10-minute interval fires while its previous firing is still backing up
- **THEN** the new firing does nothing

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

## ADDED Requirements

### Requirement: Schedule Action Validation
The panel and the daemon SHALL each reject a schedule registration that contains an action of an unknown type, with a localized error. The panel SHALL reject a backup action for a node that does not support backups. The daemon SHALL reject a backup action for the global node instance. The schedule list SHALL show the actions of each schedule in order.

#### Scenario: Unknown action is rejected
- **WHEN** a schedule with an action of type `foo` is registered
- **THEN** the registration is rejected and nothing is stored

#### Scenario: Stored schedule with an unknown action still loads
- **WHEN** the daemon starts with a stored schedule that contains an unknown action type
- **THEN** the schedule is loaded, and that action is skipped when it fires
