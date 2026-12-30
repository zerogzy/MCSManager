# release-artifacts Specification

## Purpose

Defines the artifact set a GitHub Release publishes for installing and updating MCSManager: the install packages, the code-only update packages, and the update manifest consumed by self-update.

## Requirements

### Requirement: Release publishes update packages
A GitHub Release SHALL publish `mcsmanager_daemon_update.tar.gz` and `mcsmanager_web_update.tar.gz` as release assets, built from the same source revision as the release tag.

#### Scenario: Release assets contain both update packages
- **WHEN** a release build completes and its assets are listed
- **THEN** `mcsmanager_daemon_update.tar.gz` and `mcsmanager_web_update.tar.gz` are both present among the uploaded assets

### Requirement: Daemon update package contents
`mcsmanager_daemon_update.tar.gz` SHALL contain only the built daemon application code — `app.js`, `app.js.map` and `package.json` — placed at the archive root. It MUST NOT contain dependency trees, PTY/Zip-Tools/restic binaries (e.g. `lib/`), a Node.js runtime, startup scripts, or license/desktop extras.

#### Scenario: Package holds built code at the root
- **WHEN** `mcsmanager_daemon_update.tar.gz` is extracted
- **THEN** `app.js`, `app.js.map` and `package.json` exist at the extraction root

#### Scenario: Package excludes dependencies and binaries
- **WHEN** the daemon update package entries are listed
- **THEN** no `node_modules`, no `lib/` PTY, Zip-Tools or restic binaries, no Node.js runtime executable, and no startup scripts appear

### Requirement: Web update package contents
`mcsmanager_web_update.tar.gz` SHALL contain only the built panel application code — `app.js`, `app.js.map`, `package.json` and the `public/` front-end bundle — placed at the archive root. It MUST NOT contain dependency trees, runtimes, or startup scripts.

#### Scenario: Package holds built code and front-end bundle
- **WHEN** `mcsmanager_web_update.tar.gz` is extracted
- **THEN** `app.js`, `app.js.map`, `package.json` and `public/` exist at the extraction root

#### Scenario: Package excludes dependencies and runtimes
- **WHEN** the web update package entries are listed
- **THEN** no `node_modules`, no Node.js runtime executable, and no startup scripts appear

### Requirement: Release publishes the update manifest
A GitHub Release SHALL publish `mcsmanager_update_manifest.json` whose entries follow the auto-update manifest schema: per side (`daemon`, `web`) a `version`, a package `url`, and optional release notes. `version` SHALL equal that side's `package.json` version in the tagged build, `url` SHALL point at this release's corresponding update package in the repository that publishes the release, and `notes` SHALL carry the release body text.

#### Scenario: Versions match the tagged build
- **WHEN** `mcsmanager_update_manifest.json` of a release is read
- **THEN** `web.version` equals the tagged `panel/package.json` version and `daemon.version` equals the tagged `daemon/package.json` version

#### Scenario: Package URLs are pinned to the release
- **WHEN** the manifest's `url` fields are read
- **THEN** each points at the matching update package asset of the same release tag (not a floating "latest" URL)

#### Scenario: Package URLs point at the publishing repository
- **WHEN** the release workflow of `zerogzy/MCSManager` publishes a release and its manifest's `url` fields are read
- **THEN** each starts with `https://github.com/zerogzy/MCSManager/releases/download/<tag>/` and none points at `github.com/MCSManager/MCSManager`

#### Scenario: Manifest builder defaults to the fork repository
- **WHEN** the manifest builder script runs without a `--repo` argument
- **THEN** the package URLs use the `zerogzy/MCSManager` repository

#### Scenario: Notes carry the release body
- **WHEN** the manifest's `notes` field is read
- **THEN** it contains the release body text of that release

### Requirement: Web-only install packages are not published
A GitHub Release MUST NOT publish `mcsmanager_windows_web_only_release.zip` or `mcsmanager_linux_web_only_release.tar.gz`; the full install packages and daemon-only packages remain part of the artifact set.

#### Scenario: Web-only packages are absent
- **WHEN** the release assets of a new build are listed
- **THEN** neither `mcsmanager_windows_web_only_release.zip` nor `mcsmanager_linux_web_only_release.tar.gz` is present

#### Scenario: Other install packages remain
- **WHEN** the release assets of a new build are listed
- **THEN** the linux/windows full and daemon-only install packages are still present

### Requirement: Install packages contain the backup component
Every install package and daemon image SHALL contain the restic binary, in the version the daemon requires, for the platforms it serves: Linux x64 and arm64 in Linux packages and images, Windows x64 in Windows packages. A package SHALL NOT contain the restic binary of another operating system. The restic license text SHALL be included next to the binary.

#### Scenario: Linux package
- **WHEN** `mcsmanager_linux_release.tar.gz` is extracted
- **THEN** `daemon/lib/` contains executable restic binaries for Linux x64 and arm64 and the restic license, and none for Windows

### Requirement: The backup component is verified during the build
The build SHALL verify the upstream file and the extracted binary against hashes recorded in the repository and MUST fail on a mismatch; release, CI, and image builds SHALL use the same verification.

#### Scenario: Upstream file changed
- **WHEN** the downloaded restic archive does not match the recorded hash during a release build
- **THEN** the build fails and no package is published

### Requirement: Linux packages contain the hiding component
Every Linux install package SHALL contain the hiding component for Linux x86_64, in the version the daemon requires, together with its license text. Windows packages, the update packages for the built-in update and the daemon image SHALL NOT contain it; a daemon that runs in Docker cannot use it.

#### Scenario: Linux package
- **WHEN** `mcsmanager_linux_release.tar.gz` is extracted
- **THEN** `daemon/lib/` contains the executable hiding component for Linux x86_64 and its license text

#### Scenario: Packages without the component
- **WHEN** the Windows packages, `mcsmanager_daemon_update.tar.gz` and the daemon image are listed
- **THEN** none of them contains the hiding component

### Requirement: The hiding component is verified during the build
Release and CI builds SHALL verify the hiding component against the hash recorded in the repository and MUST fail on a mismatch. The recorded version SHALL be built from sources in this repository by an automated workflow.

#### Scenario: Component file changed
- **WHEN** the downloaded component does not match the recorded hash during a release build
- **THEN** the build fails and no package is published

### Requirement: Publishing the component leaves the update source alone
Publishing a version of the hiding component SHALL NOT start a release or image build of MCSManager and SHALL NOT change which release the update source points at.

#### Scenario: New component version
- **WHEN** a new version of the component is published
- **THEN** the "latest" release of the repository is still the newest MCSManager release, and no install package, image or update manifest is built for the component's tag
