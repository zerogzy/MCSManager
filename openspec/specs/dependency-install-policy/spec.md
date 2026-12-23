# dependency-install-policy Specification

## Purpose

Defines how npm installs in this repository treat dependency install scripts, so that installing dependencies is deterministic and reviewable: every install script has a recorded decision, and nothing unreviewed runs.

## Requirements

### Requirement: Every dependency install script has a recorded decision
Each npm package of the repository (root, `common`, `daemon`, `panel`, `frontend`) SHALL record, in the `allowScripts` field of its own `package.json`, a decision for every dependency that has an install script (`preinstall`, `install`, `postinstall`, or npm's implicit `node-gyp rebuild`) on any supported install platform: Windows x64, Linux x64/arm64 with glibc or musl, macOS x64/arm64.

#### Scenario: Nothing unreviewed on the installing platform
- **WHEN** `npm install-scripts ls` runs in any of the five package directories after a fresh `npm ci`
- **THEN** it reports `No packages with unreviewed install scripts.`

#### Scenario: Nothing unreviewed on the other supported platforms
- **WHEN** `npm ci --strict-allow-scripts --dry-run` runs in any of the five package directories with `--os`, `--cpu` and `--libc` set to each supported platform
- **THEN** it succeeds without an `ESTRICTALLOWSCRIPTS` error

### Requirement: Decision entries have a fixed form and a documented reason
An approval SHALL be pinned to the exact reviewed version (`name@x.y.z: true`); a denial SHALL be a name-only `false` entry. The reason for every entry SHALL be documented in the repository next to the other dependency-install documentation.

#### Scenario: Approval is version-pinned
- **WHEN** the `allowScripts` field of any package is read
- **THEN** every `true` entry has the form `name@x.y.z` and every name-only entry is `false`

#### Scenario: Every entry has a documented reason
- **WHEN** an `allowScripts` entry exists in any package
- **THEN** the repository's dependency-install documentation lists that package, its decision and the reason

### Requirement: Unreviewed install scripts fail the install
Installing dependencies in any of the five package directories, or in any other directory of the repository with a committed `package.json`, SHALL fail with `ESTRICTALLOWSCRIPTS`, before any dependency install script runs, when a dependency to be installed has an install script that `allowScripts` does not cover. The setting SHALL come from configuration committed in that directory, so it applies without extra command-line flags.

#### Scenario: New dependency with an unreviewed install script
- **WHEN** a dependency whose install script is not covered by `allowScripts` is installed with `npm install` in one of the five package directories
- **THEN** the install fails with `ESTRICTALLOWSCRIPTS` naming that dependency, and no install script runs

#### Scenario: Approved dependency resolves to another version
- **WHEN** a dependency approved as `name@x.y.z` is installed at a different version
- **THEN** the install fails with `ESTRICTALLOWSCRIPTS` until that version is reviewed and approved

#### Scenario: Sub-packages installed from the root
- **WHEN** `npm install` in the repository root installs `daemon`, `panel`, `frontend` and `common` through its own `install` script
- **THEN** each sub-package install applies that sub-package's `allowScripts` and fails on an unreviewed install script

### Requirement: Denied install scripts do not run
An install SHALL NOT execute any lifecycle script of a dependency whose `allowScripts` entry is `false`, in any version of that dependency.

#### Scenario: Fresh install with denied dependencies
- **WHEN** `npm ci` runs from scratch in a package directory that denies some dependencies
- **THEN** none of the denied dependencies' install scripts is executed and the install succeeds

### Requirement: Repository install commands use no bypass flag
Install commands in the repository's scripts, GitHub workflows and Dockerfiles SHALL NOT use `--dangerously-allow-all-scripts`, and SHALL NOT use `--ignore-scripts` except for an install of the root package alone, which has no dependency install scripts on any supported platform.

#### Scenario: No bypass flag in install commands
- **WHEN** the repository's install commands (shell and batch scripts, `package.json` scripts, workflows, Dockerfiles) are searched
- **THEN** none uses `--dangerously-allow-all-scripts`, and the only `--ignore-scripts` is the CI lint job's install of the root package

### Requirement: Docker runtime stages install no dependencies
The runtime stages of `dockerfile/web.dockerfile` and `dockerfile/daemon.dockerfile` SHALL NOT install dependencies; the images SHALL run only the bundled `app.js`.

#### Scenario: Docker runtime stage installs no dependencies
- **WHEN** the runtime stage of `dockerfile/web.dockerfile` or `dockerfile/daemon.dockerfile` is built
- **THEN** it runs no `npm install` or `npm ci`, and the image runs only the bundled `app.js`
