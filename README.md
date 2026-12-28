<div align="center"><a name="readme-top"></a>

<img src="./public/hero.png" alt="DSH Third Kernel" />

# DSH Third Kernel

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![bundle][bundle-src]][bundle-href]
[![JSDocs][jsdocs-src]][jsdocs-href]
[![License][license-src]][license-href]

为 **DeepSeek Harness (DSH `0.4.0-rc.1+`)** 接入本机 **Codex**、**Claude Code** 与 **Antigravity (`agy`)** 内核。支持自动识别、一键下载安装、点击引导登录，并原生接入 DSH 模型选择器自由切换模型与思考强度。

</div>

## ✨ 核心特性

* 🔍 **自动识别**：自动扫描本机已安装的本地工具（全平台支持），实时展示当前版本号与账号登录状态。
* ⬇️ **一键下载安装**：点击即可安装或更新 Codex、Claude Code 与 Antigravity，开箱即用。
* 🔐 **点击引导登录**：点击登录按钮即可自动跳转浏览器完成账号授权，无需繁琐的命令行操作。
* 🎛️ **原生模型切换**：登录完成后，自动发现模型列表，可直接切换具体模型与推理思考深度。
* 🧩 **原生无缝体验**：遵循官方界面规范融入现有工作区，不改动主界面布局。

## 🔌 支持内核

| 内核 | 协议 | 自动安装 | 点击登录 |
| --- | --- | --- | --- |
| **Codex** | `Codex App Server` | ✅ `@openai/codex` | ✅ 设备码 / API Key |
| **Claude Code** | `Stream Json` | ✅ `@anthropic-ai/claude-code` | ✅ 粘贴验证码 (`paste-code`) |
| **Antigravity** | `ACP JSON-RPC 2.0` | ✅ 官方安全直装（全系统） | ✅ 粘贴验证码 (`paste-code`) |

## 📦 安装

```sh
dsh plugin add dsh-third-kernel
```

- 要求 **DSH `0.4.0-rc.1+`**（Cordis 4.3，不再支持 DSH 0.3）。
- 安装完成后在 **设置 → 插件** 中确认已启用。

## 🖼️ 界面预览

| 新会话中选择内核 | Codex 设备码登录 |
| :---: | :---: |
| ![选择 Codex、Claude Code 或 Antigravity](docs/screenshots/picker.png) | ![复制示例设备码，在浏览器中完成授权](docs/screenshots/login.png) |

![内核管理：查看版本和登录状态，安装、升级或卸载内核](docs/screenshots/settings.png)

## 🚀 使用方式

1. **安装与登录**：在新会话右上方的 **选择内核** 菜单中点击内核后等待下载与授权登录。
2. **模型切换**：点击已就绪的内核即可切换。也可在原有会话切换别的模型。

- **插件管理**：在 **设置 → 插件** 中管理三个内核的版本号等信息，以及安装、授权、升级、卸载等操作。

### 模型上下文预算

DSH 用适配器上报的上下文窗口决定自动压缩时机。Antigravity (`agy`) 的 ACP 与 `agy models` 对 Gemini 可能不返回窗口字段，此时插件对已知 Gemini 对话模型按 agy 内部 checkpoint 的有效上限上报 **512,000 tokens**，而不是标称的 1M，也不是通用兜底的 200,000。`gemini-4-helium` 等网关自定义名及带命名空间、思考档位后缀的 Gemini 标识会按同一规则识别，无需手工填写。

已有窗口元数据优先于默认值：有效的较小值会保留（包括实时 ACP 更新），高于 512,000 的 Gemini 元数据仍封顶为 512,000。非 Gemini 模型（如 `gpt-oss`、Claude、DeepSeek，以及 embedding 模型）不会自动套用 Gemini 的预算；缺少元数据时仍沿用原有兜底，其它内核不受影响。`default` 别名跟随当前实际路由的模型；无法确定混合列表的默认模型时不会猜测其为 Gemini，可用下面的别名覆盖显式指定。

如任意命名的网关模型未被识别，或需要显式降低预算，可在 DSH 的 `dsh-third-kernel` 插件配置中按 `<内核>/<模型 ID>` 覆盖。此功能完全可选，普通 Gemini 用户无需配置：

```yaml
# dsh-third-kernel 插件行的 config 中
contextWindowOverrides:
  agy/my-gateway-gemini: 512000
  agy/gemini-4-helium: 300000
  agy/default: 300000 # 仅覆盖合成别名 "default"
```

显式覆盖优先于元数据和自动推断；键的内核部分须为 `codex`、`claude` 或 `agy`，值须为正安全整数。Gemini 模型即使被覆盖也不会超过 512,000，其它内核与模型按所填值上报。格式错误、未知内核、非整数、零或负值会被忽略并记录警告，不影响插件启动或模型选择；覆盖只改变上报给 DSH 的上下文预算，不会切换模型、登录或网关配置。

## 📎 会话与工具

* **登录状态**：新消息会检查 CLI 状态。若状态命令暂时异常或从已登录变成未登录，在剩余时限内只复核一次，不会重发消息。无法确认时显示“重新检测”，不视作已退出，也不会因此关闭其他会话。已接收的同一轮工具回执仅在身份、目录及调用编号匹配时复用现有连接。
* **CLI 会话持久化**：按 DSH 会话和内核分别保存 CLI 会话 ID。重启、空闲回收或 Agent 重建后，优先恢复原会话。与 DS Bot 同时启用时，即使父会话和分支共用模型缓存键，工作目录、权限与工具回执也分别取自各自的 DSH 会话。旧版误存到缓存键下的记录不会作为新会话的恢复凭据；
* **权限与审批**：完全权限下按当前会话策略处理内核请求，工作区模式下需要确认的操作转交 DSH，自动审查不会被当成完全权限。审批服务不可用或请求被拒绝、取消时不放行。第三方 CLI 有各自的权限实现，并不等同于 DSH 内置工具的操作系统沙箱；
* **消息与工具卡片**：同一轮里的多条内核消息、思考分段各自成为独立的 DSH 内容块；内核执行过的命令、文件修改与 MCP 调用会以只读的 `third_kernel_activity` 观察卡显示运行状态、输出、退出码和耗时，不会再次执行。DSH 处于 Auto 审查预设时，为避免对每张观察卡触发额外复核，不渲染这类卡片；
* **MCP 工具桥**：CLI 通过插件自建的本机回环 MCP 服务器调用 DSH 工具。默认只开放 ask_user_question；其他工具需要显式加入插件配置的 mcpToolAllowlist。
* **交互提问**：Codex 的 `request_user_input` 和 Antigravity 的原生 `ask_question` 可转为 DSH 提问卡。Antigravity 在当前轮结束后提交问题，回答后在同一 CLI 会话继续；取消或全部跳过不会自动续发。三个内核也可经 MCP 的 `ask_user_question` 提问。Claude Code 的无头模式禁用内置 `AskUserQuestion`，由模型另行调用桥接工具或用文本提问。只读模式下的提问不授予写文件、执行命令或修改后续策略的权限。
* **Codex 自定义服务**：所选服务明确不要求 OpenAI 登录时可直接选择；这不等于已验证账号、服务连接或模型可用。无法确认登录且没有可靠服务配置时仍需重新检测。
* **宿主 API**：其他 DSH 插件可以通过 `ctx.get('thirdKernel')` 调用 `context`、`ask`、`note` 和 `compact`。

## 🛠️ 本地开发

```sh
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
pnpm run lint
```

## 📄 License

[MIT](./LICENSE.md) License © [Hairy](https://github.com/hairyf)

<!-- Badges -->
[npm-version-src]: https://img.shields.io/npm/v/dsh-third-kernel?style=flat&colorA=080f12&colorB=1fa669
[npm-version-href]: https://npmjs.com/package/dsh-third-kernel
[npm-downloads-src]: https://img.shields.io/npm/dm/dsh-third-kernel?style=flat&colorA=080f12&colorB=1fa669
[npm-downloads-href]: https://npmjs.com/package/dsh-third-kernel
[bundle-src]: https://img.shields.io/bundlephobia/minzip/dsh-third-kernel?style=flat&colorA=080f12&colorB=1fa669&label=minzip
[bundle-href]: https://bundlephobia.com/result?p=dsh-third-kernel
[license-src]: https://img.shields.io/github/license/hairyf/dsh-third-kernel.svg?style=flat&colorA=080f12&colorB=1fa669
[license-href]: https://github.com/hairyf/dsh-third-kernel/blob/main/LICENSE.md
[jsdocs-src]: https://img.shields.io/badge/jsdocs-reference-080f12?style=flat&colorA=080f12&colorB=1fa669
[jsdocs-href]: https://www.jsdocs.io/package/dsh-third-kernel
