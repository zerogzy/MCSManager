## MODIFIED Requirements

### Requirement: Update source resolution
Panel and daemon SHALL resolve their update source from an ordered candidate list of `updateSourceUrl` (primary) then `updateSourceUrlFallback` (backup): non-empty values win over their defaults; empties skipped, duplicates collapsed. Fetching moves to the next candidate only on fetch-level failure (timeout, connection error, HTTP non-2xx, redirect limit, invalid JSON). If all candidates fail or are empty, no update is offered. The daemon prefers panel-forwarded values over local configuration.

#### Scenario: Default source is the GitHub Release manifest
- **WHEN** the operator has configured no `updateSourceUrl`
- **THEN** the system checks for updates against `https://github.com/zerogzy/MCSManager/releases/latest/download/mcsmanager_update_manifest.json` first

#### Scenario: Operator override wins
- **WHEN** the operator sets `updateSourceUrl` to a custom URL
- **THEN** update information is fetched from that URL first instead of the default

#### Scenario: Default backup source is the legacy manifest
- **WHEN** the operator has configured no `updateSourceUrlFallback`
- **THEN** the legacy `https://mcsmanager.com/upgrade/manifest.json` is no longer used: the backup candidate is empty and contributes no candidate to the source list

#### Scenario: Empty backup source tries only the primary source
- **WHEN** `updateSourceUrlFallback` is empty and fetching the manifest from the primary source fails
- **THEN** no other URL is requested (in particular no official MCSManager URL), no update is offered, and the error is surfaced

#### Scenario: Primary fetch failure falls back to the backup source
- **WHEN** fetching or parsing the manifest from the primary source fails with a timeout, connection error, HTTP non-2xx, redirect limit, or invalid JSON, and a backup source is configured
- **THEN** the system fetches the manifest from the backup source and reports update information from it

#### Scenario: Empty primary source uses the backup source directly
- **WHEN** `updateSourceUrl` is empty and `updateSourceUrlFallback` is set
- **THEN** the backup source is the first and only candidate used for update information

#### Scenario: Semantic manifest problems never cross sources
- **WHEN** a source serves a parseable manifest whose entry for the side being updated is missing or whose version is malformed
- **THEN** the system reports no update for that side and does not fetch from another source

#### Scenario: All sources failing stays silent
- **WHEN** every configured source fails to yield a parseable manifest
- **THEN** no update is offered, no download is started, and the error is surfaced instead of an update prompt

#### Scenario: Empty source disables the feature
- **WHEN** `updateSourceUrl` and `updateSourceUrlFallback` are both empty
- **THEN** no update information is reported and no update is offered

#### Scenario: Reported update info names the source that answered
- **WHEN** update information is reported after a successful manifest fetch
- **THEN** the reported update source is the URL that served the manifest; when no fetch succeeded it is the first configured candidate, and when the feature is disabled it is empty

#### Scenario: Panel-forwarded source reaches the daemon
- **WHEN** the panel queries a daemon for update information or triggers a daemon update while carrying its own `updateSourceUrl` and/or `updateSourceUrlFallback`
- **THEN** the daemon fetches the manifest from the forwarded values rather than its local configuration, preferring each forwarded field over its local counterpart

### Requirement: Backup source configuration
Panel and daemon SHALL each persist `updateSourceUrlFallback` in their configuration file, defaulting to the empty string (no backup source), and the panel settings page SHALL let the operator read and change both source URLs. A configuration file without the field SHALL load it as the empty string, never as an official MCSManager URL. The settings page SHALL NOT present an official MCSManager URL as the primary or backup placeholder.

#### Scenario: Default backup source in configuration
- **WHEN** a fresh or upgraded configuration file has no `updateSourceUrlFallback` key
- **THEN** the loaded backup source is the empty string, and the field is persisted as `""` on the next configuration write

#### Scenario: Operator edits the backup source in settings
- **WHEN** the operator saves the settings form with a custom backup source URL
- **THEN** the value is persisted in the panel configuration file and used as the backup candidate for panel and daemon update checks

#### Scenario: Clearing both settings fields disables update checks
- **WHEN** the operator clears both source fields in the settings form and saves
- **THEN** update information is disabled for the panel and for daemons updated through it

#### Scenario: Settings page states the empty default
- **WHEN** the operator opens the update source section of the settings page
- **THEN** the primary placeholder shows the fork's default manifest URL, and the backup field's placeholder and description state that the backup source is empty (unused) by default without naming an official MCSManager URL

## ADDED Requirements

### Requirement: Persisted official defaults migrate to the fork
On every start, panel and daemon SHALL rewrite a persisted update source that still holds a previous default: primary `https://github.com/MCSManager/MCSManager/releases/latest/download/mcsmanager_update_manifest.json` or `https://mcsmanager.com/upgrade/manifest.json` becomes the fork default, and backup `https://mcsmanager.com/upgrade/manifest.json` becomes `""`. Any other value SHALL be left unchanged. The migration SHALL be idempotent and persist only when a value changed.

#### Scenario: Official GitHub primary source migrates
- **WHEN** the persisted `updateSourceUrl` is `https://github.com/MCSManager/MCSManager/releases/latest/download/mcsmanager_update_manifest.json`
- **THEN** after start it is `https://github.com/zerogzy/MCSManager/releases/latest/download/mcsmanager_update_manifest.json` and the configuration file is rewritten with that value

#### Scenario: Legacy mcsmanager.com primary source migrates directly to the fork
- **WHEN** the persisted `updateSourceUrl` is `https://mcsmanager.com/upgrade/manifest.json`
- **THEN** after start it is the fork default URL, not the official GitHub URL

#### Scenario: Legacy mcsmanager.com backup source is cleared
- **WHEN** the persisted `updateSourceUrlFallback` is `https://mcsmanager.com/upgrade/manifest.json`
- **THEN** after start it is the empty string

#### Scenario: Operator-customized sources are untouched
- **WHEN** the persisted `updateSourceUrl` or `updateSourceUrlFallback` holds any other value, including an operator URL or the empty string
- **THEN** after start the value is unchanged and the configuration file is not rewritten for it

#### Scenario: Migration is idempotent
- **WHEN** the migration runs a second time on an already-migrated configuration
- **THEN** both values are unchanged and nothing is rewritten
