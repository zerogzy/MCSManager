# Proposal

## Why

The three backend packages (`common`, `daemon`, `panel`) drifted apart: two TypeScript versions (daemon 5.8.3, common/panel 5.9.3), three different `target`/`lib` sets that pull browser typings (DOM, WebWorker, ScriptHost) into Node code, and a module setup (`moduleResolution: "node"` + `baseUrl` + a catch-all `"*": ["node_modules/*"]` path mapping) that TypeScript 6 reports as deprecated and TypeScript 7 (the current npm `latest`, 7.1.2) rejects outright. Test code is never type-checked (`daemon/tsconfig.test.json` is unused and, through an inherited `exclude`, does not even include the test files), and the production bundles inline a second copy of every dependency of `common` from `common/node_modules` (41 package copies, 775 KB of module source per app), because webpack resolves the imports written in `common/src` from `common`'s own folder. The `"*"` mapping exists, unstated, to paper over the same split for types; it cannot survive the TypeScript upgrade, so the three problems have to be solved together.

## What Changes

- Move `common`, `daemon` and `panel` to one TypeScript version, TypeScript 7.1 (`~7.1.2`), and `daemon`/`panel` to `ts-loader` 10 (the release that drives TypeScript 7's native API). The repository root (ESLint via typescript-eslint, which supports `<6.1`) and `frontend` (vue-tsc) stay on TypeScript 6.0.3; `AGENTS.md` records why two versions coexist and that they are unified once typescript-eslint supports TypeScript 7. The fallback to TypeScript 6.0.3 + ts-loader 9.6.2 is documented and kept working.
- Add one shared base config, `tsconfig.backend.json`, that the three package configs extend: `strict`, `skipLibCheck: false` everywhere (panel had `true`), `target`/`lib` `es2025` (what Node 26 runs), `types: ["node"]`, `module: "commonjs"` + `moduleResolution: "bundler"`, and the two source aliases (`@languages/*`, `mcsmanager-common`) as config-relative `paths`. It uses only options TypeScript 6.0 also reads, and the root's TypeScript 6.0.3 checks the backend configs with the same result as 7.1.2; root `npm run lint` keeps passing with the same rules applied to backend files.
- Remove `baseUrl`, `moduleResolution: "node"`, the `"*"` mapping, daemon's `fs-extra` mapping (already unnecessary today), and the DOM/WebWorker/ScriptHost libs; fix the code those removals expose (a `setInterval` handle typed as `number`, an untyped `fetch` JSON body).
- Remove `@types/qrcode` from panel (its typings name the browser-only `HTMLCanvasElement`) and declare the one function panel uses, `toDataURL`, in a local module declaration `panel/src/types/qrcode.d.ts`.
- Make `common`'s `InstanceStreamListener` take a structural socket type instead of importing `socket.io`, so no third-party type crosses the `common` → app boundary; drop `socket.io` from `common`'s dependencies.
- Add `tsconfig.test.json` and an `npm run typecheck` script to each backend package that type-checks source and test code (including `common/test/integration`), run it in CI, and fix the 40 test-code type errors it reports today.
- Resolve every bare import written in `common/src` from the bundling app's own `node_modules` (webpack rule-level `resolve.modules`), make `daemon` and `panel` declare each runtime dependency of `common` with the same range, and align ranges so npm can share copies (`socket.io`/`socket.io-client` 4.8.4, `iconv-lite` `^0.6.3`).
- **BREAKING (internal)**: daemon's own code moves from fs-extra 9 to 11, in a commit of its own, with every `copy`/`move`/`remove` call site reviewed and the per-site conclusion recorded in design.md.
- Move `common`'s `typescript` and `@types/*` from `dependencies` to `devDependencies` and give `common` the same `engines.node` (`>=26`) as the other packages; upgrade `webpack-cli` 4 → 7 and `webpack` to 5.114 in `daemon`/`panel`.
- Add one repository script, `scripts/check-backend-deps.mjs`, runnable locally and in CI: it fails when an app does not declare a runtime dependency of `common` with the identical range, and (with `--bundle`, after the `BUNDLE=1` builds) when a bundle contains a module from `common/node_modules`; it lists every other package bundled in more than one copy (versions, locations, requirers) without failing. CI runs it after the `BUNDLE=1` build.

## Capabilities

### New Capabilities
- `backend-build`: how the backend packages are type-checked and bundled: one TypeScript toolchain and shared compiler configuration, type-checked test code, and production bundles that hold a single copy of `common`'s dependencies taken from the app's own dependency tree.

### Modified Capabilities
<!-- none: release-artifacts and dependency-install-policy keep their requirements -->

## Impact

- Config: `tsconfig.backend.json` (new), `common|daemon|panel/tsconfig.json`, `common|daemon|panel/tsconfig.test.json` (new or rewritten), `daemon|panel/webpack.config.js`.
- Dependencies: `common|daemon|panel/package.json` and their npm-generated `package-lock.json` (daemon/panel locks also snapshot `../common`'s manifest, so every change to `common/package.json` regenerates them); panel drops `@types/qrcode`.
- Code: `common/src/instance_stream.ts`, `daemon/src/service/system_instance.ts`, `daemon/src/service/system_instance_control.ts`, `daemon/src/service/sftp/` (flow-state typing), `panel/src/app/service/sso_service.ts`, `panel/src/types/qrcode.d.ts` (new), daemon fs-extra call sites if the review requires changes, and the test files with type errors.
- CI: `.github/workflows/test.yml` gains a type-check step and a dependency/bundle check step. New script `scripts/check-backend-deps.mjs`.
- Docs: `AGENTS.md` (§2 `common`, §4 commands, §10 TypeScript versions), `.agents/skills/mcsmanager-test/SKILL.md` and `.claude/skills/mcsmanager-test/SKILL.md`, `.agents/skills/mcsmanager-build/SKILL.md` and `.claude/skills/mcsmanager-build/SKILL.md`, `docs/build-production.md`.
- Runtime: bundle output is equivalent (daemon's 1069 modules are byte-identical between TypeScript 5.8.3 and 7.1.2); panel loses down-level transforms (ES2018 → ES2025); daemon's code runs on fs-extra 11; bundles shrink by about 0.47 MB (daemon) and 0.41 MB (panel) before npm dedupe.
- Overlap: the `chore/small-fixes` branch edits the same `package.json`/lock files (adds `engines`), `.github/workflows/test.yml` (action versions) and renames every `vitest.config.ts` to `.mts`; work starts only after it has landed on `main` (the user gives the signal), on a branch rebased onto that `main`, with lock conflicts regenerated by npm instead of merged.
