# Proposal

## Why

Instances have no backup: a broken update, a corrupted world or a mistaken delete can only be repaired from copies the user made by hand. Users need to back up selected files of an instance to an S3 storage they own, keep several restore points without paying for the same data twice, and return to one of them from the panel.

## What Changes

- New **Backup** page for every ordinary instance: back up now, list, browse, restore, delete, and settings (what to back up, how many backups to keep, storage limit).
- Backups are incremental in storage only. Every backup in the list is complete on its own, and deleting one never affects another. The UI does not distinguish full from incremental.
- Backups work while the instance is running. A backup either succeeds or fails: a file that exists but cannot be read makes it fail.
- Restore of a whole backup or of selected files, only into the same instance and only while it is stopped, in two modes: "return to the state at backup time" (extra files are deleted) or "only put back the files in the backup". A restore that does not finish marks the instance, and the instance cannot start until a restore succeeds or the user dismisses the mark.
- Retention keeps the newest N backups (default 7), manual and scheduled together. A storage limit per instance (default 50 GB, fixed in code) refuses new backups once it is reached. Deleted data is reclaimed at once.
- New schedule action **backup**. Schedules that contain it run at most every 10 minutes.
- New panel settings page **Backup**: S3 address, bucket, folder, Access Key, Secret Key, connection test per node, and a switch that lets regular users use backups (off by default). The panel sends the storage settings to every node.
- Deleting an instance deletes its backups first. While the storage is unreachable, an instance that has backups cannot be deleted.
- The daemon ships the restic binary (v0.20.0). A node that lacks it, such as one upgraded through self-update, downloads it from the restic release and verifies its hash.

Not in this version: downloading a backup to a computer, notifications about success or failure, periodic integrity checks, restoring into another instance, an automatic backup before a restore.

## Capabilities

### New Capabilities

- `instance-backup`: creating, listing, browsing, restoring, keeping and deleting the backups of an instance, including scope, limits, queueing, failure reporting and access rules.
- `backup-storage`: the panel-wide S3 settings, their distribution to nodes, handling of the secret, connection tests, and availability of the backup component on a node.

### Modified Capabilities

- `instance-management`: deleting an instance also deletes its backups and can be refused because of them; start, restart, update and reinstall are refused while a restore is unfinished; a running restore occupies the busy state and is not ended by kill or by the generic task stop; the workspace directory cannot change during a backup or restore.
- `instance-schedules`: new `backup` action, unknown action types are refused, minimum interval for schedules with a backup, and a failed backup does not stop the remaining actions.
- `release-artifacts`: install packages contain the verified backup component and its license.

## Impact

- **daemon**: new backup service (restic runner, node-wide queue, records, small S3 client), new router, and checks in start, restart, update, reinstall, instance update and delete, schedules, shutdown and boot. New runtime data under `data/InstanceBackup/`, `data/BackupStorage/` and `data/BackupCache/`.
- **panel**: new backup router, storage settings routes, push to nodes, two-step instance deletion, access rule, operation log types, layout migration.
- **frontend**: backup page, file picker, settings page, schedule action, delete dialogs, start buttons that are disabled with a reason.
- **common**: shared validation of schedule actions; shared type for the instance flags.
- **Build and release**: one script fetches and verifies restic for release, CI, Docker and development. The Linux packages and images grow by about 25 MB compressed, the Windows packages by about 13 MB.
- **Dependencies**: no new npm package. New bundled binary: restic v0.20.0 (BSD 2-Clause).
- **External**: needs an S3-compatible storage. Without one the feature stays inactive and nothing else changes.
- **Security**: backups are not encrypted, and every node holds the same storage key. `design.md` lists the consequences, which the user accepted.
