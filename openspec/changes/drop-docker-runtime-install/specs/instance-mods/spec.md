## MODIFIED Requirements

### Requirement: Mod Toggle and Deletion
Toggling SHALL flip a jar between its enabled and disabled form by renaming the file suffix; deletion SHALL remove the jar from disk. Both SHALL be confined to the mod workspace (see Mod File Workspace Redirection). The daemon SHALL return a `path` identifier for each listed JAR, and the panel SHALL forward that identifier unchanged as `fileName` for `POST /api/mod/toggle` and `POST /api/mod/delete`.

#### Scenario: Path identifier format
- **WHEN** the daemon lists a JAR
- **THEN** its `path` is the mod or plugin directory in its exact casing, a forward slash, and the filename

#### Scenario: Backslash in a filename on POSIX
- **WHEN** a JAR filename on a POSIX host contains a backslash
- **THEN** the backslash is a literal character of the filename in `path`, not a directory separator

#### Scenario: Identifiers on Windows
- **WHEN** the daemon runs on Windows
- **THEN** `path` still uses a forward slash as the separator between the directory and the filename

#### Scenario: Two files share a name
- **WHEN** a mod and a plugin have the same filename
- **THEN** toggling or deleting the selected path affects only that file

#### Scenario: The daemon predates path identifiers
- **WHEN** an older daemon omits `path` from the listing
- **THEN** the panel uses the legacy bare filename in the request
- **AND** the daemon uses its existing directory search order, which may select a different file if multiple directories contain that filename. Update the daemon to enable exact selection.

#### Scenario: An older client sends a bare filename
- **WHEN** a client sends a bare filename to a current daemon
- **THEN** the daemon keeps the legacy directory search order

#### Scenario: Toggle renames the suffix
- **WHEN** an enabled mod is toggled off
- **THEN** the jar file is renamed to the disabled form and the listing reflects it

#### Scenario: Delete removes the jar
- **WHEN** a mod is deleted
- **THEN** the jar file is removed from the workspace
