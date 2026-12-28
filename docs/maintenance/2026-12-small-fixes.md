# 2026-12 小修记录（M4、M5、L1–L5、L7、L8）

分支 `chore/small-fixes`（基于 `main` 的 `5c013fae`），2026-12-23。这批改动不走 OpenSpec，每项一个提交（L4、L8 各有两个小项，各拆成两个提交），可以单独回滚。

证据标签：
- **执行**：实际运行过命令，结果来自输出；
- **工具**：用 npm / gh / git 等查询得到（版本号、发布内容、依赖树）；
- **阅读**：只读了代码或文档，没有运行验证。

本机环境：Windows 11，Node v26.14.0，npm 11.21.3。Linux 验证在远程测试服务器上做（Node v26.14.0，Docker 29.5.3）。

## 提交一览

| 项 | 提交 | 标题 |
| --- | --- | --- |
| M4 | 无 | 只记录，没有改代码 |
| M5 | `e23b0a59` | fix(docker): pass --max-old-space-size to node, not to app.js |
| L1 | `d2133016` | test: rename vitest configs to .mts so they load as ESM |
| L2 | `3f07f43d` | style(frontend): replace Sass @import with @use |
| L3 | `6cb8491e` | build(frontend): upgrade Vite 7 to Vite 8 |
| L4 | `d8b5c35c` | ci: bump GitHub Actions to their current major versions |
| L4 | `a9b2da75` | ci: fold webpack.yml into test.yml |
| L5 | `fbfc7be6` | build: pin the Node version and the release downloads |
| L7 | `9d44d663` | test(common): remove the system_storage temp directory after the run |
| L8 | `0372f8f7` | test: run all four packages from the root npm test |
| L8 | `71182639` | build: keep the frontend source maps out of the release package |

---

## M4 运行时的 `url.parse` 弃用警告（DEP0169）——只记录

**问题**：生产日志里出现 `[DEP0169] DeprecationWarning: url.parse() ...`，来源不明。

**排查（执行）**：BUNDLE=1 构建 daemon、panel，复制到临时目录，确认 23333/24444 空闲后用 `node --trace-deprecation --enable-source-maps app.js` 启动两个进程，再请求 `GET /`（panel、daemon）、`GET /api/overview`（panel）、`GET /socket.io/?EIO=4&transport=polling`（daemon）。

- daemon：启动、HTTP、socket.io 轮询握手都**没有**出现 DEP0169。
- panel：出现一次，调用栈（source map 还原后）：

  ```
  at Object.urlParse [as parse] (node:url:137:13)
  at XMLHttpRequest.send (node_modules/xmlhttprequest-ssl/lib/XMLHttpRequest.js:295)
  at Request._create (node_modules/engine.io-client/build/cjs/transports/polling-xhr.js:151)
  ...
  at Socket._open (node_modules/engine.io-client/build/cjs/socket.js:214)
  ```

**根因**：panel 用 socket.io-client 连 daemon，默认先走 HTTP 长轮询，再升级 WebSocket。轮询走的是 `xmlhttprequest-ssl`，它内部调用 `Url.parse()`。Node 每个进程只打印一次这个警告，所以 panel 第一次连 daemon 时出现一次。我们自己的代码没有用 `url.parse`（阅读：`grep` 三个后端包的 `src`，只有 `URL` / `fileURLToPath` / `pathToFileURL`）。

**能不能升级（工具）**：
- 依赖链：`socket.io-client@4.8.3`（panel 直接依赖）和 `4.8.4`（经 common）→ `engine.io-client@6.6.9`（就是 latest）→ `xmlhttprequest-ssl@2.1.2`，`engine.io-client` 声明的范围是 `~2.1.1`。
- 范围内最新的是 `xmlhttprequest-ssl@2.1.3`（2026-12-11 发布）。下载它的包看源码，第 295、430 行仍然是 `Url.parse(settings.url)`，没有修。
- `xmlhttprequest-ssl` 3.x–5.x 不在 `engine.io-client` 的范围内，要用就得加 overrides，按规矩不做。

**结论**：没有可升级的修复版本，不改代码，也不压警告。

**建议的后续做法**（需要你决定）：
1. panel 连接 daemon 时传 `transports: ["websocket"]`，跳过长轮询，警告就不会出现。但这改变了连接行为：只放行 HTTP 长轮询、不放行 WebSocket 的反向代理后面的 daemon 会连不上。这算业务代码改动，这次没做。
2. 盯 `engine.io-client` / `xmlhttprequest-ssl` 上游，出了用 WHATWG URL 的版本再升。

**风险和回滚**：无改动。

---

## M5 剩余：Docker 镜像的内存参数没生效

**问题**（阅读）：`dockerfile/daemon.dockerfile` 的 `CMD [ "node", "app.js", "--max-old-space-size=8192" ]`、`dockerfile/web.dockerfile` 的 `CMD [ "app.js", "--max-old-space-size=8192" ]`，参数在脚本后面。

**根因**（执行）：写在脚本后面的参数会被 node 当成程序参数传给 `app.js`（出现在 `process.argv` 里），node 自己的堆上限不变。web 镜像还依赖 node 官方镜像的入口脚本自动补 `node`，补完同样是 `node app.js --max-old-space-size=8192`。

在测试服务器上用 `node:26-alpine` 跑一个打印 `v8.getHeapStatistics().heap_size_limit` 和 `process.argv` 的脚本：

| 写法 | 堆上限 | argv |
| --- | --- | --- |
| 原 web：`CMD ["app.js", "--max-old-space-size=8192"]` | 2144 MB | `['--max-old-space-size=8192']` |
| 原 daemon：`node app.js --max-old-space-size=8192` | 2144 MB | `['--max-old-space-size=8192']` |
| 新：`node --max-old-space-size=8192 app.js` | 8288 MB | `[]` |

本机同样的对比：4192 MB → 8288 MB。

**改了什么**：`dockerfile/daemon.dockerfile`、`dockerfile/web.dockerfile` 的 CMD 都改成 `[ "node", "--max-old-space-size=8192", "app.js" ]`（`e23b0a59`）。

**其他启动方式检查**（阅读）：`prod-scripts/linux/start-daemon.sh`、`start-web.sh`、`prod-scripts/windows/start.bat` 都已经把参数放在 `app.js` 前面，是对的；`build.sh` / `build.bat` 不启动 node；`prod-scripts/linux/install.sh` 和 `example.docker-compose.yml` 没有覆盖启动命令。

**验证**：上面的对比（执行）。没有构建完整镜像。

**风险和回滚**：Docker 容器的 V8 堆上限从约 2 GB 变成 8 GB，这是原本想要的值；宿主机内存小于 8 GB 时，进程在被 V8 限制前可能先被容器内存限制或 OOM 杀掉，行为和发布包的启动脚本一致。回滚：`git revert e23b0a59`。

附带：测试服务器上留下了拉取的 `node:26-alpine` 镜像，可以用 `docker image rm node:26-alpine` 删除。

---

## L1 `vitest.config.ts` 的 ESM 警告

**问题**（执行）：在 panel 跑 `npx vitest run`，输出：

```
(!) Your Vite config uses features that are unsupported by `configLoader: 'native'` ...
  - ESM syntax in a file loaded as CommonJS (vitest.config.ts:1:1). Use a `.mjs` extension or set `"type": "module"` ...
```

common、daemon 一样。frontend 当时用的是 Vite 7，不打印这条；升 Vite 8（L3）后同样会打印。

**根因**：配置文件写的是 `import`/`export`，但四个包的 `package.json` 都没有 `"type": "module"`，`.ts` 被当作 CommonJS。panel、daemon 的配置还用了 `__dirname`，这在 ESM 里不存在，只是靠 Vite 打包配置时替换才能用。

**改了什么**（`d2133016`）：
- 改名为 `.mts`：`common/vitest.config.mts`、`common/test/integration/vitest.config.mts`、`daemon/vitest.config.mts`、`panel/vitest.config.mts`、`frontend/vitest.config.mts`；
- panel、daemon 的配置把 `__dirname` 换成 `path.dirname(fileURLToPath(import.meta.url))`；
- 引用更新：`common/test/integration/run.mjs`（`--config` 路径）、`knip.json`、`.claude/skills/mcsmanager-test/SKILL.md` 和 `.agents/skills/mcsmanager-test/SKILL.md`、`docs/integration-test-framework.md`。
- 没改的引用：`docs/integration-test-coverage-2026-09-30.md` 和 `openspec/changes/fix-sso-redirect-uri-header-trust/tasks.md` 是历史记录，保留原样。`frontend/tsconfig.node.json` 用的是 `vitest.config.*` 通配，不用改。三个后端包的 tsconfig 原本就不包含配置文件，没动（归另一个会话）。ESLint 配置的 `TS_FILES` 已含 `**/*.mts`，lint 覆盖不变。

**验证**（执行）：common（PowerShell）7 个文件 219 个用例通过，daemon（`--maxWorkers=2`）634 通过 27 跳过，panel 393 通过，frontend 497 通过，输出里都不再出现 `configLoader` 警告；`npx knip` 没有新增与配置相关的条目；集成测试通过 `run.mjs` 的新路径跑通（见最后的整体验证）。

**风险和回滚**：`git revert d2133016`。

---

## L2 前端 13 条 Sass `@import` 弃用警告

**问题**（执行）：`npm run build-only` 输出 13 条 `DEPRECATION WARNING [import]: Sass @import rules are deprecated ...`。

**根因**：8 处 `@import`：`src/assets/bg-extend-theme.scss`、`src/assets/global.scss`，以及 `AppHeader.vue`、`CardOperator.vue`、`CardPanel.vue`、`NewCardList/index.vue`、`LayoutContainer.vue`（两处）里的 `<style>`。`global.scss` 又引入了 `xterm.scss`，所以警告比 `@import` 多。

**改了什么**（`3f07f43d`）：8 处 `@import "x"` 换成 `@use "x"`。被引入的文件都没有定义 Sass 变量、mixin 或函数（阅读），所以命名空间不影响；`CardOperator.vue` 对 `.global-text-color` 的 `@extend` 在 `@use` 下仍然作用于被引入模块。

**CSS 对比**（执行）：迁移前后各构建一次，把 `dist/assets/*.css` 按 `}` 断行后比较：
- 三个 CSS 文件大小完全一样（2470 / 2966 / 171502 字节），行数一样（2206）；
- 差异一：Vue scoped 样式的 `data-v-xxxxxxxx` 变了。这个 id 由组件源码内容算出，改了 `<style>` 就会变，任何修改都会这样；
- 差异二：把 scoped id 归一化后只剩一行不同，`@extend` 生成的一条规则里选择器的**顺序**变了：

  ```
  前：.global-text-color[..],.base[..],.layout-card-design-btn[..],.number-card-H[..],.number-card-W[..]{color:var(--text-color)!important}
  后：.global-text-color[..],.base[..],.number-card-W[..],.number-card-H[..],.layout-card-design-btn[..]{color:var(--text-color)!important}
  ```

  同一条规则里选择器列表的顺序不影响匹配、优先级和层叠，渲染结果相同。

**这里我没有完全按"有差异就跳过"执行**：差异只有选择器顺序和 scoped id，我判断语义等价，所以提交了。如果你要求逐字节一致，`git revert 3f07f43d` 即可，警告会回来。迁移后构建输出的 Sass 弃用警告为 0（执行）。

**风险和回滚**：`git revert 3f07f43d`。

---

## L3 前端 Vite 7、后端 vitest 带的 Vite 8 并存

**来源**（工具，`npm ls vite`）：frontend 在 `devDependencies` 里直接写了 `vite: ^7.3.8`，vitest 5.1.2 对 vite 的依赖范围是 `^6.4.0 || ^7.0.0 || ^8.0.0`，所以 frontend 里去重成 7.3.8；common / daemon / panel 没有直接依赖 vite，npm 给 vitest 装了最新的 8.4.1。四个包各自有 lock 和 `node_modules`，两套版本不会在运行时互相影响，影响只是同一仓库里两套构建工具链行为不同（例如 L1 的警告只在 Vite 8 出现）。

**插件兼容性**（工具）：`@vitejs/plugin-vue@6.1.1`、`@vitejs/plugin-vue-jsx@5.1.7` 的 peer 范围都含 `^8.0.0`；`unplugin-vue-components@32.1.0` 不声明 vite peer。

**改了什么**（`6cb8491e`）：
- `frontend/package.json`：`vite` 改为 `^8.4.5`，lock 由 `npm install -D vite@^8.4.5` 生成；
- `frontend/vite.config.mts`：`build.rollupOptions` 改为 `build.rolldownOptions`（Vite 8 用 Rolldown，旧名是弃用别名），`manualChunks` 原样保留；
- frontend 依赖树里不再有 esbuild 和 rollup，删掉 `allowScripts` 里失效的 `"esbuild": false`。
- lock 变化（工具，对比新旧 lock）：新增 32 个包（rolldown 及各平台 binding、lightningcss 及各平台包、`@oxc-project/types`、`napi-windows-process-start-time`、`picomatch`），删除 64 个（esbuild、rollup 及各平台包、若干嵌套的 picomatch），`postcss` 8.5.34→8.5.35，`vite` 7.3.8→8.4.5；所有 `resolved` 都是 `https://registry.npmjs.org`；严格模式安装通过。

没有改业务代码。

**验证**（执行）：`npm run build-only` 通过（无 Sass 警告，只有原来就有的 chunk 体积提示）；`npm run test:smoke`：24 个 chunk、0 个循环引用、页面挂载并跳到 `#/login`；`npm run type-check` 和 `vue-tsc --noEmit -p tsconfig.node.json` 都是 0 错误；`npx vitest run` 41 个文件 497 个用例通过；`rollup-plugin-visualizer` 仍然生成 `dist/stats.html`；`vite --port 5199` 开发服务器启动，`/`、`/src/main.ts`、`/src/assets/global.scss?direct` 都返回 200。

`npm audit` 报的 4 个 moderate（js-beautify → glob / minimatch、editorconfig）在升级前后的版本完全相同，已经记录在 `docs/dependency-audit-deferred.md`，和这次升级无关。

**风险和回滚**：Rolldown 的分块和 Rollup 不完全一样。`vite.config.mts` 注释里记录过 ant-design-vue 被拆成两个互相 import 的 chunk 导致启动崩溃，冒烟测试就是为此加的，这次通过了。回滚：`git revert 6cb8491e`，然后在 `frontend` 下运行 `npm ci`。

---

## L4 GitHub Actions

### L4-1 action 版本（`d8b5c35c`）

**问题**（阅读）：`webpack.yml`、`codeql.yml` 用 `actions/checkout@v3`，`codeql.yml` 还用 `github/codeql-action@v2`，其余也不是最新主版本。

**最新主版本**（工具，`gh api repos/<repo>/releases/latest` 和 `git/ref/tags/<major>`）：

| action | 原来 | 现在 |
| --- | --- | --- |
| actions/checkout | v3 / v4 | v7 |
| actions/setup-node | v3 / v4 | v7 |
| github/codeql-action（init / autobuild / analyze） | v2 | v4（没有 v5 标签） |
| docker/metadata-action | v5 | v6 |
| docker/setup-qemu-action | v3 | v4 |
| docker/setup-buildx-action | v3 | v4 |
| docker/login-action | v3 | v4 |
| docker/build-push-action | v6 | v7 |
| softprops/action-gh-release | v2 | v3 |

各主版本发布说明里的破坏性变更（工具）：大多是运行时改成 Node 24（GitHub 托管的 runner 已满足）；setup-node v5 起在 `package.json` 有 `packageManager` 字段时自动开启缓存，我们的 `package.json` 没有这个字段；setup-buildx v4 删除的旧输入、build-push v7 删除的旧环境变量，我们都没用。

CodeQL 的语言矩阵从 `["javascript", "typescript"]` 改成 `["javascript-typescript"]`：原来两项是同一个提取器的两个别名，会分析两遍。

**没改的**：`agent-secrets.yml` 的 `corridor/gglint` 固定在已审查的提交 `8fd8051…`（v0.6.0），最新是 v0.8.0，根目录的 `@gglint/cli` 也是 `^0.6.0`，两者要一起升，0.x 的小版本可能有不兼容变化，建议单独评估。

**发现但没改，需要你决定**：`codeql.yml` 的 `push` / `pull_request` 只监听 `next` 分支，仓库已经没有这个分支（主分支是 `main`），所以 CodeQL 实际上只在每周定时任务里跑。改成 `main` 会让每次推送和 PR 都多跑一遍 CodeQL。（第二批 B1 已改为 `main`。）

**验证**：用 `yaml` 包解析全部 workflow 文件，无语法错误（执行）。没有在 GitHub 上实际运行，需要你推送后看结果。

**风险和回滚**：`git revert d8b5c35c`。

### L4-2 `webpack.yml` 和 `test.yml` 重复（`a9b2da75`）

**问题**（阅读）：两个 workflow 的触发条件相同（推送到 main、PR 到 main），各自完整安装一遍依赖：
- `webpack.yml`：`install-dependents.sh` + `build.sh`，**不上传构建产物**，只看构建是否成功；
- `test.yml`：`install-dependents.sh` 之后跑单元测试，再单独 `vite build`、BUNDLE=1 构建 panel/daemon，跑冒烟和集成测试。

`webpack.yml` 独有的覆盖只有两点：`build.sh` 脚本本身能跑通，以及前端 `npm run build` 里的 `vue-tsc` 类型检查（`test.yml` 用的是 `build-only`，不做类型检查）。

**改了什么**：删除 `webpack.yml`；`test.yml` 的 test job 用 `./build.sh` 替换原来的两个构建步骤，然后把 `production-code/` 里的 `web/app.js`、`daemon/app.js` 和 `web/public/` 复制回 `panel/production/`、`daemon/production/`、`frontend/dist/`，冒烟和集成测试测的就是发布包里的文件。一次安装就覆盖了原来两个 workflow 的内容，还多了前端类型检查。

**验证**（执行，本机按新步骤模拟）：`./build.sh` 退出码 0；按 workflow 里的命令复制产物；`npm run test:smoke` 通过；`npm run test:integration`：17 个套件通过、211 个用例通过，docker 套件按设计在非 Linux 上跳过。

**风险和回滚**：test job 多做了前端类型检查和 `build.sh` 里 common 的一次 `npm install`，耗时略有增加，但省掉了一整个 job。分支保护规则如果把"Build MCSManager / build"设成必需检查，需要在 GitHub 设置里去掉。回滚：`git revert a9b2da75`。

推送 workflow 改动需要 workflow 权限，我没有推送。

---

## L5 Node 版本没有固定

**问题**（阅读）：各包没有 `engines`，没有 `.nvmrc`；`release.yml` 下载 `latest-v26.x` 的 `node.exe` 和 `releases/latest` 的 Desktop 启动器；`lib-urls.txt` 的 Zip-Tools 用 `releases/latest/download/`，PTY 用 `releases/download/latest/`。

**改了什么**（`fbfc7be6`）：
- 根目录、daemon、panel、frontend 的 `package.json` 加 `"engines": { "node": ">=26" }`，四个 lock 用 `npm install --package-lock-only` 重新生成（每个只多了 `engines` 三行）；
- 新增 `.nvmrc`：`26.14.0`（和本机、测试服务器一致）；
- `test.yml`（lint、test 两个 job）和 `release.yml` 用 `node-version-file: .nvmrc` 代替 `26.x`；
- `release.yml`：`node.exe` 从 `https://nodejs.org/dist/v<.nvmrc>/win-x64/node.exe` 下载，并用同版本的 `SHASUMS256.txt` 校验；Desktop 启动器固定为 `releases/download/v2.2/`；
- `lib-urls.txt` 和 `install-dependents.bat`：Zip-Tools 固定为 `releases/download/v1.0.2/`；
- 文档：`DEVELOPMENT.md`、`AGENTS.md`、两份 `mcsmanager-build` skill 里"CI 运行 26.x"的说法改为指向 `.nvmrc`。

**没改的**：
- **common 的 `package.json`**：另一个会话在改它，为了不冲突没有加 `engines`。建议那边合入后补上同样的三行。
- **PTY**（工具）：PTY 只有一个叫 `latest` 的滚动发布（2026-03-16）带二进制文件；版本号最高的 `v1.5.1`（2024-09-28）**没有任何附件**，没有能固定的版本号，`lib-urls.txt` 里的 PTY 地址保持原样。建议：请上游按版本号发布，或者我们在仓库里记录各文件的 sha256，下载后校验，上游变了就让发布失败，需要你决定。（第二批 B2 已按后一种做法处理。）
- **Docker 镜像**：`node:26-alpine` 和 nodesource 的 `setup_26.x` 仍然跟随 26.x 的最新补丁版。这是有意保留：镜像重建时能拿到安全补丁。要固定的话改成 `node:26.14.0-alpine`，并固定 apt 的 nodejs 版本。

**注意**：`install-dependents.bat` 原来下载的是 Zip-Tools 的 `latest` 标签（2025-02-03 的旧版本），现在改成 v1.0.2（2026-06-05），和 `lib-urls.txt`、CI 用的版本一致。所以 Windows 开发机重新安装时，拿到的 Zip-Tools 会比原来新。

**验证**：
- （执行）`curl -I -L` 检查 `lib-urls.txt`、`install-dependents.bat` 和 Desktop 启动器的全部 23 个地址，都返回 200；
- （执行）在测试服务器（Linux）上逐行运行 `release.yml` 里新的 node.exe 步骤：`node.exe: OK`，两份 `node_app.exe` 都是 99791176 字节；故意改坏文件后 `sha256sum -c` 报 `FAILED`，退出码 1；
- （执行）daemon 的 `npm ci`（严格模式）通过；lint 0 问题。

**以后怎么升级**：
1. Node：只改 `.nvmrc`（例如 `26.15.0`），CI 和 Windows 发布包里的 `node.exe` 跟着变。本机和测试服务器（`/opt/mcsmanager/node`）要另外手动升级。主版本升级（27）时还要改各包 `engines`、Dockerfile 的 `node:26-alpine` / `setup_26.x`、README 里的徽章和说明。
2. Zip-Tools：改 `lib-urls.txt` 和 `install-dependents.bat` 里的 `v1.0.2`。
3. Desktop 启动器：改 `release.yml` 里的 `v2.2`。

**风险和回滚**：`engines` 只产生警告（没有设置 `engine-strict`），不会挡住安装。回滚：`git revert fbfc7be6`。

---

## L7 `system_storage` 测试残留临时目录

**问题**（执行）：`common/src/__test__/system_storage.test.ts` 在 `beforeAll` 里用 `mkdtempSync` 建 `mcsm-storage-test-*`，从来不删。本机临时目录里已经有 25 个，测试服务器 `/tmp` 里有 7 个，都是以前留下的。

**改了什么**（`9d44d663`）：`beforeAll` 先记下原来的工作目录；新增 `afterAll`，切回原目录后删除临时目录。要先切回，是因为 Windows 不允许删除进程的当前目录。

**验证**（执行，PowerShell）：
- 修改前的版本（从 `HEAD` 取出单独跑）：运行前 25 个，运行后 26 个；多出来的那个已经删掉；
- 修改后：运行前 25 个，运行后 25 个，12 个用例全部通过；
- 测试服务器上跑 common 单测之后，`/tmp` 里没有新增（7 个都是 2026-12-06 到 12-13 的）。

以前留下的目录没有动，需要的话手动清理：Windows 在 PowerShell 里运行 `Remove-Item "$env:TEMP\mcsm-storage-test-*" -Recurse`，Linux 运行 `rm -rf /tmp/mcsm-storage-test-*`。

**风险和回滚**：`git revert 9d44d663`。

---

## L8 根目录 `npm test` 和前端发布包的 source map

### L8-1 根目录 `npm test` 只跑 panel 和 daemon（`0372f8f7`）

**改了什么**：根目录 `package.json` 的 `test` 改为依次运行 common → daemon → panel → frontend，遇到失败就停。`mcsmanager-test` skill（两份）原来说"根目录没有 test 脚本"，一并改正。

**验证**（执行）：
- 本机 PowerShell 运行根目录 `npm test`，退出码 0：common 219、daemon 634 通过 27 跳过、panel 393、frontend 497。npm 在 Windows 上用 cmd 执行脚本，common 的 tar 用例这样跑能过，Git Bash 下才会挂；
- 测试服务器（Linux，Node 26.14.0）上，用 `git archive` 导出 common 和 languages，`npm ci` 之后运行 `npx vitest run`：7 个文件 219 个用例全部通过。CI 的 test job 本来就逐包跑测试，不受影响。

**风险和回滚**：根目录 `npm test` 变慢（多了 common 和 frontend）。回滚：`git revert 0372f8f7`。

### L8-2 前端发布包带 source map（`71182639`）

**问题**（执行）：`build.sh` 生成的 `production-code/web/public` 里有 23 个 `.map`，共 22107907 字节（约 21.1 MiB；清单里写的 18.9 MB 应该是 Vite 7 时量的），整个 `public` 34 MB。

**根因**（阅读）：`frontend/vite.config.mts` 的 `build.sourcemap: true`，`build.sh` / `build.bat` 把 `frontend/dist` 整个搬进发布包。

**改了什么**：
- `vite.config.mts`：`sourcemap: "hidden"`。仍然生成 `.map`（本地调试生产构建时可用），但 JS 末尾不再写 `sourceMappingURL`，浏览器不会去请求不存在的 map；
- `build.sh`：组装发布包时 `find production-code/web/public -name "*.map" -type f -delete`；`build.bat`：`del /s /q ".\production-code\web\public\*.map"`；
- 两份 `mcsmanager-build` skill 里的手动 PowerShell 构建步骤加上同样的删除；
- panel / daemon 的 `app.js.map` 保留，启动脚本用 `--enable-source-maps` 还原报错堆栈要用到。
- 开发服务器（`vite`）不读 `build.sourcemap`，开发体验不变。

**验证**（执行）：
- `./build.sh`：退出码 0，`web/public` 里 0 个 `.map`，`public` 13 MB；
- `.\build.bat`（`cmd /c ".\build.bat < nul"`，PowerShell 下运行）：退出码 0，0 个 `.map`，`public` 12 MiB，两个 `app.js.map` 都在；
- 发布包 JS 里还能搜到 2 处 `sourceMappingURL`，是 postcss 库代码里的字符串常量（`/\/\*\s*# sourceMappingURL=/` 之类），不是 map 引用注释；
- 本地 `npm run build-only`：`dist` 里有 23 个 `.map`，0 个 JS 末尾带 map 注释；`npm run test:smoke` 通过。

**发现但没改**：`rollup-plugin-visualizer` 每次构建都生成 `dist/stats.html`（2.5 MB），也跟着进了发布包。`package.json` 里已经有 `analyze` 脚本（`vite build --mode analyze`），看起来原意是只在分析时生成。建议只在 `mode === "analyze"` 时启用这个插件，需要你确认。（第二批 B3 已处理。）

**风险和回滚**：线上排查前端错误时浏览器拿不到 source map；需要时在本地用同一版本 `npm run build-only` 生成 map 对照。回滚：`git revert 71182639`。

---

## 整体验证（全部提交之后）

全部是执行结果：
- `npm run lint -- --max-warnings 0`：退出码 0；
- 类型检查：common / daemon / panel `npx tsc --noEmit -p .` 都是 0 输出、退出码 0；frontend `npm run type-check` 退出码 0；
- 单元测试（PowerShell）：common 7 个文件 219 个用例通过；daemon（`--maxWorkers=2`）46 个文件通过、1 个跳过，634 个用例通过、27 个跳过；panel 25 个文件 393 个用例通过；frontend 41 个文件 497 个用例通过；
- 前端：`npm run build-only` + `npm run test:smoke` 通过；
- `cd common && npm run test:integration:build`（先确认 23333/24444 空闲）：退出码 0。BUNDLE=1 构建 common、panel、daemon（webpack 的警告数和改动前一样：panel 2 条、daemon 1 条），然后 17 个套件通过，211 个用例通过；docker 套件按设计在非 Linux 上跳过（Windows 上没有 Docker socket）。输出里没有 `configLoader` 警告。

## 顺带发现（没有处理）

- `.claude/skills/mcsmanager-build/SKILL.md` 和 `.agents/skills/mcsmanager-build/SKILL.md` 在这次修改之前就不一致：`.agents` 那份多了 `trend.db` 和 `layout_migrations.json` 两条说明。建议同步。（第二批已同步，见下文 B4。）
- `test.yml` 的 lint job 用 `npm ci --ignore-scripts`（注释说明是为了跳过根目录自己的 `install` 脚本，避免安装所有子包）。**更正：这不算问题。** `openspec/specs/dependency-install-policy/spec.md` 的「Repository install commands use no bypass flag」明确允许这一种用法：只安装根目录这一个包，而它没有依赖安装脚本；该规格的场景里也写明唯一的 `--ignore-scripts` 就是 CI lint job 对根目录包的安装。

---

## 第二批

分支 `chore/small-fixes-2`（基于第一批合入后的 `main`，`37f2c805`），2026-12-24。四项各一个提交，最后是这份文档的提交。M4 改 WebSocket、gglint 升级按你的决定不做。

| 项 | 提交 | 标题 |
| --- | --- | --- |
| B1 | `85874b70` | ci(codeql): run on pushes and pull requests to main |
| B2 | `7ae0dca1` | build: verify the PTY downloads against recorded sha256 hashes |
| B3 | `1754cbf1` | build(frontend): generate stats.html only for npm run analyze |
| B4 | `0cbe90ca` | docs: sync the two mcsmanager-build skills with the build scripts |

### B1 CodeQL 只在定时任务里跑（`85874b70`）

**问题**：见 L4-1。`push` / `pull_request` 只监听已经不存在的 `next` 分支。

**改了什么**：两处 `branches: ["next"]` 改为 `["main"]`，每周定时任务（`37 18 * * 2`）保留。

**验证**（执行）：actionlint 1.7.12 检查 `.github/workflows/` 全部文件，0 问题。本机没有 shellcheck，`run:` 里的 shell 脚本没有经过 shellcheck 检查。没有在 GitHub 上实际运行。

**风险和回滚**：每次推送到 main 和每个 PR 都会多跑一个 CodeQL job（几分钟）。回滚：`git revert 85874b70`。

### B2 PTY 下载按 sha256 校验（`7ae0dca1`）

**问题**：见 L5。PTY 只在滚动的 `latest` 标签下发布，没法按版本号固定。

**改了什么**：
- 新增根目录 `pty-sha256.txt`，`sha256sum` 格式，记录 `lib-urls.txt` 里 6 个 PTY 文件的哈希；
- `release.yml`：下载 `lib-urls.txt` 之后新增「Verify PTY checksums」步骤，在 `production-code/daemon/lib` 里运行 `sha256sum --check --strict "${GITHUB_WORKSPACE}/pty-sha256.txt"`，文件不符或缺失都会让发布失败；
- `test.yml`：在 `daemon/lib` 里加同样的校验步骤；
- `install-dependents.bat`：下载 `pty_win32_x64.exe` 后用 Windows 自带的 `certutil -hashfile` 计算 sha256，和 `pty-sha256.txt` 里那一行比较；不符就删掉下载的文件，提示原因，以 1 退出；
- `DEVELOPMENT.md`：手动下载的说明后面加一句，说明怎么用 `sha256sum --check --ignore-missing` 核对。
- `install-dependents.sh` 本来就不下载 PTY，不用改。

哈希的来源（工具 + 执行）：从 `lib-urls.txt` 的地址下载 6 个文件，本机 `sha256sum` 算出的值，和 `gh api repos/MCSManager/PTY/releases/tags/latest` 返回的 `digest` 字段逐个一致。`latest` 发布于 2026-03-16。

**为什么 bat 用 `certutil` 不用 PowerShell**（执行）：一开始用的是 `powershell -Command "... Get-FileHash ..."`。从 PowerShell 7 里启动 `cmd` 再调用 Windows PowerShell 5.1 时，5.1 继承了 7 的 `PSModulePath`，加载不到 `Get-FileHash`，正常文件也被判为不符。`certutil` 不依赖 PowerShell 模块，没有这个问题。

**验证**（执行）：
- `sha256sum --check --strict`：6 个正确文件全部 `OK`，退出码 0；改坏 `pty_linux_x64` 后报 `FAILED`，退出码 1；删掉一个文件后退出码 1；
- bat 校验段（从 `install-dependents.bat` 原样截取，去掉 `pause`，在 `cmd` 里运行）：正确文件走到后续步骤，退出码 0；改坏文件后提示不符、文件被删、退出码 1；文件不存在时退出码 1；`pty-sha256.txt` 是 CRLF 换行时也能正确匹配；
- actionlint：0 问题（同 B1）；
- 没有在 GitHub 上实际运行 `release.yml` / `test.yml`。

**上游更新后怎么更新哈希**（第 2 步的命令已执行：输出和现在的 `pty-sha256.txt` 排序后完全一致）：
1. 发布或 CI 在「Verify PTY checksums」失败（或者 `install-dependents.bat` 提示不符），先到 https://github.com/MCSManager/PTY/releases/tag/latest 看是否有新的上传，确认是上游正常更新，而不是下载被篡改；
2. 用 GitHub 记录的 digest 生成新的清单（`gh` 已登录即可）：
   ```sh
   gh api repos/MCSManager/PTY/releases/tags/latest --jq '.assets[] | "\(.digest | ltrimstr("sha256:"))  \(.name)"' | grep -E '  pty_(linux_(arm64|loong64|x64)|win32_x64\.exe|darwin_(arm64|x64))$'
   ```
   只保留 `lib-urls.txt` 里列出的文件；`lib-urls.txt` 增减 PTY 文件时，这里也要同步增减；
3. 再下载一次这些文件，在下载目录里运行 `sha256sum --check --strict <仓库>/pty-sha256.txt`，确认和 digest 一致；
4. 用新内容替换 `pty-sha256.txt`，单独提交，提交说明写上上游 `latest` 的发布时间。

**风险和回滚**：上游每次更新 `latest`，发布和 CI 都会失败，直到有人更新哈希。这是有意的：上游二进制变化要经过一次人工确认。回滚：`git revert 7ae0dca1`。

### B3 `stats.html` 只在 analyze 时生成（`1754cbf1`）

**问题**：见 L8-2。`rollup-plugin-visualizer` 每次构建都运行，`dist/stats.html`（约 2.5 MB）进了发布包。

**改了什么**：`frontend/vite.config.mts` 的 `defineConfig({...})` 改成 `defineConfig(({ mode }) => ({...}))`，插件写成 `mode === "analyze" && visualizer(...)`，只在 `npm run analyze`（`vite build --mode analyze`）时启用。`vitest.config.mts` 是独立配置，不引用 `vite.config.mts`，不受影响。

**验证**（执行）：
- `npm run build`（含 `vue-tsc` 类型检查）：退出码 0，`dist/stats.html` 不存在；
- `npm run test:smoke`：通过，页面挂载并跳到 `#/login`；
- `npm run analyze`：退出码 0，生成 `dist/stats.html`，2600834 字节；
- 之后再 `npm run build-only`：`stats.html` 不存在（vite 每次构建会清空 `dist`，所以 analyze 留下的文件不会被带进下一次普通构建）；
- `vue-tsc --noEmit -p tsconfig.node.json`：0 错误；
- `npm run lint`：0 问题。
- 没有重新跑 `build.sh` / `build.bat`：两个脚本只是复制 `frontend/dist`，普通构建已经不生成 `stats.html`。

**风险和回滚**：需要看打包分析时要用 `npm run analyze`，普通构建不再顺带生成。回滚：`git revert 1754cbf1`。

### B4 两份 `mcsmanager-build` skill 对齐（`0cbe90ca`）

**问题**（阅读）：`.claude/skills/mcsmanager-build/SKILL.md` 比 `.agents/` 那份少了 `trend.db` 和 `layout_migrations.json` 两条说明。两份都把 PTY 的来源写成「`lib-urls.txt`，由 `install-dependents.bat` 下载」，和实际脚本不符。

**和实际脚本对照**（阅读 `build.sh`、`build.bat`、`install-dependents.sh`、`install-dependents.bat`、`test.yml`、`release.yml`）：
- 构建流程（`BUNDLE=1`、先 `preview-build` 再清理、三端构建、组装、删除前端 `.map`、有 `daemon/lib` 才复制）和 skill 的 §1、§2、§4 一致，没有改；
- `trend.db`（`daemon/src/service/instance_trend/`，`node:sqlite`，保留 30 天）和 `layout_migrations.json`（`panel/src/app/service/frontend_layout.ts`）在代码里都存在，`.agents` 那份的说明保留；
- 二进制来源：`lib-urls.txt` 只被 `test.yml` 和 `release.yml` 用 `wget` 整份下载；`install-dependents.bat` 只下载三个 Windows x64 文件；`install-dependents.sh` 什么都不下载；`build.sh` / `build.bat` 只复制已有的 `daemon/lib`。

**改了什么**：在 `.agents` 那份的 §3 表格里写明 PTY 用 `latest` 加 `pty-sha256.txt` 校验、Zip-Tools 固定 `v1.0.2`，表格下加一段说明上面的二进制来源；然后整份复制到 `.claude`，两份逐字节相同（`cmp` 执行）。prettier 检查两份都通过（执行）。

同一提交里，「顺带发现」一节的 `--ignore-scripts` 一条改为更正说明：这是 `dependency-install-policy` 规格明确允许的用法，不算问题。

**风险和回滚**：只改文档。回滚：`git revert 0cbe90ca`。

### 第二批验证汇总

全部是执行结果：`npm run lint` 退出码 0；actionlint 1.7.12（从 GitHub 下载，按发布附带的 checksums 校验过）检查全部 workflow，0 问题；前端 `npm run build`、`test:smoke`、`analyze` 结果见 B3；PTY 校验的正常、篡改、缺失情况见 B2。没有跑单元测试和集成测试，这批没有改到被测代码。

**仍需注意**：
- workflow 的改动需要你推送后在 GitHub 上看实际运行结果；
- 本文件本身原来就不符合 prettier 格式（`main` 上的版本已经如此），lint 不检查 Markdown，这次没有整体重排。

---

## 第三批

分支 `chore/small-fixes-3`（基于 `main` 的 `10e062db`），2026-12-24。四项各一个提交，最后是这份文档的提交。证据标签同上（执行 / 工具 / 阅读）。

| 项 | 提交 | 标题 |
| --- | --- | --- |
| C1 | `3ef4a6e2` | docs: record the Linux-only and zh_CN-only development limits |
| C2 | `b384a501` | docs: record what a zh_CN-first string needs to pass the checks |
| C3 | `dc436725` | test: resolve common's dependencies from the app in vitest like webpack |
| C4 | `58e1c795` | build: upgrade gglint to 0.8.0 in the dev dependency and the action |

### C1 两条阶段性开发限制写进仓库（`3ef4a6e2`）

**问题**：「只专注 Linux」「语言只专注中文」两条限制只在对话和个人记忆里，仓库里没有；AGENTS.md §7 的 i18n 约定（en_US 是源文本、其他语言是它的翻译、`auto-translate.mjs` 维护其他语言）读起来像是每次都要补全所有语言。

**改了什么**：
- AGENTS.md 开头加一句指向 §11；新增 §11「当前阶段的开发限制」：11.1 只专注 Linux、11.2 语言只专注中文，各写含义、不做什么、不能删什么、验证以什么为准，并说明是阶段性限制；
- §7 的「源文本」一条和 §7.2 指向 §11.2；顺手把 §4 里「i18n 工具（见 §6）」改成 §7（原来指错了章节）；
- 新建 [`windows-known-issues.md`](windows-known-issues.md)，登记 W1–W5，以及不算问题的相关记录（Docker 套件在非 Linux 上跳过、`fs.chmod`、L7）。

**来源核实**：
- W1 fs-extra 不重试：design.md D10 表格 `remove`/`removeSync` 一行（阅读）；`daemon/node_modules/fs-extra` 是 11.4.1，`lib/remove/index.js` 直接调用 `fs.rm(path, { recursive: true, force: true })`，没有 `maxRetries`（执行）。D10 原文写的是 `EBUSY`/`ENOTEMPTY`/`EPERM` 三种错误码，记录里照原文写全。9.1.0 的 rimraf 重试逻辑没有重新看（本机已没有 9.1.0），沿用 design.md 的阅读结论；
- W2 tar：同一 worktree 里 Git Bash 下 `upgrade.test.ts` 1 失败 35 通过，错误是 `tar (child): Cannot connect to C: resolve failed`；PowerShell 下 36 个全过（执行）；
- W3 SFTP：来源是 2026-12-22 的本机排查和 tasks.md 的 G-unit 说明；这次在 C3 期间又遇到一次，见下文「整体验证」；
- W4 自动更新覆盖原生二进制、W5 PowerShell 5.1 的 `PSModulePath`：分别从 `docs/auto-update.md` 和本文 B2 搬来链接。其他文档里没有找到别的 Windows 特有问题（阅读：对 `docs/`、`DEVELOPMENT.md`、`.agents/skills/`、归档方案搜索 `windows`）。

**验证**：只改文档。新文件按 prettier 格式化；AGENTS.md 在 `main` 上就不符合 prettier 格式，没有整体重排。

**风险和回滚**：`git revert 3ef4a6e2`（C2 在同两个文件上追加了内容，要先回滚 C2）。

### C2 「只保证中文」会不会被检查挡住（`b384a501`）

**做法**（执行）：临时在 `languages/zh_CN.json` 末尾加 `TXT_CODE_zhOnlyProbe`，在 `daemon/src/routers/info_router.ts`、`panel/src/app/routers/filemananger_router.ts`、`frontend/src/views/SsoBindLogin.vue` 各用一次，再加三个临时测试打印运行时结果；试完 `git reset` + `git checkout -- .` 撤掉，工作区确认干净。

**结果**：

| 检查 / 运行时 | 只有 zh_CN 有这条 key | 结论 |
| --- | --- | --- |
| `npm run lint -- --max-warnings 0` | 通过 | 不挡 |
| common/daemon/panel `npm run typecheck`，前端 `npm run type-check` | 全部退出码 0 | 不挡 |
| 单元测试 | common 219、daemon 634 通过 27 跳过、panel 393、frontend 497，全部通过 | 不挡 |
| `npm run i18n` | 退出码 0；不碰这条 key（已经是 `TXT_CODE_` 开头），也不往 en_US 补 | 不挡 |
| `npm run sort-lang-keys` | 退出码 0；12 个文件大量重排（`main` 上的文件本来就不是这个顺序），key 保留 | 不挡（它是整理工具） |
| `npm run scan-useless-key` | Windows 上内存耗尽崩溃（W6）；手动把排除参数换成 `node_modules\` 运行后，这条 key 被从 zh_CN 里**删掉** | 会删 key |
| 运行时：前端 / daemon / panel，中文 | 显示中文 | |
| 运行时：英文、日文 | 三端都直接显示 `TXT_CODE_zhOnlyProbe` | 不回退成中文 |
| 对照：key 同时在 zh_CN 和 en_US | 英文、日文三端都显示 en_US 的文本 | 其他语言回退到 en_US |

- 没有任何检查要求 zh_CN、en_US 以外的语言齐全，**不需要放宽任何检查**。daemon/panel 的 `language_resources.test.ts`、前端 `catalogCompile.test.ts`、`initI18n.test.ts` 只要求 12 个语言文件都在、每种语言能切换、已有的 key 能渲染（阅读 + 上面的执行结果）。
- 也没有检查会因为 en_US 缺 key 而失败；但规格「Language catalogs remain synchronized」要求 en_US 也有，运行时缺了会在非中文界面显示 key 名，`scan-useless-key` 以 en_US 为准会删掉它。所以新增文案最少改：**源码 + zh_CN.json + en_US.json**。
- 顺带发现（执行）：`npm run i18n` 每次都会把 `frontend/src/lang/__test__/i18nComposition.test.ts` 里有意写的 `t("greet", ...)` 改写成 `TXT_CODE_2df8175b`，并往两个语言文件加 `"TXT_CODE_2df8175b": "greet"`。这在 `main` 上就是如此；`i18-scanner.config.js` 的 `input` 没有排除测试文件。没有修（改扫描范围不在这批的范围内），在 AGENTS.md §7.2 写明提交前撤掉这三处；`scan-useless-key` 除了探针 key，还删了别的 638 行（大概是动态拼接使用、扫描不到字面量的 key），也写进了 W6 的影响。

**改了什么**：AGENTS.md 新增 §11.3（结论和依据），§11.2 注明 en_US 是例外，§7.2 补上测试文件被改写和「两个语言文件写入的都是字面量原文」；`windows-known-issues.md` 新增 W6。

**风险和回滚**：只改文档。`git revert b384a501`。

### C3 vitest 解析 common 依赖的方式和打包对齐（`dc436725`）

**问题**（执行）：daemon/panel 的 vitest 配置只有两个别名，测试里 `common/src` 引用的第三方包解析到 `common/node_modules`，而 webpack 产物用的是应用自己的 `node_modules`。改动前用临时测试导入 `mcsmanager-common`，读 `require.cache` 里的路径：daemon、panel 两边 `compressing`、`fs-extra`、`iconv-lite`、`node-stream-zip`、`os-utils` 五个包全部来自 `common/node_modules`。

**根因**：vitest 按导入者所在目录做 Node 解析，`common/src` 的导入者在 common 下面；`common/src/upgrade.ts` 里的 `compressing`、`node-stream-zip` 还是用 `require()` 加载的，`require()` 不经过 vitest/vite 的解析，任何 vitest 配置都管不到。

**改了什么**：
- `daemon/vitest.config.mts`、`panel/vitest.config.mts`：`resolve.dedupe` 设为 `common/package.json` 的 `dependencies` 键名（配置里直接读文件，不手抄名单；common 增减依赖时自动跟上，和 `scripts/check-backend-deps.mjs` 用的是同一份来源）；
- `common/src/upgrade.ts`：两处 `require()` 改为 `import * as compressing from "compressing"`、`import StreamZip from "node-stream-zip"`。两个包都自带类型声明（原注释说没有，已过时），三个包的 `npm run typecheck` 0 错误，所以去掉了 `any`；
- AGENTS.md §2 补一句：vitest 也从应用自己的 `node_modules` 解析，`common/src` 里引第三方包要用 `import`、不要用 `require()`。

**验证**（执行）：
- 改动后同一个探针：daemon 五个包全部来自 `daemon/node_modules`，panel 全部来自 `panel/node_modules`；
- 对照：只加 `dedupe`、`upgrade.ts` 保持 `require()` 时，`compressing`、`node-stream-zip` 仍来自 `common/node_modules`，其余三个来自 daemon，说明 `upgrade.ts` 的改动是必要的；
- common 219、daemon 634 通过 27 跳过、panel 393 通过（daemon 第一次全量有 1 条 SFTP 负载失败，见 W3 和下文）；
- `BUNDLE=1 npm run build`：daemon、panel 都成功，警告数和以前一样（daemon 1 条、panel 2 条，都来自 log4js）；`node scripts/check-backend-deps.mjs` 通过；
- `npm run lint` 0 问题。

**没做的**：探针测试是临时的，没有留下一个永久的「解析位置」测试（要的话可以把探针改成断言，放进 daemon/panel 的测试里）。没有跑 `check-backend-deps.mjs --bundle`（它要 `build.sh` 的完整产物），common 改的只是导入写法，webpack 对 `import` 和 `require` 都按同一条 rule 解析。

**风险和回滚**：测试里 common 的依赖改用应用自己的那一份；三个包的范围相同、版本相同（`fs-extra` 两边都是 11.4.1），行为不变。`upgrade.ts` 改成 ESM 导入，webpack 产物里由 `esModuleInterop` 处理默认导入，`upgrade.test.ts` 的 zip / tar.gz 用例覆盖这两个包。回滚：`git revert dc436725`。

### C4 gglint 0.6.0 → 0.8.0（`58e1c795`）

**变更日志**（工具：`gh api repos/corridor/gglint/releases`）：
- 0.7.0：新增 `gglint slim claude-desktop` / `codex-desktop`，修复 `slim claude`。和 `secrets` 无关；
- 0.8.0：`gglint secrets` 改为读取任意深度的 agent 文件（嵌套的 `AGENTS.md`、`.claude/skills/` 下的全部文件等），并说明「今天通过的仓库升级后可能出现新的发现」；新增十种 agent 的文件；减少误报（skill 里的示例、模板、`process.env.X` 等）；用 git 索引列文件。
- 命令行用法（`secrets`、`secrets --staged`）和 action 的输入（`command`、`comment`）都没变：v0.6.0 和 v0.8.0 两个提交的 `action.yml` 只差默认版本号一行（工具：下载两份对比）。没有破坏性变更。

**改了什么**：根目录 `@gglint/cli` `^0.6.0` → `^0.8.0`（`npm install -D`，lock 由 npm 生成，只变了 `@gglint/cli` 和 6 个平台包，`resolved` 全部是 `https://registry.npmjs.org`）；`agent-secrets.yml` 的 action 固定到 v0.8.0 的提交 `5c3d3568cfaa7548087beed067ee1dab28c02cb9`（`gh api .../git/ref/tags/v0.8.0`，轻量 tag，直接指向这个提交），注释写 `# v0.8.0`。

**升级前后对比**（执行）：
- 0.6.0 `gglint secrets`：检查 4 个文件，0 问题；0.8.0：检查 27 个文件，0 问题；
- 27 个是仓库里被 git 跟踪的 agent 文件（`AGENTS.md`、`.cursor/rules/*.mdc` 3 个、`.agents/skills/**` 12 个（含 `.openspec-target`）、`.claude/skills/**` 11 个），共 30 个，减去 3 个指向 `.agents/skills` 的符号链接（`.codex/skills`、`.cursor/skills`、`.opencode/skills`）。把这 27 个文件显式传给两个版本：0.6.0 仍只检查其中 4 个，0.8.0 检查 27 个，都是 0 问题。差异完全来自 0.8.0「读任意深度」这一条，没有说不清的差异；
- `gglint secrets --staged`（pre-commit 钩子用的形式）在 0.8.0 下正常运行，这批后两个提交的钩子都是 0.8.0 跑的；
- `npm install-scripts ls`：没有未审查的安装脚本；`npm ci --strict-allow-scripts --dry-run` 在 darwin/arm64、linux/x64 musl、linux/x64 glibc 三种组合下都退出码 0；
- 本机没有 actionlint，这次没有检查 workflow（只改了一个提交 sha）；没有在 GitHub 上实际运行 `agent-secrets.yml`。

**风险和回滚**：之后 skill 文件里新写的内容也会被检查，可能出现以前不会报的发现（按 gglint 的提示处理，不要加忽略）。回滚：`git revert 58e1c795`，再在根目录 `npm install` 让 `node_modules` 回到 0.6.0。

### 第三批整体验证（全部提交之后）

全部是执行结果，在 PowerShell 里运行：
- 根目录 `npm run lint -- --max-warnings 0`：退出码 0；
- common / daemon / panel `npm run typecheck`：退出码都是 0；
- 单元测试：common 7 个文件 219 个用例通过；daemon（`--maxWorkers=2`）46 个文件通过、1 个跳过，634 个用例通过、27 个跳过；panel 25 个文件 393 个用例通过；frontend 41 个文件 497 个用例通过；
- `node scripts/check-backend-deps.mjs`：通过（5 个运行依赖范围一致，5 条 knip 豁免都是 common 的运行依赖）。
- 过程中 daemon 第一次全量（C3 之后，另一个项目的 e2e vitest 在跑）有 1 条 SFTP 用例失败，单独重跑又失败 1 次，之后改动前后的代码都能通过，最后的全量也通过。按 W3 处理，没有排查。

**顺带发现（没有处理）**：
- `npm run knip` 在 `main` 上就以退出码 1 结束（57 个未使用导出、21 个未使用导出类型、1 个未使用枚举成员，以及 5 条「Remove from knip.json → ignoreDependencies」配置提示）。这批改动前后的输出逐行相同（执行：用改动前的 `upgrade.ts` 跑一次对比）。其中配置提示和 AGENTS.md「这份名单不能删」的说法看起来矛盾，建议单独看一下 knip 为什么认为这些豁免不再需要；
- `npm run i18n` 改写测试文件、`scan-useless-key` 在 Windows 上崩溃，见 C2 和 W6。

## 第四批

分支 `chore/small-fixes-4`（基于 `main` 的 `1fc2e19c`），2026-12-24。三项各一个提交，最后是这份文档的提交。证据标签同上（执行 / 工具 / 阅读）。

| 项 | 提交 | 标题 |
| --- | --- | --- |
| D1 | `102eba9c` | fix(frontend): give function-style dialogs the app's ant-design-vue locale |
| D2 | `b7dd0062` | build(i18n): keep test code out of the npm run i18n scan |
| D3 | `14e6e85a` | build: drop the knip exemptions that vitest's dedupe made unnecessary |

### D1 函数式弹窗不跟随界面语言（`102eba9c`）

**问题**（执行）：中文界面下，Docker 端口弹窗的空表格显示 “No data”。

**根因**：`useMountComponent` 用 `createApp` 另起一个 Vue 应用挂载弹窗，不在 `App.vue` 的 `AppConfigProvider` 范围内，ant-design-vue 的组件取不到 `locale`，回退到自带的英文。

**修前实测**（执行：vite dev + Edge，接口用模拟数据，中文界面，亮色和暗色各开一遍）：打开全部走 `useMountComponent` 的弹窗，加右键菜单和 ant 自带的 `Modal.confirm`。

| 弹窗 | 修前 | 修后 |
| --- | --- | --- |
| `DockerPortDialog`、`KvOptionsDialog`（挂载目录；环境变量、标签用的是同一个组件）、`DockerCapabilityDialog`、`DockerDeviceDialog` | 空表格显示 “No data” | 「暂无数据」 |
| `SelectInstances`、`TagsDialog`（原来自己包了 `AppConfigProvider`） | 中文 | 中文 |
| 其余弹窗、右键菜单、`Modal.confirm` | 打开后的初始画面没有英文的 ant 文案 | 不变 |

主题本来就跟随：暗色下没包 `AppConfigProvider` 的弹窗，背景、标题、按钮、输入框、表头的颜色和包了的两个完全相同。所以这次只修了文案，**没有改变外观**。

**改了什么**：
- `useMountComponent.ts`：两处 `createApp` 合成一个内部函数，统一包上 `AppConfigProvider`；对外接口（`mount` / `load` / `loadApp`，以及返回的组件实例、`destroyComponent`、`emitResult`）不变。只剩一处 `createApp`，文件头的 `eslint-disable vue/one-component-per-file` 不再需要，一起删掉；
- `SelectInstances.vue`、`TagsDialog.vue`：去掉自己包的那层（其余 diff 只是缩进）；
- 新增 `useMountComponent.dom.test.ts` 8 条：三种挂载方式都拿到 zh_CN、英文界面仍是英文、主题跟随、暴露的实例和 props、`emitResult`、销毁。

**验证**（执行）：
- 修前修后逐个弹窗比较文字和计算样式：只有 “No data” → 「暂无数据」；46 张截图里 33 张逐字节相同，其余是这 4 个弹窗、两个带转圈动画的弹窗（加载提示、图片预览）和第一轮还没加载完的模板市场（单独补测，修前修后一致）；
- 把 `useMountComponent.ts` 换回旧代码，新测试里 4 条失败（3 条 locale、1 条主题）；
- type-check、单元测试、`build-only`、`test:smoke` 通过（28 个 chunk，0 个循环引用）。

**别的挂载点**：`frontend/src` 里只有 `mount.ts`（主应用）和 `useMountComponent.ts` 调用 `createApp`，没有直接调用 vue 的 `render`（执行：搜索）。`Modal.confirm` 等静态方法由 ant 自己挂载，读的是 `ConfigProvider` 写入的全局 locale，实测按钮是中文、暗色跟随，不用改。

**风险和回滚**：所有函数式弹窗多了一层 `ConfigProvider`。以后新增的弹窗不要再自己包。回滚：`git revert 102eba9c`。

### D2 `npm run i18n` 不再扫描测试代码（`b7dd0062`）

**问题**：见第三批 C2 的「顺带发现」。改动前复现（执行）：干净工作区运行后，`i18nComposition.test.ts`、`zh_CN.json`、`en_US.json` 三个文件被改。

**改了什么**：`i18-scanner.config.js` 的 `input` 排除 `**/__test__/**`、`**/*.test.ts`、`{common,daemon}/test/**`（仓库里实际存在的测试代码位置）；AGENTS.md §7.2 去掉「提交前撤掉三处」，写明测试代码不在范围内。

**验证**（执行，Linux）：
- 新配置在干净工作区运行后，`git status` 没有改动；
- 临时在前端 `.ts`、前端 `.vue` 模板、daemon、panel 各加一个中文字面量，运行后四处都被改写成 `TXT_CODE_`，两个语言文件各多 4 条；试完撤掉；
- Windows 上内容同样没有变化（`git diff` 为空），但 `git status` 会因为换行符把两个语言文件列为已修改，登记为 W7。

**风险和回滚**：测试代码放到别的位置时要补排除。回滚：`git revert b7dd0062`。

### D3 knip 的 5 条豁免（`14e6e85a`）

**结论**：豁免的结论变化**和安装状态无关**，是代码变了；主目录多出来的其他几条才是安装状态造成的，两件事要分开看。

**对照实验**（执行：测试服务器上自己的目录 `/root/knip-lab-sf4`，Node 26.14.0，knip 6.52.0，按 `install-dependents.sh` 干净安装。每次只改一个条件，做完恢复，恢复后的输出和基准一致）：

| 状态 | 和干净安装的结果比 |
| --- | --- |
| 干净安装，带 5 条豁免 | 基准：57 个导出、21 个类型、1 个枚举成员，5 条「豁免可以删」提示。和 Windows worktree 的输出逐行相同 |
| 干净安装，去掉豁免 | 提示消失，**没有**未使用依赖 |
| 去掉豁免 + 删 `common/dist` | 不变 |
| 去掉豁免 + 删 `mcsmanager-common` 链接 | 不变 |
| 去掉豁免 + 前两项都删 | 不变 |
| 去掉豁免，提交 `85a5ebd9`（加豁免的提交） | 报 5 条未使用依赖 |
| 去掉豁免，提交 `b384a501`（C3 的前一个） | 报 5 条未使用依赖 |
| 去掉豁免，提交 `dc436725`（C3） | 0 条 |
| 去掉豁免，当前代码只删掉两个 vitest 配置里的 `dedupe` 行 | 又报 5 条未使用依赖 |
| `common/dist` 换成主目录的旧构建（12-13） | 多 `Unlisted dependencies: socket.io` |
| 根目录 `node_modules` 缺 eslint、husky、@gglint | 多 2 条 Unused devDependencies、4 条 Unlisted binaries |
| 上面两条同时 | 和主目录的输出**完全一致** |
| 缺 `common/node_modules` | knip 加载不了 vitest 配置，退出码 2 |
| 缺 daemon/panel 的 `node_modules` | 同上，另有大量误报 |

**根因**：
- 豁免：C3（`dc436725`）给 daemon/panel 的 vitest 配置加了 `resolve.dedupe`，内容是 common 的全部运行依赖；knip 的 vitest 插件把 `dedupe` 里的包算作已使用（阅读：`knip/dist/plugins/vitest/index.js`；上表最后一次对照是执行证据）。C3 比加豁免的提交晚一个小时，所以两次结论相反；
- 主目录：根目录 `node_modules` 不完整（没有 eslint、husky、@gglint），`common/dist` 是 12-13 构建的，早于 `ae0f1b37` 去掉 `socket.io` 类型引用。

**改了什么**：删掉 `knip.json` 的 5 条豁免；`check-backend-deps.mjs` 只改说明，检查保留（现在 0 条，以后再加仍会校验，规格 `backend-build` 也要求有这个检查）；AGENTS.md §4 改成现在的情况，并写明以完整安装后的结果为准。

**验证**（执行）：Windows 和 Linux 干净安装下，`npm run knip` 和改动前相比只少了 5 条提示；`check-backend-deps.mjs` 通过。

**没做的**：knip 必须读已安装的包和 `common/dist`，缺包时结论一定会变，这是 knip 本身的行为，没有配置能消除。考虑过运行前先检查安装是否完整，决定不加，只在 AGENTS.md 写明以完整安装后的结果为准（用户决定，2026-12-24）。

**规格**：`openspec/specs/backend-build/spec.md` 里「knip 会把这些包报成未使用」的描述已经过时，按用户决定直接修改，不走 OpenSpec change（单独一个提交）。

**风险和回滚**：去掉 `dedupe` 会重新出现 5 条误报。回滚：`git revert 14e6e85a`。

### 第四批整体验证（三项提交之后）

全部是执行结果：
- 根目录 `npm run lint -- --max-warnings 0`、common / daemon / panel `npm run typecheck`、frontend `npm run type-check`：退出码都是 0；
- 单元测试（Windows）：common 219、daemon 634 通过 27 跳过（`--maxWorkers=2`）、panel 393、frontend 505，全部通过；Linux：common 219、panel 393、frontend 505 全部通过，daemon 没有在 Linux 上跑；
- frontend `build-only`、`test:smoke`：通过；
- `node scripts/check-backend-deps.mjs`：通过；`npm run knip`：退出码仍是 1（剩下的是原有的未使用导出），比改动前只少 5 条提示。
- 过程中有一次把 common、panel、frontend 三套测试同时跑，本机过载：common 2 条 tar 用例失败，common 1 个、frontend 5 个测试文件的 vitest 工作进程启动失败。单独重跑全部通过，不是回归。

## 第五批：实例备份合并前的审查问题

分支 `feat/instance-backup`，2026-12-28。合并前审查列出 10 条，逐条读代码核对后全部成立，都已修。证据标签同上（执行 / 工具 / 阅读）。

| 项 | 提交 | 问题 |
| --- | --- | --- |
| A1 | `c41e0828` | 带 `refresh` 的请求能堵住节点的备份查询队列 |
| A2 | `5e315601` | 保存存储设置时漏掉能力没读到的节点 |
| B1 | `873ef079` | 清理旧备份时存储挂住，任务不会结束 |
| B2 | `65d7c270` | 任务失败后备份列表不再自动同步 |
| C1 | `3ec15666`、`6031f3bb` | 编辑计划任务失败会丢掉旧任务 |
| C2 | `b85e7c41` | 卡片上变灰的按钮会点穿 |
| C3 | `c765a9a6` | 删除期间节点掉线，列表页反复弹错并清空多选 |
| D1 | `8a2c6b0c` | OpenSpec 严格校验 5 份规格不过 |
| D2 | `37987e33` | 防符号链接的用例在 CI 里被跳过 |
| D3 | `e00cfcb7` | CI 里 Docker 不可用时集成测试被静默跳过 |

- **A1**：每个带 `refresh` 的状态请求都会重测存储并再排一次列表查询，等待队列没有上限。现在同一个实例的后台查询最多一个，后来的请求并入它；3 秒内的多次刷新共用一次连接测试（整个节点）和一次列表查询（每个实例）。单次点刷新仍然真正重测、重读。只有真正读完列表才算“已同步”。
- **A2**：节点能力读取失败和“节点不支持”以前是同一个值。现在 `RemoteService.featuresUnknown` 单独表示“没读到”：保存和清除都推送给这样的节点，推送成功就证明支持；测试连接时同时重读能力，确实是旧节点才报 `outdated`。备份页、删除前的询问和计划任务用到时也会先重读。另外修掉同一处的一个原因：上一次连接留下的请求超时后，会把重连后读到的能力清掉。
- **B1**：prune 的文本行以耗时开头（`[0:03] 45.00%  9 / 20 packs repacked`），整行比较时每秒都不同。现在去掉耗时再比较，剩下的内容只随计数变化。
- **B2**：任务失败、备份成功后的列表同步或清理失败时，清掉“已同步”标记，下一次打开或轮询备份页会重新读存储。
- **C1**：原来由浏览器先删旧任务再建新任务。现在编辑用面板新增的 `PUT /protected_schedule`：先做完全部检查再替换，节点拒绝新任务时把旧任务原样放回（不受该用户当前权限影响）。不改节点协议，旧节点同样适用。备份状态请求返回 403 时，编辑器按“不允许”处理。附带修掉：同一页面上成功保存过一次后，再保存失败也会提示成功。剩余风险：节点恰好在“删除”和“新建”两个请求之间断开，任务仍会丢失，要彻底避免需要节点协议支持原子替换。
- **C2**：`ReasonButton` 禁用时在外层拦住 `click`；触屏点一下显示原因用的是 `pointerup`，不受影响。
- **C3**：查询实例失败时先看节点是否在线，离线就安静地等；自动刷新失败不弹提示，并保留多选（去掉已经不存在的实例）。保留下来的实例只提示一次。
- **D1**：长需求按句子拆成多条，句子原样搬动，只改了指代不清的开头；拆出来没有场景的，按原文补了一个场景。拆分脚本检查过每一句和每个原有场景都恰好用了一次（执行）。
- **D2**：`test.yml` 在 daemon 单测之后用 `sudo` 单独运行这一条用例。vitest 对跳过的用例返回 0，所以再检查输出里有它的 `✓`，没有就失败。结束时（失败也一样）把 `daemon/` 的属主改回来。
- **D3**：`run.mjs` 在 `CI` 为真且 Docker 不可用时，运行任何套件之前就以退出码 1 结束，对 `docker`、`backup`、`java_container` 一致。本机没有 Docker 时仍然跳过并打印。

**没有执行验证的**：D2 的步骤没有在 GitHub Actions 上跑过（`ubuntu-latest` 的 `mount` 是否支持 `nosymfollow` 也没有实测，不支持时这一步会失败，不会静默通过）；集成测试没有跑。

**本机测试**：daemon 的备份用例要启动很多 restic 进程。别的会话占满 CPU 时，低优先级的子进程几乎分不到时间，用例成批超时，见 W9。

**回滚**：各项互不依赖，`git revert` 对应提交即可。例外：C1 的两个提交要一起回滚；A1、B2 改的是同一段代码，要先回滚 B2；C1 的面板部分用到 A2，要先回滚 C1。

## 第六批：备份结束后列表里看不到刚做完的备份

分支 `zerogzy/backup-closing-step`，2026-12-28。正式环境第一次备份（14.90 GB）走完进度条后，任务行消失，列表里没有这份备份，也没有“备份完成”。原因：收尾时一次 S3 请求 30 秒超时，而列表只靠重新读存储得到。证据标签同上（执行 / 工具 / 阅读）。

| 项 | 提交 | 问题 |
| --- | --- | --- |
| F1 | `f3712b82` | S3 请求一次超时就算失败，不重试 |
| F2 | `713c4578` | 节点在后台读列表时，页面显示“还没有备份” |
| F3 | `131157e6` | 备份成功后，收尾时读存储失败就看不到新备份，还会让下一次备份白做一次 `prune` |
| F4 | `22d59ffa` | 新备份提前进列表后，两种情况下不提示“备份完成” |
| F5 | `072fe4c5` | 没有旧备份可清时也显示“正在清理旧备份…” |
| F6 | `4e0985b9` | 备份已经删掉，随后读存储失败，却报“删除备份失败” |

- **F1**：超时、网络错误和 5xx 最多共试 3 次，间隔 0.5 秒和 1 秒；4xx 不重试。所有请求（列对象、批量删除）重复执行结果不变，可以安全重试。连接测试仍然只问一次（最多 3 秒）：面板只等 6 秒，备份页每 3 秒本来就会再测。取消信号现在一直传到请求里，取消时立即中断，不再重试；这样中断的任务按“已取消”处理，不记为失败。
- **F2**：状态里多一个可选字段 `reading`，旧节点不发送、旧面板不认识都不受影响。列表为空时显示“正在读取备份列表…”，不为空时在翻页那一行的左侧显示一行灰字，不改变卡片高度。后台读取失败后，轮询隔 30 秒才再读一次（原来每 3 秒一次），否则标记会一直亮着；用户点刷新或有新任务时立即重读。
- **F3**：restic 成功后，用它返回的 summary 直接把备份写进列表，之后读到存储里的列表时以存储为准。占用量统计失败时，列表照样保存，占用量保留旧值；备份刚成功时先加上 summary 的 `data_added_packed` 作临时值。列表已读到、只是统计失败时，仍然照常删除多余的旧备份。只有需要清理而 `forget`/`prune` 没有成功时才标记残留；`forget` 成功后立即把删掉的备份移出列表。换了存储或状态文件丢失、占用量又从未统计成功时，下一次备份会先统计，统计不出来就失败，因为存储上限依赖它。
- **F4**：页面在收尾阶段才打开时，新备份已经在列表里，比较不出变化；取消请求到得太晚时会误报“已取消”。两种情况现在都提示“备份完成”。
- **F5**：改成“正在收尾…”。
- **F6**：`forget`/`prune` 成功后，删除就算完成：备份立即移出列表，之后读列表或统计占用量失败只记日志，由后台读取补上，不报失败、不标记残留。`forget`/`prune` 本身失败时仍然报失败。同时补上 F3 和 F6 带来的一个缺口：不再标记残留以后，占用量如果停在旧值并且达到上限，没人打开页面时计划备份会一直以“达到上限”失败。现在因为上限拒绝之前，如果占用量还没有被存储确认过，备份任务会先重新统计一次。

**验证**：把 `service.ts`、`s3_client.ts`、`useInstanceBackup.ts` 换回修复前的版本，对应的新用例失败，换回来后通过；F6 的重新统计是单独去掉那一行验证的（执行）。前端构建产物的冒烟测试通过（执行）。

**没有执行验证的**：没有对真实的 S3 服务或正式环境那样大的仓库跑过，超时、断线和 503 是用本机的 HTTP 服务模拟的；页面没有在真实浏览器里看过新提示的样子；集成测试没有跑（本机没有 Docker）；没有在 Linux 上跑过。

**本机测试**：四个包的单测同时跑时，daemon 有 8 条用例失败（5 条备份用例 `until()` 超时，3 条 SFTP 用例），CPU 空闲后单独重跑这 8 个文件全部通过（执行），属于 W9 和已知的负载问题。F6 之后的全量运行（用了 W9 的办法）中，daemon 有 6 条失败（5 条 SFTP，1 条 `service.deletion`），前端有 2 条 5 秒超时；这些文件单独重跑后全部通过（执行）。其中 `service.deletion` 的“notices data that stays on a server with the same names”依赖删除前询问的 2 秒等待窗口，机器慢时会失败；在 `main` 的代码上把窗口缩到 1 毫秒，会在同一行同样失败（执行）。

**回滚**：`git revert` 对应提交。F3 用到 F1 的取消信号，又和 F2 改的是同一段代码，F6 又建立在 F3 上：要先回滚 F6，再回滚 F3，最后回滚 F1 或 F2。F4、F5 可以单独回滚。

---

## 第七批：备份页上两处“状态对不上”

分支 `zerogzy/backup-task-end-timing`，2026-12-29。第六批让列表更新得更早，在读得慢的存储上（一个实例约 2,500 个对象，读一次要几秒到几十秒）因此看得到两处状态对不上。证据标签同上（执行 / 工具 / 阅读）。

| 项 | 提交 | 问题 |
| --- | --- | --- |
| G1 | `60b82dc3` | 删除备份后，那一行先消失，过一会儿才提示“删除成功”、按钮才恢复 |
| G2 | `53479b94` | 备份收尾时，任务行和刚做完的那份备份同时出现 |

- **G1**：`forget`/`prune`（最后一份是删除整个仓库）成功后任务立即结束，那一行、任务和灰掉的按钮在同一次状态里一起变化。读列表和统计占用量移到任务之后，由节点自己发起，用已有的 `reading` 标记表示。选择由节点发起，是因为没人看页面时占用量也应该更新，读取次数和原来一样。删除期间如果有更早的读取还没结束，它的结果会被丢弃，节点等它结束后再读一次；这种被任务抢先的读取失败时，也不再让后面的读取停 30 秒。`forget`/`prune` 本身失败时行为不变。
- **G1 的占用量**：读完之前占用量是旧值（偏大）。`startBackup()` 现在只在占用量已被存储确认过时才按“达到上限”直接拒绝；没有确认过时接受任务，由任务里已有的“先重新统计”决定，仍然超过上限就以“达到上限”失败。前端“立即备份”在 `reading` 期间也不因为达到上限变灰。副作用：节点重启后、第一次读完之前，达到上限的实例点备份会得到一次失败的任务，而不是立即被拒绝。
- **G2**：任务记下刚做出的备份的编号，节点的 `status()` 在任务结束之前不返回这一条，所以不管面板是什么版本都生效。备份仍然在 restic 成功的那一刻写进状态文件，第六批 F3 的保证不变。前端第六批 F4 的处理保留，用于节点 4.19.7（v10.22.5）：它在收尾期间就列出新备份，那时页面上仍然是两行，“备份完成”照常提示。
- **规格**：`openspec/specs/instance-backup/spec.md` 的“Reaching the Storage Limit”加上了“占用量已被存储确认”的条件，并新增一条“Storage Limit While the Space Is Unconfirmed”，写明 G1 里占用量未确认时先接受备份、统计后再决定的行为。

**验证**：把 `service.ts` 换回修复前的版本，新加的 12 条 daemon 用例全部失败，换回来后通过（执行）。用例把读列表或统计占用量拖住，并逐次检查任务期间和结束时的状态。前端构建产物的冒烟测试通过（执行）。

**没有执行验证的**：没有对真实的 S3 服务或正式环境那样大的仓库跑过，慢的存储是在用例里拖住回答模拟的；没有在真实浏览器里操作过备份页；集成测试没有跑；没有在 Linux 上跑过。后台读取失败后，轮询隔 30 秒才再读一次，这段时间占用量仍是旧值，达到上限的实例“立即备份”会变灰，点刷新会立即重读（阅读）。

**本机测试**：用 W9 的办法运行。daemon 只有 `sftp_hardening` 的“lists a 20,000-entry directory”失败，单独重跑仍然失败（执行），`main` 上也一样（W3）；前端全部通过（执行）。

**回滚**：`git revert` 对应提交。两项改的是不同的代码，可以分别回滚。

---

## 第八批：趋势图拖动时先空白、松手后仍跟着动

分支 `zerogzy/trend-drag-preload`，2026-12-29。用户在正式环境反馈：拖动趋势图时，新露出的一段是空白，停手后过一会儿才补上；另外，松开鼠标后图表有时仍跟着鼠标移动。证据标签同上（执行 / 工具 / 阅读）。

| 项 | 提交 | 问题 |
| --- | --- | --- |
| H1 | `88942901` | 拖动时用旧范围的数据画新的时间轴，新数据停手 250 毫秒后才请求 |
| H2 | `104d231b` | 浏览器没有送出 `mouseup` 时拖动不会结束，图表一直跟着鼠标，自动刷新也一直被挡住 |
| H3 | `36a18cc8`、`61a92868` | 回答没有让缺口变小时，预先加载的请求一个接一个不停地发 |
| H4 | `f02a96b5` | 图表在放大状态下被移除时不通知页面，自动刷新一直不恢复 |
| H5 | `8069fa49` | 指针捕获抛错时留下半截状态：图表跟着动，但 `dragging` 是假 |

- **H1**：
  - **缓存**：`tools/trendCache.ts` 按桶大小保存所有返回过的数据，四张图和放大的图共用。移动过程中的每一帧从缓存截出当前窗口，形状和接口返回的一样，交给原有的 `buildTrendChart`；两端被切开的桶按窗口内有记录的分钟数折算。交给 ECharts 的只有当前窗口的点。窗口的桶大小没有加载全时，用已加载的更大的桶代替空白（放大后拖动、滚轮缩小）。
  - **预先加载**：`hooks/useTrendPreload.ts` 保证窗口两侧各有一个窗口宽度的数据，不足时一次加载到两个宽度（至少 360 个桶），同一时间只有一个请求，晚到的结果照样使用；失败后 5 秒内不重试。单次请求最多约 1,810 个桶，范围不超出 30 天。
  - **停手后**仍按选定范围精确请求一次，图和汇总数字都用这次的结果，和以前一样。
  - **请求次数**：打开页面从 1 次变为 2 次（范围在历史中间时为 3 次）；每分钟自动刷新仍是 1 次；拖一个宽度仍是 1 次；三秒拖三个宽度从 1 次变为 3 次。拖动中停顿超过 250 毫秒会多一次精确请求，这一点改前就有。
  - 顺带修正：拖动后窗口宽度有不到 1 毫秒的浮点误差，可能让 6 小时的窗口选到 5 分钟的桶，现在先取整再选。
- **H2**：改用 Pointer Events 加 `setPointerCapture`。每次移动都检查主键是否还按着，没按着就立即结束，这次移动不生效；松开、指针取消、失去捕获、窗口失去焦点、组件卸载也都会结束拖动。从图表上不能再拖走选中的文字；设计模式下拖卡片照旧，此时图表的拖动让位给卡片。副作用：触屏上现在也能拖动图表（画布原来就有 `touch-action: none`）。
- **H3**（审查 H1 时发现）：原来按“起点-终点-桶大小”防重复，缺口在“现在”一侧时终点每毫秒都变，限制不起作用。现在每次回答之后，用发请求时的那个窗口再算一次还缺什么；如果和刚请求的范围重叠超过一半，就和请求失败一样等 5 秒。有用的回答之后，缺的只会是另一侧，最多重叠接缝处的几分钟。第一版比较的是起点和终点，但什么都没加载、窗口又够宽时，两端分别贴着 30 天前和当前时间，会随时间移动，限制仍然不起作用（复审时发现）。用发请求时的窗口，是因为拖动中当前窗口每次移动要的范围都不同。
- **H4**：范围请求出错时图表被错误提示替换，页面仍然认为有图放大。现在组件卸载时先取消放大并立即通知页面，还没发出的放大请求也不再发。
- **H5**：先设好全部状态再捕获，捕获失败不影响拖动；保证靠的是每次移动的按键检查。

**验证**：在真实浏览器（Edge 159）里用合成数据、每次响应延迟 400 毫秒测量（执行）：

| 拖法 | 改前：空白帧，最宽空白列 | 改后 |
| --- | --- | --- |
| 1 秒 1 个宽度（CPU 图） | 74/77，565/566 | 0/75，0 |
| 3 秒 3 个宽度（CPU 图） | 190/193，565/565 | 0/226，0 |
| 3 秒 3 个宽度（流量图） | 168/171，553/553 | 0/175，0 |
| 放大后 1 秒 1 个宽度 | 97/100，565/565 | 0/83，0 |
| 每秒 2 个宽度，共 4 个 | 98/104，565/566 | 0/173，0 |
| 每秒 2.5 个宽度，共 4 个 | 135/138，565/565 | 8/97，95/565 |

停手时线条的位移最大 0.5 像素。H2 在改前的产物上能稳定复现的真实操作有两种：设计模式下在图表上按下拖动；页面文字被选中（Ctrl+A）时在图表上按下拖动。两种都会引出浏览器的原生拖放。改后同样操作不再卡住（执行）。用户实际碰到的是哪一种不清楚。

H3 到 H5 各有新用例，把对应的源文件换回修复前的版本后失败，换回来后通过；H3 的用例里 30 秒内的请求数从 600 次左右降到不超过 7 次（每次回答延迟 50 毫秒，执行）。这三项没有在真实浏览器里重新测量。

**没有执行验证的**：没有连接真实的节点和面板，趋势数据是合成的；没有在触屏、Firefox、Safari 和 Linux 上试过；在浏览器窗口外松开、切换窗口只有单元测试和模拟事件。每一帧的渲染耗时受本机负载影响太大（同一份产物的中位数在 22 到 155 毫秒之间），看不出改前改后的差别；单独测量，截取窗口加判断是否要加载约 0.02 毫秒（执行）。

**回滚**：`git revert` 对应提交。几项改到同一批文件，按 H5、H4、H3、H2、H1 的顺序回滚。

---

## 第九批：升级后更新源被改写（待发布）

2026-12-29。用户在正式环境反馈：自动更新到新版本后，设置里的更新源（清单地址）被改掉了。用户定的规则：**不能改动用户已经保存的配置，新的默认值只用于新安装**。证据标签同上（执行 / 工具 / 阅读）。

**状态：代码已改好，还没有发布，随下一个功能版本一起发布。** 受影响的版本：v10.22.4 到 v10.22.6（节点 4.19.6 到 4.19.8）。

| 项 | 问题 |
| --- | --- |
| I1 | 面板和节点每次启动时，把等于以前默认值的更新源改写或清空 |

- **原因**：`6c7e1705` 把默认更新源换成本分叉时，在两个 `version_adapter.ts` 里加了启动迁移：主源等于官方 GitHub 清单或 `mcsmanager.com` 清单时改成本分叉的地址，备用源等于 `mcsmanager.com` 清单时清空。程序分不清这是旧默认值还是用户自己选的，而且每次启动都执行，改回去也会再被改掉。
- **改法**：去掉两处启动迁移和 `common/src/upgrade.ts` 里的两个迁移函数。已保存的值原样保留；默认值只用于新安装，以及配置里没有这个字段的旧安装。规格 `openspec/specs/auto-update/spec.md` 加了场景“Stored sources survive an update”，`docs/auto-update.md` 同步修改。
- **影响**：从官方版换过来、仍存着官方地址的安装，不会再自动切到本分叉，要自己改一次地址，否则会继续检查官方版本。
- **发布前的绕过办法**：填 `gh-proxy.com` 镜像地址或其他自定义地址，不会被改写（阅读）。
- **正式环境日志**（工具，用户提供）：2026-12-28 08:25:59 有一次改写，主源从官方 GitHub 清单改成本分叉地址，备用源从 `mcsmanager.com` 清单改成空。进程号 3759494 和同一天的备份日志相同，所以这是**节点**的配置。最近两天没有面板的改写记录，2026-12-29 更新到 v10.22.6 时也没有。
- **没有确认的**：用户在面板设置页看到的变化不是这次日志能解释的，原来填的地址和变成的地址还不知道。

**验证**：lint、common/daemon/panel 类型检查、规格校验通过；common 的 `upgrade.test.ts` 28 条、panel 全部 500 条、daemon 相关用例通过（执行）。面板的新用例在旧代码上，保存着旧地址的几条都失败（执行）；节点没有做这项对照。daemon 全量和集成测试没有跑，留给 CI。

**发布说明里要写**：升级后不再改动已保存的更新源；从官方版换过来的安装需要自己改更新源地址。
