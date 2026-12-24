---
description: 所有 AI 助手（Claude、Cursor 等）共用的核心项目规则
---

**在对本项目的代码做出任何修改之前，你必须先阅读本文！！！**

**当前阶段有两条开发限制：只专注 Linux、语言只专注中文（zh_CN），见 §11。**

## 1. 核心功能说明

本项目"MCSManager"是一个面向 Minecraft 和 Steam 游戏服务器程序的 Web 管理面板，发布在 GitHub 上。它由三个子项目组成：Web 前端、Web 后端和 Daemon（守护进程）。它支持分布式部署架构，提供多用户、文件管理、环境管理和 Docker 管理等功能。

项目的所有功能都围绕**实例**（`daemon\src\entity\instance\instance.ts`）和**用户**展开。项目只有两种角色，各自拥有不同的权限集合（`panel\src\app\entity\user.ts`）：

### 角色概述

- **管理员**：拥有完全控制权：创建实例、配置实例、创建用户、分配实例，是整个面板的最高权限。
- **普通用户**：权限受限：**只能操作管理员分配给自己的实例**，不得超出管理员允许的范围；必须禁止普通用户以任何方式在宿主机上执行任意命令；文件管理模块也必须禁止在未授权的情况下访问实例工作目录之外的文件。

### 核心功能与权限对照

| 管理员 | 普通用户 | 能力                                                         |
| ------ | -------- | ------------------------------------------------------------ |
| 是     | 否       | 完整地管理、删除和创建实例（基于模板 / Docker 镜像）         |
| 是     | 否       | 配置实例（启动命令、更新命令、高级容器化参数）。例外：普通用户可通过"Java 环境管理"在节点上已有的 Java 镜像之间切换自己实例的镜像，只提交环境名称，由后端解析为具体镜像 |
| 是     | 否       | 普通用户管理，将实例分配给用户                               |
| 是     | 是       | 实例操作：启动、停止、重启、更新、实例终端、发送命令         |
| 是     | 是       | 文件管理：上传、下载、删除、解压、移动、编辑                 |
| 是     | 是       | 配置文件更新：Minecraft、Steam 及其他游戏服务器的配置，安装 Mod/插件 |

> 注意：服务器既可以运行在 Docker 容器内，也可以直接以进程方式运行，其终端可以通过网页访问；上述普通用户的实例操作仅限于分配给他们的实例，且不得超出管理员允许的范围（通过 Docker 容器和文件权限检查等手段来保证）。

因此，当你修改功能或实现需求时，**必须从安全角度仔细思考，确保新的改动不会引入安全或性能问题**。

## 2. 项目结构

- **`panel/`**：Web 后端（Koa）：用户、节点、认证、API。入口 `panel/src/app.ts`，webpack 打包 → `production/app.js`。
- **`daemon/`**：Node 工作进程：实例进程、容器、文件、终端。入口 `daemon/src/app.ts`。
- **`frontend/`**：Vue 3 + Vite 界面。与 panel 通信；部分功能直接与 daemon 通信以减轻负载。
- **`common/`**：作为 `mcsmanager-common` 发布的共享库。panel/daemon 通过 tsconfig `paths`（在根目录 `tsconfig.backend.json` 里）+ webpack `resolve.alias` 把它别名到**源码**（`common/src/index.ts`），所以改动会被直接编译进两个应用，无需发布步骤，但每个应用都必须重新构建才能生效。webpack 只从**正在构建的应用自己的** `node_modules` 解析 `common/src` 里的 import（两个 `webpack.config.js` 里针对 `common/src` 的 rule），这样共享的包在产物里只有一份；daemon/panel 的 vitest 也一样（`vitest.config.mts` 的 `resolve.dedupe`，名单直接读 `common/package.json` 的 `dependencies`），测试和产物用的是同一份依赖。`common/src` 里引用第三方包要用 `import`，不要用 `require()`：`require()` 不经过 vitest 的解析，测试里会落到 `common/node_modules`。`common/package.json` 的每个运行时依赖，daemon 和 panel 都必须在 `dependencies` 里用**完全相同的范围**声明，漏了构建会报 `Module not found`。改了这些依赖后，提交前在仓库根目录运行 `node scripts/check-backend-deps.mjs`（范围检查）；`build.sh` 之后运行 `node scripts/check-backend-deps.mjs --bundle`，检查两个 `app.js` 里没有来自 `common/node_modules` 的模块并列出其余重复的包（CI 的 test job 也会运行）。common 的编译器和类型包只放 `devDependencies`。
- **`languages/`**：位于根目录的 i18n JSON，由三个子项目共用（`@languages` 别名）。文件名使用大写区域（`en_US.json`）；运行时的语言代码是小写的（`en_us`），不要混淆。

## 3. OpenSpec 开发流程（强制）

本仓库中所有非琐碎的开发都要走 **OpenSpec**（规格驱动开发）。流程相关的 skill 位于 `.agents/skills/openspec-*`（与工具无关，所有 AI 工具共用）；产物位于 `openspec/`（`config.yaml`、`specs/`、`changes/`）。**如果任何通用的流程类 skill（头脑风暴、规划、TDD 启动等）与本节冲突，以本节为准。**

**必须遵循 OpenSpec**（propose → implement → archive）：

- 新功能或行为变更（任何模块）
- 跨模块或对外接口的变更（API、实例配置、数据格式、节点/面板协议）
- 改变各组件组合方式的重构性变更

**可豁免**（直接实现即可）：

- 不改变行为约定的 bug 修复
- 不改变行为的纯重构
- 仅涉及测试或文档的改动、依赖升级、单文件的小补丁

**流程：**

1. 还不确定要做什么？先用 [`openspec-explore`](.agents/skills/openspec-explore/SKILL.md) skill 权衡各种方案，再做决定。
2. [`openspec-propose`](.agents/skills/openspec-propose/SKILL.md) `<change-id>`：创建 `openspec/changes/<change-id>/`（proposal.md、specs/、design.md、tasks.md）。
3. **在写任何代码之前**由人审阅这些产物；需要时通过 [`openspec-update-change`](.agents/skills/openspec-update-change/SKILL.md) 修订。
4. [`openspec-apply-change`](.agents/skills/openspec-apply-change/SKILL.md)：实现各项任务。每个任务都以其对应的测试套件收尾（§4、§10）；§10 的测试闸门依然适用，必须通过后才能把任务标记为完成。
5. [`openspec-archive-change`](.agents/skills/openspec-archive-change/SKILL.md)：把变更移动到 `openspec/changes/archive/`，并将规格增量同步到 `openspec/specs/`（[`openspec-sync-specs`](.agents/skills/openspec-sync-specs/SKILL.md)）。

长期有效的项目知识保存在本文件和 `docs/` 中；`openspec/config.yaml` 只承载用于生成产物的简明约束。升级 CLI 之后，请在仓库根目录运行 `openspec update` 以刷新生成的 skill。

## 4. 命令

- 安装：`./install-dependents.sh`（或 `.bat`）：安装所有依赖包并构建 `common`（根目录的 `npm run preview-build` 实际上是构建 common，尽管名字不像）。Node.js 26（LTS）+（各包 `engines` 要求 `>=26`；CI 和 Windows 发布包自带的 node.exe 用 `.nvmrc` 里的固定版本）。
- 依赖安装脚本：所有安装都在严格模式下运行（每个包目录的 `.npmrc` 里有 `strict-allow-scripts=true`），第三方依赖的安装脚本一律不运行，每一个都在所在包的 `package.json#allowScripts` 里登记了允许或拒绝。新增或升级的依赖带安装脚本时，安装会以 `ESTRICTALLOWSCRIPTS` 失败：先审查脚本，再在该包目录里用 `npm install-scripts approve` / `deny` 登记，并在 [`docs/dependency-install-scripts.md`](docs/dependency-install-scripts.md) 里写明理由。禁止使用 `--dangerously-allow-all-scripts`、`npm install-scripts approve --all`，也不要在提交的安装命令上加 `--ignore-scripts` 来绕过。
- 依赖漏洞：`npm audit` 仍报告、但有意暂缓处理的条目（漏洞编号、为什么触发不了、什么时候重新评估、为什么不用 overrides）记录在 [`docs/dependency-audit-deferred.md`](docs/dependency-audit-deferred.md)。不要为了让 `npm audit` 不报而加 `overrides`；处理或新增暂缓项时同步更新该文档。
- 维护记录：不走 OpenSpec 的批量小修，每项的问题、根因、提交、验证和回滚方式记录在 `docs/maintenance/` 下，例如 [`docs/maintenance/2026-12-small-fixes.md`](docs/maintenance/2026-12-small-fixes.md)（Docker 堆参数、vitest 配置改 `.mts`、Vite 8、Node 版本固定、发布包去掉前端 source map 等）。
- 开发：`npm run dev`（同时运行三个）或 `npm run panel` / `npm run daemon` / `npm run frontend`（每个都是 nodemon → `npm run build` → 运行 `production/app.js`）。
- 按包构建：`cd panel|daemon && npm run build`（webpack + ts-loader）；`cd frontend && npm run build`（`type-check` + vite）；`cd common && npm run build`（tsc → `dist/`）。
- **完成前的验证**：**强制要求：在修改了*任何*模块的代码之后，你必须运行相关的测试套件并在完成前汇报结果。没有运行测试，绝不能声称改动已完成。** `common`、`daemon`、`panel`、`frontend` 都有 vitest 套件（`cd <module> && npm test`）；修改 `common/` 需要运行 common + daemon + panel，因为两个应用都直接别名到 `common/src`（见 `mcsmanager-test` skill）。使用 [`mcsmanager-test`](.agents/skills/mcsmanager-test/SKILL.md) skill 中的一次性循环来运行**所有**套件。另外，改了任何包都要运行 `npm run lint`，前端还要运行 `npm run type-check`，`common`/`daemon`/`panel` 还要在改动的包里运行 `npm run typecheck`。ESLint（v10）只装在根目录，配置是根目录的 `eslint.config.mjs`，`npm run lint` 在根目录或 `frontend/` 下运行都会检查整个仓库（根目录脚本、common、daemon、panel、frontend），只检查、不改文件，出现任何问题都会失败（CI 的 `lint` job 也这样运行），所以完成前必须做到 0 问题；需要自动修复时用 `npm run lint:fix`（会直接改源文件，修完要检查 diff）。改了 `eslint-rules/` 下的项目自定义规则要运行 `npm run test:eslint-rules`；改动了前端代码、前端依赖或 `vite.config.mts` 时，还必须运行 `npm run build-only && npm run test:smoke`：单元测试和 type-check 都不会加载构建产物，这一步会检查产物的 chunk 之间没有循环引用，并用真实浏览器（本机的 Chrome 或 Edge）加载产物，要求应用挂载成功、跳转到登录页、没有未捕获错误（CI 的 test job 也会运行）；涉及 TS 类型时，先运行类型检查再运行 lint/test：前端 `npm run type-check`；后端（`common`、`daemon`、`panel`）`npm run typecheck`，它用 `tsc` 检查源码和测试代码（`tsconfig.json` + `tsconfig.test.json`，含 `__test__`、`daemon/test`、`common/test/integration`），CI 的 test job 在单元测试前运行它；panel/daemon 的 webpack `npm run build` 仍会检查从 `app.ts` 能到达的源码，但不检查测试代码，vitest 运行测试时不做类型检查。
- 死代码检查：在仓库根目录运行 `npm run knip`（[knip](https://knip.dev)，配置见 `knip.json`），一次分析根目录 + `common`/`daemon`/`panel`/`frontend` 五个包，报告未使用的文件、依赖、导出，以及代码用到了却没在 `package.json` 声明的依赖。它的结果是**线索而不是结论**：删除前必须确认没有通过文件路径（如测试夹具 `fixtures/test.mjs`）、运行时数据（如持久化到数据文件里的枚举值，例如 `ROLE`）或手动执行的脚本（`scripts/*.mjs`）被使用。新增了 knip 推断不出来的真实入口时，在 `knip.json` 里声明它；不要用 ignore 类配置压掉真实结果。`daemon`/`panel` 里只为 `common/src` 声明的依赖（如 `os-utils`）不需要豁免：knip 把 `common/src` 的 import 只算在 common 名下，但两个应用的 `vitest.config.mts` 里 `resolve.dedupe` 列出了 common 的全部运行依赖，knip 会把它们算作已使用；去掉 `dedupe` 会重新出现 5 条「Unused dependencies」误报。`node scripts/check-backend-deps.mjs` 仍会检查 `knip.json` 里 `daemon`/`panel` 的 `ignoreDependencies`（现在没有）：如果有条目，必须是 common 的运行依赖。knip 的结果还受本地安装状态影响，以 `./install-dependents.sh` 完整安装之后的结果为准：缺依赖会多报「Unused devDependencies」「Unlisted binaries」等，`common/dist` 是旧的会多报它里面的依赖（例如 `socket.io`），出现来历不明的条目时先重新安装再判断。knip 默认把根目录 `package.json` 的依赖当作所有子包都能用，但本仓库的子包各自安装依赖，所以子包用到“只在根目录声明”的依赖时 knip 不会报：每个子包用到的依赖都必须在它自己的 `package.json` 里声明。
- 发布包：`./build.sh` / `build.bat` → `production-code/`（`BUNDLE=1` 会把所有依赖和语言包内联成一个独立的 `app.js`）。平台二进制文件（`daemon/lib` 中的 PTY / Zip-Tools，见 `lib-urls.txt`）**不会**被打包，终端和压缩功能在运行时需要它们，见 DEVELOPMENT.md。完整的构建与部署指南：项目 Agent Skill [`mcsmanager-build`](.agents/skills/mcsmanager-build/SKILL.md)（位于仓库内、与工具无关的 `.agents/skills/` 中，所有 AI 工具共用；简要摘要见 [`docs/build-production.md`](docs/build-production.md)）。
- i18n 工具：`npm run i18n`、`npm run sort-lang-keys`、`npm run scan-useless-key`（见 §7）。
- Prettier：`printWidth: 100`，`trailingComma: "none"`。

## 5. 持久化

- 所有 JSON 数据模型都通过 `StorageSubsystem`（`common/src/system_storage.ts`）持久化：先写临时文件再重命名，保存为 `data/<Category>/<uuid>.json`，实现原子写入。配置/数据存储不要自己手写 `fs.writeFile`。
- Panel 端：使用 `Storage.getStorage().store(...)`（`panel/src/app/common/storage/sys_storage.ts`），配置了 `redisUrl` 时它会透明地切换到 Redis。Daemon 直接使用 `StorageSubsystem` 单例。
- 敏感文件（绝不能记录其内容）：`daemon/data/Config/global.json`（panel↔daemon 的密钥）、`panel/data/User/*.json`（apiKey、密码哈希、2FA 密钥）、`panel/data/RemoteServiceConfig/*.json`（节点 apiKey）。

## 6. 通用编码规则

- **最小改动**：优先做小而聚焦的修改。添加新逻辑之前，先检查相关子项目中已有的 `hooks`、`services`、`stores`、`utils`，能复用就复用。
- **代码和注释使用英文**；面向用户的文本走 i18n（后端日志除外）。
- 追求高内聚、低耦合、可复用的代码。

## 7. i18n 约定

- **前端（Vue）**：使用来自 `@/lang/i18n` 的 `t()`（vue-i18n）。**后端/daemon**：使用来自 `panel/src/app/i18n` / `daemon/src/i18n` 的 `$t()`（i18next）。
- 键使用 `TXT_CODE_` 前缀。两种风格并存：手工编写的描述性键（`TXT_CODE_system_instance.autoStart`）和自动生成的 `TXT_CODE_<crc32hex>` 键。
- 源文本：`languages/en_US.json` 中简短、正确的英文；其他语言是它的翻译。**当前阶段**只保证 `languages/zh_CN.json`，其他语言暂停补翻译和验证，新 key 在 `en_US.json` 里可以直接留中文原文，见 §11.2、§11.3。

### 7.1 带参数的字符串：占位符语法不同

- **前端**：一对花括号 `{name}`（vue-i18n）。
- **后端/daemon**：双花括号 `{{uuid}}`（i18next）。

```json
{
  "TXT_CODE_FILE_ERROR": "File {name} error!",
  "TXT_CODE_INSTANCE_ERROR": "Exception instance {{uuid}}: {{err}}"
}
```

```vue
<template>{{ t("TXT_CODE_FILE_ERROR", { name: props.fileName }) }}</template>
```

```ts
const errorMsgWithParams = $t("TXT_CODE_INSTANCE_ERROR", {
  uuid: instance.instanceUuid,
  err: err
});
```

### 7.2 `npm run i18n` 会改写源文件

`i18next-scanner`（`i18-scanner.config.js`）会找出 `t()`/`$t()` 调用中的字面量字符串，并**直接原地改写源文件**，把字面量替换为生成的 `TXT_CODE_<crc32>` 键，然后只写出 `languages/zh_CN.json` + `en_US.json`（其他语言单独维护，例如 `scripts/auto-translate.mjs`；当前阶段暂停，见 §11.2）。请谨慎运行，并检查它在 `src/` 中产生的 diff。测试代码不在扫描范围内（`__test__/` 目录、`*.test.ts`、`common/test/`、`daemon/test/`，见配置里的 `input`）：测试里的 `t("...")` 字面量是测试数据，不会被改写；测试代码放到别的位置时要同步补上排除。写入两个语言文件的值都是字面量原文（源码里写的是中文，`en_US.json` 里也是中文）。

## 8. 后端约定（`daemon/src/**`、`panel/src/app/**`）

- 文件夹名称表达分层（routes、middleware、services、instances 等），新代码要放在正确的层里。
- 使用项目的 **logger**，不要使用裸的 `console.*`；根据上下文选择日志级别。
- 外部资源（文件、网络、容器、shell）：先校验输入/边界；失败时记录日志后重新抛出，或返回带类型的结果，绝不能悄悄吞掉。
- 安全：严格解析/校验容器和命令配置（长度、格式、允许的取值）；绝不要把未经校验的前端输入直接传给 shell 参数或路径操作。
- 长期存在的结构（Map、队列、缓冲区、流）需要有相应的清理，避免无限增长。

## 9. 前端约定（`frontend/src/**/*.vue`）

- Vue 3 `<script setup lang="ts">`；优先使用带明确类型的 `const`。
- 把复杂逻辑按职责抽取到 `hooks/`（组合式函数）中；把复杂的模板块抽取成组件。
- 单向数据流：props 向下，events 向上，绝不直接修改父级状态。

## 10. 测试与构建约定

- **测试驱动开发的思维方式**：每个模块都有 vitest 套件；后端有**两**层：纯单元测试 + 真实进程集成运行器。
- **测试闸门**：完成任何新需求或功能变更之后，你**必须使用** [`mcsmanager-test`](.agents/skills/mcsmanager-test/SKILL.md) skill，或手动运行 `npm run test` 和 `npm run test:integration`，进行完整的测试检查。这条测试约定是强制的。
- **生产构建与部署**：在修改 `build.bat` / `build.sh`、`prod-scripts/`，或部署 `production-code/` 之前，先阅读项目 Agent Skill [`.agents/skills/mcsmanager-build/SKILL.md`](.agents/skills/mcsmanager-build/SKILL.md)。它记录了 `BUNDLE=1` 的打包模型、`daemon/lib` 外部二进制文件、运行时 `data/` 的目录结构（包括敏感文件和成对密钥迁移）、运行/停止命令以及部署后验证清单。它位于仓库内、与工具无关的 `.agents/skills/` 目录（opencode 及其他兼容 agent 的工具会自动发现），所以在支持的工具中，构建/编译等关键词会自动触发它；简要摘要见 [`docs/build-production.md`](docs/build-production.md)。
- **后端集成测试（真实 daemon + panel，`common/test/integration/`）**：权威的后端集成测试层；**API 和用法参考见 [`docs/integration-test-framework.md`](docs/integration-test-framework.md)**，修改该套件之前请先阅读。它会启动真实的 daemon + panel（panel 以 `--unsafe-integration-test-mode=<key>` 启动），然后在隔离的 `mkdtemp` 工作区中通过真实的 HTTP + socket.io 驱动整个后端，不使用 mock。运行前要用 `BUNDLE=1` 构建 common、panel、daemon（和发布包、CI 一致，测的是打包后的 `app.js`），见该文档 §2。
- **两个 TypeScript 版本并存（有意为之）**：后端（`common`、`daemon`、`panel`）用 `~7.1.2`，共享编译选项在根目录 [`tsconfig.backend.json`](tsconfig.backend.json)，各包 `tsconfig.json` 只 `extends` 它；仓库根目录（ESLint 解析器）和 `frontend`（`vue-tsc`）留在 6.0.3。原因：typescript-eslint 和 vue-tsc 依赖 TypeScript 的经典 JS API，TypeScript 7 不再提供，typescript-eslint 声明 `typescript <6.1.0`。统一时机：typescript-eslint 发布 peer 范围包含 7 的版本时（用 `npm view typescript-eslint peerDependencies` 检查），在单独的 change 里把根目录升到 7；`frontend` 等 vue-tsc 支持 7 后跟进。在此之前：后端代码不能用根目录 TypeScript 6 解析不了的语法（ESLint 用它解析后端文件）；`tsconfig.backend.json` 只能用 TypeScript 6 也能读的选项，在仓库根目录运行 `node node_modules/typescript/bin/tsc -p daemon/tsconfig.json --noEmit`（`common`、`panel` 同理）必须和 7 一样 0 错误。若 TypeScript 7.1 或 ts-loader 10 出问题，可回退到 TypeScript 6.0.3 + ts-loader 9.6.2：三个包的 `package.json` 把 `typescript` 改为 `~6.0.3`，`daemon`/`panel` 的 `ts-loader` 改为 `^9.6.2`，依次在 `common`、`daemon`、`panel` 运行 `npm install`，配置文件和 webpack 配置都不用改；完整步骤和验证见 OpenSpec change `unify-backend-typescript` 的 design.md D1（Fallback）。

## 11. 当前阶段的开发限制

下面两条是**阶段性限制，不是放弃支持**：项目仍然支持 Windows，也仍然提供全部 12 种语言，只是当前阶段不在这些方面投入。限制调整时改这一节，不要在别处另写一套说法。

### 11.1 只专注 Linux

- **含义**：开发、修复、验证都以 Linux 为准。
- **不做**：Windows 特有的问题（只在 Windows 上出现、Linux 上没有的失败或行为差异）只记录、不排查、不修。遇到时在 [`docs/maintenance/windows-known-issues.md`](docs/maintenance/windows-known-issues.md) 里加一条（现象、原因（已知的话）、影响、发现日期和来源、状态），然后继续手头的工作。
- **不能删**：Windows 相关的代码分支（如 `process.platform === "win32"` 的判断）、脚本（`build.bat`、`install-dependents.bat`、`npm-dev-windows.bat`、`prod-scripts/windows/`）、CI 和发布流程里的 Windows 产物（发布包自带的 `node.exe`、`pty_win32_x64.exe` 等）。改动不能有意破坏 Windows；改到成对的脚本时，Windows 那份照样同步修改。
- **验证以什么为准**：CI（GitHub Actions，全部 job 都在 `ubuntu-latest` 上运行）和远程测试服务器（Linux）。本机是 Windows 时，本机结果只作参考：本机失败、Linux 通过且属于 Windows 特有的，按上面登记，不算回归。

### 11.2 语言只专注中文（zh_CN）

- **含义**：新增或修改的面向用户文案只保证 `languages/zh_CN.json` 的内容正确；界面和消息只验证中文。
- **不做**：不为 zh_CN 以外的语言补翻译、不验证它们的显示效果，不为此运行 `scripts/auto-translate.mjs`、`scripts/fill-unfinished-keys.mjs`。
- **不能删**：其他语言的语言文件（`languages/*.json`）、语言切换入口（`frontend/src/lang/i18n.ts` 的 `SUPPORTED_LANGS`、daemon/panel `i18n/index.ts` 里注册的语言）和已有的翻译。
- 这条限制和 §7 的约定（`en_US` 是英文源文本、其他语言是它的翻译）的关系：§7 描述的是语言文件的结构，当前阶段只是暂停为 zh_CN 以外的语言做翻译和验证。`en_US` 是例外：新 key 仍然必须同时写进 `en_US.json`，见 §11.3。

### 11.3 新增文案最少要改哪些文件

**结论：源码 + `languages/zh_CN.json` + `languages/en_US.json`，其他 10 个语言文件不用动。** 依据（2026-12-24 实测：临时加一条只在 `zh_CN.json` 里的 key，在前端、daemon、panel 各用一次，试完撤掉；详细记录见 [2026-12 小修记录第三批 C2](docs/maintenance/2026-12-small-fixes.md)）：

- **检查不会挡**：只有 `zh_CN.json` 有这条 key 时，`npm run lint`、common/daemon/panel 的 `npm run typecheck`、前端 `npm run type-check`、四个包的单元测试全部通过。没有任何检查要求 zh_CN、en_US 以外的语言齐全：daemon/panel 的 `language_resources.test.ts` 和前端 `catalogCompile.test.ts`、`initI18n.test.ts` 只要求 12 个语言文件都在、每种语言能切换、已有的 key 能渲染，不比较各语言的 key 是否一致。
- **但 `en_US.json` 必须有**：一是规格 `openspec/specs/internationalized-user-facing-text/spec.md` 的「Language catalogs remain synchronized」要求新 key 同时在 zh_CN 和 en_US；二是运行时 zh_CN 以外的语言都回退到 en_US（前端 `fallbackLocale` 和 `resolveWithEnglishFallback`，daemon/panel 的 i18next `fallbackLng: "en_us"`）：en_US 没有这条 key 时，英文和其他语言界面在前端、daemon、panel 都**直接显示 key 名**（如 `TXT_CODE_xxx`），不会回退成中文；en_US 有时，其他语言显示 en_US 的文本；三是 `npm run scan-useless-key` 以 en_US 为准，en_US 里没有的 key 会从**所有**语言文件里删掉，包括 zh_CN。
- **怎么写**：`npm run i18n` 会同时写这两个文件（见 §7.2）；手写描述性 key 时两个文件各加一行。
- **`en_US.json` 里写什么**：当前阶段新 key 的值可以直接留中文原文（`npm run i18n` 写进去的就是它），不用翻译成英文，占位符照原样保留；手写 key 时把 zh_CN 的值原样抄一份。已有的英文不要改回中文。代价是英文和其他语言界面上，这些新文案显示中文而不是 key 名。这和规格「English locale is selected」场景（英文界面得到英文译文）不一致，是限制期间有意留下的欠账：解除限制时，扫出 `en_US.json` 里含中文字符的值，一次性翻译成英文，再同步其他语言。
