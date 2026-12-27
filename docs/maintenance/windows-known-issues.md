# Windows 已知问题记录

当前阶段只专注 Linux（见 [AGENTS.md §11.1](../../AGENTS.md)）：Windows 特有的问题只在这里登记，不排查、不修。项目仍然支持 Windows，这些问题留到限制解除后再处理。

**遇到 Windows 特有的问题时**：在下面加一条（编号顺延），写清现象、原因（已知的话）、影响、发现日期和来源、状态，然后继续手头的工作。"Windows 特有"指只在 Windows 上出现、Linux（CI 或测试服务器）上没有的失败或行为差异。

证据标签：**执行**是实际运行过的结果；**阅读**是只读了代码或文档得出的判断。

状态的取值：**只记录**（没打算现在处理）、**已规避**（用别的办法绕开了，根因还在）、**设计如此**（行为是有意的，记在这里方便查）。

| 编号 | 问题                                                                | 状态     |
| ---- | ------------------------------------------------------------------- | -------- |
| W1   | daemon 删除文件不再对 EBUSY/EPERM 重试                              | 只记录   |
| W2   | common 的 tar 测试在 Git Bash 下必挂                                | 只记录   |
| W3   | daemon 的 SFTP 测试在本机负载高时成批超时                           | 只记录   |
| W4   | 自动更新覆盖已加载的原生二进制文件会失败                            | 设计如此 |
| W5   | 从 PowerShell 7 调用 Windows PowerShell 5.1 加载不到 `Get-FileHash` | 已规避   |
| W6   | `npm run scan-useless-key` 在 Windows 上内存耗尽崩溃                | 只记录   |
| W7   | `npm run i18n` 后 `git status` 把两个语言文件列为已修改             | 只记录   |
| W8   | 实例备份：被占用的文件会让备份失败，restic 只能强制结束              | 只记录   |

---

## W1 daemon 删除文件不再对 EBUSY/EPERM 重试

- **现象**：文件或目录被别的进程短暂占用时（例如刚退出的进程还没释放句柄、杀毒软件正在扫描），daemon 删除它会立刻失败，而不是稍等后重试。
- **原因**：daemon 在 `unify-backend-typescript` 里从 fs-extra 9 升到 11。fs-extra 9 的 `remove()` 用自带的 rimraf，遇到 `EBUSY`/`ENOTEMPTY`/`EPERM` 最多重试 3 次、间隔递增（阅读：design.md 引用的 9.1.0 `lib/remove/rimraf.js`）；fs-extra 11 改为直接调用 Node 的 `fs.rm(path, { recursive: true, force: true })`，没有传 `maxRetries`，所以不重试（执行：2026-12-24 查看 `daemon/node_modules/fs-extra` 是 11.4.1，`lib/remove/index.js` 就是这一行调用）。Linux 上删除打开中的文件不会报 `EBUSY`，所以这基本只影响 Windows。
- **影响**：调用方要么忽略错误（回调、`.catch`），要么把错误报给用户（文件管理的删除、实例安装和删除），所以表现是更早、可见的失败，用户重试一次通常就好（阅读：design.md D10 的调用点审查）。
- **发现日期和来源**：2026-12-24，[`openspec/changes/archive/2026-12-24-unify-backend-typescript/design.md`](../../openspec/changes/archive/2026-12-24-unify-backend-typescript/design.md) D10「fs-extra 9 → 11 in daemon: call-site review」表格的 `remove`/`removeSync` 一行。
- **状态**：只记录。以后要处理的话，方向是在需要的调用点改用 `fs.promises.rm(p, { recursive: true, force: true, maxRetries: 3 })` 之类带重试的写法。

## W2 common 的 tar 测试在 Git Bash 下必挂

- **现象**：在 Git Bash 里运行 common 的单元测试，`upgrade.test.ts > extractTarGz > interoperates with system tar archives (GNU tar / bsdtar)` 失败，输出 `tar (child): Cannot connect to C: resolve failed`。
- **原因**：Git Bash 的 PATH 上是 GNU tar（`/usr/bin/tar`，1.35），它把 `C:\...` 这样的路径里的 `C:` 当成远程主机名。PowerShell / cmd 下用的是 Windows 自带的 bsdtar（`C:\WINDOWS\system32\tar.exe`），没有这个问题。
- **影响**：只影响在 Git Bash 里跑测试；代码本身没问题。common 的测试要在 PowerShell 里跑（`npm test` 由 npm 交给 cmd 执行脚本，从 PowerShell 启动时也能过）。
- **发现日期和来源**：2026-12-23 knip 清理时发现；`unify-backend-typescript` 的 tasks.md G-unit 也写了「run from PowerShell: its tar cases fail under Git Bash」。2026-12-24 复现（执行）：同一个 worktree 里，Git Bash 下 `npx vitest run src/__test__/upgrade.test.ts` 是 1 失败 35 通过，PowerShell 下 36 个全部通过。
- **状态**：只记录。

## W3 daemon 的 SFTP 测试在本机负载高时成批超时

- **现象**：本机并行跑别的重任务（例如另一个项目的 vitest，约 20 个 node 进程）时，daemon 全量单元测试里有 5~7 条 SFTP 用例超时失败（`unread_output`、`sftp_handler`、`sftp_hardening`、`workspace_fs` 里的几条）；机器空闲时单独重跑全部通过。
- **原因**：这些用例依赖时序和默认超时，CPU 被占满时等不到。Linux 测试服务器上没有出现过。
- **影响**：只影响本机测试结果的判读；不代表代码回归。daemon 测试用 `--maxWorkers=2`，不和别的重任务同时跑；失败时先看有没有别的 node 进程在跑（PowerShell：`Get-CimInstance Win32_Process -Filter "Name='node.exe'"`），空闲后重跑。
- **发现日期和来源**：2026-12-22 本机排查（当时执行：有别的 vitest 在跑时成批失败，空闲时全过）；`unify-backend-typescript` 的 tasks.md G-unit 写了「SFTP cases time out in batches under load; rerun before calling it a regression」。2026-12-24 又出现一次（执行）：另一个项目的 e2e vitest 在跑（7 个 node 进程）时，daemon 全量有 1 条失败（`sftp_hardening.test.ts` 的「lists a 20,000-entry directory completely」）；紧接着单独重跑这个文件又失败 1 条（`HookTimeoutError: Hook timed out in 10000ms`）；之后同样负载下，改动前的代码跑 1 次、改动后的代码跑 2 次，都全部通过；之后的全量（5 个 node 进程）634 通过、27 跳过。
- **状态**：只记录。改成按进度等待、放宽超时的方案提过，没有实施。

## W4 自动更新覆盖已加载的原生二进制文件会失败

- **现象**：Windows 上自动更新时，已经被进程加载的原生二进制文件（`daemon/lib/*.node`、`*.exe`）被系统锁定，覆盖会在中途失败。
- **原因**：Windows 不允许覆盖正在使用的可执行文件和模块；运行中的 `.js` 文件可以覆盖。
- **影响**：更新事务回滚，更新被干净地中止，不会留下升级到一半的安装（阅读）。
- **发现日期和来源**：[`docs/auto-update.md`](../auto-update.md)「Windows 注意事项」一条（2026-12-24 整理时搬来链接）。
- **状态**：设计如此（回滚是有意的处理方式）。

## W5 从 PowerShell 7 调用 Windows PowerShell 5.1 加载不到 `Get-FileHash`

- **现象**：从 PowerShell 7 里启动 `cmd`，再在 bat 里调用 `powershell -Command "... Get-FileHash ..."`（Windows PowerShell 5.1）时，`Get-FileHash` 加载不到，正常文件也被判为哈希不符。
- **原因**：5.1 继承了 PowerShell 7 的 `PSModulePath`，找不到自己的模块。
- **影响**：`install-dependents.bat` 的 PTY 校验原来这么写会误报。已改用 Windows 自带、不依赖 PowerShell 模块的 `certutil -hashfile`。
- **发现日期和来源**：2026-12-24，[2026-12 小修记录第二批 B2](2026-12-small-fixes.md)（执行）。
- **状态**：已规避。

## W6 `npm run scan-useless-key` 在 Windows 上内存耗尽崩溃

- **现象**：在仓库根目录运行 `npm run scan-useless-key`，输出 `Scanned files (...): 61208` 后进程以 `Fatal process out of memory` 崩溃，退出码 3，语言文件没有被改写。
- **原因**（阅读 `scripts/useless-key-scanner.mjs`）：`package.json` 里传的排除参数是 `node_modules/`，脚本用 `path.join` 拼出路径再做 `includes` 判断；Windows 上路径分隔符是 `\`，`node_modules/` 永远匹配不上，于是把各包的 `node_modules` 也扫进来，每 50 个文件开一个 worker 线程，线程太多导致内存耗尽。同样的参数手动改成 `node_modules\` 运行时只扫到 667 个文件，正常结束（执行）。Linux 上分隔符是 `/`，按代码不会有这个问题（阅读，没有在 Linux 上运行）。
- **影响**：Windows 上不能直接用这个 npm 脚本找无用的 key。另外注意这个脚本会改写全部 12 个语言文件（见 [2026-12 小修记录第三批 C2](2026-12-small-fixes.md)），用之前先看清楚。
- **发现日期和来源**：2026-12-24，第三批小修 C2 实测时发现（执行）。
- **状态**：只记录。

## W7 `npm run i18n` 后 `git status` 把两个语言文件列为已修改

- **现象**：没有新文案时运行 `npm run i18n`，`git status` 仍列出 `languages/zh_CN.json`、`en_US.json`，但 `git diff` 是空的。
- **原因**：扫描器总会重写这两个文件，换行符固定是 LF；本机 `core.autocrlf=true`，检出的是 CRLF，文件大小变了。Linux 上没有这个现象（执行）。
- **影响**：只是显示问题，不会提交进内容改动；`git checkout -- languages` 即可恢复。
- **发现日期和来源**：2026-12-24，[第四批小修 D2](2026-12-small-fixes.md)（执行）。
- **状态**：只记录。

## W8 实例备份：被占用的文件会让备份失败，restic 只能强制结束

- **现象**：
  1. 服务器运行时独占打开的文件读不了，备份重试一次后失败，提示“有文件读不了”。
  2. 取消备份或关闭节点时，restic 被直接杀掉，不会像 Linux 上那样先收到 `SIGINT` 再正常退出，存储里会留下锁和未用完的数据。
  3. 节点被强制结束后，下次启动不会清理残留的 restic 进程。
- **原因**：Windows 有强制文件锁；Node 在 Windows 上发送 `SIGINT` 等于直接结束进程；清理残留进程依赖 Linux 的 `/proc`（阅读）。
- **影响**：第 1 条可以先停止实例再备份，或把该文件排除。第 2 条的锁由下一个任务清除，多余数据由下一次备份或删除回收（阅读）。第 3 条的残留进程会自己结束，期间可能和新任务冲突。
- **发现日期和来源**：2026-12-26，[`instance-backup` 设计](../../openspec/changes/archive/2026-12-27-instance-backup/design.md)的 Risks。2026-12-27 在本机用真实的面板、节点和 Windows 版 restic 走通过备份、浏览、恢复、取消和删除（执行，存储是本机模拟的 S3）；以上三条没有在 Windows 上专门复现。
- **状态**：只记录。

## W9 CPU 忙时，备份用例因为低优先级的子进程成批超时

- **现象**：别的程序占用 CPU 时，daemon 的 `service.*.test.ts`、`restic_runner.test.ts` 大量报 `until(): timed out` 或 `Test timed out`。
- **原因**：`restic_runner.ts` 用 `os.setPriority` 把 restic 设为低优先级，Windows 上低优先级的进程这时几乎分不到时间。同一个脚本普通优先级约 1 秒结束，低优先级 15 秒仍没有结束（执行）。
- **影响**：本机的这类失败不代表代码有问题。在仓库外写一个只有 `require("os").setPriority = () => {};` 的文件，用 `NODE_OPTIONS=--require=<该文件>` 运行测试可以避开。实际使用中，CPU 占满的 Windows 节点上备份可能很慢，甚至因为 5 分钟没有进度而失败（阅读，没有复现）。
- **发现日期和来源**：2026-12-28，[第五批小修](2026-12-small-fixes.md)（执行）。
- **状态**：只记录。

---

## 相关记录（不算待处理的问题）

- Docker 相关的集成测试在非 Linux 上按设计跳过（Windows 上没有 Docker socket）：见 [`docs/integration-test-coverage-2026-09-30.md`](../integration-test-coverage-2026-09-30.md) 和 [2026-12 小修记录](2026-12-small-fixes.md)的「整体验证」。
- Windows 上 `fs.chmod` 只切换只读位，测试里涉及 POSIX 权限的断言要按 `process.platform === "win32"` 跳过：见 [`mcsmanager-test` skill](../../.agents/skills/mcsmanager-test/SKILL.md)。
- Windows 不允许删除进程的当前工作目录：`system_storage` 测试残留临时目录的修复（[2026-12 小修记录 L7](2026-12-small-fixes.md)）已经先切回原目录再删除，已修复。
