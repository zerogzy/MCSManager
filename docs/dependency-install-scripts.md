# 依赖安装脚本策略（allowScripts）

本仓库的每次 npm 安装都**不运行任何第三方依赖的安装脚本**（`preinstall` / `install` / `postinstall`，以及 npm 对带 `binding.gyp` 的包隐式补上的 `node-gyp rebuild`）。每个带安装脚本的依赖都在它所在包的 `package.json#allowScripts` 里登记了"允许"或"拒绝"，理由记录在本文；没登记过的安装脚本会让安装直接失败。

规格见 `openspec/specs/dependency-install-policy/spec.md`。

## 为什么要这样做

Node 26 自带的 npm 11.21.3 对 `allowScripts` 没覆盖到的依赖**照常运行它的安装脚本**，只在安装结束时打印一句 `npm warn install-scripts ... not yet covered by allowScripts`。也就是说，新依赖带进来的任何安装脚本都会在开发机、CI、Docker 构建里悄悄执行。登记 + 严格模式之后：

- 登记为 `false` 的依赖：脚本永远不运行（所有版本）。
- 登记为 `name@x.y.z: true` 的依赖：只有这个版本的脚本运行，升级后必须重新审查。
- 没登记的依赖：`npm install` / `npm ci` 以 `ESTRICTALLOWSCRIPTS` 失败，在任何脚本运行之前就停下。

## 机制

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 登记表 | 各包自己的 `package.json` 的 `allowScripts` | npm 只读当前包（最近一个含 `package.json` 的目录）的这个字段；各包互相独立安装，所以各自登记 |
| 严格模式 | 各包目录下的 `.npmrc`：`strict-allow-scripts=true` | npm 只读当前包目录下的 `.npmrc`，不会向上找根目录的，所以根目录、`common`、`daemon`、`panel`、`frontend`、`scripts` 各有一份 |
| Docker 运行阶段 | `dockerfile/*.dockerfile` 的运行阶段不安装依赖 | build.sh 用 `BUNDLE=1` 把所有依赖打进 `app.js`，镜像里只运行它，不需要 `node_modules`；复制过去的 `package.json` 只供运行时读取版本信息，没有任何 `npm install` / `npm ci` |

在任意包目录运行 `npm config ls` 可以看到 `"project" config from <该目录>\.npmrc` 和 `strict-allow-scripts = true`。

## 当前登记（2026-12-23 审查）

全部为拒绝。原则：只有在某个受支持的环境里**正确运行必须依赖**这个脚本时才允许；目前没有任何一个符合。

| 依赖 | 版本 | 所在包 | 脚本做什么 | 拒绝的理由 |
| --- | --- | --- | --- | --- |
| ssh2 | 1.16.0 | daemon | 用 node-gyp 编译 `sshcrypto.node`（基于 nan 的 C++ 加密实现），失败时吞掉错误 | 在 Node 26 上本来就编译失败（nan 2.22.2 用到的 V8 API 已被移除），开发、CI、打包产物都走 Node crypto + 纯 JS。拒绝能保证将来即使能编译，开发/CI 也不会悄悄和打包产物（`app.js` 旁边永远没有这个 `.node`）走不同的加密路径；安装也不再需要 Python 和 C++ 工具链 |
| cpu-features | 0.0.10 | daemon（ssh2 的可选依赖） | 编译 CPU 特性检测模块，ssh2 只用它来排默认加密算法顺序 | 同 ssh2。不编译时它在加载时抛错，ssh2 的 `try/catch` 接住，行为与现在一致。注意它不出现在默认模式的安装提醒里（编译失败后被 npm 删掉了），但严格模式会拦它 |
| protobufjs | 7.6.6 | daemon | 检查父包对 protobufjs 的版本前缀并打印建议 | 只是提示；它读的路径错了一层，实际直接返回，是空操作 |
| @parcel/watcher | 2.6.0 | frontend（dev，来自 sass） | 只有 `npm install --build-from-source` 时才用 node-gyp 编译，否则直接退出 | 我们从不使用该参数，二进制来自预编译的平台包；只有 sass 的 watch 模式用到它。`npm install-scripts ls` 里显示的 `node-gyp rebuild` 是 npm 合成的标签，真实脚本是 `node scripts/build-from-source.js` |
| esbuild | 0.28.2 | frontend（dev，来自 vite） | 找不到平台包时联网下载兜底；非 Windows 上把二进制硬链接到 `bin/esbuild`；运行 `--version` 校验 | vite 用的是 esbuild 的 JS API，它自己定位平台包里的二进制，不依赖这个脚本；项目不调用 esbuild 命令行。拒绝后安装不联网、不改写 `node_modules`。平台包缺失时会在构建时明确报错 |
| vue-demi | 0.14.5（3 份，嵌套在 @vueuse/core、@vueuse/shared、pinia 下） | frontend | 按装的 Vue 版本把 `lib/v2`、`v2.7` 或 `v3` 的文件复制成 `lib/index.*` | 发布包里的 `lib/index.*` 与 `lib/v3/index.*` 逐字节相同，对 Vue 3 是空操作 |
| core-js | 3.32.0 | frontend | 打印捐助横幅，并往系统临时目录写 `core-js-banners` 文件 | 只是广告，还会在项目外写文件 |
| fsevents | 2.3.3 | common、daemon、panel、frontend（只在 macOS 上安装） | registry 元数据里写着 `install: node-gyp rebuild`，但包里既没有这个脚本也没有 `binding.gyp`，带的是预编译的 `fsevents.node` | 在 macOS 上允许或拒绝都不会执行任何东西；登记只是为了让 macOS 上的严格模式不拦它 |

根目录和 `scripts/` 在任何平台上都没有带安装脚本的依赖，所以没有 `allowScripts` 字段，只有严格模式的 `.npmrc`。

## 新增或升级依赖时

1. 正常 `npm install <pkg>`。如果失败并出现 `ESTRICTALLOWSCRIPTS`，说明新依赖（或它的传递依赖）带安装脚本，先审查，不要绕过。
2. 审查：读 `node_modules/<pkg>/package.json` 的 `scripts` 和脚本源码，判断它做什么、不跑会怎样（开发、CI、`BUNDLE=1` 打包产物三种场景都要考虑；打包产物运行时没有 `node_modules`）。安装失败时包还没落到磁盘上，用下一步的临时安装把它放上去再读。
3. 登记（在**该包自己的目录**里运行，这个命令不认 workspaces）：

   ```bash
   # 临时把依赖放到磁盘上、且不运行任何脚本，只为让下面的命令能匹配到包；不要把它写进任何脚本或工作流
   npm ci --ignore-scripts        # 已经 npm install 过新依赖时，用 npm install --ignore-scripts

   npm install-scripts ls                 # 列出还没登记的
   npm install-scripts deny <pkg>         # 拒绝：写入 "<pkg>": false，对所有版本生效
   npm install-scripts approve <pkg>      # 允许：写入 "<pkg>@x.y.z": true，只对当前版本生效

   npm ci                                 # 严格模式下重新安装，确认通过
   ```

   `approve` / `deny` 只能匹配已经装在 `node_modules` 里的包。只在别的平台安装的包（例如只在 macOS 安装的 `fsevents`）在本机匹配不到，会报 `ENOMATCH`，这时用 `npm pkg set "allowScripts[<pkg>]=false" --json` 写入同样的拒绝条目（键名用方括号，名字里带点或 scope 也不会被拆开）。
4. 在本文的表里补上这一项和理由，与 `package.json` 的改动放在同一个提交里。
5. 跨平台确认（各平台的可选依赖不同）：

   ```bash
   npm ci --strict-allow-scripts --dry-run --os=darwin --cpu=arm64
   npm ci --strict-allow-scripts --dry-run --os=linux --cpu=x64 --libc=musl
   ```

升级一个已允许（锁定版本）的依赖后安装会失败，这是有意的：重新审查新版本的脚本，再运行 `npm install-scripts approve <pkg>` 更新锁定的版本。依赖被移除或改版后，先用 `npm install-scripts prune --dry-run` 查看不再匹配的条目。**不要直接运行 `npm install-scripts prune`**：它只看本机的 `node_modules`，会把只在别的平台安装的条目（例如 Windows/Linux 上的 `fsevents`，提示为 `package not installed`）一起删掉，删掉后 macOS 上的严格安装就会失败。只删掉确实不再需要的条目，用方括号写键名：`npm pkg delete "allowScripts[<pkg>]"` 或 `npm pkg delete "allowScripts[<pkg>@x.y.z]"`（不要用点号写法，`allowScripts.<pkg>@1.2.3` 会把版本号里的点当成路径拆开，写坏 `package.json`），并同步更新本文的表。

## 禁止

- `--dangerously-allow-all-scripts`（以及在任何 `.npmrc` 里设置 `dangerously-allow-all-scripts`）：会绕过整套策略。
- `npm install-scripts approve --all` / `deny --all`：一把放行或拒绝，等于没审查。
- 在提交的安装命令（脚本、`package.json` scripts、工作流、Dockerfile）上加 `--ignore-scripts` 来消掉失败。唯一的例外是 CI `lint` job 的根目录 `npm ci --ignore-scripts`：它跳过的只是根目录自己的 `install`（会装全部子包）和 `prepare`（husky），根目录没有带安装脚本的依赖；根目录的策略由 `test` job 的严格安装负责。
- 手写 `allowScripts` 条目（`fsevents` 这类本机装不上的包用 `npm pkg set` 写，见上文）。
