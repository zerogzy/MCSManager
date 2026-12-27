# Spec Delta

## MODIFIED Requirements

### Requirement: Daemon update package contents
`mcsmanager_daemon_update.tar.gz` SHALL contain only the built daemon application code — `app.js`, `app.js.map` and `package.json` — placed at the archive root. It MUST NOT contain dependency trees, PTY/Zip-Tools/restic binaries (e.g. `lib/`), a Node.js runtime, startup scripts, or license/desktop extras.

#### Scenario: Package holds built code at the root
- **WHEN** `mcsmanager_daemon_update.tar.gz` is extracted
- **THEN** `app.js`, `app.js.map` and `package.json` exist at the extraction root

#### Scenario: Package excludes dependencies and binaries
- **WHEN** the daemon update package entries are listed
- **THEN** no `node_modules`, no `lib/` PTY, Zip-Tools or restic binaries, no Node.js runtime executable, and no startup scripts appear

## ADDED Requirements

### Requirement: Install packages contain the backup component
Every install package and daemon image SHALL contain the restic binary, in the version the daemon requires, for the platforms it serves: Linux x64 and arm64 in Linux packages and images, Windows x64 in Windows packages. A package SHALL NOT contain the restic binary of another operating system. The restic license text SHALL be included next to the binary. The build SHALL verify the upstream file and the extracted binary against hashes recorded in the repository and MUST fail on a mismatch; release, CI, and image builds SHALL use the same verification.

#### Scenario: Linux package
- **WHEN** `mcsmanager_linux_release.tar.gz` is extracted
- **THEN** `daemon/lib/` contains executable restic binaries for Linux x64 and arm64 and the restic license, and none for Windows

#### Scenario: Upstream file changed
- **WHEN** the downloaded restic archive does not match the recorded hash during a release build
- **THEN** the build fails and no package is published
