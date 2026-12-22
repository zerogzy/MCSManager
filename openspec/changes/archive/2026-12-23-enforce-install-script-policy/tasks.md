# Tasks

Decisions follow the reviewed table in design.md. Registration follows design.md D5: a one-off `npm ci --ignore-scripts` only to put packages on disk, then `npm install-scripts deny`, `fsevents` with `npm pkg set allowScripts.fsevents=false --json`, then a native strict `npm ci`. No registration install is committed anywhere.

## 1. common

- [x] 1.1 In `common/`, register `fsevents` with `npm pkg set allowScripts.fsevents=false --json`, create `common/.npmrc` with `registry=https://registry.npmjs.org` and `strict-allow-scripts=true`; verify `npm config get strict-allow-scripts` prints `true` in `common/`, a fresh `npm ci` finishes without an install-scripts notice, `npm install-scripts ls` reports nothing, `git diff common/package-lock.json` is empty, and `cd common && npm test` passes (PowerShell, see the mcsmanager-test skill).

## 2. daemon

- [x] 2.1 In `daemon/`, register `ssh2`, `cpu-features`, `protobufjs` with `npm install-scripts deny` and `fsevents` with `npm pkg set`, add `strict-allow-scripts=true` to `daemon/.npmrc`; verify a fresh `npm ci --loglevel silly` contains no `npm info run` line for any dependency, `node_modules/ssh2/lib/protocol/crypto/build` does not exist, `node_modules/cpu-features` exists without `build/`, `npm install-scripts ls` reports nothing, the lockfile is unchanged, and `cd daemon && npm test` passes (rerun SFTP cases at idle if they time out in a batch).

## 3. panel

- [x] 3.1 In `panel/`, register `fsevents` with `npm pkg set allowScripts.fsevents=false --json`, add `strict-allow-scripts=true` to `panel/.npmrc`; verify a fresh `npm ci` has no install-scripts notice, `npm install-scripts ls` reports nothing, the lockfile is unchanged, and `cd panel && npm test` passes.

## 4. frontend

- [x] 4.1 In `frontend/`, register `@parcel/watcher`, `core-js`, `esbuild`, `vue-demi` with `npm install-scripts deny` and `fsevents` with `npm pkg set`, add `strict-allow-scripts=true` to `frontend/.npmrc`; verify a fresh `npm ci --foreground-scripts --loglevel silly` runs no dependency script (no core-js banner, no `npm info run`), `npm install-scripts ls` reports nothing, the lockfile is unchanged, and `cd frontend && npm run type-check && npm test && npm run build-only && npm run test:smoke` passes (esbuild without its postinstall).

## 5. Root package and CI lint job

- [x] 5.1 Add `strict-allow-scripts=true` to the root `.npmrc` (no `allowScripts` field: nothing to record), and update the comment of the `lint` job's `npm ci --ignore-scripts` in `.github/workflows/test.yml` to say why it is kept (design.md D6); verify `npm install-scripts ls` in the root reports nothing, a root `npm ci` (which installs all sub-packages through the root `install` script) succeeds with no install-scripts notice, and `npm run lint -- --max-warnings 0` passes.
- [x] 5.2 Create `scripts/.npmrc` (`registry=https://registry.npmjs.org`, `strict-allow-scripts=true`); verify `npm config get strict-allow-scripts` prints `true` in `scripts/` and a strict `npm ci --dry-run` there succeeds.

## 6. Docker runtime stages

- [x] 6.1 Confirm build.sh/build.bat copy the whole `package.json` (with `allowScripts`) into `production-code/{daemon,web}`, then add `--strict-allow-scripts` to the runtime-stage `npm install --production` in `dockerfile/web.dockerfile` and `dockerfile/daemon.dockerfile` (keep everything else); verify by copying `daemon/` and `panel/` `package.json` + lockfile (as build.sh does, no `.npmrc`) into scratch directories and running the same command with `--dry-run --os=linux --cpu=x64|arm64 --libc=glibc|musl` (daemon image: glibc; web image: musl): it succeeds, and it fails with `ESTRICTALLOWSCRIPTS` when `allowScripts` is removed from the scratch copy.

## 7. Documentation

- [x] 7.1 Write `docs/dependency-install-scripts.md` (Chinese): the policy, the per-dependency decision table with reasons, the registration procedure from design.md D5, how to handle a new or upgraded dependency with an install script (review first, then `npm install-scripts approve|deny` in that package's directory; `prune` for stale entries), and the ban on `--dangerously-allow-all-scripts`, `approve --all` and `--ignore-scripts` in committed install commands; verify every command in it runs as written in a scratch copy.
- [x] 7.2 Update AGENTS.md §4 (install bullet), DEVELOPMENT.md ("安装 Node.js 依赖库") and `.agents/skills/mcsmanager-build/SKILL.md` plus its `.claude/skills/` copy with a short pointer to the policy and the doc; verify the links resolve and `npm run lint -- --max-warnings 0` still passes.

## 8. Integration checks

- [x] 8.1 Strict failure: in `common/`, `npm install core-js@3.32.0` (a dependency with an unreviewed postinstall) fails with `ESTRICTALLOWSCRIPTS` naming core-js and runs no script; restore with `git checkout -- common/package.json common/package-lock.json` (if touched) and a fresh `npm ci`; verify `git status` shows no change from this step.
- [x] 8.2 Cross-platform: rerun the strict `--dry-run` matrix (win32/x64, linux x64/arm64 glibc/musl, darwin x64/arm64) for all five packages and `scripts/` from scratch copies including the committed `.npmrc`; verify every combination succeeds.
- [x] 8.3 Repository check: `git diff main --stat` shows only `package.json` (`allowScripts` only), `.npmrc`, the two Dockerfiles, `test.yml`, docs, AGENTS.md, DEVELOPMENT.md, the skill files and this change; no `package-lock.json` changed; no committed install command contains `--dangerously-allow-all-scripts`, and the only `--ignore-scripts` is the lint job's.
- [x] 8.4 Full test gate (AGENTS.md §10, mcsmanager-test skill): `cd frontend && npm run type-check`; panel/daemon/common `BUNDLE=1` builds; root `npm run lint -- --max-warnings 0`; `npm test` in common (PowerShell), daemon, panel, frontend; `cd frontend && npm run build-only && npm run test:smoke`; with ports 23333/24444 free, no other worktree running integration tests, `daemon/lib` copied from the main checkout and `panel/data/market_cache.json` from `common/test/integration/fixtures/`, `cd common && npm run test:integration:build` (its SFTP suites and the daemon SFTP unit tests must pass, showing ssh2 works without its install script); record command, exit code, passed/failed counts.

## 9. Commit

- [x] 9.1 Archive the change (`openspec-archive-change`), creating `openspec/specs/dependency-install-policy/spec.md`; verify `openspec validate --specs --strict` passes.
- [x] 9.2 Commit on `build/allow-scripts` with an English message and the Co-Authored-By line, without `.local/`, `CLAUDE.local.md`, `.claude/settings.local.json`, and without `--no-verify`; verify the pre-commit hook ran and `git status` is clean apart from ignored files.

## Workflow follow-up

- After push: check the Test MCSManager "Install dependencies and build common" step log for the absence of any `install-scripts` notice; the Docker and Release workflows are verified on their next trigger.
- Remove the Docker runtime-stage `npm install --production` (design.md Follow-ups).
- Re-resolve frontend's `marked@7.0.3` from the official registry (design.md Follow-ups).
