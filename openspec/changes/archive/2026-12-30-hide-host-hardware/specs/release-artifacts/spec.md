# Spec Delta

## ADDED Requirements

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
