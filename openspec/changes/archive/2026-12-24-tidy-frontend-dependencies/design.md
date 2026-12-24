# Design

Evidence labels: **[executed]** a command or browser run whose output is quoted here; **[tool]** output of a listing, diff or search tool (npm ls, npm view, diff, grep, the bundle report); **[read]** a conclusion drawn from reading code or a changelog without running it. Trial builds were made in this worktree on 2026-12-24 with Node 26.14.0, Vite 8.4.5 and Rolldown 1.5.1, and then reverted (`npm ci` on the unchanged lock). Size figures are Vite's own report: minified kB / gzip kB. "KiB rendered" figures come from `dist/stats.html` (`npm run analyze`) and are measured before minification. Use them to compare parts, not as download sizes.

## Context

### vue

- [tool] `npm ls vue`: every consumer resolves `vue@3.5.48` (deduped); `npm view vue version` = 3.5.48. `frontend/package.json` declares `^3.3.4`. The "locked at 3.3.4" half of M6 is out of date: only the declared lower bound is stale.

### @ant-design/icons-vue

- [tool] `npm ls`: the project's `@ant-design/icons-vue@6.1.0` (from `^6.1.0`) and `ant-design-vue@4.0.7` → `@ant-design/icons-vue@7.0.1` (nested). Both depend on `@ant-design/colors@6.0.0` and `@ant-design/icons-svg@4.3.0` (one copy each).
- [tool] Bundle report: the nested 7.0.1 is in `ant` (73.6 KiB rendered, 58 modules, plus 33.9 KiB of icons-svg); the project's 6.1.0 is in `mount` (141.5 KiB, 124 modules, plus 90.0 KiB of icons-svg). Icons are imported per icon, not all of them: the package has about 800 icons, and the bundle contains only the ones that are used.
- [tool] Usage (`import { … } from "@ant-design/icons-vue"` in `frontend/src`): 79 import statements in 79 files, 124 distinct names, 319 references. All of them are icon components (`*Outlined`, `*Filled`, `*TwoTone`). None of the other exports is used (`setTwoToneColor`, `getTwoToneColor`, `createFromIconfontCN`, `Icon`, the icon context). The package is never imported by path. Two unit tests mock the package (`vi.mock` in `mod-manager/__test__/useModSearch.test.ts` and `useModUpload.test.ts`). Each of the 124 names exists as `es/icons/<Name>.js` in both 6.1.0 and 7.0.1.
- [tool] `diff -r` of the installed 6.1.0 and 7.0.1: the 790 icon modules under `es/icons` are identical. The changes are all in `components/AntdIcon`, `components/Icon`, `components/IconBase`, `utils`, and the new files `Context`, `InsertStyle` and `dynamicCSS`:
  1. Class names: the prefix comes from an injected icon context (default `anticon`, plus an optional `rootClassName`). `anticon-spin` moves from the inner `<svg>` to the outer `<span>`. [tool] `frontend/src` has no `.anticon` selector, so no project CSS depends on where the class sits. The spin animation runs on the outer `<span>` instead of the `<svg>`, so a spinning icon looks the same.
  2. `tabindex`: 6.1.0 reads `tabindex` from the attrs and puts it back only when there is an `onClick`, so an explicit `tabindex` without a click handler is dropped. 7.0.1 always renders the value it read. [tool] The only explicit use is `frontend/src/widgets/setupApp/PackageDetailTable.vue:176`, `<QuestionCircleOutlined … tabindex="0" />` inside an `a-tooltip`. [read] After the upgrade this help icon can be reached with Tab and opens its tooltip on focus, which is evidently what the `tabindex` was written for.
  3. Style injection: 6.1.0 runs `insert-css` once, in a `nextTick`. 7.0.1 renders an `InsertStyles` component that calls `updateCSS` (with CSP nonce and shadow-root support). [read] Both versions inject today, because ant-design-vue already uses 7.0.1. After the upgrade only 7.0.1 injects.
  4. SVG attributes are camel-cased by `normalizeAttrs`, and `twoToneColor` also accepts an array. [executed] The default two-tone colour is `blue.primary` from `@ant-design/colors@6.0.0`, which is `#1890ff`, the same value 6.1.0 hard-codes. The one TwoTone icon (`ExclamationCircleTwoTone` in `Page404.vue`) passes no colour.

### ant-design-vue

- [tool] `^4.0.7`, locked 4.0.7; `npm view ant-design-vue version` = 4.2.6. 4.2.6 declares `@ant-design/icons-vue ^7.0.0` and `vue >=3.2.0`.
- [tool] The trial upgrade (`npm install ant-design-vue@^4.2.6` after the icons-vue step) changes only the two packages' versions in the lock. It adds no package, so there is no new install script and strict mode passes. Every `resolved` URL is on `registry.npmjs.org`.
- [tool] Usage: 58 `A*` components resolved by unplugin-vue-components (`components.d.ts`); `ant-design-vue` is imported 91 times in script code, mostly `message` (50), `Modal` (24), `Flex` (11), `notification` (7). There are 19 deep imports from `ant-design-vue/es/...`, all types or locale/config files (`es/form`, `es/table`, `es/table/interface`, `es/locale/zh_CN`, `es/config-provider/context`, …). [executed] All of them still type-check on 4.2.6. The dark theme uses `theme.darkAlgorithm` (`stores/useAppConfigStore.ts:102`).
- [tool] Changelog 4.0.8 → 4.2.6 (`CHANGELOG.zh-CN.md` on the upstream `main` branch; the npm package ships no changelog). It contains no breaking change and no removed API. [read] The entries that touch components the project uses:
  - Vue 3.4+ compatibility (4.1.0), Table expand error under Vue 3.4 (4.1.1). The project runs Vue 3.5.48 on 4.0.7 today. Correction found during implementation [tool]: no table in `frontend/src` is expandable (no `expandedRowRender`, `expandedRowKeys` or `#expandedRowRender`). The earlier grep hit `:ellipsis="{ rows: 1, expandable: false }"` in `widgets/imageManager/index.vue`, which is a Typography ellipsis option. So the Table expand fix does not reach the project; the image manager page is still screenshotted as a plain table page.
  - Image `width`/`height` not applied (4.2.5): `components/fc/DownloadJavaDialog.vue:67` (`:height="62"`) and `widgets/instance/dialogs/InstanceDetail.vue:532` (`width="100%"`). This is the entry most likely to change pixels.
  - InputNumber disabled style (4.2.6): 5 files use `a-input-number`.
  - Tabs overflow calculation (4.2.0; 7 files), Pagination Enter turns two pages (4.2.0), Input `lazy` modifier could not be typed into (4.2.2): `ImageBox.vue:131` uses `v-model:value.lazy.trim` on `a-input`. Select/Input IME and placeholder fixes (4.2.0-4.2.3, 4.2.6), Select cannot lose focus (4.2.6), Modal `aria-hidden` console error in Chrome (4.2.6), TextArea autosize (4.0.8, 4.2.0; 4 files), Menu animation lost (4.0.8), Upload `disabled` inheritance (4.0.8), Typography flicker (4.0.8), memory leaks in Wave and Empty (4.2.4, 4.2.5), Table hover performance (4.2.0).
  - Not used by the project: Layout (dark `textColor`), useForm, Carousel `beforeChange`, Segmented, TreeSelect, Cascader, Tour, QRCode.
- [executed] Trial results on 4.2.6 + icons-vue 7.0.1: `npm run type-check` exit 0; `npm test` 41 files / 497 tests passed; `npm run analyze` built; `npm run test:smoke` 24 chunks, 0 import cycles, mounted at `#/login`; root `npm run lint -- --max-warnings 0` no output. `npm audit` lists the same 4 moderate dev-only entries as before (js-beautify chain, already deferred).
- [executed] Screenshot pilot (script kept in the session scratchpad, outside the repository): the 4.0.7 and 4.2.6 builds are each served with mocked boot APIs (`zh_cn`), a clock frozen with `page.clock.install`, viewport 1280×800, `animations: "disabled"`. Two runs of the same build differ by 0 of 1,024,000 px on the install and login routes, so the method is deterministic on this machine. The install page differs by 0 px between 4.0.7 and 4.2.6. The login route rendered only the skeleton background in both builds: the login card needs more API stubs (`LoginCard.vue` `onMounted` requests), so it cannot count as a comparison yet.

### Chunks

`frontend/vite.config.mts` has `chunkSizeWarningLimit: 1024` and a `manualChunks(path)` function. Its comment says that splitting ant-design-vue made "Rollup 4" emit two chunks that import each other, and the app crashed at startup.

- [read] `node_modules/rolldown/dist/shared/create-bundler-option-*.mjs`, `bindingifyCodeSplitting`: Rolldown turns `manualChunks` into a single `codeSplitting` group whose `name` is the function. Groups capture each matched module's dependencies by default (`includeDependenciesRecursively`). [tool] Consequences in the current build:
  - The `ant` chunk contains `@vue/runtime-core`, `@vue/reactivity`, `@vue/runtime-dom` and `@vue/shared` (198.8 KiB rendered). The `vue` chunk contains only vue-router, vue-i18n/@intlify and @vueuse (218.9 KiB rendered).
  - There is no `zrender` chunk although the function names one. zrender (451.2 KiB rendered) is inside `echart`.
- [executed] Baseline `npm run analyze` (4.0.7, icons 6), non-language JS chunks, minified / gzip kB:

  | chunk | kB | gzip kB | main content (KiB rendered) |
  | --- | ---: | ---: | --- |
  | ant | 1,221.11 | 375.85 | ant-design-vue 1,853.6 (689 modules), Vue runtime 198.8, nested icons-vue 7 73.6 + icons-svg 33.9, lodash-es 66.8, async-validator 29.5, dom-align 26.9, dayjs 23.5, @ctrl/tinycolor 22.3 |
  | echart | 1,112.32 | 368.29 | echarts 1,926.4 (484 modules), zrender 451.2 |
  | mount | 1,035.13 | 284.96 | src/widgets 829.3, src/components 199.4, icons-vue 6 141.5 + icons-svg 90.0, src/config 141.4, src/hooks 124.6, postcss 104.5, marked 61.2 |
  | codemirror | 605.77 | 213.12 | |
  | xterm | 506.19 | 123.69 | |
  | vue | 100.48 | 35.31 | vue-router, vue-i18n, @intlify, @vueuse (no Vue runtime) |
  | htmlparser2 | 97.46 | 44.50 | |
  | index | 79.83 | 28.98 | axios 129.5 |
  | lodash | 75.18 | 26.67 | lodash (CJS) 193.3 |
  | MarketDialog, const, rolldown-runtime | 23.44, 12.71, 1.05 | | |

  CSS: `mount` 169.53 kB, `ant` 3.10 kB. The 12 language chunks are 325-596 kB each (`zh_CN` 325.07 / 120.58). Three chunks exceed the limit, so the build warns.
- [tool] Why `ant` is large: it does not contain the whole package. The chunk includes 80 of the 105 `es/` directories, and the 25 the project never reaches are absent (`cascader`, `tree-select`, `slider`, `steps`, `tour`, `qrcode`, `watermark`, …). The largest parts are the components that are used and their internals: `vc-picker` 126.7, `table` 96.8, `_util` 90.2, `vc-tree` 76.1 (Table's filter dropdown), `vc-select` 75.4, `vc-table` 70.2, `menu` 62.7, `tabs` 58.7, `form` 57.3, `vc-slick` 56.2 (Carousel), `date-picker` 54.2, `result` 54.0 (inline SVG illustrations), `input` 53.0. The two other causes are the Vue runtime and the second icons-vue copy (see above). Components are already imported on demand: `AntDesignVueResolver` with `importStyle: false`, plus named imports from the ESM entry, which tree-shake.
- [executed] First screen: `dist/` served locally with the boot APIs mocked (`zh_cn`, not logged in), the page loaded in Edge until it mounted at `#/login`, and every JS/CSS response recorded (gzip -9 computed locally, because the panel serves without compression by default: `panel/src/app/entity/setting.ts` `gzip = false` [read]). Result: **15 files, 5,557.3 KiB raw, 1,714.9 KiB gzip**. That is every non-language chunk (`ant`, `echart`, `mount`, `codemirror`, `xterm`, `htmlparser2`, `vue`, `lodash`, `index`, `const`, `rolldown-runtime`, both CSS) plus `zh_CN` and `en_US`. `en_US` is loaded on purpose as the fallback locale (`lang/i18n.ts:107-126`). [read] The reason everything loads: `main.ts` dynamically imports `mount.ts`, which statically imports the router, and the router and layout config statically import every view and widget. That chain includes the ECharts, CodeMirror and xterm users.
- [executed] Trial chunk configurations, all on 4.2.6 + icons 7. "first load" is the measurement above, repeated.

  | variant | ant | echart | mount | other new chunks | > 1024 kB | cycles / smoke | first load raw / gzip KiB |
  | --- | ---: | ---: | ---: | --- | --- | --- | --- |
  | current `manualChunks` | 1,226.67 | 1,112.32 | 1,014.34 | | 3 | 0 / OK | 5,542.4 / 1,714.8 |
  | c1: no manual chunking | (in mount) | (in mount) | 4,342.17 | index 437.26 | 1 | 0 / OK | 5,563.3 / 1,722.8 |
  | c2: `codeSplitting.groups` by package, `vue` priority 30 | 1,287.04 | 1,112.32 | 869.74 | vue 82.66, vue-eco 103.32 | 2 | 0 / OK | 5,546.0 / 1,715.9 |
  | c3: c2 + `icons` group (icons-vue, icons-svg, colors) | 1,077.97 | 1,112.32 | 869.81 | icons 209.82 | 2 | 0 / OK | |
  | c4: c3 but colors left to `ant` | identical output to c3 | | | | | 0 / OK | |
  | c5: c3 + `zrender` group | 1,077.97 | 897.98 | 869.85 | zrender 217.30 | 1 | 0 / OK | 5,549.8 / 1,709.8 |
  | **c6: c5 + `ant-vc` group (`ant-design-vue/es/vc-*`)** | **622.79** | **897.98** | **869.94** | ant-vc 460.82 | **0** | **0 / OK** (28 chunks) | 5,555.4 / 1,713.1 |

  c4 producing the same output as c3 shows that the group which takes `icons-vue` also takes its `@ant-design/colors` dependency, whatever the `test` says. This is the dependency capture that prevents the crash the comment describes: `setTwoToneColor(blue.primary)` running before `@ant-design/colors` is evaluated in another chunk.

## Goals / Non-Goals

**Goals:** one copy of each ant-design package in the bundle; ant-design-vue on the current 4.x with no visible regression on the zh_CN pages; chunk boundaries that say what they mean, and no chunk above the existing 1024 kB limit, without raising the limit; the startup-crash guard kept and its comment made accurate.

**Non-Goals:** making the first screen smaller (D5); other dependency upgrades; translations or screenshots for languages other than zh_CN; Windows-only issues.

## Decisions

### D1. icons-vue: upgrade the project's dependency to `^7.0.1`

npm then dedupes the copy nested under ant-design-vue: in the trial, `npm ls` shows `ant-design-vue → @ant-design/icons-vue@7.0.1 deduped`. Measured gain: `mount` 1,035.13 → 1,014.34 kB (−20.8 kB; gzip −1.8 kB), and `ant` is unchanged. The size gain is small. The main gain is that one copy injects styles and holds the two-tone state, instead of two copies whose behaviour differs (Context item 2).

- Alternatives: keep 6 and accept two copies (no reason to, the API used is unchanged); add an `overrides` entry forcing ant-design-vue onto 6 (forbidden by project rules, and 4.x declares `^7.0.0`).
- The `tabindex` behaviour change (Context item 2) is accepted as the intended behaviour. The help icon is checked by keyboard in task 2.3.

### D2. ant-design-vue: upgrade to `^4.2.6`

The upgrade stays within the same major version, the changelog lists only fixes, and the trial upgrade passes the automated checks. The visual check follows the ECharts 6 upgrade: fixed API data, fixed clock, the same pages screenshotted on the old and the new build, compared pixel by pixel.

- Screenshot set (zh_CN only; light and dark themes; 1280 px and 400 px wide): login, install, overview, instance list, instance detail incl. terminal panel, file manager, instance settings dialog (`InstanceDetail.vue`), the market template editor dialog (the same `InstanceDetail.vue` in template mode, where the `a-image` with `width="100%"` is), Java download dialog (`DownloadJavaDialog.vue`, the `a-image` with `:height="62"`), image manager (no table in the project is expandable, see Context), node list, user list, settings, market dialog, the Docker port dialog with a disabled `a-input-number` (`DockerPortDialog.vue`, container port set to auto-assign), 404. API responses come from fixed JSON fixtures, and the clock is frozen. socket.io is not mocked, so the instance detail page is shot with its terminal not connected. A page that needs too many stubs is moved out of the automated set to the manual check on the test server (task 4.3), and tasks.md names it. Every differing pixel region is explained, either by a changelog entry or as a regression. Regressions are fixed before merging. If they cannot be fixed, the result goes back to the user.
- The script and fixtures stay outside the repository, as with the trend-page checks (archived change `2026-12-22-polish-instance-trend-page`, task 4.3). Decided by the user on 2026-12-24.
- Alternatives: stay on 4.0.7. The project would keep running a release that predates Vue 3.4 support, with known Vue 3.4+ fixes missing on the Vue version it uses. Upgrading to a newer major is not an option: [tool] `npm view ant-design-vue dist-tags` shows `latest: 4.2.6`, and no 5.x has been published.

### D3. Chunking: explicit `codeSplitting.groups` (variant c6)

`manualChunks` is replaced by `build.rolldownOptions.output.codeSplitting.groups` with these groups: `vue` (vue, @vue; priority 30), `icons` (@ant-design/icons-vue, icons-svg, colors; 25), `zrender` (25), `ant-vc` (`ant-design-vue/es/vc-*`; 22), `ant` (ant-design-vue and its runtime dependencies; 20), and `echart`, `lodash`, `vue-eco` (vue-router, vue-i18n, @intlify, @vueuse, pinia, vue-demi), `xterm`, `codemirror`, `htmlparser2` (20). `includeDependenciesRecursively` keeps its default `true`. Tests use path-separator-agnostic regexes. Modules no group matches (app code, marked, socket.io, axios, …) stay where Rolldown puts them today. The comment is rewritten to say what each group is for and why dependency capture must stay on.

- Gain [executed]: no chunk above 1024 kB and no warning (today three chunks exceed it), the Vue runtime in `vue`, zrender separate. The first-screen bytes stay the same (5,555.4 vs 5,542.4 KiB raw), because every chunk is still loaded at startup. The gain is in cacheability and readability. A change to the app no longer invalidates ant-design-vue's internals. An ant-design-vue upgrade no longer invalidates the Vue runtime.
- Crash risk: the guard is `npm run test:smoke`, which statically checks for chunk import cycles and also loads the page. Every variant tried passed it. The risk comes back if someone sets `includeDependenciesRecursively: false`. The comment says not to.
- Alternatives: keep `manualChunks` (deprecated in Rolldown, and it silently mis-assigns the Vue runtime and zrender); c1, no manual chunks (one 4.3 MB `mount`, worse caching); c5 (one chunk still warns); raising `chunkSizeWarningLimit` (hides the signal and changes no byte).

### D4. vue: raise the declared range to `^3.5.48`

Only the lower bound in `package.json` changes. The lock and `node_modules` stay the same, which `npm install` with an unchanged lock diff confirms. The declared range then states the version that is tested. ant-design-vue's `^4.2.6` and icons-vue's `^7.0.1` follow the same rule.

### D5. Out of scope, recorded for follow-up changes

| Finding | Evidence | Expected effect | Why not here |
| --- | --- | --- | --- |
| The login page downloads every chunk (5.4 MiB raw / 1.7 MiB gzip) | [executed] first-load run | [read] estimate: `echart`+`zrender`, `codemirror`, `xterm`, `htmlparser2` are about 750 KiB gzip of the 1,710 that the login page does not need. Not measured | Needs lazy routes and widgets (`defineAsyncComponent` / `() => import()` in router and layout config). It touches loading states in many files and has its own UI risk |
| ECharts imported from the full entry (`import { init, … } from "echarts"` in `hooks/useOverviewChart.ts`, `widgets/instanceTrend/TrendChart.vue`) | [tool] grep; echarts 1,926 KiB rendered | [read] only line charts with category/value axes are used. `echarts/core` with explicit `use([...])` would drop most chart types. Not measured | Code change in two chart modules, plus chart screenshot checks like the ECharts 6 upgrade |
| `lodash` (CJS, 75.18 kB, loaded at startup) next to ant-design-vue's `lodash-es` | [tool] 20 imports, 17 of them `import _ from "lodash"` | [read] named `lodash-es` imports would share ant's copy and tree-shake. Not measured | Edits about 20 files. It fits better with the first-screen change |
| Panel serves the frontend without compression by default (`gzip = false`) | [read] `panel/src/app/entity/setting.ts` | Raw bytes on every first visit unless a reverse proxy compresses | Panel behaviour, not a frontend dependency |
| Other outdated frontend dependencies (`@vueuse/core` 10→15, `pinia` 2→4, `vue-router` 4.2.4→4.6.5 in range, `@xterm/*` 5→6, `marked` 7→18, `sass` 1→2, …) | [tool] `npm outdated`; `npm audit` reports none of them | None for security | No advisory; each major upgrade needs its own check |
| js-beautify → glob / minimatch (dev only) | [tool] `npm audit` | | Already recorded in `docs/dependency-audit-deferred.md` |
| Small duplicates: `tslib` 2.3.0 nested in echarts and zrender; `entities` 7/8/9 (Vue compiler, dom-serializer, htmlparser2) | [tool] lock scan | A few kB | Not worth a change on its own |

## Risks / Trade-offs

- [The screenshot comparison misses a page or a state] → The page list in D2 covers each changelog entry that touches a component in use, including the two `a-image` uses. The automated checks run too, and task 4.3 visits the pages once more on the test server, including any page left out of the automated set.
- [Pixel diffs from fonts or anti-aliasing are mistaken for regressions] → [executed] Two runs of the same build differed by 0 px in the pilot. The same machine, browser and fixtures are used before and after.
- [Chunk groups go stale when a dependency is added] → Unmatched modules fall back to Rolldown's default placement, which works but may land in `mount`. `npm run analyze` shows where they went. The comment says to check it after adding a large dependency.
- [Group regexes and Windows paths] → [tool] In the Windows trial builds Rolldown reported module ids with `/` (`C:/Users/...`). The regexes accept both `/` and `\`, and the Linux build is checked in task 4.1.
- [The `tabindex` change makes the help icon a Tab stop] → It is the behaviour the markup asks for. Task 2.3 found the tooltip opens on hover only, and the user accepted that (2026-12-24).
- Windows-only differences, if any show up, are recorded and not investigated (current Linux-only focus). All the measurements above were made on Windows. Builds are platform-independent, and smoke uses the local Edge.

## Migration Plan

Each group in tasks.md is one commit that builds and passes its checks on its own: (1) icons-vue 7 + vue range, (2) ant-design-vue 4.2.6 with the screenshot comparison, (3) chunk groups. Rollback of any group: `git revert <commit>` then `npm ci` in `frontend`. Groups 1 and 2 only change `package.json` and the lock, and group 3 only changes `vite.config.mts`, so reverting any one of them leaves the others working. Exception: reverting group 1 while keeping group 2 brings back two icons-vue copies, which is today's state and still works.

## Open Questions

None. The user approved the plan on 2026-12-24: scope as proposed, variant c6 with the 1024 kB limit unchanged, the screenshot script outside the repository, the D2 screenshot set, the `tabindex` change accepted, and test-server tasks 4.1 and 4.3 in scope. Integration tests are left to CI after merge.
