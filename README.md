<div align="center"><a name="readme-top"></a>

<img src="./public/hero.png" alt="安装插件" />

# DSH Third Kernel

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![bundle][bundle-src]][bundle-href]
[![JSDocs][jsdocs-src]][jsdocs-href]
[![License][license-src]][license-href]

为 DeepSeek (DSH) 接入本机 **Codex** 与 **Claude Code** 内核。会话区一键新建第三方内核会话，模型与推理强度沿用官方 composer，权限沿用官方会话权限；切回 DSH 即恢复官方会话。

</div>

## 📦 安装

使用命令行安装：

```sh
dsh plugin add dsh-third-kernel
```

- 样式走 [dsh-taiwind](https://github.com/hairyf/dsh-taiwind) 共享编译。
- 装完在 **设置 → 插件** 里确认已启用。

### DSH 版本要求

本插件只适配 **DSH 0.2.3-alpha.3 及以上的 0.2.3 线**，并在 `package.json` 的 `peerDependencies` 里固定该版本线（`^0.2.3-alpha.3`，cordis `^4.2.0-alpha.2`）：不满足时 DSH 会在安装阶段直接拒绝加载，而不是让插件在半坏状态下运行。共享样式 [dsh-taiwind](https://github.com/hairyf/dsh-taiwind) 0.3.8 自身也要求 DSH ≥ 0.2.3-alpha.3。

- **不再支持 0.2.2 及更旧的 DSH**。0.2.3 把工具呈现从 `tools.setExecutor()` 换成根工具注册表（`ctx.tools.setRoot()` + `ToolRegistry`）：模型步在发请求前用 `ToolStep` 快照锁定本步可执行的工具条目，响应过程中才出现的工具要到下一步才生效。本插件按新接口重写，见下方「适配的 DSH API」。
- 手动绕过 peer 检查装上时，后端探测会把该核心标成「协议不兼容」，切换器里的内核保持禁用。

### 已知限制

- **MCP 工具暂不可用**：0.2.3 的模型步快照只能列出发请求前已注册的工具，而 MCP 工具由内核在运行时接入、无法预注册。内核调用 MCP 工具（`mcp__<server>__<tool>`）时，本插件让该回合以 `BRIDGE_MCP_TOOL_UNSUPPORTED` 明确失败，不静默丢弃，也不伪造成功。
- **内核新增内置工具要先补目录**：`src/host/service/native-tools.ts` 是按内核维护的声明式工具目录（Claude Code 2.1.x / codex app-server 0.162，取自 `source/dsh-tui` 参考实现）。目录外的调用以 `BRIDGE_NATIVE_TOOL_UNSUPPORTED` 报错；升级内核后按协议补齐目录即可。

## 前置条件

| 内核 | 本机需要 | 探测方式 |
| --- | --- | --- |
| Codex | 已登录的 `codex` CLI，支持 `app-server` | `codex app-server --help` 返回 0 |
| Claude Code | 已登录的 `claude` CLI，支持 `stream-json` | `claude --help` 输出含 `stream-json` |

>  两个 CLI 都得先在终端自行登录（`codex login` / `claude auth login`），插件不代管凭证；登录状态会显示在切换器里。

## 特性


- 🧭 **内核选择器**：会话页顶部新增内核切换（Codex / Claude），选中即创建已绑定内核的新会话。
- 🏷️ **会话标识**：会话头部与侧栏行显示该会话绑定的内核图标与名称；hero 标题区保持官方原样（鲸鱼标记 + 探索未至之境 / 预览版）。
- 🎛️ **模型选择**：输入框模型菜单改为内核自带模型目录，Codex 与 Claude 的推理档位统一展示；改动从下一轮对话起生效。
- 🔐 **权限沿用官方**：权限模式仍由官方会话权限决定，自动映射到各内核的审批与沙箱策略，不新增开关。
- 🧩 **只做增量**：AppFrame、品牌行、侧栏、会话列表、输入链、工作区均保持官方实现，插件仅通过公开插槽与投影接入。
- 🎨 **两套配色**：Codex 冷灰、Claude 暖纸，均以 `tk-` 前缀隔离，不影响官方主题。

## 🚀 快速开始

### 新建一个 Codex / Claude 会话

1. 在会话区点内核 chip（Hero 里的选择器），选 **Codex** 或 **Claude**。
2. 插件调宿主 `POST /api/tauri/bridge/sessions`，宿主起子进程、完成握手、建立会话。
3. 不可用时，选项保持禁用并显示原因（未安装 / 未登录 / 协议不兼容 / 核心不支持桥接）

## 🛠️ 开发与贡献

```sh
pnpm run lint --fix
pnpm run typecheck
pnpm run test    # 先 build 再 vitest
pnpm run build
```

### 适配的 DSH API（0.2.3-alpha.3）

| 能力 | 旧接入（≤ 0.2.2） | 现接入（0.2.3-alpha.3） |
| --- | --- | --- |
| 会话投影 | `sessionProjections.register()` 同步返回 disposer，registry 级 `stateOf(session, key)` | 不变：注册 await 得到 `ProjectionHandle`，插件自己保留句柄且只用 `handle.stateOf(session)` |
| 工具呈现 | `agent.ctx.tools.presentAs('native')`（≤ 0.2.1）→ `tools.setExecutor()` + 官方 `ToolExecutionPipeline`（0.2.2） | `ctx.tools.setRoot(new NativeToolRegistry())`：`ToolExecutor` 已移除，scope 改为选择根注册表；内核工具目录在 `agent/created` 预注册，模型步快照即可声明，回放仍走官方 `tools/*` 管线 |
| 会话权限 | `permissions` 投影带 `sandbox` / `approval` | 不变：`ctx.sandboxPolicy.overrideOf()` + `ctx.approval.overrideOf()`（投影只保留预设名） |
| 回合边界 | `turnBoundary` 投影 | 不变：`ctx.agents.turnBoundaryOf(session)`（投影降级为宿主内部单元） |
| 插件记录 | 可选导出，缺失即静默降级 | 不变：`appendPluginRecord` / `pluginRecordOf` 为硬依赖，缺失即 `BRIDGE_CORE_UNAVAILABLE` |

### 验证状态

- `pnpm run lint`、`pnpm run typecheck`、`pnpm run build`（含 publint）在本机通过。
- 全量 Vitest 共 78 项，本机全部通过；但真实 CLI 的端到端用例在本机**跳过**（未安装 `codex` / `claude`，`test/turn-options.test.ts` 与 `test/codex-session.test.ts` 会打印 skip 原因），所以“两个内核在真机上跑通”这一项本机无法复验。
- 协议与修复回归用 stub 子进程覆盖：`test/claude-backends.test.ts`（子通道/任务收尾）、`test/claude-resume-identity.test.ts`（真实 2.1.x 的 resume 握手：initialize 不带 `session_id`、SessionStart hook 不回调）、`test/codex-protocol.test.ts`、`test/native-hydrate.test.ts`（getter-only options 的恢复路由，issues #7/#8）。
- 0.2.3 工具呈现用真实官方工具服务覆盖：`test/native-tool-replay.test.ts` 注册目录 → `ctx.tools.setRoot()` → `ToolStep.capture()` → `ctx.tools.execute()` 全链路，含目录外调用（MCP / 未登记内核工具）的明确报错。
- 恢复路径的两条不可在本机验证的假设，以 issue 复现报告为准：Claude Code 2.1.x 的 `initialize` 不返回 `session_id` 且不回调 `SessionStart` hook；session controller 的 `agentOptions()` 只提供 getter。
- **本机未验证**：本机运行的是 DSH 0.2.2-rc.3，装不上本版本（peer 不满足），所以 0.2.3 真实会话里的根注册表行为、dsh-taiwind 0.3.8 的共享样式编译、以及目录里的内核工具名（取自 `source/dsh-tui` 参考实现，未用真机 CLI 抓包复核）都没有端到端复验。

### 子仓库

- [source/dsh-tui](https://github.com/ccch1mneyyy/dsh-TUI) — 协议参考。
- [source/dsh-tauri](https://github.com/dsh-tauri/deepseek-harness-desktop)（v0.24.5）— 桌面壳参考。

```sh
git submodule update --init --recursive
```

## 📜️ 许可证

[MIT](<LICENSE.md>) © [hairyf](https://github.com/hairyf)

<!-- Badges -->

[npm-version-src]: https://img.shields.io/npm/v/dsh-third-kernel?style=flat&colorA=080f12&colorB=1fa669
[npm-version-href]: https://npmjs.com/package/dsh-third-kernel
[npm-downloads-src]: https://img.shields.io/npm/dm/dsh-third-kernel?style=flat&colorA=080f12&colorB=1fa669
[npm-downloads-href]: https://npmjs.com/package/dsh-third-kernel
[bundle-src]: https://img.shields.io/bundlephobia/minzip/dsh-third-kernel?style=flat&colorA=080f12&colorB=1fa669&label=minzip
[bundle-href]: https://bundlephobia.com/result?p=dsh-third-kernel
[license-src]: https://img.shields.io/github/license/hairyf/dsh-third-kernel.svg?style=flat&colorA=080f12&colorB=1fa669
[license-href]: https://github.com/hairyf/dsh-third-kernel/blob/main/LICENSE
[jsdocs-src]: https://img.shields.io/badge/jsdocs-reference-080f12?style=flat&colorA=080f12&colorB=1fa669
[jsdocs-href]: https://www.jsdocs.io/package/dsh-third-kernel
