<div align="center"><a name="readme-top"></a>

<img src="./public/hero.png" alt="DSH Third Kernel" />

# DSH Third Kernel

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![bundle][bundle-src]][bundle-href]
[![JSDocs][jsdocs-src]][jsdocs-href]
[![License][license-src]][license-href]

为 **DeepSeek Harness (DSH `0.3.0-alpha.1+`)** 接入本机 **Codex**、**Claude Code** 与 **Antigravity (`agy`)** 内核。支持自动识别、一键下载安装、点击引导登录，并原生接入 DSH 模型选择器自由切换模型与思考强度。

</div>

## ✨ 核心特性

- 🔍 **自动识别**：跨平台扫描 `PATH`、POSIX 登录 Shell、托管目录及 Windows 常见/桌面内置路径，自动探测版本与登录状态。
- ⬇️ **一键下载安装**：Codex / Claude Code 直连 `npm-cli.js`（权限不足回退托管前缀，默认源网络异常自动回退 `npmmirror`）；`agy` 直连官方发布清单流式下载并执行 SHA-512 校验。
- 🔐 **点击引导登录**：Codex 默认通过 ChatGPT 设备码授权，发起后自动打开系统浏览器授权页（也可手动点击“打开登录页面”），不会自动切换到 API Key。若本机 `config.toml` 通过 `forced_login_method` 禁用了 ChatGPT 登录，按钮会变为 **允许登录**，点击后自动注释该配置并重新发起授权；Claude Code / Antigravity 支持安全白名单域名跳转 + 粘贴验证码登录。
- 🎛️ **原生模型切换**：每个已安装内核直接注册为 DSH `LlmAdapter` 提供商，在官方模型选择器中即可切换具体模型与思考强度（`reasoning.efforts`）。
- 🧩 **非侵入式 UI**：仅挂载官方增量 `list` 槽位与官方 UI 原语，不覆盖主界面、不劫持官方模型选择器。

## 🔌 支持内核

| 内核 | 协议 | 自动安装 | 点击登录 |
| --- | --- | --- | --- |
| **Codex** | `codex app-server` (JSON-RPC) | ✅ `@openai/codex` | ✅ 设备码 / API Key |
| **Claude Code** | `claude --print stream-json` | ✅ `@anthropic-ai/claude-code` | ✅ 粘贴验证码 (`paste-code`) |
| **Antigravity (`agy`)** | `agy acp` (ACP JSON-RPC 2.0) | ✅ 官方清单 + SHA-512 (Win/Mac/Linux) | ✅ 粘贴验证码 (`paste-code`) |

## 📦 安装

```sh
dsh plugin add dsh-third-kernel
```

- 要求 **DSH `0.3.0-alpha.1+`**（兼容 `alpha.1` / `rc.1` / `rc.2`）、`@deepseek-ai/cordis` `^4.2.0-alpha.4`、`dsh-taiwind` `0.4.0`。
- 安装完成后在 **设置 → 插件** 中确认已启用。

## 🚀 使用方式

1. **安装与登录**：在新会话右上方的 **选择内核** 菜单中点击内核。未安装时直接下载安装，未登录时打开该内核的授权窗口。
2. **快捷切换**：点击已就绪的内核即可切换。再次点击当前项即可恢复原来的 DSH 模型。
3. **权限与安全**：命令行/文件修改审批接入 DSH 官方审批流；Windows 优先直接启动厂商原生程序，不执行批处理脚本。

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
