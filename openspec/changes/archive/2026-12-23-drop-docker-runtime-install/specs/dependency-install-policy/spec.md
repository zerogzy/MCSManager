## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Repository install commands do not bypass the policy
**Reason**: Its scenario "Docker runtime-stage install is strict" no longer applies, because the Docker runtime stages no longer install dependencies, and OpenSpec refuses a MODIFIED block that drops a scenario. The requirement is split into "Repository install commands use no bypass flag" (the unchanged no-bypass rule and its scenario) and "Docker runtime stages install no dependencies".
**Migration**: None needed. The no-bypass rule is carried over word for word; the strict-mode rule for runtime-stage installs is replaced by the rule that those stages install nothing.
