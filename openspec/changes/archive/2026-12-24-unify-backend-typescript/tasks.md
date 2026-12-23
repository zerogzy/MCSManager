# Tasks

Each numbered group is one commit that builds and passes its checks on its own (design.md - Migration Plan). Gates referenced below:

- **G-lint**: repository root `npm run lint -- --max-warnings 0`.
- **G-types**: before group 3 `npx --no -- tsc -p tsconfig.json --noEmit` in `common`, `daemon`, `panel`; from group 3 on `npm run typecheck` in each of them.
- **G-ts6** (from group 2 on): the root's TypeScript 6.0.3 checks the backend configs with the same result: from the repository root, `node node_modules/typescript/bin/tsc -p common/tsconfig.json --noEmit`, the same for `daemon/tsconfig.json` and `panel/tsconfig.json`, and from group 3 on also for the three `tsconfig.test.json`; each exits 0 with no configuration diagnostic.
- **G-unit**: `common` `npm test` (run from PowerShell: its tar cases fail under Git Bash), `daemon` `npm test -- --maxWorkers=2` (SFTP cases time out in batches under load; rerun before calling it a regression), `panel` `npm test`, `frontend` `npm test`.
- **G-int**: confirm ports 23333 and 24444 are free (`Get-NetTCPConnection -LocalPort 23333,24444 -State Listen` prints nothing), then `cd common && npm run test:integration:build` (builds common, panel, daemon with `BUNDLE=1`, runs every suite). If a port is in use, do not stop the process holding it (another session's work): wait, or report and ask the user.
- **G-deps** (for any `package.json`/lock change, in each changed package): `npm ci`, `npm install-scripts ls` prints `No packages with unreviewed install scripts.`, `npm ci --strict-allow-scripts --dry-run --os=darwin --cpu=arm64` and `--os=linux --cpu=x64 --libc=musl` and `--os=linux --cpu=arm64 --libc=glibc` succeed, root `npm run knip` reports nothing new. Locks are only written by npm, from `registry.npmjs.org`.
- **G-check** (from group 7 on): `node scripts/check-backend-deps.mjs` exits 0; after G-int's `BUNDLE=1` builds `node scripts/check-backend-deps.mjs --bundle=apps` exits 0, and after `build.sh` `node scripts/check-backend-deps.mjs --bundle` exits 0.

Test-server operations beyond task 8.2 (which follows `.local/remote-test-server.md`) are asked for first.

## 0. Starting point

- [x] 0.1 Wait until the user reports that `chore/small-fixes` has landed on `main`. Then rebase `refactor/backend-ts-bundle` onto `main` (vitest configs `.mts`, `engines`, CI action versions), resolving any conflict in a lock file by taking `main`'s version and re-running npm, never by hand; verify `git merge-base --is-ancestor main HEAD`, re-read the changed files this plan names (vitest config names, `test.yml` step names, `knip.json`) and adjust task wording if they moved, then G-unit on the untouched rebased tree to have a green baseline; record `npx --no -- eslint --print-config daemon/src/app.ts` and the same for `common/src/index.ts`, `panel/src/app.ts` into the scratchpad for task 2.5

## 1. Code that no longer relies on DOM typings or on a shared socket.io copy

- [x] 1.1 Make `InstanceStreamListener` (`common/src/instance_stream.ts`) generic over a structural socket type (`id`, `connected`, `emit`) and adapt `daemon/src/service/system_instance.ts`; verify `cd daemon && npx --no -- tsc -p tsconfig.test.json --noEmit` no longer reports the three `system_instance.ts` socket errors, `npx --no -- tsc -p tsconfig.json --noEmit` passes in common and daemon, `cd common && npm test` and `cd daemon && npm test -- --maxWorkers=2` pass
- [x] 1.2 Type `IntervalJob` in `daemon/src/service/system_instance_control.ts` with Node's timer handle and a `() => void` callback; verify `cd daemon && npx --no -- tsc -p tsconfig.json --noEmit --lib es2022` (no DOM) reports no error in that file and `npm test -- --maxWorkers=2` passes
- [x] 1.3 Check the OAuth token response shape in `panel/src/app/service/sso_service.ts` before reading `access_token` (same result for a valid response, same error for a missing token); verify `cd panel && npx --no -- tsc -p tsconfig.json --noEmit` and `npm test` pass, including the SSO tests
- [x] 1.4 Run G-lint, G-types, G-unit for the group and commit

## 2. One TypeScript 7 configuration for the backend

2.1 and 2.2 only work together (the old configs are rejected by TypeScript 7, the new ones by TypeScript 5), so the tree between them does not type-check; the whole group lands in one commit.

- [x] 2.1 Set `typescript` to `~7.1.2` in the `devDependencies` of common (moved out of `dependencies`), daemon and panel, and `ts-loader` to `^10.0.0` in daemon and panel; run `npm install` in common, then daemon and panel (their locks also refresh the `../common` snapshot); verify G-deps for the three packages and `npx --no -- tsc --version` prints `Version 7.1.2` in each
- [x] 2.2 Add `tsconfig.backend.json` at the repository root with the options of design.md D2-D4 and D7; rewrite `common|daemon|panel/tsconfig.json` to extend it, keeping only `include`/`exclude` (and for common `rootDir: "./src"`, `outDir: "./dist"`, `declaration: true`); remove `baseUrl`, `moduleResolution: "node"`, the `"*"` and `fs-extra` mappings, the DOM/WebWorker/ScriptHost libs and daemon/panel's `outDir`; verify `npx --no -- tsc -p tsconfig.json --showConfig` in each package shows the base options and no removed one, and `npx --no -- tsc -p tsconfig.json --noEmit` reports only the 9 `@types/qrcode` errors in panel and nothing in common and daemon
- [x] 2.3 Remove `@types/qrcode` from panel (`npm uninstall @types/qrcode` in panel) and add `panel/src/types/qrcode.d.ts`: `declare module "qrcode"` with only `export function toDataURL(text: string): Promise<string>;` and a comment naming `passport_service.ts` as the only caller and saying to extend the declaration from qrcode's documentation when another function or the options argument is used (design.md D5); verify `cd panel && npm ls @types/qrcode` lists nothing, `npx --no -- tsc -p tsconfig.json --noEmit` exits 0, `npx --no -- tsc -p tsconfig.json --traceResolution | Select-String 'qrcode'` (PowerShell) shows the import resolved to the ambient declaration, G-deps for panel, and the `security_auth` suite (bind2fa returns a `data:image` URL) passes inside G-int
- [x] 2.4 Build: `cd common && npm run build` produces the same `dist/` file list as before (51 files, `dist/index.js` at the root); `npm run build` in daemon and panel, and with `BUNDLE=1` (`$env:BUNDLE='1'; npm run build` in PowerShell), succeed with no TypeScript error and only the known `log4js` warnings
- [x] 2.5 Lint is unaffected: G-lint passes; `npx --no -- eslint --print-config` for `daemon/src/app.ts`, `common/src/index.ts` and `panel/src/app.ts` is identical to the output recorded in 0.1; add an unused import to `daemon/src/app.ts` locally, confirm G-lint fails on `unused-imports/no-unused-imports` at that line, restore the file with `git checkout -- daemon/src/app.ts`; G-ts6 passes; root `npm run knip` reports nothing new (it still resolves `mcsmanager-common` and `@languages/*` through `extends`)
- [x] 2.6 Document the two TypeScript versions in `AGENTS.md` §10: backend `~7.1.2`, root and `frontend` 6.0.3, why (typescript-eslint and vue-tsc need TypeScript's classic API, typescript-eslint declares `typescript <6.1.0`), when they are unified (a typescript-eslint release whose peer range includes 7, checked with `npm view typescript-eslint peerDependencies`; frontend when vue-tsc supports 7), that backend code must stay parseable by the root's TypeScript 6 and that `tsconfig.backend.json` must stay valid on 6 (G-ts6), and a pointer to the fallback in design.md D1; verify the `npm view` command runs as written
- [x] 2.7 Run G-lint, G-types, G-ts6, G-unit and G-int for the group and commit

## 3. Type-checked test code

- [x] 3.1 Add `tsconfig.test.json` to common and panel and rewrite daemon's (extends `./tsconfig.json`, `module: "preserve"`, `noEmit: true`, tests added to `include`, explicit `exclude: []`, common `rootDir: "."`), and a `typecheck` script (`tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json`) in the three `package.json`; verify `npx --no -- tsc -p tsconfig.test.json --listFilesOnly` lists the `__test__` files, `daemon/test/harness/*.ts` and `common/test/integration/**/*.ts`, and `npm run typecheck` reports the expected errors (common 5, daemon 32, panel 3) (done: common's config also includes `global.d.ts` for the `appearance` suite added on `main`, which otherwise adds 2 errors)
- [x] 3.2 Fix the common test errors (`requestPanel` calls without `method` in `sftp.test.ts`, the `string | undefined` in `auth.test.ts`); verify `cd common && npm run typecheck` exits 0 and `npm test` passes (PowerShell)
- [x] 3.3 Fix the daemon test errors: declare the SFTP flow-state type in source so `flowStates()` is typed, type the `fakeInstance()` used by `disk_limit_service.test.ts`, annotate the `mockImplementation` parameters in `docker_process_service.state.test.ts`, type `open()`'s flags in `test/harness/sftp.ts`; verify `cd daemon && npm run typecheck` exits 0 and `npm test -- --maxWorkers=2` passes
- [x] 3.4 Fix the panel test errors (narrow the JSON bodies in `schedule_router.test.ts`); verify `cd panel && npm run typecheck` exits 0 and `npm test` passes
- [x] 3.5 Add a "Type check - common, daemon, panel (incl. tests)" step to the `test` job of `.github/workflows/test.yml`, after "Install dependencies and build common" and before the unit tests, running `npm run typecheck` in the three packages; verify the workflow parses (`node -e "require('./daemon/node_modules/yaml').parse(require('fs').readFileSync('.github/workflows/test.yml','utf8'))"`) and the step's commands pass when run locally
- [x] 3.6 Document the check: AGENTS.md §4 (backend `npm run typecheck` before tests; it covers test code; the webpack build still type-checks source), `.agents/skills/mcsmanager-test/SKILL.md` and `.claude/skills/mcsmanager-test/SKILL.md` (module table and change-to-suite rules); verify the documented commands run as written
- [x] 3.7 Introduce a type error into one daemon test file locally and confirm `npm run typecheck` fails naming it, then revert it; run G-lint, G-types, G-ts6, G-unit and commit

## 4. Dependency classification and webpack-cli 7

- [x] 4.1 Move `@types/fs-extra`, `@types/node`, `@types/os-utils` to common's `devDependencies` and remove `socket.io` from common (unused since 1.1); add `"engines": { "node": ">=26" }` to common's `package.json` (root, daemon, panel and frontend have it since `chore/small-fixes`); run `npm install` in common, daemon, panel; verify `cd common && npm ls --omit=dev --depth=0` lists neither `typescript`, `socket.io` nor any `@types/*`, G-deps for the three packages, G-types, and `npm test` in common, daemon (`--maxWorkers=2`), panel
- [x] 4.2 Set `webpack-cli` to `^7.3.3` and `webpack` to `^5.114.2` in daemon and panel; verify G-deps, `npm run build` and `BUNDLE=1 npm run build` in both (on Windows: `$env:BUNDLE='1'; npm run build`), `npm test` in both
- [x] 4.3 Run G-lint, G-ts6 and G-int for the group and commit

## 5. fs-extra 11 in daemon (own commit)

- [x] 5.1 Read the fs-extra 10.0.0 changelog (10.x tarball) and the 11.0.0-11.4.1 release notes; for every call site in design.md D10's table (re-run the inventory `grep` first and add any new site), decide safe / changed and why against those notes and AGENTS.md's file-access rules (§1, §8: containment through the instance file manager, symlinks must not let `copy`/`move` leave the instance directory, error behaviour callers rely on, callback forms); write each conclusion with its evidence label into the table in design.md, replacing "pending"; make any code change a site needs
- [x] 5.2 Move daemon to `fs-extra` `^11.4.1` and `@types/fs-extra` `^11.0.4`, and common to `fs-extra` `^11.4.1` (panel already); run `npm install` in common, daemon, panel; verify G-deps, `cd daemon && npm run typecheck`, `npm test -- --maxWorkers=2`, and G-int with attention to the `files`, `security_files` and `mods` suites; add a unit test for any site whose behaviour 5.1 changed
- [x] 5.3 Run G-lint and G-ts6 and commit the version change, the code changes of 5.1 and the updated design.md table together; the commit message summarises the review (sites checked, sites changed, why)

## 6. Shared version ranges and npm dedupe

- [x] 6.1 Set `socket.io` `^4.8.4` in daemon and panel, `socket.io-client` `^4.8.4` in panel, `iconv-lite` `^0.6.3` in daemon; verify G-deps, `npm ls debug` in daemon and panel shows the socket.io tree on one `debug` 4.4.x, `npm test` in both, and the `streams` and `instance` suites inside G-int
- [x] 6.2 Run `npm dedupe` in daemon and panel (and `npm update http-assert` in daemon if dedupe keeps 1.4.1); verify `npm ls http-errors debug` shows the expected collapse, G-deps, `npm test` in both
- [x] 6.3 Run G-lint, G-types, G-ts6 and G-int for the group and commit

## 7. One copy of common's dependencies in the bundles

- [x] 7.1 Declare common's runtime dependencies in the `dependencies` of daemon (add `os-utils`) and panel (add `compressing`, `node-stream-zip`, `os-utils`, `iconv-lite`) with common's exact ranges; verify G-deps for both and `npm test` in both (done; root `npm run knip` now reports these five declarations as unused dependencies because it credits imports in `common/src` to `common` only: a false positive left for the user to decide, see design.md M3)
- [x] 7.2 In `daemon/webpack.config.js` and `panel/webpack.config.js`, add the rule that resolves imports issued from `common/src` only from the app's `node_modules` (design.md D9); verify `npm run build` and `BUNDLE=1 npm run build` pass in both, then temporarily rename `daemon/node_modules/os-utils`, confirm the daemon build fails naming `os-utils`, and rename it back
- [x] 7.3 Add `scripts/check-backend-deps.mjs` as in design.md D13: range check always; with `--bundle`, read `production-code/daemon/app.js` and `production-code/web/app.js` (`--bundle=apps`: `daemon/production/app.js` and `panel/production/app.js`), list every package bundled from more than one folder (version, location, requirers) without failing, fail naming bundle and module for anything under `common/node_modules`, fail when a bundle file is missing; verify (a) it exits 0 without arguments, with `--bundle=apps` on this branch's `BUNDLE=1` app builds and with `--bundle` on its `build.sh` output, and prints only the upstream-locked duplicates of design.md M3; (b) changing one range in `daemon/package.json` locally makes it exit non-zero naming app, package and both ranges, then restore the file with `git checkout`; (c) `--bundle=apps` exits non-zero on `BUNDLE=1` builds of `main` (built in a separate scratch worktree, removed afterwards); (d) record `app.js` sizes (of `build.sh` output) and duplicate counts against the design baseline (daemon 11,287,689 bytes / 27 packages, panel 9,407,682 bytes / 18 packages) in the commit message
- [x] 7.4 Add a "Dependency and bundle check - daemon, panel" step to the `test` job right after "Build release package (build.sh)" (before "Stage build output for the tests") running `node scripts/check-backend-deps.mjs --bundle`, which reads `production-code/daemon/app.js` and `production-code/web/app.js`; verify the workflow parses (as in 3.5) and the step's command passes locally
- [x] 7.5 Update AGENTS.md §2 (`common` entry: how webpack resolves common's imports, apps declare common's runtime dependencies with identical ranges, `tsconfig.backend.json`, `node scripts/check-backend-deps.mjs` before committing a dependency change), `docs/build-production.md`, `.agents/skills/mcsmanager-build/SKILL.md` and `.claude/skills/mcsmanager-build/SKILL.md` (the `tsconfig paths` sentence, the check script); verify the described commands run as written
- [x] 7.6 Run G-lint, G-types, G-ts6, G-unit, G-int and G-check for the group and commit

## 8. Integration checks

- [x] 8.1 In a fresh `git worktree` of the branch, run `./install-dependents.sh`-equivalent installs (`npm ci` in root, common, daemon, panel, frontend) in strict mode and confirm `npm install-scripts ls` is clean in all five; then G-lint, G-types, G-ts6, G-unit, G-int, G-check there; remove the worktree afterwards
- [x] 8.2 Build the release layout with `build.bat` (or `build.sh` in Git Bash), confirm `production-code/` holds the daemon and web `app.js`; following `.local/remote-test-server.md` (read first), deploy the built `app.js` files to the test server (keeping its Linux `daemon/lib`) and confirm panel http://202.189.15.145:23333 and daemon http://202.189.15.145:24444 answer and an instance starts and streams output; anything on the server outside those steps is asked for first (done 2026-12-24: services active, both ports answer 200 from outside, the panel reports the node key verified and the instance `eee` started with the daemon; output streaming is covered by the local `streams` suite, not exercised on the server)
- [x] 8.3 Validate the change: `openspec validate unify-backend-typescript --strict` passes

## 9. Review follow-ups (2026-12-24)

- [x] 9.1 Lock daemon's `compressing` at the version common and panel resolve (`npm update compressing` in daemon: 1.10.5 → 1.10.6, same declared range); only the lockfile changes.
- [x] 9.2 knip exemptions (design.md D14): add `ignoreDependencies` for daemon (`os-utils`) and panel (`compressing`, `iconv-lite`, `node-stream-zip`, `os-utils`) to `knip.json`; add the knip exemption check to `scripts/check-backend-deps.mjs`; state the exception in AGENTS.md. Verify: the script exits 0, `npm run knip` reports no unused dependency, and a list entry that is not a runtime dependency of common makes the script exit 1.
- [x] 9.3 G-lint, the three `npm run typecheck`, daemon unit tests and `openspec validate unify-backend-typescript --strict` pass.

## Workflow follow-up

- Do not push or merge; report the branch to the user for review.
- After merge, archive the change with the openspec-archive-change workflow, which adds `openspec/specs/backend-build/spec.md`.
- Follow-up change (not tracked here): make vitest resolve `common/src` imports from the app's `node_modules` (`resolve.dedupe` in the `.mts` configs).
- Follow-up change (not tracked here): move the root and `frontend` to TypeScript 7 once typescript-eslint (and vue-tsc) support it (AGENTS.md §10).
