# AGENTS.md

## 1. 项目架构与目录契约

* **架构**：Host half（`src/index.ts` + `src/host/*`）/ Client half（`src/client/*`），共享协议在 `src/shared/`。
* **目标基线**：DeepSeek Harness `0.3.0-alpha.1+`（兼容 `0.3.0-alpha.1` / `0.3.0-rc.1` / `0.3.0-rc.2`）、`@deepseek-ai/cordis` `^4.2.0-alpha.4`、`dsh-taiwind` `0.4.2`。
* **支持内核**：Codex（`codex app-server`）、Claude Code（`claude --print stream-json`）、Antigravity（`agy acp`）。
* **宿主侧**（全部挂在 `src/host/apply.ts` 的 `ctx.effect` 中，强依赖 `['connection', 'connection.authentication', 'llm', 'webServer']`）：
  * `src/host/apply.ts`：启动 `KernelHostService`，**同步优先**注册已鉴权的 `dsh-h3` 路由（经由 `connection.admit`，避免启动 404），监听 `agent/disposed`，后台非阻塞触发首次检测。
  * `src/host/service.ts`：实例作用域服务（无模块级全局可变单例），统一编排 `KernelDiscovery`、`KernelInstaller`、`KernelAuthManager`、`LocalKernelAdapter`、动态 `registration.replace(routes)` 与 `ctx.emit('llm/models-updated', provider)`。
  * `src/host/adapter/index.ts`：`LocalKernelAdapter extends LlmAdapter`，每个已安装内核以独立 provider 路由注册（`third-kernel-codex`、`third-kernel-claude`、`third-kernel-agy`），让 DSH 原生模型选择器直接展示真实模型与思考强度（`reasoning.efforts`）。
  * `src/host/drivers/`：`types.ts`、`jsonrpc.ts`、`codex.ts`、`claude.ts`、`agy.ts`、`index.ts`。统一 `KernelDriver` / `KernelDriverSession` 契约，零按内核分支的适配器耦合。
  * `src/host/discovery/index.ts`：跨平台 CLI 自动识别（PATH、POSIX 登录 shell PATH、托管安装目录、Windows npm/scoop/agy/桌面内置路径）与鉴权状态探测；Windows 优先查找厂商原生二进制；旧 `.cmd` 仅白名单解包到厂商官方 JS 入口，禁止 `cmd.exe` 执行。
  * `src/host/installer/index.ts`：单飞可取消自动安装器——Codex/Claude 经 `process.execPath + npm-cli.js`（权限不足自动回退托管前缀，仅默认公共源网络错误时条件回退 `npmmirror`）；`agy` 走官方发布清单流式下载 + SHA-512 校验 + 原子重命名，支持 Windows/macOS/Linux。
  * `src/host/auth/index.ts`：引导式点击登录——Codex device-code、Claude/Antigravity paste-code，强制厂商域名白名单、敏感码脱敏、超时与卸载进程组清理。
  * `src/host/server/index.ts`：用 `dsh-h3` 注册 `/api/third-kernel/{backends,detect,models/refresh,install,auth,select}`，逐请求通过 `connection.admit` 鉴权。
  * `src/host/utils/process.ts`：环境变量清理、`NO_PROXY` 回环合并、POSIX 进程组 / Windows `taskkill /T /F` 清理、有界命令执行。
* **客户端侧**：
  * `src/client/index.ts`：仅依赖 `['slots']`，通过 `slots.inject` + `slots.spec` 校验安全注册 3 个官方增量 `list` 槽位及本包的 `plugins.bundle.config` 配置页。
  * `src/client/components/`：`kernel-modal.tsx`（复用官方 `@deepseek-ai/dsh-client-ui-primitives/client` 的 `Modal`/`Button`/`Tag`/`Input`/`useClipboardCopy`）、`hero-kernel-picker.tsx`、`session-kernel-badge.tsx`、`brand-icons.tsx`。
  * `src/client/store/kernel-store.ts`：响应式 store，仅在存在活跃安装/登录任务时短轮询，卸载自动清理。
  * `src/client/apis/index.ts`：`/api/third-kernel/*` 类型化请求封装；`src/client/locales/index.ts`：中英双语文案。

## 2. 编码与技术规范

* **基础**：TypeScript（`strict`、`noUnusedLocals`、`noUnusedParameters`）、ESM（`"type": "module"`）、pnpm catalog 管理依赖。
* **风格**：`@antfu/eslint-config`（无 Prettier）；相对路径导入；类型显式 `import type`。
* **组件**：kebab-case 文件；优先复用 `@deepseek-ai/dsh-client-ui-primitives/client`。

## 3. 样式与 Slot 安全规则

* **样式**：`src/main.css` 经 `dsh-taiwind` 编译；自定义类一律 `tk-` 前缀；禁止硬编码官方压缩后的 CSS Module 哈希类名。
* **生效槽位**（不覆盖官方单值槽）：
  * `plugins.bundle.config`（仅注册本包 `dsh-third-kernel` 键，显示内核管理页）
  * `conversation.hero.options`（新建会话 Hero 行快捷切换内核）
  * `sidebar.session.row.leading`（侧栏会话内核图标，读取官方 `modelSelection` 投影）
  * `conversation.session.header.actions`（会话头部内核状态徽章）
* **禁止**接管 `root`、`shell.overlay`、`conversation.hero.brand.mark` 或劫持 `conversation.input.model`（模型与思考强度切换完全交由 DSH 官方模型选择器原生承接）。
* **宿主安全**：Windows `.cmd` 必须白名单校验厂商 JS 入口后由 `process.execPath` 直接拉起，禁止 `shell: true` / `cmd.exe`；所有子进程必须在取消或插件卸载时彻底清理。

## 4. 验证与交付检查

```bash
pnpm run typecheck
pnpm run test
pnpm run build
pnpm run lint
npx publint
```

* `vitest.config.ts` 仅收集 `test/**` 与 `src/**`（不包含 `source/`）。
* 所有驱动、自动检测、自动安装（含 SHA-512 校验正反例与 `npmmirror` 条件回退）、点击登录（含域名白名单拦截与密钥脱敏）、宿主路由同步注册与客户端槽位均具备离线自动化测试覆盖。
