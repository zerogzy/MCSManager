# Proposal

## Why

With npm 11.21.3 (Node 26, used locally and in CI) every dependency install script that `package.json#allowScripts` does not cover still **runs**; npm only prints a "not yet covered by allowScripts" notice at the end. Today eight third-party install scripts run unreviewed on every install (dev, CI, Docker build, release build), and a new dependency can bring in another one without anyone noticing. The project is about to grow quickly, so the install step must become deterministic and reviewable: every install script needs a recorded, reasoned decision, and an unreviewed one must stop the install.

## What Changes

- Record an explicit decision for every dependency that has an install script, on every supported install platform (Windows x64, Linux x64/arm64 glibc/musl, macOS x64/arm64), in the `allowScripts` field of the package that installs it. All eight reviewed dependencies are denied (name-only `false`); entries are written with `npm install-scripts deny` (`fsevents`, which never installs on Windows/Linux, with `npm pkg set allowScripts.fsevents=false --json`), never by hand. Future approvals use `npm install-scripts approve` (pinned `name@x.y.z`). The root package has no install-script dependency (see design.md, Review table).
- Turn on `strict-allow-scripts=true` in an `.npmrc` in each of the five package directories (root, `common`, `daemon`, `panel`, `frontend`; `common` gets a new `.npmrc`), and in the stale `scripts/` npm project, so an unreviewed install script fails `npm install` / `npm ci` instead of running with a notice.
- Make the two Docker runtime-stage installs (`npm install --production` in `dockerfile/web.dockerfile` and `dockerfile/daemon.dockerfile`) run in strict mode too; they install from a copied `package.json` without any `.npmrc`.
- Keep the CI lint job's root-only `npm ci --ignore-scripts` and document why it hides nothing from the policy.
- Document the rule in AGENTS.md, DEVELOPMENT.md and a new `docs/dependency-install-scripts.md` (the durable per-dependency decision record): a new or upgraded dependency with an install script is reviewed first and then registered with `approve`/`deny`; `--dangerously-allow-all-scripts` and `approve --all` are not allowed.
- **BREAKING** (developer workflow): adding or upgrading a dependency that brings an install script not covered by `allowScripts` makes `npm install` / `npm ci` fail with `ESTRICTALLOWSCRIPTS` until it is reviewed and registered. With these decisions, the install scripts that currently run (ssh2, cpu-features, protobufjs, @parcel/watcher, esbuild, vue-demi, core-js) stop running; none of them changes runtime behaviour (see design.md).
- No dependency is added, removed or upgraded; no `package-lock.json` changes.

## Capabilities

### New Capabilities
- `dependency-install-policy`: how npm installs in this repository treat dependency install scripts: every script has a recorded allow/deny decision per package, denied scripts never run, unreviewed scripts fail the install, and the repository's install commands do not bypass the policy.

### Modified Capabilities
None.

## Impact

- `common/package.json`, `daemon/package.json`, `panel/package.json`, `frontend/package.json`: new `allowScripts` field only.
- `.npmrc`, `daemon/.npmrc`, `panel/.npmrc`, `frontend/.npmrc` (one line added), `common/.npmrc` and `scripts/.npmrc` (new).
- `dockerfile/web.dockerfile`, `dockerfile/daemon.dockerfile`: runtime-stage install command.
- `.github/workflows/test.yml`: comment on the lint job install only.
- AGENTS.md §4, DEVELOPMENT.md, `.agents/skills/mcsmanager-build/SKILL.md` and its `.claude/skills/` copy, new `docs/dependency-install-scripts.md`.
- Every install path (local scripts, Test/Build/Release workflows, Docker builder and runtime stages) changes behaviour; installs need npm 11 with `allowScripts` support (Node 26, already required).
