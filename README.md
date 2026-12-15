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

* 🔍 **自动识别**：自动扫描本机已安装的本地工具（全平台支持），实时展示当前版本号与账号登录状态，无需手动配置路径。
* ⬇️ **一键下载安装**：点击即可安装或更新 Codex、Claude Code 与 Antigravity，开箱即用。
* 🔐 **点击引导登录**：点击登录按钮即可自动跳转浏览器完成账号授权，无需繁琐的命令行操作。
* 🎛️ **原生模型切换**：登录完成后，对应的模型服务会自动出现在官方模型选择列表中，直接切换具体模型与推理思考深度。
* 🧩 **原生无缝体验**：完全遵循官方界面规范融入现有工作区，不改动主界面布局，也不影响你原有的任何操作习惯。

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

- 要求 **DSH `0.3.0-alpha.1+`**。
- 安装完成后在 **设置 → 插件** 中确认已启用。

## 🖼️ 界面预览

![内核管理：查看版本和登录状态，安装、升级或卸载内核](docs/screenshots/settings.png)

| 新会话中选择内核 | Codex 设备码登录 |
| :---: | :---: |
| ![选择 Codex、Claude Code 或 Antigravity](docs/screenshots/picker.png) | ![复制示例设备码，在浏览器中完成授权](docs/screenshots/login.png) |

## 🚀 使用方式

1. **安装与登录**：在新会话右上方的 **选择内核** 菜单中点击内核。未安装时直接下载安装，未登录时打开该内核的授权窗口。
2. **快捷切换**：点击已就绪的内核即可切换。再次点击当前项即可恢复原来的 DSH 模型。
3. **权限与安全**：命令行/文件修改审批接入 DSH 官方审批流；Windows 优先直接启动厂商原生程序，不执行批处理脚本。

- **插件管理**：在 **设置 → 插件** 中管理三个内核的版本号等信息，以及安装、授权、升级、卸载等操作。

## 🛠️ 本地开发

```sh
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
pnpm run lint
```

更新截图：首次运行 `pnpm exec playwright install chromium --only-shell`，之后用 `pnpm run screenshots` 生成预览图。截图使用示例数据，无需登录。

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
