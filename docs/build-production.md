# 生产构建与部署

本文档已整合为**仓库内的 Agent Skill**（随仓库一起分发，所有支持该标准的 AI 工具共用）。**唯一权威来源**为：

→ [`.agents/skills/mcsmanager-build/SKILL.md`](../.agents/skills/mcsmanager-build/SKILL.md)

内容涵盖：`build.bat` / `build.sh` 构建流水线（`BUNDLE=1`）的详细说明、产物目录结构、`daemon/lib` 外部二进制文件、构建/部署/运行命令、成对数据迁移、敏感文件清单、部署后验证清单以及常见问题。

运行时数据目录里需要知道的文件（详见上述 skill 的 §6）：

- `daemon/data/InstanceTrend/trend.db`：Docker 实例每分钟一行的资源历史（SQLite，Node 内置 `node:sqlite`），保留 30 天，删除实例时一并删除；每个 Docker 实例满 30 天约 6 MB，不含敏感信息。
- `web/data/layout_migrations.json`：已执行过的一次性布局迁移的 id（例如给数据监控页补上“实例趋势”卡片），保存布局时全部标记为已执行，删掉的卡片不会再被加回来。
- `daemon/data/BackupStorage/storage.json`：备份存储的地址和密钥，**敏感**；面板端保存在 `web/data/SystemConfig/config.json`，同样敏感。
- `daemon/data/InstanceBackup/<实例 ID>.json`：每个实例的备份设置、列表缓存和“恢复未完成”标记，不要单独删除；`daemon/data/BackupCache/`：restic 缓存，停止节点后可以删除。

实例备份需要 `daemon/lib/restic_<系统>_<架构>`，发布包里已带；缺失时节点启动后会自动下载。使用和手工恢复见 [`backup.md`](backup.md)。

隐藏宿主机硬件需要 `daemon/lib/hide_hardware_linux_x64`（只有 Linux x64），Linux 发布包里已带；缺失时节点启动后会自动下载。源码在 `daemon/native/hide-hardware/`，版本和哈希记录在 `daemon/src/service/hide_hardware/component_release.json`，说明见 [`hide-host-hardware.md`](hide-host-hardware.md)。

依赖与产物检查：`common` 的运行时依赖必须在 daemon、panel 的 `dependencies` 里用相同范围声明（webpack 只从应用自己的 `node_modules` 解析 `common/src` 的 import）。在仓库根目录运行 `node scripts/check-backend-deps.mjs` 检查范围；`build.sh` 之后运行 `node scripts/check-backend-deps.mjs --bundle`，确认 `production-code/daemon/app.js` 和 `production-code/web/app.js` 里没有来自 `common/node_modules` 的模块（其余重复的包只列出，不算失败；CI 的 test job 也会运行）。

当你提到"构建 / 编译 / 打包 / 部署到生产环境 / Build"等关键词时，支持 Agent Skills 的 AI 工具（包括 opencode、Claude Code 等）会自动调用 `mcsmanager-build` skill；你也可以直接阅读上述文件。opencode 会沿项目路径自动发现 `.agents/skills/`（无需额外配置）。
