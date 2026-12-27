# 后端集成测试框架（`common/test/integration/`）

本文是集成测试框架的 API 和用法参考，修改或新增集成套件前先读。内容以当前代码为准；`docs/integration-test-coverage-2026-09-30.md` 是 2026-09-30 的历史快照，其中的套件清单和用例数已过时。

## 1. 它测什么

启动**真实的** daemon + panel 进程（把仓库里构建好的 `production/app.js` 复制到临时目录再运行，见 3.1 节），通过真实的 HTTP 和 socket.io 驱动整个后端，不使用任何 mock。它是权威的后端集成测试层；daemon 包里保留的两个真实磁盘/进程套件是它在 daemon 侧的底层补充。

## 2. 运行

```bash
# 前置：准备运行依赖（见 2.1），然后在 common/ 下：
npm run test:integration:build    # 用 BUNDLE=1 构建 common → panel → daemon，再运行全部套件
npm run test:integration          # 已经构建过时，只运行全部套件
node test/integration/build.mjs   # 只构建（BUNDLE=1），不运行
```

`test/integration/build.mjs` 自己给子进程设置 `BUNDLE=1`，在 bash、PowerShell、cmd 下用法一样，不需要先手动设环境变量。

**要用 `BUNDLE=1` 构建。** 发布包（`build.sh` / `build.bat`）就是 `BUNDLE=1` 构建：所有 npm 包和语言包打进一个 `app.js`，不带 `node_modules`。CI 的集成测试也用 `BUNDLE=1` 构建（`.github/workflows/test.yml` 的 "Build panel and daemon (integration prerequisite)" 一步），这样测到的就是用户实际运行的产物，能发现只在打包后才出现的问题（动态 `require` 没打进包、语言包漏了、`.node` 原生模块的退回处理、依赖按 `__dirname` 找文件等）。

不设 `BUNDLE` 的普通构建跑不了集成测试：它运行时要从 `node_modules` 加载依赖，而测试把 `app.js` 复制到没有 `node_modules` 的临时目录运行。`bootRuntime()` 启动前会检查两个 `app.js`，发现还在 `require` npm 包（`bufferutil`、`utf-8-validate`、`cpu-features` 这三个可选原生加速包除外）就直接报错并给出构建命令。打包构建比普通构建慢一些（本机实测 panel 约 21s → 39s，daemon 约 21s → 30s）。

运行单个套件（在 `common/` 下）：

```bash
node node_modules/vitest/vitest.mjs run --config test/integration/vitest.config.mts test/integration/suites/auth.test.ts
```

### 2.1 前置条件（`run.mjs` 启动时检查，缺一项就退出并打印提示）

| 路径 | 来源 |
| --- | --- |
| `panel/production/app.js` | `cd common && node test/integration/build.mjs`（等同于 `BUNDLE=1` 下 `cd panel && npm run build`） |
| `daemon/production/app.js` | 同上（等同于 `BUNDLE=1` 下 `cd daemon && npm run build`） |
| `daemon/lib/pty_<os>_<arch>`、`daemon/lib/file_zip_<os>_<arch>` | `install-dependents.sh`，或 CI 里 `wget --input-file=lib-urls.txt` |
| `panel/data/market_cache.json` | 复制 `common/test/integration/fixtures/market_cache.json`（CI 就是这么做的） |

`run.mjs` 只检查文件在不在；`app.js` 是不是 `BUNDLE=1` 构建的，由 `bootRuntime()` 在每个套件启动时检查（见上）。

### 2.2 环境限制

- 端口固定：panel `127.0.0.1:23333`，daemon `127.0.0.1:24444`，`sftp` 套件还会让 daemon 监听 SFTP 端口 `24446`。同一台机器上已部署的面板必须先停掉，两个集成测试也不能同时跑（远程测试服务器上用 `flock /tmp/mcsm-integration.lock` 互斥）。
- `docker` 和 `backup` 套件只在 Linux + 可用的 `docker info` 时运行；否则 `run.mjs` 直接跳过这两个套件，套件内部也用 `dockerIt = dockerOk ? it : it.skip` 显式标记跳过。环境变量 `CI` 为真时（GitHub Actions 总是设置）不允许跳过：Docker 不可用，`run.mjs` 在运行任何套件之前就以退出码 1 结束。
- `run.mjs` 遇到第一个失败的套件就停止，后面的套件不再运行。

## 3. 架构

```
common/test/integration/
  run.mjs            # 顺序运行器：前置检查 → 按 SUITES 顺序每个套件起一次 vitest
  vitest.config.mts   # root=common/，globalSetup，testTimeout/hookTimeout 180s
  globalSetup.ts     # setup: bootRuntime()；teardown: stopRuntime()
  lib/               # 测试辅助函数，统一从 lib/index.ts 导出
  suites/*.test.ts   # 套件
  fixtures/          # test.mjs（交互式实例程序）、test-zipfile.zip、market_cache.json
```

### 3.1 每个套件一套全新的 daemon + panel

`run.mjs` 对 `SUITES` 里的每个文件单独调用一次 vitest。每次调用时：

1. `globalSetup.setup()`（vitest 主进程）调用 `bootRuntime()`：
   - 检查 `panel/production/app.js`、`daemon/production/app.js` 是 `BUNDLE=1` 构建，并检查 `os.tmpdir()` 及其各级父目录里没有 `node_modules`，任一项不满足就报错，不建临时目录。
   - 建临时目录 `os.tmpdir()/mcsm-it-XXXX/{daemon,panel}`，把两个 `app.js`（连同 `app.js.map`）、`daemon/lib` 和 `market_cache.json` 复制进去（MCSManager 的数据和 lib 路径都相对 `process.cwd()`；panel 通过 `../daemon/data/Config/global.json` 自动发现同级 daemon，所以这个目录结构不能改）。
   - daemon 和 panel 都从临时目录里的 `app.js` 启动，和发布包一样找不到任何 `node_modules`：可选原生加速包（`bufferutil`、`utf-8-validate`、`cpu-features`、ssh2 的 `sshcrypto.node`）加载失败，走纯 JS 路径。如果从仓库路径启动，Node 会向上找到 `panel/node_modules`、`daemon/node_modules`，加载到那里碰巧装上的原生模块（例如 Linux CI 上编译成功的 `cpu-features`），测到的就不是用户实际跑的路径。日志里的 `[bootstrap] running the copied app.js from ...` 一行表示用的是复制后的 `app.js`。
   - 启动 daemon，等 `data/Config/global.json` 出现，再等 5 秒。
   - 生成随机测试密钥，用 `--unsafe-integration-test-mode=<key>` 启动 panel，轮询 `/api/auth/status` 直到 200。
   - 从 `/api/service/remote_services_list` 拿到本机 daemon 的 id。
   - 打开 `allowUsePreset`（普通用户的快速安装/重装依赖它）。
   - 把运行时信息写进 `.runtime.json`。
2. 测试文件在 fork 出的 worker 里运行，`world` 在 import 时读取 `.runtime.json`，拿到 key、地址、daemonId。
3. `globalSetup.teardown()` 调用 `stopRuntime()`：写出 findings → 尽力删除测试实例和测试用户 → 按进程组杀掉 panel 和 daemon → 把 `daemon.log`、`panel.log` 复制到 `.last-run/` → 删除临时目录和 `.runtime.json`。

因此：**套件之间不共享任何状态**，每个套件必须自己准备用户和实例；同一个套件内的 `it` 按顺序执行，共享同一个 `world`。

### 3.2 测试密钥能做什么、不能做什么（关键）

panel 以 `--unsafe-integration-test-mode=<key>` 启动后，请求头 `x-request-api-key: <key>` 会**只**绕过 panel 的 `permission` 中间件，相当于管理员调用（实现：`panel/src/app/utils/integration_test_mode.ts`）。实例和文件的访问闸门仍然读取 `ctx.session.uuid`，所以用 key 访问实例/文件接口会得到 403/500。key 也不经过 `preCheckMiddleware`（`panel/src/app/middleware/precheck.ts`），发往 panel 的 multipart 请求只要不是管理员会话就会被拒绝，所以上传一律先向 panel 申请 passport，再直传 daemon（见 4.3）。要测“某个用户能不能操作某个实例”，必须用真实登录拿到的 cookie + token（见 `ensureUser`、`ensureOwner`）。

## 4. `lib/` API

所有函数都从 `../lib` 导入（`lib/index.ts` 汇总导出）。

### 4.1 `world.ts`：共享状态和发现记录

| 导出 | 说明 |
| --- | --- |
| `world` | 当前套件的状态：`key`、`panelUrl`、`daemonHttpUrl`、`daemonId`、`workDir`、`admin`/`u1`/`u2`（`name`、`pass`、`uuid`、`cookie`、`token`）、`instance`（`uuid`、`name`） |
| `saveState()` / `loadState()` | 把 `world` 写进 / 读回 `.runtime.json` |
| `addFinding({ id, step, severity, title, detail, evidence? })` | 记录“设计层面的模糊点”（`severity`: `info` / `warn` / `vuln`），按 `id` 去重并立即写入 `FINDINGS.json`。它**不是**产品缺陷的修复清单，也不会让测试失败 |
| `writeFindings()` | 由 `FINDINGS.json` 重新生成 `FINDINGS.html`（`stopRuntime` 会自动调用） |
| `REPO`、`RUNTIME_FILE` | 仓库根目录、`.runtime.json` 的路径 |

默认测试账号：`test_admin` / `test_user1` / `test_user2`。

### 4.2 `http.ts`：请求和登录

| 导出 | 说明 |
| --- | --- |
| `requestPanel({ method, path, key?, cookie?, token?, query?, body?, timeout?, headers? })` | 请求 `{panelUrl}/api{path}`，返回 `RawRes`。传 `key` 走测试密钥，传 `cookie`/`token` 走真实会话。遇到 panel 的限速冷却（500 + “cooldown”）会自动重试，最多 10 次 |
| `RawRes` | `{ status, data, httpStatus, raw }`：`status`/`data` 是解开 panel `{status,data,time}` 包装后的值，`httpStatus` 是真实 HTTP 状态码 |
| `unwrap(res)` | 解开 panel 响应包装 |
| `login(user, pass)` | `POST /api/auth/login`，返回 `{ ok, token, cookie, httpStatus, raw }` |
| `loginSessionRetry(role)` | 给 `world[role]` 登录并保存 cookie/token，失败重试 |
| `createUser(name, pass, permission, key)` | 用 key 创建用户，返回 `{ uuid }` |
| `ensureUser(role, key)` | 确保 `world[role]` 存在（不存在就创建），再登录拿新会话，返回 uuid |
| `ensureOwner("u1" \| "u2", key)` | 在 `ensureUser` 基础上把 `world.instance` 分配给该用户，并通过 `/auth/overview` 确认分配生效 |

panel 的用户存储在连续创建用户后可能短暂读不到数据（约 1～2 秒自愈），`ensureUser`、`ensureOwner`、`setUserInstances` 都内置了轮询和重试，新代码应复用它们，不要自己裸调 `POST /auth`。

### 4.3 `files.ts`：文件操作和上传下载

面向 panel 的文件接口，每个函数都显式传入调用者的会话 `(daemonId, uuid, cookie, token, ...)`：`listFiles`、`mkdirP`、`moveFile`、`copyFile`、`editFile`、`readFileText`、`deleteFiles`、`decompress`。

直连 daemon 的上传下载（先向 panel 申请 passport，再拿 passport 访问 daemon）：

| 导出 | 说明 |
| --- | --- |
| `getUploadPassport(daemonId, uuid, cookie, token, uploadDir)` / `getDownloadPassport(..., fileName)` | 返回 `{ password, addr, remoteMappings }` |
| `uploadToDaemon(passport, localPath, fileName, { unzip })` | 一次性 multipart 上传 |
| `uploadFileChunked({...})` | 分片上传（`/upload-new` + `/upload-piece`） |
| `downloadFromDaemon(passport, ...)` | 下载 |

### 4.4 `socket.ts`：实例终端流

| 导出 | 说明 |
| --- | --- |
| `createStream(addr, prefix, password)` | 用 `POST /api/protected_instance/stream_channel` 拿到的 passport 直连 socket.io，完成 `stream/auth`。返回 `{ ready, stdout, send(command), write(input), disconnect() }` |
| `waitForOutput(stream, pred, timeout?)` | 等待 stdout 中出现满足条件的文本 |
| `collectText(stream)` | 拼接已收到的全部输出 |

### 4.5 其他模块

| 模块 | 导出 |
| --- | --- |
| `util.ts` | `waitFor(fn, { timeout, interval, msg })`（轮询直到返回真值，超时抛出带 `msg` 的错误）、`sleep(ms)`、`buildZip(out, entries, method)`（无依赖 zip 生成，条目名可含 `../`，用于 zip-slip 测试）、`buildZipSystem(out, entries)`（优先用系统 `zip`） |
| `settings.ts` | `setDataPlane("direct" \| "proxy")`、`getDataPlane()`：切换/读取数据通道模式（新装默认 `proxy`） |
| `users.ts` | `setUserInstances(key, userUuid, instances)`：设置用户拥有的实例列表（传 `[]` 撤销全部）并确认生效 |
| `security.ts` | security_* 套件共用：`setupSecurityWorld()`（建 admin/u1/u2、把 admin 提升为权限 10、建主实例分配给 u1、上传 `test.mjs`）、`createInstance(nickname, extra)`、`deleteInstance(uuid)`、`assignToU1(uuids)`、`getStatusOf(uuid)`、`openOf` / `stopOf` / `commandTo` / `outputlogOf`、`setSetting(config)`、`searchUser(name)`、`readUserFile(uuid)`；会话简写 `di()`、`u1()`、`u2()`、`adm()`；常量 `STOPPED = 0`、`RUNNING = 3`、`FIXTURE`（`fixtures/test.mjs` 的路径） |
| `bootstrap.ts` / `process.ts` | `bootRuntime` / `stopRuntime`、`spawnApp` / `groupKill`，由 `globalSetup.ts` 使用，套件一般不直接调用；需要自己重启 panel 或 daemon 的套件用 `appPath(world.workDir, "panel" \| "daemon")` 拿到临时目录里的 `app.js` 路径（见 `appearance.test.ts`） |

### 4.6 `fixtures/test.mjs`：实例里跑的程序

只用 Node 内置模块的交互式程序，实例的启动命令一般是 `node test.mjs`（先用上传接口放进实例目录）。行协议：启动时输出 `READY:<pid>`；`echo <text>` → `ECHO:<text>`；`pid` → `PID:<pid>`；`sum <a> <b>` → `SUM:<a+b>`；`sleep <ms>` → `SLEEPING:` / `SLEPT:`；`exit` → `BYE` 后退出（常用作停止命令）；其他输入 → `ERR:unknown command:...`。运行期间每 200ms 向 `heartbeat.txt` 追加一行，用于判断进程是否真的还活着。

## 5. 新增一个套件

1. 新建 `suites/<name>.test.ts`，从 `../lib` 导入需要的函数。
2. 第一个 `it` 负责准备本套件需要的用户和实例（套件之间不共享状态）。security 类套件直接调用 `setupSecurityWorld()`；其他套件参考 `instance.test.ts` 用 `ensureUser` / `ensureOwner`。
3. **把名字加进 `run.mjs` 的 `SUITES` 数组**，否则 `npm run test:integration` 不会运行它（`_smoke.test.ts` 就不在列表里，只能单独运行）。有破坏性副作用的放在后面，例如 `security_auth` 的登录封禁块会把 127.0.0.1 封 10 分钟，必须放在该套件最后。
4. 权限类断言用真实会话（cookie + token），只在需要管理员身份做准备工作时用 `key`（见 3.2）。
5. 等待异步状态用 `waitFor`，不要写固定的 `sleep`。
6. 发现“行为合理但规则不明确”的地方，用 `addFinding` 记录，不要为此让测试失败。
7. 运行 `cd common && npm run test:integration`，确认新套件和已有套件都通过；改了套件清单时同步更新第 6 节。

## 6. 当前套件

`run.mjs` 的运行顺序。用例数来自 2026-12-07 在远程测试服务器（Linux + Docker，Node 26）上的完整运行，合计 180 通过、1 跳过；`sftp` 套件是之后加的，它的用例数来自 2026-12-16 在远程测试服务器上单独运行该套件的结果，不在这个合计里。2026-12-26 加入 `backup` 后的完整运行：19 个套件，242 通过、1 跳过，约 17 分钟（同时在构建镜像），其中 `backup` 单独约 1 分 45 秒。

| 套件 | 用例 | 覆盖内容 |
| --- | --- | --- |
| `auth` | 16 | 安装状态机；登录、token、伪造；API key 开关；测试密钥只绕过 panel 权限；参数校验 |
| `user` | 17 | 管理员建用户（拒绝重名、弱密码）；普通用户越权一律 403；用户搜索结果脱敏；u2 不能操作 u1 的实例；普通用户不能自助快速安装 |
| `instance` | 16 | 实例生命周期和配置项（不需要外网） |
| `instance_trend` | 9 | 实例资源历史：管理员可读；普通用户按“允许普通用户查看”开关决定 403/200，非所有者一律 403；合并实例列表只给管理员；删除实例同时删除历史（直接往 daemon 的 `trend.db` 写行再验证）。2026-12-11 新增，本机验证通过 |
| `files` | 14 + 1 跳过 | 文件增删改查、压缩解压、上传下载、路径穿越；跳过的是需要外网的 `download_from_url` 占位用例 |
| `sftp` | 17 | SFTP（每个用户一个长期密码）：节点地址未设置时的专用错误、地址带端口被拒绝；开关关闭时普通用户被拒；生成密码后用户数据只存哈希，用真实 SFTP 客户端（`daemon/node_modules` 里的 ssh2）列目录、上传、下载、续传、改名、删除；`../` 越界、shell/exec、错误密码和公钥登录被拒；同一密码用第二个实例的账号也能登录；修改面板密码不影响 SFTP 密码；重置和停用会断开旧会话并拒绝旧密码；取消分配实例、关闭开关时会话被断开而管理员不受影响；管理员封禁用户的请求返回时该用户的会话已被断开；会话摘要和密码变更写入操作日志且不含密码和哈希 |
| `streams` | 9 | 多个 socket 同时接入实例 I/O：广播、注入、认证、停止 |
| `dataplane` | 8 | `direct` 和 `proxy` 两种数据通道下的上传、下载、终端 |
| `proxy_advanced` | 13 | `proxy` 模式的渗透、功能和性能测试 |
| `security_user` | 22 | 提权、权限状态、输入边界、越权矩阵 |
| `security_instance` | 7 | 启停命令注入（命令不能经过 shell） |
| `security_files` | 11 | 文件/上传/下载加固、SSRF |
| `security_sso_redirect` | 6 | SSO 的 `redirect_uri` 不能取自不可信的请求头；回调固定使用授权时的 `redirect_uri` |
| `security_auth` | 17 | API key、2FA、限速、登录封禁（破坏性，放在最后） |
| `java_container` | 18 | 切换 Docker 实例 Java 环境的鉴权和校验；镜像和容器部分需要 Linux + Docker |
| `docker` | 6 | 真实 Docker 实例生命周期（仅 Linux + Docker） |
| `backup` | 19 | 实例备份，存储是固定版本的 rustfs 容器（仅 Linux + Docker）：存储配置和连接测试、备份、浏览、整份和部分恢复、排除、保留份数、权限；用 `docker pause` 模拟存储断开；备份和恢复途中 `SIGKILL` daemon 再重启；按 `docs/backup.md` 手工恢复；删除实例；密钥不进日志和命令行 |

`_smoke.test.ts`（3 个用例）验证框架本身（启动、真实登录、daemon 密钥不进日志文件），不在 `SUITES` 里，需要时单独运行。

## 7. 排查失败

- `common/test/integration/.last-run/` 保存最近一次运行的 `daemon.log`、`panel.log` 和 `info.json`（临时目录在 teardown 时已删除）。
- `FINDINGS.html` / `FINDINGS.json`：本次完整运行记录的发现。`run.mjs` 每次完整运行前会清空它们。
- 以上文件和 `.runtime.json` 都在 `.gitignore` 里，不会被提交。
- 上一次运行崩溃、没有走 teardown 时，可能残留 `.runtime.json` 和占用 23333/24444 的进程，先清理再重跑。
