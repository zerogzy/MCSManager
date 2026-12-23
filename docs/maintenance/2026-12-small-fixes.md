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
