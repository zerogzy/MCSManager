## MODIFIED Requirements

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
