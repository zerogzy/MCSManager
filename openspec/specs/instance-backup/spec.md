# instance-backup Specification

## Purpose

Defines how the files of one instance are backed up to the panel's S3 storage, kept, browsed, restored and deleted: what a backup contains, when it counts as successful, how many are kept, how a restore treats existing files, what happens when a restore does not finish, and who may do what.

## Requirements

### Requirement: Backup Content
A backup SHALL contain the files of the instance's workspace selected by the backup scope at the time it runs. Extra directories mounted into a Docker instance are outside the workspace and SHALL NOT be backed up.

#### Scenario: Mounted directory is left out
- **WHEN** a Docker instance with an extra mounted directory is backed up
- **THEN** the backup contains the files of the workspace and none of the mounted directory

### Requirement: Independent and Incremental Backups
Every backup in the list SHALL be restorable on its own, and deleting any backup MUST NOT affect another one. Data that an earlier backup of the same instance already stored SHALL NOT be uploaded again. A backup of unchanged files SHALL still produce a new entry in the list. The UI SHALL NOT distinguish full from incremental backups.

#### Scenario: Deleting the oldest backup keeps the others complete
- **WHEN** an instance has three backups, the oldest is deleted, and the newest is restored as a whole
- **THEN** every restored file is identical to the file at the time of the newest backup

#### Scenario: Unchanged files produce a new entry without new data
- **WHEN** a backup runs and no file changed since the previous one
- **THEN** a new entry appears in the list and no file content is uploaded again

### Requirement: Backup Scope
The scope of an instance SHALL be one of: the whole workspace (default), the whole workspace except selected items, or only selected items. A selected folder SHALL stand for everything below it. The settings SHALL require at least one item in the two modes that need a selection. Scope items that no longer exist SHALL be skipped; when none of the selected items exists the backup SHALL fail with the reason "selected files do not exist".

#### Scenario: Excluded folder is left out
- **WHEN** the scope is the whole workspace except `plugins/dynmap` and a backup runs
- **THEN** the backup contains the rest of `plugins` and nothing below `plugins/dynmap`

#### Scenario: A missing selected item is skipped
- **WHEN** the scope selects `world` and `world_nether`, only `world` exists, and a backup runs
- **THEN** the backup succeeds and contains `world`

### Requirement: Scope and Selection Path Safety
Every path a user submits, as a scope item, a restore selection or a folder to browse, SHALL be relative to the workspace and MUST stay inside it. The daemon SHALL check scope items when they are saved and again before each backup, and SHALL refuse an illegal path with an error instead of dropping it. File names SHALL be matched literally, whatever characters they contain.

#### Scenario: Path outside the workspace is refused
- **WHEN** a user saves the scope item `../other-instance/world`
- **THEN** the request is refused, the stored scope is unchanged, and no backup reads that path

#### Scenario: Names with pattern characters are literal
- **WHEN** a user restores only `mods/[1.20.1] jei.jar` while the backup also contains `mods/1 jei.jar`
- **THEN** only `mods/[1.20.1] jei.jar` is restored

### Requirement: Symbolic Links in the Scope
A scope item that lies below a symbolic link MUST be refused, so files outside the workspace are never read. A symbolic link inside the scope SHALL be stored as a link and never followed, also when a program in the running instance replaces a folder with a link during the backup. On a system that cannot guarantee this, the daemon SHALL log a warning.

#### Scenario: Item below a link is refused
- **WHEN** `link` points to a directory outside the workspace and the scope item `link/data` was saved before the link was created
- **THEN** the next backup fails with an error naming the item, and nothing outside the workspace is read

#### Scenario: A link in the scope is stored as a link
- **WHEN** the whole workspace is backed up and contains a symbolic link to `/etc`
- **THEN** the backup contains the link itself and no file of `/etc`

### Requirement: Backup Success and Failure
A backup SHALL have exactly two outcomes, success or failure. A file deleted while the backup runs SHALL NOT count as an error. A file that changes while the backup runs SHALL be stored as it was read. When any other file in the scope cannot be read, the daemon SHALL retry the backup once; if a file still cannot be read, the backup SHALL fail, SHALL NOT appear in the list, and the earlier backups SHALL be kept.

#### Scenario: Files deleted during a backup
- **WHEN** a running server creates and deletes temporary files during a backup
- **THEN** the backup succeeds

#### Scenario: Unreadable file fails the backup
- **WHEN** a file in the scope cannot be read because of its permissions
- **THEN** after one retry the backup fails, the list is unchanged, and the page names that file

### Requirement: Failure Reporting
The backup page SHALL show when and why the most recent backup failed until a later backup succeeds. The original error text SHALL go to the node log only. Cancelling a backup is not a failure.

#### Scenario: Cancelled backup leaves no failure
- **WHEN** a user cancels a running backup
- **THEN** no entry is added to the list and no failure message is shown

### Requirement: Failure Reasons
The reason of a failed backup SHALL be one short sentence chosen from a fixed set: storage limit reached, storage unreachable, storage refused access, no progress for 5 minutes, node restarted, a file could not be read (with its path), selected files do not exist, waited too long in the queue, backup component missing, or an unknown error.

#### Scenario: Scheduled backup fails overnight
- **WHEN** a scheduled backup fails because the storage is unreachable and the user opens the backup page later
- **THEN** the page shows the time of the failure and "storage unreachable", without the address, bucket or raw error text

### Requirement: Retention
Each instance SHALL keep the newest N backups, where N is a setting from 1 to 100 with a default of 8. Manual and scheduled backups SHALL count together. After a successful backup the daemon SHALL delete the oldest backups beyond N; a failed backup SHALL NOT delete any. Lowering N SHALL take effect after the next successful backup, and the settings SHALL say how many backups will be deleted then.

#### Scenario: The eighth backup removes the oldest
- **WHEN** eight backups exist, N is 8, and another backup succeeds
- **THEN** the list holds the eight newest backups

#### Scenario: A failed backup deletes nothing
- **WHEN** eight backups exist, N is 8, and the next backup fails
- **THEN** all eight backups remain

### Requirement: Storage Limit
Each instance SHALL have a storage limit counted in the space its backups really occupy in the storage, including leftovers of failed backups. The default SHALL be 50 GB and SHALL be fixed in code; it MUST NOT appear in the panel settings. Only administrators SHALL be able to change it per instance, to at least 1 GB. Lowering the limit MUST NOT delete backups.

#### Scenario: Limit below one gigabyte is refused
- **WHEN** an administrator sets the limit to 0
- **THEN** the request is refused and the stored limit is unchanged

#### Scenario: Regular user cannot change the limit
- **WHEN** a regular user sends a settings request that contains a storage limit
- **THEN** the request is refused and the stored limit is unchanged

### Requirement: Reaching the Storage Limit
When the occupied space has reached the storage limit and is confirmed by the storage, a new backup SHALL be refused before it starts; when leftovers are part of that space, the backup SHALL be accepted, SHALL free them first, and SHALL fail with the reason "storage limit reached" if the limit is still reached. No estimate SHALL be made beforehand, so one backup may exceed the limit.

#### Scenario: Limit reached
- **WHEN** an instance occupies 50 GB with a limit of 50 GB
- **THEN** the backup button is disabled with the reason, and a scheduled backup fails with the reason "storage limit reached"

#### Scenario: Leftovers do not block backups for good
- **WHEN** an instance has reached its limit because of the leftovers of a failed backup, and a backup is started
- **THEN** the leftovers are deleted first, and the backup continues when the occupied space is below the limit

### Requirement: Storage Limit While the Space Is Unconfirmed
The occupied space SHALL count as unconfirmed whenever the stored value may be outdated, for example after a deletion or after the daemon has started, until the storage has been read again. While it is unconfirmed, a backup of an instance at its limit SHALL be accepted, SHALL count the space first, and SHALL fail with the reason "storage limit reached" if the limit is still reached. The backup button SHALL NOT be disabled for the limit while the storage is being read.

#### Scenario: Backup right after a deletion
- **WHEN** an instance at its limit has a backup deleted, and a backup is started before the space has been counted again
- **THEN** the backup is accepted, the space is counted first, and the backup continues when the occupied space is below the limit

#### Scenario: Still at the limit
- **WHEN** a backup is accepted while the space is unconfirmed, and counting shows that the limit is still reached
- **THEN** the backup fails with the reason "storage limit reached"

### Requirement: Space Reclamation
Deleting backups, by hand or by retention, SHALL free all data that no remaining backup needs, as part of the same operation. Leftovers of failed or cancelled backups SHALL be freed by the next deletion or successful backup, and before a backup that would otherwise be refused because of the storage limit.

#### Scenario: No unused data remains after a deletion
- **WHEN** a backup is deleted and the operation finishes
- **THEN** the storage holds only data that the remaining backups need

### Requirement: Restore Preconditions
A restore SHALL write only into the instance the backup belongs to, and SHALL be accepted only while that instance is stopped and no other task runs on it. For a Docker instance the daemon SHALL also check that no container of that instance is running. The page SHALL disable the restore buttons with the reason as soon as the precondition fails, and SHALL keep browsing available.

#### Scenario: Running instance
- **WHEN** a user opens the backup page of a running instance
- **THEN** the restore buttons are disabled with the reason "stop the instance first", and the contents of a backup can still be browsed

#### Scenario: Container still running
- **WHEN** a restore is requested for a Docker instance shown as stopped while a container of that instance is running
- **THEN** the restore is refused and no file changes

### Requirement: Restore Confirmation
Before a restore starts, the confirmation SHALL name what is restored, SHALL say that the current files are not backed up automatically, and SHALL warn when a whole backup is larger than the instance's disk limit, so that the instance could not start afterwards, without preventing the restore.

#### Scenario: Backup is larger than the disk limit
- **WHEN** a user is about to restore a whole backup that is larger than the disk limit of the instance
- **THEN** the confirmation warns that the instance could not start afterwards, and the restore can still be started

### Requirement: Restore Content and Modes
A user SHALL be able to restore a whole backup or selected files and folders of it, in one of two modes. "Return to the state at backup time" (default) SHALL make the restored area identical to the backup, deleting files that were added since. "Only put back the files in the backup" SHALL overwrite files of the same name and keep all others. Restored files SHALL have the owner and permissions they had at backup time, as far as the node's own permissions allow.

#### Scenario: Extra files are deleted
- **WHEN** `plugins/new.jar` was added after the backup and the whole backup is restored in the default mode
- **THEN** `plugins/new.jar` no longer exists

#### Scenario: Extra files are kept in the second mode
- **WHEN** the same backup is restored with "only put back the files in the backup"
- **THEN** `plugins/new.jar` still exists

### Requirement: Restore Leaves Everything Else Unchanged
In both restore modes, everything outside the scope of that backup or outside the selection MUST stay unchanged, also when a selected folder contains items that the backup does not cover.

#### Scenario: Excluded folder survives a whole restore
- **WHEN** a backup made with `plugins/dynmap` excluded is restored as a whole in the default mode
- **THEN** the current contents of `plugins/dynmap` are unchanged

#### Scenario: Selected folder is wider than the scope
- **WHEN** a backup made with only `world/region` selected is restored by selecting `world` in the default mode
- **THEN** `world/region` is as it was at backup time and everything else in `world` is unchanged

#### Scenario: Items never backed up survive
- **WHEN** a backup made with only `world` selected is restored as a whole in the default mode
- **THEN** files outside `world` are unchanged

#### Scenario: Selected folder next to an excluded one
- **WHEN** only `plugins` is restored in the default mode from a backup that excluded `plugins/dynmap`
- **THEN** `plugins` matches the backup and `plugins/dynmap` is unchanged

### Requirement: Restore Stays Inside the Workspace
A restore MUST NOT create, change or delete anything outside the instance's workspace. Before writing, the daemon SHALL check that no parent folder of a restored item is a symbolic link, and SHALL refuse the restore otherwise. A restore that deletes extra files SHALL be refused when the affected area contains the workspace of another instance.

#### Scenario: Parent folder was replaced by a link
- **WHEN** `world` was replaced by a link to a directory outside the workspace and a user restores only `world/level.dat`
- **THEN** the restore is refused and the outside directory is unchanged

#### Scenario: Another instance lives inside
- **WHEN** the workspace of instance B lies inside the workspace of instance A and a whole restore of A in the default mode is requested
- **THEN** the restore is refused and both workspaces are unchanged

### Requirement: Unfinished Restore
When a restore starts writing and then fails, is cancelled or is interrupted, the instance SHALL be marked "restore unfinished", and the mark SHALL survive a daemon restart. The mark SHALL be removed by a successful restore that covers everything the unfinished one covered, or by "dismiss" after a confirmation. A restore that covers only part of it SHALL leave the mark. A restore cancelled while it is still queued SHALL NOT set the mark.

#### Scenario: Node restarts during a restore
- **WHEN** the daemon stops while a restore is writing and starts again
- **THEN** the instance is marked "restore unfinished" and auto start does not start it

#### Scenario: Partial restore keeps the mark
- **WHEN** a whole restore failed and the user then restores only `world` successfully
- **THEN** the instance is still marked and cannot start

#### Scenario: Restoring again removes the mark
- **WHEN** a whole restore failed and the same or another whole restore covering the same files succeeds
- **THEN** the mark is removed and the instance can start

### Requirement: Instance with an Unfinished Restore
While an instance is marked "restore unfinished":
- the instance SHALL NOT start, by any means;
- new backups, updates and reinstalls SHALL be refused, and scheduled backups SHALL be skipped without being recorded as failed;
- the interface SHALL disable these actions with the reason, and the backup page SHALL offer "restore again" and "dismiss".

#### Scenario: Failed restore blocks starting
- **WHEN** a restore fails halfway and a user, a schedule, or auto start tries to start the instance
- **THEN** the start is refused with a reason that points to the backup page

#### Scenario: Good backups are not pushed out
- **WHEN** an hourly schedule with a backup fires while the instance is marked
- **THEN** no backup is made and no older backup is deleted

### Requirement: Restoring State
From the moment a restore is accepted until it ends, including the time it waits in the queue, the instance SHALL be busy: it cannot start, be updated, reinstalled or deleted, and file management changes are refused. The interface SHALL show that a restore is running and SHALL disable the kill button with a reason that points to the backup page. A running restore SHALL end early only through "cancel" on the backup page or a daemon shutdown. Uploads and SFTP writes keep their existing rules.

#### Scenario: Kill does not end a restore
- **WHEN** a kill request reaches the daemon for an instance that is being restored
- **THEN** the restore continues

### Requirement: One Task at a Time
A node SHALL run at most one backup, restore or backup deletion at a time; others SHALL wait in the order they arrived. The page SHALL show a waiting task as queued, with the number of tasks ahead, and allow cancelling it. An instance SHALL have at most one such task running or queued; the page SHALL disable the other actions with the reason. Browsing SHALL stay available while a backup or a deletion runs. Queued tasks SHALL NOT survive a daemon restart.

#### Scenario: Second instance waits
- **WHEN** a backup of instance A runs and a user starts a backup of instance B on the same node
- **THEN** B shows as queued with one task ahead and starts when A's task ends

#### Scenario: Second request for the same instance is refused
- **WHEN** a backup of an instance is running and another backup of it is requested
- **THEN** the request is refused with the reason

### Requirement: Progress of a Running Task
The page SHALL show the progress of a running task and refresh it without user action. A running backup or restore SHALL be the first row of the backup list, from the moment the user starts it, on every page of the list, also when there are no backups, and SHALL NOT count as a backup.

#### Scenario: Backup is visible at once
- **WHEN** a user starts a backup
- **THEN** the first row appears immediately with an empty progress bar and later shows the checked files and bytes

### Requirement: Content of a Task Row
The row of a running backup or restore SHALL show a progress bar without a percentage, and below it the checked files and bytes of a backup, or the restored bytes of a restore, each with the total; while no total is known it SHALL say that files are being checked, and while old backups are removed the bar SHALL stay full. A queued task SHALL be the first row as well, with its kind and the number of tasks ahead and without a bar.

#### Scenario: Total is not known yet
- **WHEN** a backup runs and its total is not known yet
- **THEN** its row says that files are being checked and shows a progress bar without a percentage

#### Scenario: Queued task has a row
- **WHEN** a backup waits behind two other tasks
- **THEN** its row names the kind and two tasks ahead, without a bar

### Requirement: Progress of a Deletion
A running deletion SHALL NOT have a row; the delete button of each backup being deleted SHALL say so instead, also after the page is reloaded.

#### Scenario: One backup is being deleted
- **WHEN** a user deletes one of three backups and reloads the page while the deletion runs
- **THEN** the delete button of that backup shows "deleting" and the other two do not

### Requirement: Stalled and Cancelled Tasks
A task that makes no progress for 5 minutes SHALL be ended and treated as failed; time spent in the queue SHALL NOT count. A backup or restore SHALL be cancellable while it runs; cancelling a running restore SHALL require a confirmation that says that the instance files will be incomplete.

#### Scenario: Storage disappears during a backup
- **WHEN** the storage becomes unreachable during a backup and stays so
- **THEN** 5 minutes after the last progress the backup fails with the reason "no progress for 5 minutes"

#### Scenario: Short outage is survived
- **WHEN** the storage is unreachable for one minute during a restore and then returns
- **THEN** the restore continues and succeeds

### Requirement: Restart Recovery
On shutdown the daemon SHALL end running backup tasks before it exits. On start it SHALL end backup processes left over from the previous run and mark an interrupted backup as failed with the reason "node restarted". The list SHALL follow the backups that really exist in the storage: when they differ, an interrupted backup SHALL be removed from the storage, and a complete backup that is missing from the list SHALL be added.

#### Scenario: Daemon killed during a backup
- **WHEN** the daemon process is killed during a backup and started again
- **THEN** no backup process of the earlier run remains, the page shows the failure "node restarted", and the next backup succeeds

### Requirement: Browsing a Backup
A user SHALL be able to browse a backup folder by folder and select files and folders across folders for a restore. Listing SHALL be paged and MUST NOT change the backup or the instance. "Restore everything" SHALL be available from the same view.

#### Scenario: Selection is kept across folders
- **WHEN** a user selects `world/level.dat`, opens `plugins`, and selects `a.jar`
- **THEN** both items are selected, and "only show selected" lists both with their full paths

### Requirement: Deleting Backups
A user SHALL be able to delete a single backup after a confirmation. Administrators SHALL additionally be able to delete all backups of an instance after a confirmation; regular users SHALL NOT be offered this. Reinstalling an instance MUST NOT delete its backups.

#### Scenario: Clear all
- **WHEN** an administrator clears all backups of an instance
- **THEN** the list is empty and nothing of this instance remains in the storage

#### Scenario: Reinstall keeps backups
- **WHEN** an instance with backups is reinstalled
- **THEN** its backups are still listed and can be restored

### Requirement: Backup Access Control
Backup operations SHALL require that the caller is assigned to the instance or is an administrator. Regular users SHALL additionally need the panel switch "allow regular users to use backups"; while it is off they SHALL NOT see the entry, their requests SHALL be refused, and existing schedules with a backup SHALL continue to run.

#### Scenario: Switch is off
- **WHEN** the switch is off and a regular user calls any backup endpoint for an assigned instance
- **THEN** the request is refused, while administrators keep access

#### Scenario: Unassigned instance
- **WHEN** a regular user requests a backup operation on an instance they are not assigned
- **THEN** the request is refused before it reaches the daemon

### Requirement: Backups While File Management Is Disabled
While file management is disabled for regular users, they SHALL still be able to back up, restore a whole backup, change the number of kept backups and delete backups, but SHALL NOT browse a backup, restore selected files or change the scope.

#### Scenario: File management disabled
- **WHEN** backups are allowed and file management is disabled for regular users
- **THEN** a regular user can restore a whole backup, and a request to list its files is refused

### Requirement: Unavailable States
The backup page SHALL open in every state and explain what is missing: no storage configured (administrators get a link to the settings, regular users are told to contact the administrator), storage unreachable, node offline, node too old, or backup component missing. Actions that cannot work in that state SHALL be disabled with the reason, and actions that can still work SHALL stay enabled.

#### Scenario: Old node
- **WHEN** the node's version does not support backups
- **THEN** the page says that the node must be upgraded, instead of showing a timeout

### Requirement: Unreachable Storage on the Backup Page
While the storage is unreachable, the list SHALL still be shown, and backing up, browsing, restoring and deleting SHALL be disabled.

#### Scenario: Storage unreachable
- **WHEN** the storage cannot be reached and a user opens the backup page
- **THEN** within 6 seconds the page shows the known backups, says that the storage cannot be reached, and disables the buttons with that reason

### Requirement: Global Node Instance Is Excluded
Backups SHALL NOT be available for the global node instance or for an instance whose workspace is the root directory. The daemon and the panel SHALL refuse every backup operation on them, and the entry SHALL be hidden.

#### Scenario: Direct request for the global instance
- **WHEN** an administrator calls the backup endpoint for `global0001`
- **THEN** the request is refused and nothing is read or written

### Requirement: Backup Audit Logging
The panel SHALL record manual backups, restores, deletions (single and all), dismissing an unfinished restore, and changes of the backup settings in the operation log, with the operator and the instance; a restore entry SHALL name the backup, the mode, and whether it was whole or partial. Entries SHALL follow the instance category switch. Scheduled backups and automatic deletions SHALL NOT be logged there.

#### Scenario: Restore is logged
- **WHEN** a user starts a restore of selected files
- **THEN** the operation log shows the user, the instance, the time of the backup, the mode, and that it was partial
