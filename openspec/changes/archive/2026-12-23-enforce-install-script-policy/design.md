# Design

## Context

See proposal.md - Why. This section records the measured current state the decisions rely on. "Verified" means a command was run; "code reading" means the conclusion comes from reading source or docs only.

### npm version and behaviour

- Local: Node 26.14.0, npm 11.21.3. CI (Test MCSManager run 51139426234 on `main` a498068e, 2026-12-22, `actions/setup-node` "Environment details"): Node 26.15.0, npm 11.21.3. Same npm, and the end-of-install notices in the CI log match a local `npm ci` line for line (verified).
- **Unreviewed install scripts run.** The task brief assumed npm 11 skips them; it does not (verified):
  - `cd daemon && npm ci --loglevel silly` logs `npm info run ssh2@1.16.0 install node_modules/ssh2 node install.js` → `{ code: 0 }`, `npm info run cpu-features@0.0.10 install ...` → `{ code: 1 }` followed by `reify failed optional dependency .../cpu-features`, and `npm info run protobufjs@7.6.5 postinstall ...` → `{ code: 0 }`.
  - `cd frontend && npm ci --foreground-scripts` prints the headers of all six scripts and core-js's donation banner.
  - Code reading agrees: `@npmcli/arborist/lib/arborist/rebuild.js` (`#buildQueues`) drops a node's scripts only when `isScriptAllowed(...) === false`; an unreviewed node (`null`) stays queued. The `strict-allow-scripts` docs say it fails the install "instead of running with a notice", and `npm-approve-scripts.md` says "install scripts still run by default". The sentence "Dependency install scripts are blocked by default" in `npm-install-scripts.md` does not describe 11.21.3.
- So today: unreviewed → runs + notice; `false` → silently skipped; pinned `true` → runs; with `strict-allow-scripts` → unreviewed fails the install before any script runs (code reading of `lib/utils/strict-allow-scripts-preflight.js`; failure verified below).

### Where npm reads the policy (code reading, verified per directory)

- `allowScripts` is read from the `package.json` at `npm.prefix`, the nearest directory with a `package.json` (`lib/utils/resolve-allow-scripts.js`). Each of the five packages is its own prefix. A `package.json` field beats `.npmrc` `allow-scripts`; `--allow-scripts` on the CLI is an error in a project install.
- Project config is `<prefix>/.npmrc` only; npm does not walk up to the repository root. The silly log of `npm ci` in `daemon/` shows `config load:file:...\daemon\.npmrc` (verified). Root, `daemon`, `panel`, `frontend` already have an `.npmrc` (`registry=https://registry.npmjs.org`); `common` has none. User and global npmrc on this machine are empty (verified).
- `npm install-scripts approve|deny <name>` only matches packages present in `node_modules` (`ENOMATCH` otherwise, verified with `fsevents`; see D5).

### Inventory: dependencies with install scripts

Source: `hasInstallScript` entries of the five lockfiles (platform-independent), checked against `npm ci --strict-allow-scripts --dry-run --os=<os> --cpu=<cpu> [--libc=<libc>]` in a scratch copy of each package for win32/x64, linux/x64 and linux/arm64 (glibc and musl), darwin/arm64 and darwin/x64 (verified):

| Package | win32 / linux (all 4 variants) | darwin (x64, arm64) |
| --- | --- | --- |
| root | none | none |
| common | none | fsevents@2.3.3 |
| daemon | cpu-features@0.0.10, protobufjs@7.6.5, ssh2@1.16.0 | same + fsevents@2.3.3 |
| panel | none | fsevents@2.3.3 |
| frontend | @parcel/watcher@2.6.0, core-js@3.32.0, esbuild@0.28.2, vue-demi@0.14.5 (×3 copies) | same + fsevents@2.3.3 |

- `cpu-features` is missing from npm's end-of-install notice (CI and local) because its build failed and npm deleted it before printing; strict mode still flags it.
- `npm install-scripts ls` and the second CI notice show `@parcel/watcher` as `install: node-gyp rebuild`. That label is synthesised: a lockfile-loaded node carries no script bodies, and `install-scripts.js` checks for `binding.gyp` before reading `package.json` from disk. The script npm actually runs is `node scripts/build-from-source.js` (silly log, verified).
- `fsevents@2.3.3` is flagged on macOS from the lockfile's `hasInstallScript` (the registry manifest says `install: node-gyp rebuild`) although its tarball contains no install script and no `binding.gyp` (verified with `npm view` and the extracted tarball).
- Linux adds or removes nothing compared with Windows; only macOS adds `fsevents`.

### Review table

Principle (D1): deny unless the script is needed for correct behaviour in at least one supported environment. "Dev" is a local checkout running `npm run dev`/tests, "CI" the GitHub workflows, "BUNDLE=1" the self-contained `app.js` of build.sh/build.bat (Docker images and release packages), which runs without `node_modules`, except the Docker runtime images, which run `npm install --production` next to `app.js`.

| Dependency | Version | Installed in | Script | What it does | If it does not run (dev / CI / BUNDLE=1) | Decision (reviewed 2026-12-23) | Reason |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ssh2 | 1.16.0 | daemon (prod: direct, and via dockerode → docker-modem) | install: `node install.js` | `node-gyp rebuild` of `lib/protocol/crypto` → `sshcrypto.node` (nan-based C++ AES-GCM, ChaCha20-Poly1305, generic ciphers). Build failure is printed and swallowed (exit 0). With the binding ssh2 uses the C++ ciphers and moves chacha20-poly1305 up the default cipher list. | Dev/CI: no change. On Node 26 the build already fails, so ssh2 already uses Node crypto + pure JS; installs stop needing Python and a C++ toolchain. BUNDLE=1: no change; `require('./crypto/build/Release/sshcrypto.node')` resolves next to `app.js`, where no binary ships. Docker runtime: no change (no toolchain in the image; denial skips the attempt). | **Deny** | Keeps the one code path production runs. If a later nan/ssh2 did compile, allowing it would silently switch dev/CI to the native path while the bundle stays pure JS. A name-only denial keeps that true across ssh2 upgrades. |
| cpu-features | 0.0.10 | daemon (optional dep of ssh2) | install: `node buildcheck.js > buildcheck.gypi && node-gyp rebuild` | Builds `cpufeatures.node` (nan) reporting CPU flags; ssh2 uses it only to order its default ciphers. | Today the build fails (exit 1) and npm deletes the package. Denied, it stays on disk unbuilt; its entry `require`s the missing `.node` at load and throws, which ssh2 catches → same behaviour. BUNDLE=1: webpack external `require("cpu-features")` → not found → caught. Docker runtime: present but unbuilt → throws → caught. | **Deny** | Same as ssh2. |
| protobufjs | 7.6.5 | daemon (prod via dockerode, @grpc/proto-loader) | postinstall: `node scripts/postinstall` | Version-scheme advice: warns if the parent package depends on protobufjs with a prefix other than `~`. It reads `node_modules/package.json`, which never exists, and returns. Never writes. | None anywhere. | **Deny** | Advisory only; a no-op in practice. |
| @parcel/watcher | 2.6.0 | frontend (dev, optional, via sass) | install: `node scripts/build-from-source.js` | Runs `node-gyp rebuild` only when `npm_config_build_from_source=true` (`npm install --build-from-source`); otherwise exits 0. The binary comes from the prebuilt `@parcel/watcher-<platform>` packages, which have no install scripts. | None: we never pass `--build-from-source`. Only sass's watch mode uses it; Vite calls sass's compile API. Not in the frontend dist or BUNDLE=1. | **Deny** | No-op in every install we run; denial also stops an accidental `--build-from-source` from needing a toolchain. |
| esbuild | 0.28.2 | frontend (dev, via vite 7.3.8 and unplugin) | postinstall: `node install.js` | 1) honours `ESBUILD_BINARY_PATH`; 2) if `@esbuild/<platform>` is missing, installs it with a nested `npm install` or downloads it from the registry (sha256-checked); 3) on non-Windows, hard-links the native binary over the JS launcher `bin/esbuild`; 4) runs `--version` to validate. | Build: expected unchanged. Vite uses esbuild's JS API, which resolves `@esbuild/<platform>/bin/esbuild` itself (`lib/main.js` `generateBinPath`); the project never calls the `esbuild` CLI. Lost: install-time validation and the network fallback (with the platform package missing, esbuild fails at build time with an explicit message). On Windows the script changes nothing on disk. BUNDLE=1: not involved (webpack + ts-loader; no esbuild in the frontend dist). | **Deny** (closest call; approving `esbuild@0.28.2` was the alternative) | Install stays offline and does not rewrite `node_modules`; the only effects are a CLI speed-up and an early check, neither of which we use. Confirmed only by the fresh-install test gates (type-check, vitest, build-only, smoke). |
| vue-demi | 0.14.5 (3 nested copies under @vueuse/core, @vueuse/shared, pinia) | frontend (prod) | postinstall: `node ./scripts/postinstall.js` | Detects the installed Vue and copies `lib/v2`, `lib/v2.7` or `lib/v3` `index.{cjs,mjs,d.ts}` over `lib/index.*` (Vue 2 also patches exports). | None while the project uses Vue 3: the published `lib/index.*` are byte-identical to `lib/v3/index.*`, and the copies after the script ran are byte-identical to the tarball. | **Deny** | No-op for Vue 3. |
| core-js | 3.32.0 | frontend (prod via ant-design-vue → @simonwep/pickr) | postinstall: `node -e "try{require('./postinstall')}catch(e){}"` | Prints a donation banner (suppressed with CI, ADBLOCK, ...) and writes `<os tmpdir>/core-js-banners`. | None; it also stops a file write outside the project. | **Deny** | Advertising only. |
| fsevents | 2.3.3 | common (via vite 8.4.1), daemon and panel (via chokidar 3.6.0, vite 8.4.1), frontend (via rollup 4.70.0, vite 7.3.8); dev, optional, macOS only | registry metadata: install: `node-gyp rebuild` | The tarball has no install script and no `binding.gyp`; it ships a prebuilt `fsevents.node`. Nothing runs on macOS whether allowed or denied (code reading of `rebuild.js` `#addToBuildSet`). | None. Not installed on Windows/Linux; macOS uses the prebuilt binary. | **Deny** | Nothing to run; the entry is needed only because strict mode on macOS lists it from the lockfile flag. |

Evidence for the table (verified unless marked):
- ssh2 on Node 26: `cd daemon && npm rebuild ssh2 --foreground-scripts` with Python 3.12 and VS 2022 Build Tools present fails in `nan.h` (`v8::AccessControl`, `String::WriteUtf8`, `String::REPLACE_INVALID_UTF8`, `Object::SetPrototype` no longer exist), so no `sshcrypto.node` is produced. These are V8 API removals, so the same failure is expected on Linux (code reading; CI logs do not show script output).
- protobufjs: running `node node_modules/protobufjs/scripts/postinstall.js` in `daemon/` prints nothing and exits 0.
- vue-demi: `cmp` of the `npm pack` tarball's `lib/index.*` against `lib/v3/index.*`, and of all three installed copies against the tarball: identical.
- esbuild: `diff -rq` of the installed `frontend/node_modules/esbuild` against the `npm pack` tarball after the postinstall ran on Windows: identical.
- fsevents: `npm view fsevents@2.3.3 scripts gypfile` shows `install: node-gyp rebuild`, `gypfile: true`; the extracted tarball has no `binding.gyp` and no install script.

### Install locations

| # | Location | Command | `--ignore-scripts` | After this change |
| --- | --- | --- | --- | --- |
| 1 | `install-dependents.sh` | root `npm install` (its `install` script installs daemon, panel, frontend and runs `preview-build`), then `npm run preview-build`, then `npm install` in daemon, panel, frontend | no | strict through each directory's `.npmrc`; no edit |
| 2 | `install-dependents.bat` | same, plus `daemon/lib` downloads | no | same; no edit |
| 3 | root `package.json` `install` / `install-dependents` | `cd daemon && npm install && cd ../panel && npm install && cd ../frontend && npm install` | no | each sub-install reads its own `.npmrc` and `allowScripts`; no edit |
| 4 | root `package.json` `preview-build` (also used by build.sh/build.bat) | `cd common && npm install && npm run build` | no | strict through the new `common/.npmrc`; no edit |
| 5 | `test.yml` job `lint` | `npm ci --ignore-scripts` (root only) | **yes** | kept (D6); comment updated |
| 6 | `test.yml` job `test` | `./install-dependents.sh` | no | strict; no edit |
| 7 | `webpack.yml` (Build MCSManager) | `./install-dependents.sh` + `./build.sh` | no | strict; no edit |
| 8 | `release.yml` | `./install-dependents.sh` + `./build.sh` | no | strict; no edit |
| 9 | `docker.yml` → `dockerfile/web.dockerfile`, `dockerfile/daemon.dockerfile`, builder stage (`node:26-alpine`) | `./install-dependents.sh` + `./build.sh` after `COPY . /src` | no | strict: `.dockerignore` does not exclude `.npmrc`; no edit |
| 10 | `dockerfile/web.dockerfile` runtime stage (`node:26-alpine`) | `npm install --production` in the copied `production-code/web` (panel `package.json` + lock, no `.npmrc`) | no | **not strict today**; add `--strict-allow-scripts` (D4) |
| 11 | `dockerfile/daemon.dockerfile` runtime stage (temurin + NodeSource Node 26) | `npm install --production` in the copied `production-code/daemon` | no | same as 10 |
| 12 | `build.sh` / `build.bat` | only `npm run preview-build` (row 4) and `npm run build` | no | no edit |
| 13 | `npm-dev-macos.sh` / `npm-dev-windows.bat` | `npm run all` (no install) | n/a | no edit |
| 14 | `common/test/integration/build.mjs`, `test:integration:build`, frontend `test:smoke` | build/run only | n/a | no edit |
| 15 | `scripts/package.json` + lock | not installed by any script or workflow; one dependency (`openai`), no install scripts | n/a | new `scripts/.npmrc` with strict mode (D7) |
| 16 | `.agents/skills/mcsmanager-build/SKILL.md` (+ `.claude/skills/` copy) | `cd common; npm install; npm run build`; "install-dependents.bat" | no | add one line on the policy |
| 17 | `.agents/skills/mcsmanager-test/SKILL.md` (+ copy) | no install command | n/a | no edit |
| 18 | AGENTS.md §4, DEVELOPMENT.md "安装 Node.js 依赖库", `docs/integration-test-*.md` (mention install-dependents.sh for binaries) | human instructions | no | AGENTS.md and DEVELOPMENT.md updated; new `docs/dependency-install-scripts.md` |

## Goals / Non-Goals

**Goals:**
- One recorded decision per dependency install script per package, covering every supported platform, with the reasons kept in the repository.
- Strict mode on every install path the repository controls (local, CI, Docker builder and runtime stages, release build).

**Non-Goals:**
- Changing dependencies or lockfiles; `npm audit` findings; deprecation warnings (glob@10, uuid@9).
- Replacing `npm install` with `npm ci` in install-dependents, removing the duplicate installs it performs, or `npm install --production` → `--omit=dev` in the Dockerfiles.
- Removing the Docker runtime-stage install itself (see D4, alternative C).
- frontend's `marked@7.0.3` resolved from `registry.npmmirror.com` (see Follow-ups).

## Decisions

**D1 Deny by default.** Approve a script only when it is needed for correct behaviour in at least one supported environment. With the table above nothing qualifies, so every entry is `false` and no third-party code runs during installation. Alternative: approve the no-op scripts (vue-demi, protobufjs, @parcel/watcher) "because they are harmless"; rejected because approvals are version-pinned and would fail every upgrade for no benefit, and a harmless script today can change in a later version.

**D2 Policy in each package's `package.json`, written by the npm commands.** `npm install-scripts deny <name>` (name-only `false`) and, for future approvals, `npm install-scripts approve <name>` (pinned `name@x.y.z`), run inside each package directory because the command ignores workspaces; `fsevents` is the one entry written with `npm pkg set` (D5). The root gets no field: it has no install-script dependency on any platform and the commands cannot write an empty field; strict mode alone covers it. Alternative: `.npmrc` `allow-scripts=` lists; rejected because they cannot express denials and `package.json` wins anyway.

**D3 Strict mode through one `.npmrc` per package directory.** Add `strict-allow-scripts=true` to the four existing `.npmrc` files and create `common/.npmrc`. npm reads project config only from the prefix directory, so a single root file would not reach the sub-packages. These files travel with every checkout, so they cover local installs, all three workflows, the Docker builder stage and the release build without touching any command. Alternatives: `npm_config_strict_allow_scripts=true` in workflows and Dockerfiles (misses local installs, duplicated in several places); user or global npmrc (outside the repository).

**D4 Docker runtime stages get `--strict-allow-scripts` on their install command.** They install from a `package.json`/lock copied by build.sh/build.bat (`cp -f daemon/package.json` / `copy .\daemon\package.json`, whole file) without an `.npmrc`, so D3 does not reach them; the copied `package.json` carries `allowScripts`, so the denials apply there too. Alternatives: (A) make build.sh/build.bat also copy `.npmrc` into `production-code/{daemon,web}`, which adds an install config file to every release package although release packages are documented as needing no install; (C) drop the runtime-stage install, since `app.js` is self-contained (its only possible runtime resolutions are the optional `bufferutil`, `utf-8-validate`, which are not in the lockfiles, and `cpu-features`, which cannot build) — the cleanest end state, but it changes the published images and belongs in its own change.

**D5 Registration procedure.** approve/deny only match packages present in `node_modules`, and two of ours are absent after a normal install: `cpu-features` (npm deletes it when its build fails) and `fsevents` (macOS only). So, in each package directory:
1. `npm ci --ignore-scripts` puts every dependency on disk without running any script; then `npm install-scripts deny <names>`.
2. `fsevents` (common, daemon, panel, frontend) is written with `npm pkg set allowScripts.fsevents=false --json`, which produces exactly the name-only `false` entry `deny` writes, without a temporary macOS install.
3. A native `npm ci` in strict mode restores `node_modules` and proves the policy; a strict `--dry-run` with `--os=darwin` (and every other supported platform) proves fsevents is covered.

`--ignore-scripts` appears only in the one-off registration install, never in a committed command; npm keeps listing unreviewed packages under `--ignore-scripts` precisely for this move to an allowlist. A scratch run on daemon wrote `{"ssh2":false,"cpu-features":false,"protobufjs":false,"fsevents":false}` and left the rest of `package.json` and the lockfile unchanged (verified).

**D6 Lint job keeps `npm ci --ignore-scripts`.** The root package has no dependency install scripts on any platform, so the flag hides nothing from the policy; it only skips the root's own lifecycle scripts, `install` (would install all four sub-packages) and `prepare` (husky), which lint does not need. The root's policy is still enforced by the test job, whose `install-dependents.sh` runs `npm install` in the root in strict mode, so a future root dependency with a script fails there.

**D7 `scripts/` gets a strict `.npmrc` too.** It is a stale npm project that nothing installs; its only dependency (`openai`) has no install script, so it needs no `allowScripts` field. A `strict-allow-scripts=true` `.npmrc` keeps it consistent with the other packages, so a dependency added there later cannot run an unreviewed script.

**D8 Reasons live in `docs/dependency-install-scripts.md`.** `package.json` cannot hold comments and this change will be archived, so the per-dependency table, the registration commands (including the fsevents procedure) and the rules for new dependencies go into a Chinese doc next to the other docs, linked from AGENTS.md §4 and DEVELOPMENT.md.

## Risks / Trade-offs

- [npm without `allowScripts` support ignores the field and `strict-allow-scripts` and runs every script] → Node 26 (npm 11.21.3) is already required; the docs repeat it.
- [A name-only denial also skips the script of every future version] → intended for ssh2/cpu-features; for esbuild or a sass watcher a needed script would fail loudly at build time, not silently. Re-check the table on major upgrades of these packages.
- [A pinned approval fails the install on every version change] → none today; the doc explains `npm install-scripts approve <name>` to re-pin and `npm install-scripts prune` to drop stale entries.
- [macOS is only simulated] → `--os=darwin --cpu=arm64|x64` strict dry-runs for every package; a macOS developer's first `npm ci` confirms it.
- [Linux behaviour of ssh2/cpu-features is inferred] → after push, the CI install step must show no install-scripts notice and the daemon tests must pass (they already run on the pure-JS path).
- [Scripts that ran until now stop running] → fresh `npm ci` in all five packages followed by the full test gate (type-check, lint, unit tests, BUNDLE=1 builds, frontend smoke, integration).

## Migration Plan

1. Merge; the next install anywhere picks up the policy. Existing `node_modules` are not touched until the next install.
2. Docker and Release workflows are verified on their next trigger (release event); the Test and Build workflows on the push.
3. Rollback: revert the commit; installs return to "run everything with a notice".

## Follow-ups (separate changes)

- The Docker runtime stages install `node_modules` next to the bundled `app.js` (`npm install --production`). That is unnecessary, and it lets the bundle load external native modules (`cpu-features` through its webpack external), which conflicts with the isolation the CI integration tests aim for (they run `app.js` where no `node_modules` is reachable). Remove that install in its own change; this change only makes it strict.
- frontend's `marked@7.0.3` is resolved from `https://registry.npmmirror.com/` in `frontend/package-lock.json` while everything else comes from `registry.npmjs.org`; re-resolve it from the official registry in a dependency change.
