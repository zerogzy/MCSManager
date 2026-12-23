# Tasks

All work happens in the worktree `.claude/worktrees/frontend-deps` on branch `refactor/frontend-deps`. Nothing is pushed or merged. Each numbered group 1-3 is one commit that builds and passes its gates on its own (design.md - Migration Plan). Gates:

- **G-lint**: repository root `npm run lint -- --max-warnings 0` exits 0.
- **G-front**: in `frontend`: `npm run type-check`, `npm test`, `npm run build`, `npm run test:smoke`, each exit 0. Smoke must report `import cycles: 0` and `mounted: true`.
- **G-deps** (for a `package.json`/lock change): in `frontend`: `npm ci` passes in strict mode; `npm install-scripts ls` prints `No packages with unreviewed install scripts.`; every `resolved` in `package-lock.json` starts with `https://registry.npmjs.org/`; `npm audit` lists only the 4 moderate js-beautify-chain entries already in `docs/dependency-audit-deferred.md`; root `npm run knip` reports nothing new. The lock is only ever written by npm.
- **G-size**: `npm run analyze`, then record the chunk table (Vite's report) and the first-load measurement (design.md - Context, Chunks) in the task's notes.

Integration tests (`cd common && npm run test:integration:build`) are not run locally for this change: it does not touch panel, daemon or common. CI runs them on Linux after the branch is merged. Local ports 23333 and 24444 are not used by any task here.

Test server: tasks 4.1 and 4.3 are part of the plan. Any step that stops a service, uses ports 23333/24444 or replaces files under `/opt/mcsmanager` holds `flock /tmp/mcsm-integration.lock` for its whole duration. Source checks use their own directory (`/opt/mcsmanager-fdeps-src`), not the shared `/opt/mcsmanager-test-src`.

Windows-only failures are recorded here and not investigated.

## 0. Baseline

- [ ] 0.1 From a clean `frontend` (`npm ci` on the current lock): run G-lint, G-front and G-size and record them as the baseline. Expected: 497 tests, 24 chunks, 0 cycles; `ant` 1,221.11 / `echart` 1,112.32 / `mount` 1,035.13 kB; first load 15 files, about 5,557 KiB raw / 1,715 KiB gzip. Keep a copy of this `dist/` outside the repository as the "before" build for 2.2

## 1. One icons-vue copy; declared ranges match the lock

- [ ] 1.1 In `frontend`, `npm install @ant-design/icons-vue@^7.0.1`; verify `npm ls @ant-design/icons-vue` shows the top-level 7.0.1 and `ant-design-vue → @ant-design/icons-vue@7.0.1 deduped`, and the lock no longer has `node_modules/ant-design-vue/node_modules/@ant-design/icons-vue`
- [ ] 1.2 Change `vue` in `frontend/package.json` to `^3.5.48` with `npm pkg set dependencies.vue=^3.5.48`, then `npm install`; verify the lock diff for vue is only the root `packages[""].dependencies` entry and `npm ls vue` still resolves 3.5.48 everywhere
- [ ] 1.3 Check the icon behaviour changes of design.md - Context items 1-4 in the built app (`npm run build-only`, served `dist/` with mocked APIs, zh_CN): a spinning `LoadingOutlined` (global `Spin` indicator from `initLib.ts`) still spins; `Page404.vue`'s `ExclamationCircleTwoTone` renders `#1890ff`; exactly one icon style block is injected (`document.querySelectorAll('style')` filtered for `.anticon {`, count 1). Record the results
- [ ] 1.4 Run G-lint, G-front, G-deps, G-size; record that `mount` shrank by about 20.8 kB and `ant` is unchanged, then commit (`build(frontend): use one @ant-design/icons-vue 7 copy`)

## 2. ant-design-vue 4.2.6 with a visual regression check

- [ ] 2.1 Write the screenshot script and fixtures outside the repository (session scratchpad), building on the pilot in design.md - Context. It serves a given `dist/` with mocked HTTP APIs: fixed JSON for status, user info, overview, instance list and detail, file list, node list, user list, settings, market, image list and Java list, enough for the login card to render. socket.io is not mocked: its requests fail, and the instance detail page is shot with the terminal in its not-connected state. It freezes the clock (`page.clock.install`), disables animations and hides the caret. It shoots the D2 page set (zh_CN; light and dark; 1280 and 400 px) and compares two builds pixel by pixel, writing a diff image per page. A page that clearly needs too many stubs is dropped from the automated set and moved to the manual list in 4.3; record here which pages those are and why. Verify that two runs on the 1.4 build differ by 0 px on every page that remains and that the login card is visible in the login screenshot
- [ ] 2.2 `npm install ant-design-vue@^4.2.6`; verify `npm ls ant-design-vue @ant-design/icons-vue` shows 4.2.6 and one 7.0.1, and the lock diff changes only ant-design-vue's version, integrity and resolved URL. Run the script on the 1.4 build against this build
- [ ] 2.3 Go through every page that differs and attribute each region to a design.md D2 changelog entry (for example the `a-image` size in `DownloadJavaDialog.vue` / `InstanceDetail.vue`, or the disabled `a-input-number` style) or call it a regression. Fix regressions in the smallest way (no `eslint-disable`, no `@ts-*` comments) and add a unit test when the fix is in code. Then check by hand in the browser: the expandable table in the image manager opens a row with no console error; the `ImageBox.vue` `.lazy` input accepts typing; Tab reaches the `PackageDetailTable.vue` help icon and its tooltip opens on focus; a Modal opens and closes with no `aria-hidden` warning in the console. Record each page's result (0 px, or the explained regions) in this task's notes
- [ ] 2.4 Run G-lint, G-front, G-deps, G-size, then commit (`build(frontend): upgrade ant-design-vue to 4.2.6`), naming the explained visual differences in the commit body

## 3. Explicit chunk groups

- [ ] 3.1 Replace `manualChunks` in `frontend/vite.config.mts` with `build.rolldownOptions.output.codeSplitting.groups` as in design.md D3 (variant c6). Keep `chunkSizeWarningLimit: 1024` and leave `includeDependenciesRecursively` at its default. Rewrite the comment: Rolldown captures a group's dependencies into it, which is why `icons` must hold `@ant-design/colors` and why turning capture off can bring back the startup crash that `npm run test:smoke` guards against; and run `npm run analyze` after adding a large dependency. Verify `npm run build-only` prints no "larger than 1024 kB" warning and no `manualChunks`/`advancedChunks` deprecation warning
- [ ] 3.2 Verify with the bundle report that `@vue/runtime-core` is in the `vue` chunk and not in `ant`, that `zrender` and `icons` chunks exist, and that no other chunk contains `@ant-design/icons-vue`; run the screenshot script on the 2.4 build against this build and expect 0 px on every page (chunk boundaries do not change rendering)
- [ ] 3.3 Run G-lint, G-front, G-size, then commit (`build(frontend): split chunks with explicit codeSplitting groups`). Record the final chunk table and first-load numbers against the 0.1 baseline

## 4. Linux checks on the test server

- [ ] 4.1 Following `.local/remote-test-server.md` §4.1 (`git archive` of the branch with `core.autocrlf=false`), but unpacked into `/opt/mcsmanager-fdeps-src`: with `/opt/mcsmanager/node/bin` first on `PATH`, run in `frontend` `npm ci`, `npm run type-check`, `npm test`, `npm run build` and `npm run test:smoke` if a Chromium is available there (otherwise record that smoke ran only locally). Verify they pass on Linux and that the emitted chunk names and sizes match 3.3 to within a few bytes. This touches no service, port or deploy directory
- [ ] 4.3 Deploy `web/public` built from this branch to the test server as in `.local/remote-test-server.md` §3, holding the shared lock while services are stopped and files are replaced (build `frontend` and use `dist/` without its `*.map` files as `web/public`, which is what `build.bat` does; replace `/opt/mcsmanager/web/public` only, keep the server's Linux `daemon/lib`). Open http://202.189.15.145:23333 in zh_CN, log in, and visit the D2 pages once, including the pages 2.1 moved out of the automated set and the instance terminal connected; verify there is no console error and no failed asset request. Record the result per page

## Workflow follow-up

- Report the branch to the user for review; the user decides when it merges into `main`.
- Archive the change after it lands (`openspec archive tidy-frontend-dependencies`).
- Follow-up changes from design.md D5: lazy routes and widgets for the first screen, `echarts/core`, `lodash` → `lodash-es`.
