# Design

## Context

Motivation: see proposal.md - Why. This section records the state found on `main` at 5c013fae (2026-12-23), with the source of every finding:

- **[Verified]**: a command or tool was run and its output is the evidence (the command is named).
- **[Read]**: concluded from reading code, configs or docs; not executed.
- **[Registry]**: read from the npm registry (`npm view`) or from a package tarball unpacked with `npm pack`.
- **[Estimate]**: computed from measured numbers, not measured itself.

All probes ran in the worktree `.claude/worktrees/backend-ts` after `npm ci` of every package, with Node 26.14.0 / npm 11.21.3. Temporary probe configs were written next to the package configs and deleted afterwards; the probe compilers (TypeScript 6.0.3 and 7.1.2, ts-loader 10.0.0, webpack-cli 7.3.3) were installed in a scratch folder outside the repository.

### M1: TypeScript and tsconfig

| Item | common | daemon | panel | Source |
| --- | --- | --- | --- | --- |
| Installed TypeScript | 5.9.3 | 5.8.3 | 5.9.3 | [Verified] `node -p require('<pkg>/node_modules/typescript/package.json').version` |
| Declared range | `^5.9.3` in **dependencies** | `^5.8.3` dev | `^5.9.3` dev | [Read] package.json |
| `target` | ES2018 | ES2022 | ES2018 | [Read] |
| `lib` | ES2018, ES2021.String, ES2022.Error, DOM, DOM.Iterable, DOM.AsyncIterable, WebWorker.ImportScripts, ScriptHost | not set: the ES2022 default, which also loads DOM | as common minus ES2021.String | [Read]; daemon loading DOM is [Verified]: `daemon/src/service/system_instance_control.ts:83` assigns `setInterval()` to `number` and passes only while DOM is loaded |
| `moduleResolution` | `node` | `node` | `node` | [Read]; TS 6.0.3 reports TS5107 (deprecated), TS 7.1.2 TS5108 (removed) [Verified] `tsc -p tsconfig.json --noEmit` |
| `baseUrl` | `.` | `.` | `.` | TS 6.0.3 TS5101, TS 7.1.2 TS5102 [Verified] |
| `"*": ["node_modules/*", "src/types/*"]` | yes | yes | yes | TS 7 rejects the non-relative form (TS5090) [Verified]; rewritten as `./node_modules/*` it resolves bare imports to untyped JS files: daemon 128 errors (TS7016 ×68), common 14 [Verified] |
| `fs-extra` → `node_modules/@types/fs-extra/index.d.ts` | – | yes | – | Added in cf6e6ea3 ("mitigate terminal output drops", no reason given) [Read]; removing it with TS 5.8.3 leaves 0 errors [Verified] |
| `mcsmanager-common` → `../common/src/index.ts` | – | yes | yes | [Read]; mirrors webpack `resolve.alias` |
| `skipLibCheck` | false | false | **true** | [Read] |
| `src/types/*` targets | none | `properties.d.ts` (ambient `declare module`) | `index.d.ts` (ambient), `operation_logger.ts` (imported relatively) | [Read] `grep`; none needs the mapping |

What the `"*"` mapping really does [Verified]: it makes bare imports written in `common/src` resolve to the app's `node_modules`, so that types crossing the boundary are the same declarations. `daemon/tsconfig.test.json` replaces `paths` without `"*"`, and its 3 errors are exactly that: `system_instance.ts:233/244/251` pass `daemon/node_modules/socket.io` (4.8.1) sockets where `common/src/instance_stream.ts` expects `common/node_modules/socket.io` (4.8.4) sockets ("separate declarations of a private property"). socket.io is the only third-party type that crosses the boundary: with the mapping removed, daemon shows those 3 errors and nothing else from the boundary [Verified], and `InstanceStreamListener` only uses `socket.id`, `socket.connected` and `socket.emit` [Read].

Versions on npm [Registry, 2026-12-23]: `typescript` latest 7.1.2 (2026-12-17); 7.0.2 (2026-07-08); 6.0.3 (2026-04-16). TypeScript 7's package root exports only `version` (`lib/version.cjs`); the compiler is a native binary behind `bin/tsc`, and the programmatic API lives at `typescript/sync`/`typescript/async` [Registry, unpacked tarball]. `ts-loader` 10.0.0 (2026-12-18) drives that native API and requires `typescript >=7.1.2`; `ts-loader` 9.6.2 is the line for TypeScript ≤6. `typescript-eslint` 8.77.0 requires `typescript <6.1.0`, so the root package (ESLint) cannot move to 7. `webpack-cli` latest is 7.3.3 (peer `webpack ^5.101.0`, Node ≥20.9); daemon/panel have 4.10.0 [Verified] with webpack 5.105.3.

How the root ESLint sees backend files [Verified 2026-12-24 `npx --no -- eslint --print-config daemon/src/app.ts` with the root's TypeScript 6.0.3 and typescript-eslint 8.75.0]: the parser is `typescript-eslint/parser` with empty `parserOptions`, i.e. no `project`/`projectService`, so ESLint reads no tsconfig and runs no type-aware rule [Read: `eslint.config.mjs` uses `tseslint.configs.base` + `eslintRecommended`]. The rules active on backend `.ts` files are the ESLint recommended set with typescript-eslint's `eslintRecommended` overrides and `unused-imports/no-unused-imports`/`no-unused-vars`. The backend TypeScript version and tsconfig therefore cannot change lint results; ESLint only depends on the root's TypeScript 6.0.3 being able to parse backend syntax.

Candidate configuration probed (shared options as in D2 below, no DOM, no `"*"`), `tsc --noEmit`:

| Package | TS 6.0.3 | TS 7.1.2 | Errors | Same with DOM kept | Same with `es2022` | Same with `nodenext` |
| --- | --- | --- | --- | --- | --- | --- |
| common | 0 (1.7 s) | 0 (0.4 s) | – | 0 | 0 | 0 |
| daemon | 5 (4.3 s) | 5 (0.7 s) | socket.io split ×3; `setInterval` → `number` ×2 | 3 | 5 | 5 |
| panel | 10 (4.8 s) | 10 (0.9 s) | `@types/qrcode` uses `HTMLCanvasElement` ×9 (also in 1.5.6, the latest); `sso_service.ts:225` `res.json()` is `unknown` ×1 | 0 | 10 | 10 |

All [Verified]. TypeScript 6 and 7 give identical diagnostics on this configuration, so the same config files work on both.

Build proof of concept [Verified]: `BUNDLE=1` webpack with ts-loader 10.0.0 + TypeScript 7.1.2 (DOM kept so the code fixes were not needed yet): daemon 0 errors in 6 s (current build 13 s) and all 1069 bundle modules byte-identical to the current TypeScript 5.8.3 output (`cmp-bundles` module-by-module diff); panel 0 errors in 9 s (13 s), 70 of 1338 modules differ, all from dropping ES2018 down-levelling (e.g. `??` no longer rewritten). The same daemon build with webpack-cli 7.3.3 + webpack 5.114.2 succeeds with `--config`/`--json` unchanged. Build warnings are the same before and after: the `log4js` "Critical dependency" warnings (1 in daemon, 2 in panel).

Other checks [Verified]: Node 26 (V8 14.6, local and test server) implements every ES2025 feature probed (`Promise.try`, `RegExp.escape`, `Float16Array`, iterator helpers, Set methods). TypeScript 7.1.2's Linux x64/arm64 `tsc` binaries are statically linked (no ELF interpreter, no dynamic section) and the x64 one runs in `node:26-alpine` (musl) on the test server, which is what both Dockerfile builder stages use. `common` emitted by TypeScript 7 produces the same 51 files as today, but TypeScript 6/7 require an explicit `rootDir` there (TS5011 without it). With `module: commonjs` + `moduleResolution: bundler` TypeScript 7 resolves `axios` to `index.d.cts` (the `require` condition, as `nodenext` does and as webpack does for the emitted `require()`), with `module: preserve` to `index.d.ts`.

### M2: test code is not type-checked

- `daemon/tsconfig.test.json` is referenced by no script, workflow or doc [Verified] `grep`. It inherits `exclude: ["src/**/*.test.ts", "test/**"]` from `tsconfig.json`, so it contains no test file at all [Verified] `tsc --showConfig`, `--listFilesOnly`. Its 3 errors are the socket.io split above, in source code.
- `common` and `panel` have no test type-check config [Read]. vitest transpiles without type-checking and no `typecheck` option is configured [Read] vitest configs.
- Today's configs widened to include tests (installed compilers) [Verified]: common 20 (13 inside vitest's own `.d.ts`: `node` resolution ignores `exports`, so `vite/module-runner` is not found), daemon 38 (4 of them in vitest's `.d.ts`), panel 1 (`Array.prototype.at` needs an ES2022 lib). The old resolution cannot even load the test framework's types, so M2 depends on M1.
- Target configuration (TS 7.1.2, no DOM, tests compiled with `module: preserve`) [Verified]: common 5, daemon 37, panel 13. Compiled as CommonJS instead (`module: commonjs`) the test code shows common 7 and daemon 40: 4 `import.meta` errors (TS1343) and one `axios.default` access that only exists in axios' CommonJS typings. Test-code errors by cause:

| Package | Where | Errors | Cause | Fix |
| --- | --- | --- | --- | --- |
| common | `test/integration/suites/sftp.test.ts` | 4 (TS2741) | `requestPanel()` calls omit the required `method` | pass `method: "GET"` |
| common | `test/integration/suites/auth.test.ts:156` | 1 (TS2322) | `string \| undefined` used as `string` | narrow |
| daemon | `src/service/sftp/__test__/unread_output.test.ts`, `sftp_hardening.test.ts` | 20 (TS2339) | `SftpServer.flowStates()` returns `{ userUuid }` plus an untyped flow state | give the flow state a declared type in source (one change fixes all 20) |
| daemon | `src/service/__test__/disk_limit_service.test.ts` | 9 (TS2740 ×7, TS2339 ×2) | the `fakeInstance()` object is passed where `Instance` is expected, `println` is not in its type | typed fake |
| daemon | `src/service/__test__/docker_process_service.state.test.ts:163` | 2 (TS7006) | untyped `mockImplementation` parameters | annotate |
| daemon | `test/harness/sftp.ts:214` | 1 (TS2345) | `open(flags: string)` where ssh2 takes `OpenMode` | type the parameter |
| panel | `src/app/routers/__test__/schedule_router.test.ts:86-88` | 3 (TS18046) | `res.json()` is `unknown` without DOM | narrow |

That is 40 test-code errors in 8 files [Verified]; the rest (daemon 5, panel 10) are the source and library errors of M1. Fix effort: about half a day [Estimate].

### M3: duplicated packages in the bundles

Measured from `webpack --json` stats of `BUNDLE=1` builds of `main` [Verified] (script: group bundled modules by the `node_modules/<pkg>` folder they come from, read that folder's version, list the issuers of each copy). Counting every package that enters a bundle from more than one folder: daemon 27 (17 of them with different versions), panel 18 (13 with different versions). The earlier count (19/11) used a method not recorded; these numbers and the scripts are reproducible.

The largest cause: webpack resolves the imports written in `common/src` from `common/node_modules` (normal Node lookup from the importing file's folder; `resolve.alias` only redirects the `mcsmanager-common` specifier itself) [Verified]: 41 package copies, 775,187 bytes of module source come from `common/node_modules` in **each** bundle, including `compressing` 1.10.6 and its `tar-stream` 1 chain, `fs-extra` 11.1.1, `iconv-lite` 0.6.3 and `node-stream-zip`. For panel, `common/node_modules` is the only source of `compressing`, `node-stream-zip`, `os-utils` and `iconv-lite` 0.6, which panel does not declare [Verified] directory listing; daemon does not declare `os-utils` and declares `fs-extra` `^9` while common uses `^11` [Read]. In dev (non-`BUNDLE`) builds `webpack-node-externals` externalizes every name present in the app's `node_modules`, so in dev daemon already runs common's code on its own fs-extra 9 while the shipped bundle runs it on 11 [Read] webpack config + `webpack-node-externals` behaviour.

Duplicates by class (C = copy from `common/node_modules`, removed by D9; R = removable by version ranges and npm dedupe, D10; U = locked by upstream ranges):

| Package | Copies (app) | Brought in by | Class |
| --- | --- | --- | --- |
| fs-extra (+ graceful-fs, jsonfile, universalify) | daemon 9.1.0 / common 11.1.1 / 10.0.0; panel 11.4.1 / common 11.1.1 / 8.1.0 | app src; common src; `streamroller` (log4js) | C; streamroller copy U |
| iconv-lite | daemon 0.6.3 / common 0.6.3 / 0.5.2 / 0.4.24; panel common 0.6.3 / 0.5.2 / 0.4.24 | app src; common src; `compressing` 1.x; `raw-body` (`~0.4.24`) | C; compressing and raw-body copies U |
| node-stream-zip | daemon 1.15.0 ×2 | daemon src; common src | C |
| tar-stream, bl, readable-stream, string_decoder, safe-buffer, end-of-stream, pump, once, wrappy, inherits, fs-constants, util-deprecate, safer-buffer, core-util-is | 1.x/2.x chain from common's `compressing` next to the 2.x/3.x chain of `tar-fs` (dockerode), `formidable` | `compressing` 1.10.6 in common; `tar-fs` 2.1.4 | C; the `tar-stream` 1 chain stays (now from the app's own `compressing`) as U: `compressing` 2.1.6, the latest, still requires `tar-stream ^1.5.2` |
| debug, ms | daemon 4.3.5 + 4.4.3 ×3; panel 4.3.4 + 4.4.3 ×5 + 3.2.7 | `socket.io` 4.8.1 pins `debug ~4.3.2`, its sub-packages and `socket.io-client` 4.8.3 need `~4.4.1`; `koa-static` 5 needs `^3` | R (`socket.io` 4.8.4 needs `~4.4.1`); koa-static copy U (5.0.0 is the latest) |
| http-errors, setprototypeof, statuses, toidentifier, inherits, depd | daemon 1.8.0 / 1.7.3 / 2.0.0 / 1.6.3; panel 1.8.1 / 2.0.0 / 1.6.3; depd 1.1.2 + 2.0.0 ×3 | `http-assert` 1.4.1 (`~1.7.2`, daemon only); `raw-body` 2.5 (`~2.0`); `resolve-path` 1.4 via `koa-send` 5 (`~1.6.2`); koa 2, cookies (`depd ^2`) | 1.7.3: R (`http-assert` 1.5.0 needs `~1.8.0`); the rest U (koa 2 ecosystem split between http-errors 1 and 2) |
| @grpc/proto-loader | daemon 0.7.13 + 0.8.1 | `dockerode` 5.0.1 (latest) `^0.7.13`; `@grpc/grpc-js` 1.14 `^0.8.0` | U |
| negotiator | panel 0.6.3 + 1.0.0 | `accepts` 1.3 (koa 2); `koa-compress` 5 `^1` | U |

The full per-copy list (126 rows) is reproduced by the bundle check of D13 (`--bundle`).

After implementation [Verified 2026-12-24, uild.sh output, `node scripts/check-backend-deps.mjs --bundle`]: daemon `app.js` 11,287,689 → 10,726,776 bytes, packages in more than one folder 27 → 12; panel 9,407,682 → 9,200,373 bytes, 18 → 14; no module from `common/node_modules` in either (`main`: 143 modules from 41 package folders in each). All remaining duplicates are U rows of the table above, plus two U cases the table did not list: panel `content-type` (koa 2 wants `^1`, `negotiator` 1.1.0 of koa-compress wants `^2`; `npm dedupe` moved negotiator from 1.0.0 to 1.1.0) and panel `isarray` (`readable-stream` 2 of compressing's `tar-stream` 1 chain wants `~1.0.0`, `to-buffer` wants `^2`; panel now bundles that chain from its own install). Root `npm run knip` reports the five dependencies daemon and panel now declare for common (`os-utils`; `compressing`, `iconv-lite`, `node-stream-zip`, `os-utils`) as unused, because knip counts imports in `common/src` for `common` only; they are used through the webpack rule of D9.

Effect probed [Verified] (TS 7 build; imports from `common/src` resolved from the app's `node_modules` first, falling back to `common/node_modules` for what the app does not install yet): daemon `app.js` 11,287,689 → 10,813,422 bytes (−474 KB, −4.2 %), packages in several copies 27 → 16, copies from `common/node_modules` 41 → 1 (`os-utils`, undeclared); panel 9,377,897 → 8,964,350 bytes (−414 KB, −4.4 %; the panel fallback still pulls the `compressing` chain from common because panel does not declare it yet). Unifying `debug` would save a further ~63 KB (daemon) and ~105 KB (panel) of module source [Estimate: copies × measured module size]. `npm dedupe --dry-run`, without changing any declared range, reports "added 6, removed 17, changed 16" in daemon and "added 6, removed 15, changed 5" in panel [Verified]; its bundle effect is measured when it is applied.

## Goals / Non-Goals

**Goals:**
- One compiler version and one option set for the backend, valid on TypeScript 6 and 7, with no deprecated or removed options and no browser typings.
- Every backend `.ts` file, tests included, type-checked locally and in CI.
- Each shared package bundled once, from the app's own tree, with the app declaring it.

**Non-Goals:**
- Root and `frontend` TypeScript (typescript-eslint and vue-tsc pin them to 6.x).
- Making vitest resolve `common/src` imports from the app's `node_modules` (Vite `resolve.dedupe`): a follow-up change on the `.mts` vitest configs.
- Upstream-locked duplicates (koa 3 / `@koa/router` 16 migration, replacing `compressing`, `dockerode` gRPC split).
- npm workspaces or a single root lock file.
- Type-checking the package-level vitest config files (`<pkg>/vitest.config.*`); only `common/test/integration/vitest.config.*`, which lies inside an included test folder, is checked.

## Decisions

### D1. TypeScript 7.1 for common, daemon and panel; ts-loader 10
`typescript: "~7.1.2"` (devDependencies in all three, root style `~`: TypeScript minors may change checking) and `ts-loader: "^10.0.0"` in daemon/panel. Reasons: the config of D2 checks identically on 6.0.3 and 7.1.2; 7 type-checks 4–6× faster and halves the daemon build; the build output is equivalent (daemon byte-identical); 6.0 is a deprecation release whose own diagnostics point at 7.
- *Alternative: TypeScript 6.0.3 + ts-loader 9.6.2.* Works with the same config files and keeps the classic compiler API. Not chosen as the default because it only postpones the same move; it is the **fallback** (see Migration).
- *Alternative: stay on 5.x.* Keeps `node10`/`baseUrl` and the `"*"` mapping, which is what hides the duplicate-dependency problem.
- *Not possible: TypeScript 7 at the repository root.* typescript-eslint requires `<6.1`, and the root parser needs the classic API that TypeScript 7 does not ship.

**Two TypeScript versions in the repository, on purpose.** Backend (`common`, `daemon`, `panel`): `~7.1.2`. Repository root (ESLint parser) and `frontend` (`vue-tsc`, `^6.0.3`): 6.0.3. Both stay because their tools run on TypeScript's classic JS API, which 7 does not ship: typescript-eslint 8.77.0 declares `typescript <6.1.0` [Registry]; vue-tsc 3 builds on the classic language service [Read]. They are unified in a separate change once typescript-eslint publishes a release whose `typescript` peer range includes 7 (checked with `npm view typescript-eslint peerDependencies`), and frontend follows when vue-tsc does too. `AGENTS.md` §10 records this rule and the reason; group 2 of tasks.md adds it. Constraints that keep the split safe:
- The shared base config uses only options TypeScript 6.0 also reads, and the root's TypeScript 6.0.3 type-checks every backend config with the same result as 7.1.2 (gate G-ts6 in tasks.md, from group 2 on). This is also what keeps the fallback below working at any time.
- Backend code uses no syntax that TypeScript 6.0 cannot parse, since ESLint parses it with the root's 6.0.3; G-lint and G-ts6 catch a violation.

**Fallback to TypeScript 6.0.3 + ts-loader 9.6.2** (if TypeScript 7.1 or ts-loader 10 shows a defect before a fix ships):
1. In `common/package.json`, `daemon/package.json` and `panel/package.json` set `"typescript": "~6.0.3"`; in daemon and panel set `"ts-loader": "^9.6.2"`.
2. Run `npm install` in `common`, then `daemon` and `panel` (their locks also refresh the `../common` snapshot); run G-deps in the three packages.
3. Leave `tsconfig.backend.json`, the package configs and the webpack configs unchanged: ts-loader 9 reads the same `tsconfig.json` and accepts every option the configs use (D2 is valid on 6.0.3 [Verified probe]).
4. Verify `npx --no -- tsc --version` prints `Version 6.0.3` in the three packages, then G-types, G-unit, `BUNDLE=1` builds of daemon and panel, and G-int.
5. Commit as one revertable commit (`build: fall back to TypeScript 6.0.3`); `AGENTS.md` §10 is updated in the same commit to say the backend is on 6.0.3 and why.

### D2. One shared base config: `tsconfig.backend.json` at the repository root
Holds: `strict`, `skipLibCheck: false`, `forceConsistentCasingInFileNames`, `resolveJsonModule`, `esModuleInterop`, `sourceMap`, `target`/`lib` `es2025`, `types: ["node"]`, `module: "commonjs"`, `moduleResolution: "bundler"`, and `paths` `@languages/*` → `./languages/*`, `mcsmanager-common` → `./common/src/index.ts` (TypeScript resolves `paths` relative to the config that declares them, so one base serves all three). `strict` makes the separate `strictNullChecks`/`noImplicitAny`/`noImplicitThis` flags redundant; `esModuleInterop` implies `allowSyntheticDefaultImports`. Package configs keep only `extends`, `include`/`exclude`, and for common `rootDir: "./src"`, `outDir: "./dist"`, `declaration: true`. daemon/panel drop `outDir` (only ts-loader emits, in memory). Every option is one TypeScript 6.0 reads without a deprecation diagnostic (D1), so the root's 6.0.3 can check the backend with the same config files. Root `knip` also reads the package configs (for `paths`); it must keep resolving `mcsmanager-common` and `@languages/*` through `extends` (verified in group 2 by `npm run knip` reporting nothing new).
- *Alternative: base inside `common/`.* Ties build configuration to a library that is also published; the root is where the other repo-wide configs (ESLint, knip) live, and the Docker builder copies the whole repository [Read] Dockerfiles.
- *Alternative: named `tsconfig.json` at the root.* Would make the root a TypeScript project for editors and tools; `tsconfig.backend.json` is only read through `extends`.

### D3. `module: commonjs` + `moduleResolution: bundler`; tests `module: preserve`
Production code keeps CommonJS output (what webpack and `common/dist` get today), with `bundler` resolution, which TypeScript 6+ allows with CommonJS and which reads `exports` with the `require` condition, matching the `require()` webpack sees. Test configs use `module: preserve` because vitest loads test files as ES modules (`import.meta` is used in 4 test files).
- *`node16`/`nodenext`:* same diagnostics today [Verified]; they require `module: node16/nodenext`, forbid `import.meta` in these CommonJS packages (so tests need a second module mode anyway), and `nodenext` follows Node's evolving rules, so a TypeScript upgrade can change resolution. They describe code run by Node directly; daemon and panel are bundled.
- *`bundler` + `module: preserve`/`esnext` for production:* webpack would then handle ES module interop, a runtime change for every default import of a CommonJS package. Not worth the risk for no type-checking gain.

### D4. `target` and `lib` `es2025`, `types: ["node"]`
ES2025 is the newest finished edition and Node 26 implements it; `esnext` would admit proposals whose typings change between TypeScript releases. `types: ["node"]` is required, not just tidy: TypeScript 6.0.3 and 7.1.2 no longer load installed `@types/*` packages by default (a file using `process` without imports fails with TS2591 on both, passes on 5.8.3 [Verified]), and listing only `node` keeps global typings to Node's.

### D5. No DOM, WebWorker or ScriptHost typings
Fix what the removal exposes in code: `IntervalJob.job` becomes a Node timer handle and its callback `() => void`; `sso_service.ts` checks the token response shape before reading `access_token` (no behaviour change for valid responses); the panel schedule test narrows its JSON bodies.

`@types/qrcode` declares `toCanvas(canvas: HTMLCanvasElement, …)` and other browser-only overloads; panel's only use of the package is `QRCode.toDataURL(authenticator.keyuri(...))` at `panel/src/app/service/passport_service.ts:92`, with one string argument, through a default import [Read]. Decision: remove `@types/qrcode` from panel and add `panel/src/types/qrcode.d.ts`, a local module declaration (`declare module "qrcode"`) that declares only `toDataURL(text: string): Promise<string>`, with a comment naming the call site and saying to extend the declaration, from qrcode's own documentation, when another function or the options argument is used. It declares no options parameter because no caller passes one; declaring options nobody passes would be unverified typing. The default import keeps compiling under `esModuleInterop` (the module declares no `default`, as the removed typings did), and the emitted `__importDefault(require("qrcode"))` is unchanged [Read]. Runtime coverage: the `security_auth` integration suite asserts `POST /auth/bind2fa` returns a `data:image` URL from the bundled panel [Read `common/test/integration/suites/security_auth.test.ts:223-245`]. The file lands in group 2, after the `"*": ["node_modules/*", "src/types/*"]` mapping is gone: under that mapping the import `qrcode` could resolve to `src/types/qrcode.d.ts` as a module file instead of reading it as an ambient declaration [Read; not probed].
- *Empty `interface HTMLCanvasElement {}` declaration:* makes a browser name exist in Node typings to satisfy a library; rejected.
- *Keep `dom` in panel only:* brings back browser globals and overloads (`setTimeout` returning `number`, `Response.json()` returning `any`), the problem this removes; rejected.
- *`skipLibCheck: true` in panel:* hides every library error, not just this one; excluded by the project rule against suppression.

### D6. Drop the `"*"` and `fs-extra` mappings; common takes a structural socket type
`InstanceStreamListener` is typed over the members it uses (`id`, `connected`, `emit`), generic so daemon keeps its own `Socket` type in callbacks; `common` no longer depends on `socket.io` (it is only used for that type [Read]). With no third-party type crossing the boundary, `common/src` imports may resolve to `common/node_modules` during type-checking without errors [Verified: socket.io was the only one].
- *Map only `socket.io` to the app's copy (`"socket.io": ["./node_modules/socket.io"]`):* works on TypeScript 7 [Verified: daemon left with only the 2 DOM errors], but keeps a per-package mapping that every new shared type would need, and keeps `common`'s `socket.io` dependency.

### D7. `skipLibCheck: false` everywhere
panel passes with it once D5 is in [Verified: 0 errors with DOM; the only no-DOM library errors are `@types/qrcode`'s].

### D8. Test type-checking: `tsconfig.test.json` and `npm run typecheck` per package
Each package gets `tsconfig.test.json` extending its `tsconfig.json` with `module: "preserve"`, `noEmit: true`, an `include` that adds the tests (`test/**/*`, which covers `common/test/integration` and `daemon/test`) and an explicit `exclude: []` (the current daemon file shows that an inherited `exclude` silently drops the tests); common's sets `rootDir: "."` and also includes `common/global.d.ts`, whose global types (`IPageLayoutConfig`) the `appearance` integration suite added on `main` uses (without it: 2 more errors, 7 instead of 5 [Verified]). `"typecheck": "tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json"` in each package. CI: one step in the `test` job of `.github/workflows/test.yml`, right after "Install dependencies and build common" and before the unit tests, running the three scripts. Not in the `lint` job: that job installs only the root package.
- *`vitest --typecheck`:* runs a type-checker per test run, only on test files, and duplicates what `tsc` does in one pass.
- *A root `typecheck` script:* per-package scripts match the per-package configs and CI steps, and the root `npm test` already walks the packages.

### D9. Bundle `common`'s dependencies from the app's tree
In both webpack configs, a rule matching modules under `common/src` sets `resolve.modules` to the app's own `node_modules` only (no fallback), so a package `common` imports must be installed by the app or the build fails naming it (webpack's "Module not found"). The range rule (identical range for every runtime dependency of `common`) is checked by the repository script of D13, not inside the webpack configs, so it runs the same way locally and in CI without a build. daemon adds `os-utils` (and aligns ranges, D10); panel adds `compressing`, `node-stream-zip`, `os-utils`, `iconv-lite`.
- *Global `resolve.modules` with the app's folder first:* would also redirect requests inside third-party packages and break intentionally nested versions (e.g. koa-body's own formidable 2 next to the top-level formidable 3).
- *`resolve.alias` per shared package:* a list to maintain by hand.
- *Install `common` as a real package (`install-links` / packed copy):* npm would dedupe its dependencies into the app tree, but every edit of `common` would need a reinstall, and the apps would consume `dist`, not source.
- *npm workspaces:* the canonical monorepo answer, but it replaces five independent lock files and install flows (CI, Dockerfiles, `install-dependents.*`, the strict `allowScripts` setup per package).
- *`peerDependencies` in common:* expresses "the host provides it", but npm's handling of peers of a `file:` link is not verified here and would change installs in all three packages; identical ranges plus the build check give the same guarantee deterministically.

### D10. Align ranges, then let npm dedupe
- `fs-extra` `^11.4.1` in all three (daemon from `^9.0.1`, common from `^11.1.1`; panel already) and daemon's `@types/fs-extra` → `^11.0.4`, so common's code and daemon's own code run on one major. This is a commit of its own (group 5 of tasks.md), with the call-site review below.
- `socket.io` `^4.8.4` in daemon/panel, `socket.io-client` `^4.8.4` in panel, so all of socket.io wants `debug ~4.4.1`.
- `iconv-lite` `^0.6.3` in daemon (was `^0.6.2`); `compressing`, `node-stream-zip`, `os-utils` with common's ranges.
- `npm dedupe` in daemon and panel (and `npm update http-assert` in daemon if dedupe alone keeps 1.4.1). All lock changes are made by npm.

#### fs-extra 9 → 11 in daemon: call-site review
Inventory [Verified 2026-12-24 `grep` over `daemon/src`, tests excluded; re-run in task 5.1]: 37 source files import fs-extra, 35 as `import fs from "fs-extra"` and 2 as `import * as fs from "fs-extra"` (`routers/environment_router.ts`, `service/version.ts`); no dynamic import and no deep `fs-extra/lib/*` import. (An earlier count of 57 default imports included the test files.) Calls whose behaviour fs-extra 10/11 can change: `copy` ×1 (`service/system_file.ts:234`, reached from the file router's `file/copy`), `move` ×3 (`routers/http_router.ts:127` upload, `routers/java_manager_router.ts:77`, `service/system_file.ts:261`), `remove`/`removeSync` ×30 (27 + 3: instance working directories, uploads, temp/staging folders, downloads, mods, upgrade staging, the PTY pipe), `mkdirs`/`mkdirsSync` ×3/×11. Also used, with no behaviour change between the versions: `pathExists`, `ensureDir`, `readJson`, `rename` and the re-exported Node `fs` functions. Sources: the fs-extra CHANGELOG (`CHANGELOG.md` on the project's default branch, which covers 10.0.0-11.4.1) and the installed code of 9.1.0 (`daemon/node_modules`) and 11.4.1 (`panel/node_modules`) [Read].

Changes that matter here: 10.0.0 copies broken symlinks, errors on unknown file types in `copy*()` and moves `remove*()` to Node's `fs.rm` (dropping rimraf's undocumented options); 11.0.0 forbids deep `fs-extra/lib/*` imports and needs Node 14.14+; 11.1.1 keeps timestamps on cross-device moves; 11.2.0/11.3.0 copy directory entries in parallel through `fs.opendir`; 11.3.1/11.3.6 fix the identical-file and symlinked-ancestor checks of `copy`/`move`.

Review criteria: AGENTS.md §1/§8 file-access rules (paths pass through the instance file manager's containment checks before reaching fs-extra; a symlink must not let a copy or move leave the instance directory); error behaviour that callers rely on; callback forms (`fs.remove(p, cb)`) still accepted. Containment does not depend on fs-extra: `FileManager.toAbsolutePath()`/`checkPath()` resolve the physical path of the target (or its nearest existing ancestor) with `resolvePhysicalPath` and throw for anything outside the instance directory, before fs-extra is called [Read `service/system_file.ts:41-110`].

| Call site | Conclusion (safe / changed / why) | Evidence |
| --- | --- | --- |
| `service/system_file.ts:234` `copy` (`file/copy`, started without `await`) | Safe; upstream behaviour changed; no code change. Both paths pass the containment checks first; `dereference` stays false in both versions, so links are copied as links and never followed. Inside a copied directory, a broken symlink is now copied as a link (9: the copy stopped with ENOENT part-way), and a socket or FIFO now rejects with "Cannot copy a socket file" / "Cannot copy a FIFO pipe" (9: the promise never settled). A copied link that points outside the instance gives no new access: 9 copied working links the same way, and every later file-manager access resolves the physical path. The rejection reaches daemon's `unhandledRejection` logger (`app.ts:148`), as every other copy error already did. | [Read] 9.1.0 `lib/copy/copy.js` `getStats` (no branch for sockets/FIFOs), `lib/util/stat.js` (`fs.stat`); 11.4.1 `lib/copy/copy.js:51-66`, `lib/util/stat.js:7-10` (`lstat` unless `dereference`); CHANGELOG 10.0.0 |
| `service/system_file.ts:261` `move` (`file/move`) | Safe; no code change. Paths pass the containment checks; `check(target)` requires the source to exist (`existsSync` follows links), so a broken link is refused before fs-extra in both versions. Same algorithm (create the destination's parent, `rename`, copy + remove on `EXDEV`); 11 also allows case-only renames and refuses moving a directory into itself through a symlinked destination ancestor. | [Read] 9.1.0 and 11.4.1 `lib/move/move.js`; CHANGELOG 10.0.0, 11.3.1, 11.3.6 |
| `routers/http_router.ts:127` `move` (upload) | Safe; no code change. The source is formidable's temporary file, the destination passed `checkPath`; `overwrite: true` removes the destination and renames, falling back to copy + remove when the temporary folder is on another file system, which now also keeps the timestamps. | [Read] `lib/move/move.js` (both); CHANGELOG 11.1.1 |
| `routers/java_manager_router.ts:77` `move` | Safe; no code change. Moves the entries the file manager's `unzip` extracted inside the Java data folder one level up; same `rename` algorithm in both versions. | [Read] `routers/java_manager_router.ts:64-80`, `lib/move/move.js` (both) |
| `remove`/`removeSync` sites (30) | Safe; upstream behaviour changed; no code change. 11 calls `fs.rm(path, { recursive: true, force: true })` (`fs.rmSync` for the sync form) instead of its own rimraf. No site passes options; the 10 callback-form calls are still accepted (`universalify.fromCallback`). Read-only files inside the tree and missing paths behave the same in both versions [Verified: probe on Windows / Node 26.14.0 removing a tree with a read-only file and a missing path, async and sync, with the installed 9.1.0 and 11.4.1]. One difference: 9 retried `EBUSY`/`ENOTEMPTY`/`EPERM` up to 3 times with a growing delay, `fs.rm` here does not retry, so a file locked for a moment (on Windows: a just-exited process, a virus scanner) fails at once. Every caller either ignores the error (callback, `.catch`) or reports it to the user (`system_file.delete`, instance install and delete), so the effect is an earlier, visible failure that a repeated action clears. Removing the PTY pipe (`pty_start.ts:113`, a FIFO on Linux) is an `unlink` in both. | [Read] 9.1.0 `lib/remove/rimraf.js:24,45-54`; 11.4.1 `lib/remove/index.js`; CHANGELOG 10.0.0; [Verified] probe |
| `mkdirs`/`mkdirsSync` sites (3 + 11) | Safe; no change in behaviour: both versions check the path for characters Windows rejects and then call `fs.mkdir(path, { recursive: true, mode: 0o777 })`. | [Read] 9.1.0 and 11.4.1 `lib/mkdirs/make-dir.js`, `lib/mkdirs/utils.js` |

Result: no daemon code needs a change for fs-extra 11; the version change alone is the commit, verified by the daemon unit tests and the `files`, `security_files` and `mods` integration suites (task 5.2).

### D11. Dependency classification
common: `typescript`, `@types/fs-extra`, `@types/node`, `@types/os-utils` → `devDependencies`; `socket.io` removed (D6). common also gets `"engines": { "node": ">=26" }`, which root, daemon, panel and frontend got on `main` (`chore/small-fixes`). panel: `@types/qrcode` removed (D5). Because daemon's and panel's locks store a snapshot of `../common`'s manifest, each change to `common/package.json` is followed by `npm install` in daemon and panel in the same commit.

### D12. webpack-cli 7, webpack 5.114
`webpack-cli` `^4.10.0` → `^7.3.3`, `webpack` → `^5.114.2` in daemon/panel: the combination built in the proof of concept. The `build` scripts (`webpack --config webpack.config.js`) and `--json` keep working [Verified].
- *Keep webpack-cli 4:* works today, but it predates the webpack 5 versions in use and is the only remaining v4-era piece.

### D13. One dependency and bundle check script, local and CI
`scripts/check-backend-deps.mjs` (plain Node, no dependency beyond Node itself, so it also runs after a root-only install):
- **Range check (always):** reads the `dependencies` of `common/package.json` and fails, naming app, package and both ranges, for every entry that `daemon/package.json` or `panel/package.json` does not list in `dependencies` with the identical range string.
- **Bundle check (`--bundle`):** reads the release bundles `build.sh` writes, `production-code/daemon/app.js` and `production-code/web/app.js` (`--bundle=apps` reads `daemon/production/app.js` and `panel/production/app.js` instead, which `BUNDLE=1 npm run build` and `npm run test:integration:build` leave behind); both are `BUNDLE=1` builds (named module ids, no minimisation, both already configured [Read]), groups modules by the `node_modules/<pkg>` folder they come from, reads each folder's version and lists, per package bundled from more than one folder, every copy's version, location and requirers. It fails, naming bundle and module, if any module lies under `common/node_modules`, and fails if a bundle file is missing. Every other duplicate is printed but does not fail: after groups 6-7 the expected remaining duplicates are the U rows of the M3 table (upstream-locked), and the script does not try to classify them; a new duplicate is visible in the CI log and in the summary count.
- Exit code 0 only when every check that ran passed. Local use: `node scripts/check-backend-deps.mjs` any time, `node scripts/check-backend-deps.mjs --bundle` after `build.sh`, `--bundle=apps` after `BUNDLE=1` app builds; no root `package.json` script (the command is short and needs no install).
- CI: one step "Dependency and bundle check - daemon, panel" in the `test` job right after "Build release package (build.sh)" (before "Stage build output for the tests"), running `node scripts/check-backend-deps.mjs --bundle`, so it checks exactly the `app.js` files of the release package.
- *Range check inside the webpack configs:* fails only when building and only for the app being built; a script checks both apps without a build, locally and in CI, and keeps the webpack configs free of policy code.
- *Fail on any duplicate:* upstream-locked duplicates (koa 2's http-errors split, dockerode's proto-loader, compressing's tar-stream 1) cannot be removed in this repository; failing on them would make the check permanently red or require an allow-list to maintain.
- *Webpack `--json` stats in CI:* more data than needed and a second build mode; the module ids in `app.js` are enough.

### D14. knip exemptions for the dependencies apps declare for common, verified by the check script
After D9 `npm run knip` reports 5 unused dependencies [Verified 2026-12-24]: `os-utils` in daemon, and `compressing`, `iconv-lite`, `node-stream-zip`, `os-utils` in panel. They are false positives: the apps must declare them (D9 resolves `common/src` imports from the app's `node_modules`), but knip attributes the imports of `common/src` to the `common` workspace only. Decision (user, 2026-12-24): list them in `knip.json` under each app's `ignoreDependencies`, and add a third check to `scripts/check-backend-deps.mjs` that always runs: every `ignoreDependencies` entry of `daemon` and `panel` must be in the `dependencies` of `common/package.json`, otherwise the script fails naming app and package. The exemption is therefore tied to its reason; when common drops a package, the check fails until the entry (and the app's declaration, if the app does not import the package itself) is removed. Verified 2026-12-24: the script passes with the 5 entries, `npm run knip` then reports no unused dependency (57 exports, 21 types, 1 enum member remain, as before this change), and adding `log4js` to daemon's list makes the script exit 1. AGENTS.md states this as the only allowed use of ignore-type knip configuration.
- *Leave the 5 reports:* permanent false positives hide a real unused dependency among them.
- *Exempt without verification:* the list would silently go stale, which is what the repository rule against ignore-type configuration guards against.

## Risks / Trade-offs

- [ts-loader 10.0.0 and TypeScript 7.1 are days old] → the D2 configs are valid on TypeScript 6.0.3 with identical diagnostics [Verified], and G-ts6 keeps proving that on every group, so falling back is the version change described in D1 (Fallback), one commit.
- [TypeScript 7 has no classic JS API] → nothing in common/daemon/panel uses it today [Verified] `grep` for `typescript`/ts-node/fork-ts-checker; tools that need it (typedoc, ts-node, fork-ts-checker 9) cannot be added to these packages without the fallback. Editors: "use workspace TypeScript version" does not work in these folders (no tsserver); an editor's bundled TypeScript older than 6.0 shows TS5095 for `bundler` + `commonjs` in the editor only.
- [daemon's own code moves from fs-extra 9 to 11] → its own commit (group 5); every call site reviewed and the conclusion recorded in D10's table; daemon unit tests and the `files`, `security_files` and `mods` integration suites run before the commit; reverting that one commit restores fs-extra 9 (common's code then runs on 9 again in daemon, as in dev builds today).
- [Root ESLint parses backend code with TypeScript 6.0.3] → backend code must stay within syntax 6.0 parses; G-lint and G-ts6 run on every group. ESLint uses no type information (Context: M1), so lint results do not depend on the backend compiler.
- [Local `qrcode` declaration drifts from the package] → it declares one function with the signature panel uses; a qrcode major upgrade or a new call must re-check it against qrcode's documentation (comment in the file); the `security_auth` integration suite exercises the call on the bundle.
- [Dedupe changes which copy runs common's code] → `compressing` 1.10.6 → the app's install, `fs-extra` 11.1.1 → panel 11.4.1 / daemon 11.x; identical ranges are enforced by `scripts/check-backend-deps.mjs` (D13); `upgrade.ts` (tgz/zip extraction for self-update) is covered by `common/src/__test__/upgrade.test.ts` and the auto-update scripts.
- [Types vs runtime] → while type-checking, `common/src` imports still resolve to `common/node_modules` types, while the bundle uses the app's copies; identical ranges keep them on the same minor line.
- [Tests vs bundle] → vitest still resolves `common/src` imports from `common/node_modules`; follow-up after the `.mts` rename (Non-Goals).
- [Panel emits ES2025 syntax] → Node 26 runs it [Verified features]; the integration suites run against the built bundle.
- [Strict installs] → TypeScript 7's platform packages, ts-loader 10 and webpack-cli 7 show no install scripts [Registry] for the packages checked; every dependency task runs `npm install-scripts ls` and the cross-platform `npm ci --strict-allow-scripts --dry-run` of docs/dependency-install-scripts.md.

## Migration Plan

Start: implementation began after the user reported on 2026-12-24 that `chore/small-fixes` and `chore/small-fixes-2` had landed on `main`; the branch was rebased onto that `main` (task 0.1).

Order (each a separate commit that builds and tests green on its own, see tasks.md):
1. Code fixes that are valid on the current toolchain too (structural socket type, timer handle, token-response check).
2. Shared base config and package configs; TypeScript 7.1 + ts-loader 10; remove DOM and the mappings; `@types/qrcode` replaced by the local declaration; AGENTS.md note on the two TypeScript versions.
3. Test type-check configs, `typecheck` scripts, CI step, test-code type fixes.
4. Dependency classification in common; webpack-cli 7 / webpack 5.114.
5. fs-extra 11 in daemon (alone), with the call-site review in D10.
6. Other range alignment (socket.io 4.8.4, iconv-lite) and `npm dedupe`.
7. Bundle resolution of `common`'s dependencies; apps declare common's dependencies; `scripts/check-backend-deps.mjs` + CI step; docs.

Rollback: revert the commit concerned; lock files change only in the same commit as their `package.json`, so a revert restores a consistent tree (`npm ci` afterwards). To fall back from TypeScript 7 without losing the config work, follow D1 (Fallback). Runtime behaviour changes only through step 5 (fs-extra 11 in daemon) and step 7 (which copy of a shared package is bundled); both are covered by unit and integration tests before merge, and the test server can run the built `production-code` before release.

Overlap with `chore/small-fixes` and `chore/small-fixes-2` (both landed on `main` before implementation; the rebase on 2026-12-24 was a fast-forward with no conflict, and `npm ci --dry-run` was consistent in all five packages [Verified]):
- `daemon/package.json`, `panel/package.json` and their locks (adds `engines.node`), root `package.json`/lock: rebase this branch onto `main` after that branch lands; resolve lock conflicts by taking `main`'s lock and re-running npm for this change's `package.json` edits, never by hand. Any further `main` movement during implementation is handled the same way.
- `.github/workflows/test.yml`: `webpack.yml` is gone and the `test` job builds with `build.sh` ("Build release package (build.sh)"), then copies the output back to `panel/production`, `daemon/production`, `frontend/dist`; this change adds the type-check step before the unit tests and the bundle check right after the build.sh step.
- `vitest.config.ts` → `.mts` in all packages, including `common/test/integration/vitest.config.mts` and `knip.json`: this change does not edit vitest configs; `common`'s test config includes `test/**/*`, which then also checks `common/test/integration/vitest.config.mts` under `module: preserve` (it uses `import.meta`, valid there).
- Root `npm test` script and Dockerfile `CMD`: not touched here.
- OpenSpec change `app-log-rotation` touches `common/src/log_rotation.ts` and the two `log.ts` services, `mobile-background-image` touches `common/global.d.ts`: no overlapping edits, but their code is type-checked by the new settings once both land.

## Open Questions

- Whether `npm dedupe` alone lifts daemon's `http-assert` to 1.5.0 or an explicit `npm update http-assert` is needed: decided by running it in task 6.2; both only change the lock.
