# Spec Delta

## MODIFIED Requirements

### Requirement: Instance Creation and Deletion
The daemon SHALL create instances with a fresh dashless UUID v4 and persist their configuration. Deletion SHALL be accepted only when every targeted instance is stopped, and SHALL remove the instance's configuration, its scheduled tasks, its recorded resource history, and optionally its workspace files. The panel SHALL, on instance deletion, remove the instance from every user's assignment list.

#### Scenario: Deleting a running instance is refused
- **WHEN** a delete request targets an instance that is running
- **THEN** the request fails and the instance is preserved

#### Scenario: Delete with file removal wipes the workspace
- **WHEN** a delete request for a stopped instance requests file removal
- **THEN** the configuration, scheduled tasks, and workspace directory are removed

#### Scenario: Delete removes resource history
- **WHEN** a stopped instance with recorded resource history is deleted, with or without file removal
- **THEN** its resource history is removed together with its configuration
