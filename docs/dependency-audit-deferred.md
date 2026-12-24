# 暂缓处理的依赖漏洞（npm audit）

本文记录 `npm audit` 仍会报告、但我们**有意暂不处理**的条目：每一项写清漏洞编号、为什么在本项目里触发不了、为什么现在不升级，以及什么情况下要重新评估。最近一次审查：2026-12-23（Node 26.14.0 / npm 11.21.3）。

依赖安装脚本的登记规则见 [`dependency-install-scripts.md`](dependency-install-scripts.md)。

"触发不了"的判断依据是阅读本仓库和依赖包的代码，文中逐项写明看的是哪段代码。依赖或我们的用法一变，判断就要重做。

## 总表

| 条目 | 所在包 | 漏洞 | 严重度 | 修复所需版本 |
| --- | --- | --- | --- | --- |
| koa | panel、daemon | [GHSA-hmmp-q352-cg4j](https://github.com/advisories/GHSA-hmmp-q352-cg4j)：Host 头校验可被绕过，导致生成的 URL 被污染 | low | koa 3.3.1（大版本） |
| koa-body → zod | panel、daemon | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)：校验超大的受约束集合时可耗尽内存 | high | zod ≥ 4.6.6，即 koa-body 8.0.1（大版本） |
| koa-session → uuid | panel | [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq)：v3/v5/v6 在传入 `buf` 时缺少越界检查 | moderate | uuid ≥ 11.1.1，即 koa-session 7.0.2（大版本） |
| @vue/test-utils → js-beautify → editorconfig / glob → minimatch | frontend（仅开发依赖） | glob [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)；minimatch [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)、[GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) | moderate | glob ≥ 13.0.7、minimatch ≥ 11.0.8，上游尚未有用这些版本的 js-beautify 1.x |

## koa 3

**漏洞**：GHSA-hmmp-q352-cg4j（low），影响 koa ≤ 3.3.0。`ctx.origin`、`ctx.href`、`ctx.URL` 都由请求的 `Host` 头拼出来，`Host` 里带上 `/`、`?`、`#` 等字符就能改变拼出的 URL。

**为什么触发不了**（读代码判断，2026-12-23）：

- 曾经会受影响的两处：`panel/src/app/middleware/limit.ts`（按 `ctx.URL.pathname` 做冷却键，换个 `Host` 就能绕过限流），以及 `daemon/src/middlewares/precheck.ts`（用 `ctx.origin + ctx.url` 解析上传 key）。这两处已改为只取请求行的 `ctx.path`，并补了测试：换 `Host` 头不能绕过限流，上传 key 的解析结果和原来一致。改动已于 2026-12-23 合入 main（OpenSpec 变更 `harden-schedule-and-request-paths`）。
- `panel/src/app/routers/sso_router.ts` 用 `new URL(ctx.href)` 只是为了读取回调里的查询参数（`code`、`state`、`error`）。伪造 `Host` 最多改变发请求者自己这次回调里读到的参数，影响不到别人的会话；读到的 `state` 仍要和这个会话里保存的值一致，PKCE 的 `code_verifier` 和 `nonce` 也只存在会话里，所以绕不过校验。
- `panel/src/app.ts` 里有一个按 `ctx.URL.pathname` 判断的中间件，但两条分支都是直接 `next()`，结果不受影响。
- `panel/src/app/service/proxy_addr.ts` 自己读取 `Referer`/`Origin`/`X-Forwarded-Host`/`Host` 头，再把地址还给同一个请求者，不经过 koa 拼出的 URL，也不在 koa 修复的范围内。

**为什么现在不升**：koa 3 是大版本，panel 和 daemon 的整套 koa 中间件（`@koa/router` 10、`koa-body` 6、`koa-session` 6、`koa-compress`、`koa-static`、`koa-send`）都要一起核对兼容性；这一轮已明确不升 koa 3。下面 koa-body 8 声明的类型依赖已是 `@types/koa` 3，所以它也只能和 koa 3 一起升。

**什么时候重新评估**：

- 准备升级 koa-body 8 或 koa-session 7 时；
- koa 2 出现 moderate 及以上、并且影响我们实际用到的 API 的漏洞时；
- koa 2 不再发布安全修复时。

升级时单开分支，跑完整的集成测试（`cd common && npm run test:integration:build`）。

## koa-body 8 和 zod

**漏洞**：GHSA-mrhx-c7xc-m3w5（high），影响 zod < 4.6.6。koa-body 6.0.1 依赖 zod 3（当前解析为 3.25.76）。

**为什么触发不了**（读代码判断）：koa-body 只在**创建中间件时**用 zod 校验一次自己的配置项：`node_modules/koa-body/lib/index.js` 里的 `KoaBodyMiddlewareOptionsSchema.parse(options)`，schema 定义在 `lib/types.js`。这些配置项是我们代码里写死的常量（`jsonLimit` 等）。请求体不经过 zod，panel、daemon、common 的源码里也没有直接使用 zod。攻击者没有办法把数据送进 zod。

**为什么现在不升**：修复只在 zod 4 里，对应 koa-body 8.0.1（依赖 `zod ^4.5.4`，以及 `@types/koa ^3`），属于 koa 3 生态，见上一节。

**什么时候重新评估**：

- 和 koa 3 一起升级时；
- 我们开始在请求处理里直接使用 zod 时（那时必须用 ≥ 4.6.6 的版本）；
- koa-body 改为把请求数据交给 zod 校验时。

## koa-session 7 和 uuid 8

**漏洞**：GHSA-w5hq-g745-h8pq（moderate），影响 uuid < 11.1.1，仅限 **v3/v5/v6 并且调用时传入了 `buf` 参数**的情况。panel 里的 uuid 8.3.2 来自 koa-session 6.4.0。panel 和 daemon 自己的代码已经不再直接依赖 uuid，改用 `node:crypto` 的 `randomUUID`。

**为什么触发不了**（读代码判断）：koa-session 6.4.0 只调用 `uuid.v4()` 生成会话 id（`node_modules/koa-session/index.js` 第 108、109 行），不用 v3/v5/v6，也不传 `buf`。

**为什么现在不升**：修复版 koa-session 7.0.2 不再依赖 uuid，但新依赖了 `zod ^3.24.1`，正是上一节那个 high 级别漏洞影响的版本线。单独升它只是把一个 moderate 换成多一条 zod 3 的依赖路径。而且它是大版本，应该和 koa 3 一起核对。

**什么时候重新评估**：

- 和 koa 3 一起升级时；
- koa-session 发布不依赖 zod 3（或依赖 zod ≥ 4.6.6）的版本时；
- 我们开始自己配置 koa-session 的 `genid`，或者让会话 id 走 uuid 的 v3/v5/v6 时。

## @vue/test-utils → js-beautify → glob / minimatch

**漏洞**：

- glob GHSA-3g3m-2fjr-6pw4：AbortSignal 取消后仍会继续遍历文件系统；
- minimatch GHSA-g3hv-75wg-m249：glob 模式展开可导致拒绝服务；
- minimatch GHSA-c859-jr93-m5j4：`minimatch.escape()` 的结果和字面输入不一致。

三者都是 moderate。依赖链（frontend）：

- `@vue/test-utils@2.4.6` → `js-beautify@1.15.4` → `editorconfig@1.0.7` → `minimatch@9.0.9`；
- `js-beautify@1.15.4` → `glob@10.5.0` → `minimatch@9.0.9`。

**为什么触发不了**（读代码判断）：

- `@vue/test-utils` 是 frontend 的 devDependency，只在单元测试里使用，不会进入 `vite build` 的产物。
- 测试里 `@vue/test-utils` 只用 js-beautify 格式化 HTML 字符串（`wrapper.html()`）。
- glob 和 editorconfig 只在 js-beautify 的命令行入口 `js/lib/cli.js` 里被 `require`，我们从不运行它的命令行。
- 传给 glob/minimatch 的模式也不是外部输入。

**为什么现在不升**：

- `@vue/test-utils` 的最新版 2.6.0 改为依赖 `js-beautify ^2.0.0`。2026-12 那一轮依赖审计里试过升到 2.6.0，frontend 的 audit 条目反而变多，已撤回。
- 修复所需的 glob ≥ 13.0.7、minimatch ≥ 11.0.8 不在 js-beautify 1.x 声明的版本范围内。

**什么时候重新评估**：

- `@vue/test-utils` 或 js-beautify 发布了依赖已修复版本的 glob/minimatch（或者不再依赖它们）时；
- 我们开始运行 js-beautify 的命令行，或者在测试以外用到 `@vue/test-utils` 时。

## 为什么不用 overrides

上面这些修复都只在依赖链上游的新**大版本**里：zod 4、uuid 11、glob 13、minimatch 11。用 `overrides` 强行替换，等于让 koa-body 6、koa-session 7、editorconfig、glob 10 运行在它们没有声明支持、也没有测试过的大版本上。例如 koa-body 6 调用的是 zod 3 的 API，editorconfig 和 glob 10 调用的是 minimatch 9 的 API。

这样做：

- npm 不再检查这些组合是否兼容；
- `npm audit` 不再报告，但实际跑的依赖组合没有任何验证；
- 等于掩盖问题，而不是修复问题。

在版本范围之内的 overrides 也没有用，因为修复版本本来就不在范围里。所以本项目的规则是：**不为了让 `npm audit` 不报而加 overrides**。要么升级直接依赖，要么像本文这样写清楚判断依据和重新评估的条件。

## 不在本文的条目

下面两项已经修复并于 2026-12-23 合入 main，`npm audit` 不再报告，所以不属于暂缓条目。列在这里只为说明去向。

- **echarts**（frontend，GHSA-fgmj-fm8m-jvvx）：已升级到 echarts 6（`^6.1.0`）。
- **node-schedule → cron-parser**（daemon，GHSA-r9w7-75q6-r884）：先对 cron 表达式做严格校验，再改用 croner，去掉了这两个依赖（OpenSpec 变更 `harden-schedule-and-request-paths`）。
