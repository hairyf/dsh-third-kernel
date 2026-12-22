# DS-Bot 本地代理测试声明索引

基线：[DS-Bot 0.4.15 · e818174f1](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/package.json#L66-L69)。扫描 620 个测试文件，收录 145 个文件中的 1736 处声明（含 18 处子测试、71 处动态题名，两类可重叠）。

**这不是通过率。** 这里只定位上游断言，不执行上游代码，也不推断插件实现等价。循环内的声明只计一次；含平台跳过、其他内核、群聊、多账号、配额与客户端场景，不代表本插件全部支持。

## 人工核对的断言示例（基线 e818174f1）

- [Codex 同批次结束](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2862)：上游断言结束后不可 steer；[本地管道测试](../../test/codex-driver-parity.test.ts#L139)检查 steer 返回 false 且没有发出 turn/steer。
- [Claude 交互请求](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js#L287)：上游有、无 MCP 均不可弹权限卡；[本地现有场景](../../test/claude-code-protocol.test.ts#L112)验证启用 MCP 时不出审批且引导改用桥接提问，仅这一例不足以覆盖无 MCP 分支。
- [MCP 请求体超时](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L236)：上游对分块请求同时断言 408、连接关闭、结构化错误及耗时；[本地对应场景](../../test/mcp-server.test.ts#L455)对带 Content-Length 的停滞请求断言 408，验证范围并不相同。

## 收录规则与边界

按上游 npm 脚本限定 `test/*.test.js`、`test/browser/*.test.js`。TypeScript AST 提取 test、it、node:test 命名别名以及 t.test 等，子例标「子」，动态标题保留源表达式并标「式」。同一声明仅进入一个组。

前两组收整文件，含同文件中的非内核用例；第三组只收测试调用中有内核、路由、提问或适配器标记的候选项，可能误收。未追踪任意封装、跨模块隐式调用或运行时拼接。仅在辅助代码中引用且未命中前两组的场景可能漏收。

复现：在插件根目录运行 `node --import tsx scripts/index-ds-bot.ts ../DS-Bot`，参数为干净的 DS-Bot 仓库根目录。仅重建本索引；链接固定到该次检出的提交。

## 文件导航

按文件名定位；数量为本索引收录的声明数。

- [acp-subagent.test.js](#acp-subagent-test-js) · 5
- [agent-activity.test.js](#agent-activity-test-js) · 2
- [agent-preset-menu.test.js](#agent-preset-menu-test-js) · 1
- [approval-past-owners-4119.test.js](#approval-past-owners-4119-test-js) · 3
- [approval-review.test.js](#approval-review-test-js) · 3
- [blocking-question.test.js](#blocking-question-test-js) · 3
- [bot-agent-preset.test.js](#bot-agent-preset-test-js) · 1
- [bot-model-batch.test.js](#bot-model-batch-test-js) · 1
- [bot-models-page.test.js](#bot-models-page-test-js) · 3
- [bot-plugin-tools.test.js](#bot-plugin-tools-test-js) · 1
- [bot-plugins.test.js](#bot-plugins-test-js) · 1
- [bot-settings.test.js](#bot-settings-test-js) · 3
- [browser/settings-layout.test.js](#browser-settings-layout-test-js) · 1
- [capabilities.test.js](#capabilities-test-js) · 1
- [channel-registry.test.js](#channel-registry-test-js) · 1
- [chatgpt.test.js](#chatgpt-test-js) · 1
- [claims.test.js](#claims-test-js) · 1
- [claude-ask-user-question.test.js](#claude-ask-user-question-test-js) · 5
- [claude-mcp-no-proxy.test.js](#claude-mcp-no-proxy-test-js) · 23
- [claude-no-result.test.js](#claude-no-result-test-js) · 7
- [code-mode-ui.test.js](#code-mode-ui-test-js) · 1
- [code-mode.test.js](#code-mode-test-js) · 1
- [codex-engine.test.js](#codex-engine-test-js) · 8
- [connectors-engine.test.js](#connectors-engine-test-js) · 2
- [connectors-gateway-hardening.test.js](#connectors-gateway-hardening-test-js) · 1
- [connectors-page.test.js](#connectors-page-test-js) · 2
- [connectors-x.test.js](#connectors-x-test-js) · 23
- [content-block-provider.test.js](#content-block-provider-test-js) · 1
- [context-pr1-durability.test.js](#context-pr1-durability-test-js) · 8
- [context-pr2-local-agents.test.js](#context-pr2-local-agents-test-js) · 20
- [context-pr3-runtime.test.js](#context-pr3-runtime-test-js) · 11
- [context-pr4-pack.test.js](#context-pr4-pack-test-js) · 9
- [context-switch-pruner.test.js](#context-switch-pruner-test-js) · 27
- [context-window-fallback.test.js](#context-window-fallback-test-js) · 1
- [create-bot-form.test.js](#create-bot-form-test-js) · 7
- [delegate-work-delivery-2761.test.js](#delegate-work-delivery-2761-test-js) · 20
- [diagnostics.test.js](#diagnostics-test-js) · 1
- [dsh-adapter-transient-failure.test.js](#dsh-adapter-transient-failure-test-js) · 2
- [external-api-security.test.js](#external-api-security-test-js) · 2
- [external-approval-cwd.test.js](#external-approval-cwd-test-js) · 11
- [failure-labels.test.js](#failure-labels-test-js) · 1
- [frontend-audit-regressions.test.js](#frontend-audit-regressions-test-js) · 1
- [group-new-part.test.js](#group-new-part-test-js) · 2
- [group-status.test.js](#group-status-test-js) · 21
- [group-work.test.js](#group-work-test-js) · 319
- [handoff-budget.test.js](#handoff-budget-test-js) · 12
- [handoff-note-budget.test.js](#handoff-note-budget-test-js) · 1
- [handoff-purpose.test.js](#handoff-purpose-test-js) · 6
- [i18n.test.js](#i18n-test-js) · 2
- [im-outbound-images.test.js](#im-outbound-images-test-js) · 2
- [images.test.js](#images-test-js) · 2
- [inbox-client.test.js](#inbox-client-test-js) · 1
- [inbox.test.js](#inbox-test-js) · 1
- [install.test.js](#install-test-js) · 4
- [learning.test.js](#learning-test-js) · 2
- [links.test.js](#links-test-js) · 1
- [local-agent-account-lifecycle.test.js](#local-agent-account-lifecycle-test-js) · 10
- [local-agent-account-manager.test.js](#local-agent-account-manager-test-js) · 13
- [local-agent-account-security.test.js](#local-agent-account-security-test-js) · 17
- [local-agent-account-tmatrix.test.js](#local-agent-account-tmatrix-test-js) · 21
- [local-agent-account-ui.test.js](#local-agent-account-ui-test-js) · 20
- [local-agent-accounts.test.js](#local-agent-accounts-test-js) · 19
- [local-agent-context.test.js](#local-agent-context-test-js) · 39
- [local-agent-cwd-3103.test.js](#local-agent-cwd-3103-test-js) · 2
- [local-agent-lifecycle.test.js](#local-agent-lifecycle-test-js) · 1
- [local-agent-login-fixture.test.js](#local-agent-login-fixture-test-js) · 9
- [local-agent-preset.test.js](#local-agent-preset-test-js) · 3
- [local-agent-readonly.test.js](#local-agent-readonly-test-js) · 2
- [local-agent-session-cwd-3153.test.js](#local-agent-session-cwd-3153-test-js) · 4
- [local-agents-2479-2564.test.js](#local-agents-2479-2564-test-js) · 29
- [local-agents-2918.test.js](#local-agents-2918-test-js) · 10
- [local-agents-acp-races.test.js](#local-agents-acp-races-test-js) · 15
- [local-agents-antigravity-retry.test.js](#local-agents-antigravity-retry-test-js) · 10
- [local-agents-codex-custom-provider-signin-4080.test.js](#local-agents-codex-custom-provider-signin-4080-test-js) · 20
- [local-agents-discover.test.js](#local-agents-discover-test-js) · 23
- [local-agents-env.test.js](#local-agents-env-test-js) · 2
- [local-agents-lines.test.js](#local-agents-lines-test-js) · 5
- [local-agents-loop.test.js](#local-agents-loop-test-js) · 56
- [local-agents-mcp-body-cap.test.js](#local-agents-mcp-body-cap-test-js) · 13
- [local-agents-mcp-reconnect.test.js](#local-agents-mcp-reconnect-test-js) · 43
- [local-agents-mcp-retry-dedup.test.js](#local-agents-mcp-retry-dedup-test-js) · 3
- [local-agents-mcp-schema.test.js](#local-agents-mcp-schema-test-js) · 6
- [local-agents-mcp-security.test.js](#local-agents-mcp-security-test-js) · 5
- [local-agents-model-catalog.test.js](#local-agents-model-catalog-test-js) · 26
- [local-agents-probe-hardening.test.js](#local-agents-probe-hardening-test-js) · 7
- [local-agents-profiles.test.js](#local-agents-profiles-test-js) · 8
- [local-agents-quota-failover.test.js](#local-agents-quota-failover-test-js) · 11
- [local-agents-quota-ui.test.js](#local-agents-quota-ui-test-js) · 7
- [local-agents-quota.test.js](#local-agents-quota-test-js) · 15
- [local-agents-secrets-3755.test.js](#local-agents-secrets-3755-test-js) · 24
- [local-agents-signin.test.js](#local-agents-signin-test-js) · 24
- [local-agents-startup.test.js](#local-agents-startup-test-js) · 16
- [local-agents.test.js](#local-agents-test-js) · 204
- [maintenance-skills.test.js](#maintenance-skills-test-js) · 1
- [memory-governance-opt.test.js](#memory-governance-opt-test-js) · 18
- [memory-recall-tidy.test.js](#memory-recall-tidy-test-js) · 1
- [memory.test.js](#memory-test-js) · 4
- [migrate-local-routes.test.js](#migrate-local-routes-test-js) · 7
- [mobile.test.js](#mobile-test-js) · 1
- [model-group-overload-retry.test.js](#model-group-overload-retry-test-js) · 1
- [model-menu-inline.test.js](#model-menu-inline-test-js) · 1
- [model-menu-search.test.js](#model-menu-search-test-js) · 1
- [models.test.js](#models-test-js) · 2
- [parts-active-signals.test.js](#parts-active-signals-test-js) · 1
- [perf-subsystems.test.js](#perf-subsystems-test-js) · 31
- [phone.test.js](#phone-test-js) · 4
- [plugin-security.test.js](#plugin-security-test-js) · 1
- [plugins-page.test.js](#plugins-page-test-js) · 1
- [privacy.test.js](#privacy-test-js) · 2
- [prompt-side-index.test.js](#prompt-side-index-test-js) · 10
- [provider-logos.test.js](#provider-logos-test-js) · 2
- [providers-page.test.js](#providers-page-test-js) · 5
- [providers.test.js](#providers-test-js) · 9
- [release-milestone.test.js](#release-milestone-test-js) · 2
- [release-notes.test.js](#release-notes-test-js) · 1
- [request-registry.test.js](#request-registry-test-js) · 1
- [right-panel.test.js](#right-panel-test-js) · 1
- [roster.test.js](#roster-test-js) · 2
- [run-mode.test.js](#run-mode-test-js) · 42
- [scoped-tools-creation.test.js](#scoped-tools-creation-test-js) · 48
- [secret-providers.test.js](#secret-providers-test-js) · 2
- [secrets.test.js](#secrets-test-js) · 59
- [session-controls.test.js](#session-controls-test-js) · 4
- [session-folder-3103.test.js](#session-folder-3103-test-js) · 12
- [session-lifecycle-perf.test.js](#session-lifecycle-perf-test-js) · 1
- [session-pool.test.js](#session-pool-test-js) · 25
- [settings-redesign.test.js](#settings-redesign-test-js) · 5
- [sidebar-approval-status.test.js](#sidebar-approval-status-test-js) · 1
- [switch-keeps-input.test.js](#switch-keeps-input-test-js) · 2
- [telemetry.test.js](#telemetry-test-js) · 3
- [tool-cells.test.js](#tool-cells-test-js) · 1
- [tool-schema.test.js](#tool-schema-test-js) · 1
- [tools-capabilities-2553-2576.test.js](#tools-capabilities-2553-2576-test-js) · 45
- [tools-mask-perf-3000.test.js](#tools-mask-perf-3000-test-js) · 4
- [transcript-polish.test.js](#transcript-polish-test-js) · 1
- [turn-error.test.js](#turn-error-test-js) · 6
- [turn-overload-blocking.test.js](#turn-overload-blocking-test-js) · 2
- [unified-model-agent.test.js](#unified-model-agent-test-js) · 6
- [usage-chart.test.js](#usage-chart-test-js) · 1
- [usage.test.js](#usage-test-js) · 2
- [user-message.test.js](#user-message-test-js) · 1
- [view-reply.test.js](#view-reply-test-js) · 1
- [web-dm-send-durability.test.js](#web-dm-send-durability-test-js) · 4
- [web-search.test.js](#web-search-test-js) · 1
- [work-dir.test.js](#work-dir-test-js) · 1

## 本地代理及三个内核的专名套件 · 43 文件，810 处

<a id="acp-subagent-test-js"></a>

### [acp-subagent.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/acp-subagent.test.js) · 5

- [L27](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/acp-subagent.test.js#L27) <code>describeCall extracts role, type, and summary for local-CLI subagent calls without hijacking generic, non-spawn, or team calls</code>
- [L103](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/acp-subagent.test.js#L103) <code>ACP async subagent launches emit waiting status only for subagent completion, keep toolRunning active, and do not leak waiting onto later tools</code>
- [L200](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/acp-subagent.test.js#L200) <code>failed launches, anonymous missing-id launches, and cancelled turns keep asyncSubagents and toolRunning sound</code>
- [L279](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/acp-subagent.test.js#L279) <code>turns.js keeps waiting localDoing across thought chunks and clears it on idle or a subsequent tool activity</code>
- [L310](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/acp-subagent.test.js#L310) <code>claudeActivity formats Agent and Task tool_use blocks as Subagent activities</code>

<a id="claude-ask-user-question-test-js"></a>

### [claude-ask-user-question.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js) · 5

- [L191](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js#L191) <code>claude: spawn argv includes --disallowedTools AskUserQuestion with and without MCP (#3315)</code>
- [L232](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js#L232) <code>claude: older CLI rejecting --disallowedTools falls back cleanly once without looping (#3315)</code>
- [L287](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js#L287) <code>claude: can_use_tool for AskUserQuestion is denied immediately without an approval card (#3315)</code>
- [L337](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js#L337) <code>claude: adapter denies AskUserQuestion even under workspace-write and full-access presets (#3315)</code>
- [L371](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js#L371) <code>claude: normal tool can_use_tool requests (Bash, Edit) still emit permission cards (#3315)</code>

<a id="claude-mcp-no-proxy-test-js"></a>

### [claude-mcp-no-proxy.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js) · 23

- [L347](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L347) <code>withLoopbackNoProxy adds the loopback entries to an env without NO_PROXY</code>
- [L355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L355) <code>withLoopbackNoProxy keeps each spelling independent and never duplicates loopback entries</code>
- [L375](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L375) <code>withLoopbackNoProxy preserves only the exact literal * wildcard and curl empty-string fallback</code>
- [L398](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L398) <code>withLoopbackNoProxy on win32 emits exactly one key and picks the narrow exemption over a conflicting wildcard</code>
- [L426](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L426) <code>claude spawn env carries loopback NO_PROXY merged with the existing entries when MCP is configured (#3347)</code>
- [L452](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L452) <code>claude spawn env also carries loopback NO_PROXY when only lowercase no_proxy was set</code>
- [L470](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L470) <code>claude spawn env is untouched when no MCP server is configured</code>
- [L488](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L488) <code>claude --mcp-config stays HTTP and the loopback server answers the configured URL</code>
- [L520](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L520) <code>control: without loopback NO_PROXY the child process routes even 127.0.0.1 through the proxy</code>
- [L556](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L556) <code>the spawned child bypasses a live proxy for the loopback MCP server and completes real JSON-RPC (#3347)</code>
- [L576](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L576) <code>system/init with a failed dsbot server emits one mcp_reconnect, then warns when the reconnect fails (#3347)</code>
- [L609](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L609) <code>system/init with a failed dsbot server that reconnects cleanly never warns</code>
- [L631](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L631) <code>repeated failed system/init frames send one reconnect and never repeat their statuses</code>
- [L656](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L656) <code>system/init with a connected dsbot server emits neither reconnect nor warning</code>
- [L670](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L670) <code>system/init with a pending dsbot server (cached tools, lazy connect) emits neither reconnect nor warning</code>
- [L682](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L682) <code>system/init without MCP fields on an older CLI is not treated as a failure</code>
- [L691](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L691) <code>system/init with a dsbot server absent from the list warns once but sends no reconnect the CLI cannot use</code>
- [L704](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L704) <code>system/init MCP handling stays silent when no MCP server was ever configured</code>
- [L718](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L718) <code>a non-loopback target still routes through the proxy when NO_PROXY carries only narrow exemptions</code>
- [L756](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L756) <code>an old CLI that never answers the reconnect produces one bounded timeout warning and cleans up</code>
- [L788](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L788) <code>a control_response with a mismatched request_id never consumes the pending reconnect</code>
- [L816](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L816) <code>a child exiting mid-reconnect clears the pending wait and timer without a spurious warning</code>
- [L837](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js#L837) <code>waitForChildClose does not resolve before a slowly exiting child closes (cleanup ordering regression)</code>

<a id="claude-no-result-test-js"></a>

### [claude-no-result.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js) · 7

- [L57](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js#L57) <code>claude: completes turn and retires wedged child when stream-json omits result (#2382)</code>
- [L136](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js#L136) <code>claude: completes turn without result on clean exit 0 or non-partial assistant fallback (#2382)</code>
- [L172](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js#L172) <code>claude: slow tool_use, Stop hooks, and max_tokens auto-continue do not trigger fallback early (#2382)</code>
- [L266](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js#L266) <code>claude: late result within grace window preserves real success and error, and clean exit before stdout drains never double-finishes (#2382)</code>
- [L393](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js#L393) <code>claude: steered prompt while running receives its own result without hanging (#2382)</code>
- [L472](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js#L472) <code>claude: retries stream, ask, and maintain when older CLI rejects --include-partial-messages and --include-hook-events</code>
- [L530](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js#L530) <code>claude: finishWithoutResult({ retireChild: true }) tracks child exit in closingChildren so dispose() awaits exit</code>

<a id="codex-engine-test-js"></a>

### [codex-engine.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js) · 8

- [L112](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L112) <code>CodexEngine.close resolves promptly when a real grandchild keeps stdout open</code>
- [L153](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L153) <code>CodexEngine.listModels returns promptly even when its temporary probe spawns a grandchild keeping stdout open</code>
- [L172](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L172) <code>CodexEngine.close escalates to SIGKILL when child ignores SIGTERM and grandchild holds stdout</code>
- [L195](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L195) <code>CodexEngine.close resolves promptly on spawn error, synthetic error event, already-exited child, and stubborn timeout</code>
- [L255](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L255) <code>CodexEngine.toolRunning tracks tool items, emits idle on last completion, and ignores non-tool items</code>
- [L303](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L303) <code>CodexEngine.toolRunning clears on turn/completed, turn/failed, turn/cancelled, cancel, forget, close, and process death</code>
- [L372](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L372) <code>CodexEngine.toolRunning isolates state across multiple threads</code>
- [L405](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/codex-engine.test.js#L405) <code>codex watchdog: active tool extends silence timeout to activeToolCloseMs and item/completed restores idleCloseMs</code>

<a id="context-pr2-local-agents-test-js"></a>

### [context-pr2-local-agents.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js) · 20

- [L217](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L217) <code>R1: isContextOnlyMessage classifies clocks, memory snapshots/updates/recalls, snapshots, and silent notices</code>
- [L237](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L237) <code>R1: idle clock-only steps do not prompt ACP; latest snapshot rides with the next real user message and never hijacks ask_user</code>
- [L289](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L289) <code>R1/continuation: staged context arriving during a bridged tool continuation is preserved for the next prompt when the turn replies normally</code>
- [L366](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L366) <code>R2: adoptEngine skips compactPressure and compactRegion on local parts without mutating DSH log</code>
- [L392](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L392) <code>L5: rate limits with "too many tokens per minute" map to LOCAL_AGENT_QUOTA; real context overflows map to CONTEXT_WINDOW_EXCEEDED</code>
- [L428](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L428) <code>D2: ACP, Codex, and Claude resume loss throw LOCAL_AGENT_SESSION_LOST (no silent replay) and parts.js switches with fallback=runtime-lost</code>
- [L559](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L559) <code>D1: local note failure before reaching CLI (LOCAL_AGENT_BUSY) stays on part with backoff instead of forcing switch</code>
- [L585](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L585) <code>an input-content block neither auto-recovers as overflow nor wakes queued input in the blocked part</code>
- [L603](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L603) <code>a first local policy refusal leaves queued input unwoken and starts a clean part without replay</code>
- [L630](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L630) <code>clean recovery can use a saved content block, but rejects unrelated failures and stale records</code>
- [L647](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L647) <code>recoverNewPart allows manual /new-part and consecutive &gt;= 2 recoverable failures with clean switch</code>
- [L742](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L742) <code>L6: unrecoverable overflow marks CONTEXT_WINDOW_EXCEEDED and recoverNewPart starts a clean bare part</code>
- [L876](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L876) <code>L1: Codex turn/start rejection rolls back handedId; ACP pre-event rejection rolls back but post-output failure does not</code>
- [L983](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L983) <code>Codex thread/inject_items failure leaves promptHash unchanged and retries on next turn</code>
- [L1034](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L1034) <code>Claude Code writes long system prompts to a temp file via --append-system-prompt-file and cleans up on exit</code>
- [L1085](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L1085) <code>#3204: replay labels unread input and preserves context without treating it as a new task</code>
- [L1118](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L1118) <code>#3204: cold replay preserves every unread input across the history budget without preserve</code>
- [L1134](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L1134) <code>#3204: a mid-turn tool result does not mark the original input answered</code>
- [L1148](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L1148) <code>#3204: a replay with no unread input does not ask for an answer to a current input</code>
- [L1159](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr2-local-agents.test.js#L1159) <code>#3337: replay keeps current-turn workspace instructions whole alongside a skill invocation without marking them current input</code>

<a id="local-agent-account-lifecycle-test-js"></a>

### [local-agent-account-lifecycle.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js) · 10

- [L251](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L251) <code>r3-1: updating a profile during its active login waits for the login process tree to die before resolving</code>
- [L301](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L301) <code>r3-1: removing a profile during its active login stops the tree first and no late credential or backfill lands</code>
- [L359](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L359) <code>r3-2: a login whose invalidation cannot persist never publishes complete, and a later round recovers</code>
- [L420](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L420) <code>r3-3: cancel on an expired run whose child never settles never reports success and keeps the run retryable</code>
- [L470](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L470) <code>r3-3: cancel on an expired run whose real child is slow to die still waits for the process before answering</code>
- [L503](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L503) <code>r3-4: cancel cleans what the host owns — a SIGTERM-ignoring POSIX group member outliving its leader does not survive</code>
- [L585](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L585) <code>r3-4: dispose resolves only once the owned process cleanup is done — the SIGTERM-ignoring group member included</code>
- [L685](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L685) <code>r4-2: cancel during the exiting login’s persisted invalidation waits for the completion chain before resolving</code>
- [L739](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L739) <code>r4-2: logout issued during the exiting login’s persisted invalidation does not start the logout CLI before the chain settles</code>
- [L774](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-lifecycle.test.js#L774) <code>r4-2: a profile update issued during the exiting login’s persisted invalidation does not mutate before the chain settles</code>

<a id="local-agent-account-manager-test-js"></a>

### [local-agent-account-manager.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js) · 13

- [L162](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L162) <code>manager device login parses stderr/ANSI/chunked output, completes, verifies credentials and invalidates the route</code>
- [L201](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L201) <code>manager Claude login accepts a manually pasted code through stdin and rejects a wrong code</code>
- [L243](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L243) <code>submitLoginCode serializes under withLock and refuses cancelled or already-submitting runs</code>
- [L274](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L274) <code>manager cancel terminates the login process and records cancelled state</code>
- [L292](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L292) <code>manager per-account single-flight serializes concurrent begins for one route</code>
- [L317](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L317) <code>manager dangerous URLs never enter a challenge or its error text (strict leak scan)</code>
- [L335](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L335) <code>manager two Grok named accounts run in isolated GROK_HOME dirs with distinct leader sockets</code>
- [L376](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L376) <code>manager logout removes only the route account credentials and invalidates that route</code>
- [L395](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L395) <code>parseLine captures real Codex 0.174 multi-line one-time device code output</code>
- [L421](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L421) <code>account identity extraction reads Codex JWT, Devin/Cursor/Claude status, and blocks secrets</code>
- [L469](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L469) <code>Devin, Cursor, and Antigravity adapters expose verified platform capabilities and args</code>
- [L495](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L495) <code>manager Antigravity profile accepts long callback URL (&gt;512 chars), verifies token file, reads email, and logs out safely</code>
- [L593](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-manager.test.js#L593) <code>manager Cursor global login and Devin profile login handle isolated env, PTY requirement, and status parsing</code>

<a id="local-agent-account-security-test-js"></a>

### [local-agent-account-security.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js) · 17

- [L222](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L222) <code>finding 1: an arbitrary https URL from CLI output never becomes the challenge (phishing confinement)</code>
- [L241](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L241) <code>finding 1: encoded or fragment callback parameters are refused in the sanitizer itself</code>
- [L270](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L270) <code>finding 1: leak scenario — terminal snapshot carries no token, JSON credential, encoded/fragment code or echoed paste code</code>
- [L300](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L300) <code>finding 1: a pasted authorization code the CLI echoes back never survives in the failure payload</code>
- [L328](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L328) <code>finding 2: named Grok login writes into GROK_HOME only and never touches the host GROK_AUTH_PATH file</code>
- [L355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L355) <code>finding 2: named Grok logout deletes credentials only inside GROK_HOME, never the host GROK_AUTH_PATH file</code>
- [L371](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L371) <code>finding 2: the ACP engine of a named Grok route spawns without GROK_AUTH_PATH in its environment</code>
- [L425](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L425) <code>finding 3: closing a route with an active unconfirmed turn must not write the session record back after sessions were cleared</code>
- [L532](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L532) <code>finding 3: a login cancelled while its exit-0 probe is in flight never backfills signedIn on the account</code>
- [L578](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L578) <code>finding 3: a retry started after cancel is not closed by the previous generation finishing</code>
- [L621](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L621) <code>finding 4: an expiry line printed before any URL does not crash the login parser</code>
- [L651](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L651) <code>finding 4: a flooding CLI is cut off at the output bound instead of waiting out the login timeout</code>
- [L664](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L664) <code>finding 4: manager.dispose() reports a waitable settlement and every login process the host launched is dead once it resolves</code>
- [L688](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L688) <code>finding 5: grok named-account capability is fail-closed without positive version evidence</code>
- [L699](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L699) <code>finding 5: a pre-existing file at the leader socket directory is refused by login, logout and ACP alike</code>
- [L730](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L730) <code>finding 5: a symlinked leader socket directory is refused on platforms with symlinks</code>
- [L755](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-security.test.js#L755) <code>finding 6: a profile id of "global" never collides with the global account id</code>

<a id="local-agent-account-tmatrix-test-js"></a>

### [local-agent-account-tmatrix.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js) · 21

- [L295](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L295) <code>T1: exit 0 with the direct child gone publishes complete once the invalidation saves — no descendant proof required</code>
- [L322](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L322) <code>T1: the route hold releases only with the invalidation save — never before it, and never as a mere side effect of the probe</code>
- [L379](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L379) <code>T1: during the identity switch every CLI entry point of the affected route is barred — liveFor, ask, askModels, forkSession — while the unrelated route serves</code>
- [L540](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L540) <code>T2: a late close(0) after the terminal state never flips the round — deterministic cross-platform shape</code>
- [L571](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L571) <code>T2: a terminal state reached before close(0) never flips to success when the late exit arrives — POSIX real-process shape</code>
- [L611](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L611) <code>T2: duplicate terminal events repeat neither the save nor the hold release — the settlement happens exactly once</code>
- [L654](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L654) <code>T2: past the display linger, the run whose direct child never died stays findable — relogin must not bypass it</code>
- [L750](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L750) <code>no-misfire: a detached stray descendant of the login survives the completion untouched</code>
- [L814](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L814) <code>T5: profile remove issued during the parked invalidation save waits for the chain before deleting anything</code>
- [L859](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L859) <code>T5: an injected save failure never publishes complete, and healing restores the entry point</code>
- [L901](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L901) <code>T5: cancel and logout issued during the parked invalidation save both wait for the chain — a late event of the old run never pollutes the next round</code>
- [L959](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L959) <code>H1: a config change mid-login never completes — exit 0 fails honestly and nothing backfills into the new configuration</code>
- [L1003](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1003) <code>H2: probe=false contradicting exit 0 still runs the old-session invalidation before failing</code>
- [L1034](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1034) <code>H2: a terminal state reached before close(0) never skips the invalidation — expired and racing-cancel shapes, duplicates settle once</code>
- [L1075](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1075) <code>H2: a cancel racing exit 0 still runs the invalidation — the cleanup is a security requirement, not a login outcome</code>
- [L1111](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1111) <code>H3: a native fork released from the identity gate must not resurrect a cleared source thread into the new account</code>
- [L1171](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1171) <code>H4: a profile update whose save fails never ends usable-but-diverged — rolled back or barred, never both mutated and open</code>
- [L1206](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1206) <code>H4: a profile remove whose save fails never leaves the profile half-deleted behind a released gate</code>
- [L1237](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1237) <code>H4: a successful profile save releases the gates a failed login cleanup parked — mutation is a recovery path, never a permanent deadlock</code>
- [L1348](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1348) <code>H4-race: a profile update never persists the mutation ahead of the heal — the failing save rolls back to the healed disk, never behind it</code>
- [L1435](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-tmatrix.test.js#L1435) <code>H4-race: a profile remove never persists the removal ahead of the heal — the failing save rolls back to the healed disk, never behind it</code>

<a id="local-agent-account-ui-test-js"></a>

### [local-agent-account-ui.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js) · 20

- [L79](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L79) <code>safeAuthUrl accepts https and loopback http, rejects credentials and dangerous schemes</code>
- [L90](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L90) <code>accountGroups pairs Global and named accounts with the rich view and degrades without it</code>
- [L125](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L125) <code>Sign in opens the official login panel, starts exactly one begin, renders url/code, and cancel calls cancel once</code>
- [L168](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L168) <code>manual authorization-code panel submits {route, code} and closes after complete</code>
- [L232](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L232) <code>finding 6: closing the panel after a polling transport failure still cancels the login on the host</code>
- [L297](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L297) <code>finding 6: a stale in-flight response of the previous round never closes or completes the retried login</code>
- [L366](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L366) <code>finding 6: a rich-view transport failure is visible with a retry, never a silent downgrade to copy commands</code>
- [L421](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L421) <code>finding 6: a host that does not know the rich endpoint falls back quietly, without an error banner</code>
- [L457](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L457) <code>review: a host answer of idle ends the panel — no endless Waiting — with retry offered</code>
- [L501](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L501) <code>review: an unknown host state is honestly unknown, never mistaken for waiting or for signed out</code>
- [L549](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L549) <code>review: an explicit cancel that fails keeps the panel open with the error, and retry never begins over the corpse</code>
- [L614](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L614) <code>review: Esc behaves like an explicit cancel — failure keeps the panel, the panel itself is focusable</code>
- [L651](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L651) <code>review: signing in again over a live account warns that existing CLI sessions end and are cleared</code>
- [L696](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L696) <code>r3-5: accountGroups gates canAdd on capabilities.namedAccounts when the rich view knows it</code>
- [L729](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L729) <code>r3-5: the Local agents page renders no Add account control for a CLI whose rich verdict is namedAccounts:false</code>
- [L765](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L765) <code>r3-5: a failed cancel offers no Close bypass — only retrying the stop until the host confirms</code>
- [L824](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L824) <code>dangerous challenge url is not rendered as a link and readOnly disables the sign-in control</code>
- [L856](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L856) <code>browser flow with acceptsCode shows the paste-back hint, not the generic browser copy</code>
- [L882](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L882) <code>opening LoginPanel disables Sign out, Edit and Remove on the same row</code>
- [L923](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-account-ui.test.js#L923) <code>Local agents page renders flat peer account rows with a single header Add account button, untouched Custom agents, and one unified hover card</code>

<a id="local-agent-accounts-test-js"></a>

### [local-agent-accounts.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js) · 19

- [L167](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L167) <code>remote boundary: every new account endpoint is explicitly COMPUTER_ONLY and never TEAM</code>
- [L182](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L182) <code>login URL sanitizer: only credential-free https on the CLI's own auth hosts or loopback http survives</code>
- [L209](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L209) <code>rich accounts view: one row per global and named account with contract fields and login state machine</code>
- [L276](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L276) <code>login challenge wire shape: flat fields, frozen terminal spelling (contract)</code>
- [L317](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L317) <code>login begin→status→complete: device flow yields url+userCode, completion flips state and writes no secrets</code>
- [L358](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L358) <code>login cancel kills the CLI process tree and ends in cancelled state</code>
- [L389](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L389) <code>login timeout cleans up the process and reports a timed-out state without credentials</code>
- [L412](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L412) <code>challenge url whitelist: javascript/metadata/non-loopback-http urls are rejected, never surfaced</code>
- [L444](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L444) <code>token-shaped CLI output never surfaces in challenge or status payloads (leak scan)</code>
- [L474](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L474) <code>two named accounts of one CLI log in concurrently with isolated homes; global stays untouched</code>
- [L531](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L531) <code>logout removes credentials, closes the route and clears every session of it (classic and archived included)</code>
- [L572](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L572) <code>the global account is never logged out or altered by a profile logout</code>
- [L599](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L599) <code>per-account single-flight: concurrent logins of one account never run two CLI processes</code>
- [L632](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L632) <code>host dispose kills a hung login process tree and retires its run state</code>
- [L683](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L683) <code>removing a referenced account keeps its route retired and reports reference counts first</code>
- [L731](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L731) <code>reference counts count group rooms and the total covers them</code>
- [L759](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L759) <code>a named account keeps its row and reference counts after its CLI leaves the machine</code>
- [L814](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L814) <code>grok profile specs isolate GROK_HOME and never honor a GROK_AUTH_PATH override</code>
- [L837](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-accounts.test.js#L837) <code>liveFor recycles the CLI process when spec.args changes even if env is identical</code>

<a id="local-agent-context-test-js"></a>

### [local-agent-context.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js) · 39

- [L32](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L32) <code>Devin CLI 3000.12.43, as recorded: context, prompt usage, commands, and its compaction</code>
- [L47](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L47) <code>Codex 0.166, as recorded: the last request is the context, its usage counts apart, compaction is an item</code>
- [L102](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L102) <code>an ACP agent: the context it reports, its compaction on request, and nothing of it in the next answer</code>
- [L125](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L125) <code>an ACP agent that lists no compact command condenses only on its own</code>
- [L133](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L133) <code>cancelling an ACP compaction after its prompt ended still cancels the native work</code>
- [L157](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L157) <code>Codex compaction cancellation uses the compaction item turn, including cancellation before it starts</code>
- [L177](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L177) <code>a refused Codex compaction releases a cancellation waiting for its turn id</code>
- [L192](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L192) 式 · <code>`an accepted Codex compaction releases pending cancellation on ${terminal}`</code>
- [L237](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L237) <code>the handoff note is one more prompt in the CLI session; the next turn sends only what is new</code>
- [L251](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L251) <code>a one-off request runs in a session of its own and closes it</code>
- [L262](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L262) <code>a one-off request the CLI refuses ends at once</code>
- [L279](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L279) <code>Codex one-off requests exit their own processes while the conversation keeps its process</code>
- [L309](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L309) <code>disposing the adapter cancels an in-flight Codex one-off and waits for its process to exit</code>
- [L335](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L335) <code>a one-off session that opens after disposal is closed without starting its prompt</code>
- [L357](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L357) <code>overlapping ACP one-off requests retain their shared process until both finish</code>
- [L384](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L384) <code>Codex condenses in a turn of its own and reports what is left</code>
- [L394](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L394) <code>a CLI that says its context is past its window fails the turn as an overflow</code>
- [L517](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L517) <code>past the check line, the steward on the CLI says switch: the CLI writes the note and the part moves on</code>
- [L530](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L530) <code>work still under way: the CLI condenses and the part stays</code>
- [L540](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L540) <code>a CLI that condensed without saying how full it is now: still past the line at the next turn, the part moves on</code>
- [L552](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L552) <code>below the check line, a compaction the CLI ran on its own still gets the steward</code>
- [L564](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L564) <code>a CLI that reports nothing about its context is not checked</code>
- [L572](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L572) <code>a note the CLI could not write: the part still moves on, with the package</code>
- [L580](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L580) <code>a busy DSH maintenance owner defers local compaction without scheduling a switch</code>
- [L612](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L612) <code>cancelling local compaction does not trigger a background switch</code>
- [L630](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L630) <code>Antigravity 1.5.9, as recorded: models with per-model thinking levels, context window, commands, permissions, and separate cached usage</code>
- [L696](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L696) <code>dispose() unblocks when a non-isolated ACP ask() is stuck waiting in engine.open()</code>
- [L734](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L734) <code>ask() finishing on a shared ACP engine does not close it underneath an in-flight probeModels()</code>
- [L808](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L808) <code>the window a CLI reports is the one its model card shows</code>
- [L828](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L828) <code>a usage-only report does not hand the previous model's window to the new one</code>
- [L868](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L868) <code>Claude Code multi-step turn: preserves full cumulative billed tokens + num_turns calls while keeping single-step context</code>
- [L937](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L937) <code>Codex multi-step turn deduplicates repeated totals, preserves coalesced deltas and cacheWrite, and skips thread/resume catch-up</code>
- [L1080](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L1080) <code>ACP multi-step prompt (Antigravity 1.5.9 recorded trace): counts internal steps, deduplicates identical usage_update, ignores session/load replay</code>
- [L1125](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L1125) <code>mergeUsage accumulates additive tokens and call counts without emitting calls=1 for single-step turns</code>
- [L1134](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L1134) <code>channel run-stats replaces distorted cumulative DSH contextPressure with CLI per-step context occupancy</code>
- [L1218](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L1218) <code>a CLI-reported context window persists across restarts without redundant saves (#1896)</code>
- [L1244](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L1244) <code>settling, suspending on call/permission, or collecting flushes CLI context occupancy to disk (#1896)</code>
- [L1311](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L1311) <code>savedWindow/saveWindow guard prototype keys and custom agent update/remove/adopt clear windows (#1896)</code>
- [L1389](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-context.test.js#L1389) <code>CLI profile config update and removal drop persisted and in-memory windows (#1896)</code>

<a id="local-agent-cwd-3103-test-js"></a>

### [local-agent-cwd-3103.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-cwd-3103.test.js) · 2

- [L67](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-cwd-3103.test.js#L67) <code>a saved folder from an earlier run does not pin the CLI to the team folder (#3103)</code>
- [L84](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-cwd-3103.test.js#L84) <code>a folder the running CLI moved to is kept by the next turn (#3103)</code>

<a id="local-agent-lifecycle-test-js"></a>

### [local-agent-lifecycle.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-lifecycle.test.js) · 1

- [L7](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-lifecycle.test.js#L7) <code>disposing during initial CLI discovery drains the scan without touching an inactive context</code>

<a id="local-agent-login-fixture-test-js"></a>

### [local-agent-login-fixture.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js) · 9

- [L64](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L64) 式 · <code>`fake ${name}: device/browser login prints https URL, completes on trigger, writes credentials in its own home only`</code>
- [L102](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L102) 式 · <code>`fake ${name}: a second login reports already signed in; status and logout round-trip`</code>
- [L128](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L128) 式 · <code>`fake ${name}: login without completion times out and writes no credentials`</code>
- [L147](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L147) 式 · <code>`fake ${name}: scenario knobs — fail, deny, ansi, chunked, stderr`</code>
- [L185](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L185) <code>fake grok: GROK_AUTH_PATH redirects the credential file, GROK_HOME stays the default root</code>
- [L207](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L207) <code>fake claude: browser flow prints no user code; codex device flow does</code>
- [L224](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L224) <code>fake cli: leak scenario prints secret-shaped noise a parser must drop</code>
- [L239](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L239) <code>fake cli: invalid-url scenario prints dangerous urls for whitelist tests</code>
- [L253](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-login-fixture.test.js#L253) <code>fake claude: manual code paste-back accepts the right code and rejects a wrong one</code>

<a id="local-agent-preset-test-js"></a>

### [local-agent-preset.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-preset.test.js) · 3

- [L24](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-preset.test.js#L24) <code>a Bot without a preset runs a local agent on the profile default</code>
- [L31](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-preset.test.js#L31) <code>the group preset wins, then the Bot's own, then the profile default</code>
- [L39](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-preset.test.js#L39) <code>without a permission service the old fallback stands</code>

<a id="local-agent-readonly-test-js"></a>

### [local-agent-readonly.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-readonly.test.js) · 2

- [L95](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-readonly.test.js#L95) <code>read-only window: login/logout write endpoints answer bot/read-only; accounts and login-status stay readable</code>
- [L116](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-readonly.test.js#L116) <code>writable window: write endpoints reach their handler instead of the read-only guard</code>

<a id="local-agent-session-cwd-3153-test-js"></a>

### [local-agent-session-cwd-3153.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-session-cwd-3153.test.js) · 4

- [L61](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-session-cwd-3153.test.js#L61) <code>sessionCwd answers with the folder of the process that is running (#3153)</code>
- [L71](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-session-cwd-3153.test.js#L71) <code>sessionCwd says nothing once the CLI exited on its own (#3153)</code>
- [L86](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-session-cwd-3153.test.js#L86) <code>a Session id in another shape reads the same live entry (#3153)</code>
- [L97](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agent-session-cwd-3153.test.js#L97) <code>sessionCwd says nothing once the idle sweep closed the process (#3153)</code>

<a id="local-agents-2479-2564-test-js"></a>

### [local-agents-2479-2564.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js) · 29

- [L37](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L37) <code>Antigravity reads its file-backed ACP token on Windows, Linux, and file-backed macOS setups (#2479)</code>
- [L57](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L57) <code>an OpenCode-shaped cold probe discovers thought levels hidden behind the default model (#2564)</code>
- [L69](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L69) <code>a cold probe does not flatten the default model's thought options onto every model (#2564)</code>
- [L80](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L80) <code>cold-probe thought-level evidence is preserved in the engine catalog and live config evidence merges into it (#2564)</code>
- [L110](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L110) <code>a peer that dies mid-probe settles fast instead of hanging for the probe budget (#2564)</code>
- [L119](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L119) <code>disposing the adapter mid-probe settles fast instead of hanging for the probe budget (#2564)</code>
- [L130](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L130) <code>a probe stops after one request when set_config_option is not implemented or answers bare (#2564)</code>
- [L142](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L142) <code>an OpenCode catalog with foreign variant entries still runs the model walk (#2564)</code>
- [L152](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L152) <code>live thought_level evidence never clobbers the CLI's own per-model efforts and never synthesizes entries on a variant catalog (#2564)</code>
- [L191](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L191) <code>discoveredModels keeps per-model efforts after open and a model switch (#2564)</code>
- [L210](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L210) <code>a bare switch late in the probe walk still counts the default model's empty levels as variation (#2564)</code>
- [L241](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L241) <code>observed or probed effort evidence never overwrites the CLI-native per-model efforts, in either merge order (#2564)</code>
- [L281](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L281) <code>a late variant catalog prunes the synthetic observed base entry a live update added earlier (#2564)</code>
- [L303](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L303) <code>a complete live config snapshot without thought_level clears stale observed efforts, but never native ones (#2564)</code>
- [L334](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L334) <code>listModels returns the merged catalog: native per-model efforts survive the probe observation (#2564)</code>
- [L359](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L359) <code>a late native per-model effort list overrides earlier observed evidence even across a stale write (#2564)</code>
- [L381](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L381) <code>a real CLI-listed model carrying observed efforts is never pruned when variants exist (#2564)</code>
- [L402](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L402) <code>a synthetic base entry is confirmed, not pruned, once the CLI lists the model itself (#2564)</code>
- [L422](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L422) <code>a stale session snapshot cannot resurrect a pruned synthetic base entry (#2564)</code>
- [L449](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L449) <code>a stale session config cannot resurrect the pruned synthetic base through the parse when the CLI carries no custom efforts (#2564)</code>
- [L477](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L477) <code>a session-only synthetic entry the catalog never listed does not surface in discoveredModels (#2564)</code>
- [L491](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L491) <code>a catalog entry carrying native efforts alongside its &lt;base&gt;-&lt;tier&gt; variants keeps both (#2564)</code>
- [L539](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L539) <code>a config reply whose request predates a newer complete notification cannot restore cleared observed efforts (#2564)</code>
- [L582](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L582) <code>a family whose variants the config lists explicitly does not collapse into a synthetic base (#2564)</code>
- [L612](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L612) <code>folding a variant family keeps native efforts attached to a concrete variant entry (#2564)</code>
- [L652](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L652) <code>probe-synthesized effort entries for separate config-only models never trigger suffix variant grouping (#2564)</code>
- [L737](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L737) <code>a named target goes first and three internal errors stop the walk without model evidence</code>
- [L743](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L743) <code>a successful switch and a different error each reset the consecutive internal errors</code>
- [L751](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2479-2564.test.js#L751) <code>a mismatched model reply cannot establish per-model evidence before the walk fails</code>

<a id="local-agents-2918-test-js"></a>

### [local-agents-2918.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js) · 10

- [L53](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L53) <code>OpenCode reads its credential through XDG_DATA_HOME and needs a real value (#2918)</code>
- [L85](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L85) <code>a Kimi Code 2.x home ignores the 1.x share dir left behind (#2918)</code>
- [L108](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L108) <code>OpenCode 2.x answers from its own database and ignores the leftover auth.json (#2918)</code>
- [L147](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L147) <code>an auth.json written with a byte-order mark still counts (#2918)</code>
- [L162](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L162) <code>a 1.x database without a credential table still falls back to auth.json (#2918)</code>
- [L181](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L181) <code>a relative data-directory override is unknown rather than the default home (#2918)</code>
- [L202](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L202) <code>XDG_DATA_HOME moves the database directory on every platform (#2918)</code>
- [L241](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L241) <code>OPENCODE_DB names the database, and an isolated profile reads no global one (#2918)</code>
- [L282](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L282) <code>an unreadable database beside a 1.x one stays unknown (#2918)</code>
- [L304](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-2918.test.js#L304) <code>Kimi CLI covers both installs, and an explicit KIMI_CODE_HOME stands alone (#2918)</code>

<a id="local-agents-acp-races-test-js"></a>

### [local-agents-acp-races.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js) · 15

- [L34](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L34) 式 · <code>`a forgotten ACP open cannot unregister its replacement (${order})`</code>
- [L70](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L70) <code>parallel opens keep their own per-session config instead of stealing or discarding each other's replies (#2564)</code>
- [L104](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L104) <code>a late setOption reply can overwrite neither the session config nor the cleared catalog evidence (#2564)</code>
- [L149](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L149) <code>a stale setOption reply cannot pin the default tier a newer notification already moved past (#2564)</code>
- [L196](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L196) <code>one session's late reply cannot restore shared catalog efforts another session already cleared (#2564)</code>
- [L262](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L262) <code>a notification that clears a never-listed model keeps a late in-flight reply from resurrecting its efforts through the shared fallback (#2564)</code>
- [L317](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L317) <code>a later concurrent request wins over an earlier one even when the earlier reply lands first (#2564)</code>
- [L367](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L367) <code>closing a coordinator during mode setup cannot spawn a replacement worker for model setup</code>
- [L401](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L401) <code>modelScopedThoughtLevels engines keep each session's own config in discoveredModels across concurrent out-of-order model switches (#2564)</code>
- [L496](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L496) <code>a mode-only config_option_update during an in-flight model switch preserves mode while accepting the reply's model and thought_level (#2564)</code>
- [L582](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L582) <code>a model-only partial reply switching from a reasoning model to a tierless model drops the old thought_level (#2564)</code>
- [L656](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L656) <code>a model-only partial notice switching to a tierless model drops the old thought_level while keeping mode independent (#2564)</code>
- [L723](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L723) <code>an in-flight reply with stale model and fresh thought_level never leaks old tiers onto a newer model (#2564)</code>
- [L837](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L837) <code>a model-only notice confirming model B before the switch reply preserves B's thinking levels so the next prompt switches effort (#2564)</code>
- [L954](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-acp-races.test.js#L954) <code>a thinking-only reply from an older session never reverts newly discovered models in the shared catalog (#2564)</code>

<a id="local-agents-antigravity-retry-test-js"></a>

### [local-agents-antigravity-retry.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js) · 10

- [L176](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L176) 式 · <code>`antigravity: a quiet stream ${recovers ? 'can finish during the CLI retry grace window' : 'still times out when the retry stays silent past the grace'}`</code>
- [L217](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L217) <code>non-antigravity engines get no retry grace: a quiet stream fails at the idle deadline</code>
- [L233](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L233) <code>antigravity: a completed tool re-arms the idle window and the quiet stream after it still gets the grace</code>
- [L265](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L265) <code>an injected idleCloseMs drops the spec grace unless turnIdleGraceMs is injected too</code>
- [L297](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L297) <code>invalid injected turnIdleGraceMs values fall back instead of corrupting the watchdog</code>
- [L327](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L327) <code>an injected turnIdleGraceMs of zero disables the grace at the production idle deadline</code>
- [L339](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L339) <code>idle warm session survives past 10 minutes and re-arms the 10m stall deadline on the next turn</code>
- [L375](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L375) <code>injected idleSessionCloseMs controls idle keepalive independently of running-turn idleCloseMs</code>
- [L412](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L412) <code>an unacknowledged ACP Stop does not get 45m warm keepalive or SessionPool warm exemption</code>
- [L443](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-antigravity-retry.test.js#L443) <code>unacknowledged Stop on Claude Code and Codex also withholds 45m keepalive and warm exemption</code>

<a id="local-agents-codex-custom-provider-signin-4080-test-js"></a>

### [local-agents-codex-custom-provider-signin-4080.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js) · 20

- [L84](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L84) <code>Codex CLI with a custom model_provider is not reported as signed out (#4080)</code>
- [L94](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L94) <code>Codex CLI without a custom model_provider stays signed out when the status command says so (#4080)</code>
- [L100](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L100) <code>a custom provider that still requires OpenAI auth stays signed out (#4080)</code>
- [L111](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L111) <code>openai with requires_openai_auth = false is not reported as signed out (#4080)</code>
- [L119](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L119) <code>a selected profile resolves its model_provider through quoted tables, comments, multiline strings, and a BOM (#4080)</code>
- [L144](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L144) <code>quoted dotted profile and provider ids resolve with literal TOML strings (#4080)</code>
- [L164](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L164) <code>built-in non-OpenAI providers skip OpenAI auth, while an undefined provider stays signed out (#4080)</code>
- [L171](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L171) <code>comments and multiline strings cannot spoof a custom provider (#4080)</code>
- [L190](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L190) <code>an isolated profile reads its own CODEX_HOME config and never falls back to the global home (#4080)</code>
- [L195](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L195) <code>a relative CODEX_HOME is ignored instead of guessing a working directory (#4080)</code>
- [L204](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L204) <code>a logged-in Codex CLI stays signed in even with a custom model_provider (#4080)</code>
- [L209](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L209) <code>a non-file or oversized config.toml is ignored safely (#4080)</code>
- [L230](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L230) <code>inline tables expand into provider and profile paths instead of failing open (#4080)</code>
- [L252](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L252) <code>malformed inline tables fail closed (#4080)</code>
- [L266](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L266) <code>multiline basic strings accept TOML line continuations with trailing horizontal whitespace (#4080)</code>
- [L273](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L273) <code>bare carriage returns inside multiline basic strings fail closed (#4080)</code>
- [L280](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L280) <code>TOML 1.1 \e and \xHH escapes parse while invalid hex fails closed (#4080)</code>
- [L383](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L383) <code>AccountManager login with a custom Codex provider verifies raw OpenAI sign-in and fails a credential-less exit 0 (#4080)</code>
- [L405](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L405) <code>AccountManager logout is idempotent when a custom Codex provider route is already signed out (#4080)</code>
- [L423](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-codex-custom-provider-signin-4080.test.js#L423) <code>successful logout on a custom Codex provider route converges the listing to unknown instead of signed out (#4080)</code>

<a id="local-agents-discover-test-js"></a>

### [local-agents-discover.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js) · 23

- [L10](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L10) <code>Windows desktop bundles resolve only the Codex package and the newest verified Claude CLI</code>
- [L48](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L48) <code>Windows launches prefer user CLIs and rediscover a moved desktop bundle within the cache lifetime</code>
- [L86](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L86) <code>launches waiting on a stale background scan share a fresh Windows bundle scan</code>
- [L109](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L109) <code>Windows sign-in commands quote discovered desktop executables inside and outside profiles</code>
- [L129](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L129) <code>Windows pi-acp resolves standalone Pi through PATH and PATHEXT (#1795)</code>
- [L147](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L147) <code>Windows lookup skips relative PATH directories</code>
- [L156](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L156) <code>Windows lookup deduplicates normalized PATH entries without folding case</code>
- [L172](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L172) <code>Windows lookup only returns executable or batch extensions</code>
- [L189](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L189) <code>Windows pi-acp preserves environment overrides regardless of key casing</code>
- [L196](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L196) <code>Windows resolves dotted command names unless their suffix is already in PATHEXT</code>
- [L212](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L212) <code>on Windows an npm shim starts its Node script with the arguments intact (spawn EINVAL)</code>
- [L221](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L221) <code>on Windows an npm shim for a program starts the program</code>
- [L226](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L226) <code>on Windows a pnpm shim starts its Node script</code>
- [L232](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L232) <code>on Windows a Node batch launcher leaves extensionless entrypoint resolution to Node</code>
- [L242](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L242) <code>on Windows the Cursor CLI batch launcher runs through cmd.exe even with Node on PATH</code>
- [L259](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L259) <code>another batch file runs through cmd.exe only with plain arguments</code>
- [L268](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L268) <code>elsewhere, and for an .exe, the executable starts as found</code>
- [L275](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L275) <code>an agent CLI installed by npm starts on Windows</code>
- [L294](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L294) <code>finding a CLI never waits on npm, and npm's global folder joins in the background</code>
- [L326](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L326) <code>on Windows an Antigravity .exe in LocalAppData launches directly</code>
- [L331](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L331) <code>findExecutable skips a directory matching the binary name (#1407) and findEngineExecutable resolves aliases</code>
- [L348](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L348) <code>the Qoder engine finds the Qoder CN CLI under its own command names (#1849)</code>
- [L364](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-discover.test.js#L364) <code>cleanEnv strips DEEPSEEK_ variables along with agent tokens</code>

<a id="local-agents-env-test-js"></a>

### [local-agents-env.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-env.test.js) · 2

- [L9](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-env.test.js#L9) <code>agent subprocesses retain environment sign-in and unrelated names containing credential words</code>
- [L38](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-env.test.js#L38) <code>inherited Git command-line config is removed as one group while normal user config remains usable</code>

<a id="local-agents-lines-test-js"></a>

### [local-agents-lines.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-lines.test.js) · 5

- [L12](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-lines.test.js#L12) <code>a line split across chunks comes out whole</code>
- [L16](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-lines.test.js#L16) <code>CRLF endings and blank lines are dropped</code>
- [L20](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-lines.test.js#L20) <code>many lines in one chunk come out in order</code>
- [L25](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-lines.test.js#L25) <code>one huge line in many chunks is joined once its newline arrives</code>
- [L33](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-lines.test.js#L33) <code>a last line without a newline is held back</code>

<a id="local-agents-loop-test-js"></a>

### [local-agents-loop.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js) · 56

- [L84](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L84) <code>a stored Bot on a taken local route fails without calling the owning adapter (#1390)</code>
- [L121](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L121) <code>a real loop turn streams the CLI answer and ends completed</code>
- [L134](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L134) <code>a real OpenCode turn validates the saved level in its own workspace</code>
- [L169](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L169) <code>a bridged team tool round-trips through real DSH dispatch</code>
- [L188](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L188) <code>input during a running turn reaches the CLI as the next prompt</code>
- [L202](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L202) <code>a permission prompt reaches the approval service and fails closed</code>
- [L225](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L225) <code>user image saved in LocalAttachmentStore reaches the local agent through the real loop</code>
- [L277](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L277) <code>the local-agent bridge calls scoped DSH present in the originating Session</code>
- [L303](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L303) <code>a Session with no Bot on a local route asks for the CLI permission prompt (#2466)</code>
- [L318](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L318) <code>a Session with no Bot on a local route follows its own full-access preset (#2466)</code>
- [L330](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L330) <code>a Session with no Bot on Auto review still asks for the CLI permission prompt (#2466)</code>
- [L343](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L343) <code>a Session with no Bot follows the sandbox its preset writes through (#2466)</code>
- [L356](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L356) <code>a local agent refuses to review its own pending action instead of stalling (#2466)</code>
- [L366](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L366) 式 · <code>`a Session with no Bot and ${name} runs read-only, not on the profile default (#2466)`</code>
- [L380](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L380) <code>a Session with no Bot does not start its turn when the CLI refuses the read-only fallback (#2466)</code>
- [L394](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L394) <code>a Session with no Bot on an explicit read-only preset does not start its turn when the CLI refuses the mode (#2466)</code>
- [L406](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L406) <code>a maintenance note does not prompt a CLI that lacks the required mode (#2466)</code>
- [L442](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L442) <code>a required ACP mode is checked after the thinking level switch, right before the prompt (#2466)</code>
- [L450](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L450) <code>a mode notice that comes with the switch acknowledgement is kept (#2466)</code>
- [L460](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L460) <code>a mode switch counts as the mode its reply reports (#2466)</code>
- [L466](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L466) <code>a mode notice after a cancel still counts for the next prompt (#2466)</code>
- [L480](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L480) <code>a switch reply that confirms the mode wins over an older notice (#2466)</code>
- [L488](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L488) <code>a notice that arrives after the switch reply wins over it (#2466)</code>
- [L494](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L494) <code>a thinking-level reply that reports the mode counts before the prompt (#2466)</code>
- [L502](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L502) <code>a Session with no Bot stops the turn when the CLI leaves read-only mid-turn (#2466)</code>
- [L511](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L511) <code>a required ACP mode comes back after the CLI switches itself (#2466)</code>
- [L521](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L521) <code>a mode notice right after the turn replied does not fail that turn (#2466)</code>
- [L531](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L531) 式 · <code>`a pending approval is refused once the Session turned read-only, with ${name} (#2466)`</code>
- [L546](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L546) <code>an error reply followed by a mode notice reports the error, not the mode (#2466)</code>
- [L555](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L555) <code>a legacy set_mode switch counts even after a notice came before it (#2466)</code>
- [L617](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L617) <code>local ACP Bot: user steer immediately cancels a running hung turn and answers the steer</code>
- [L648](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L648) <code>local ACP Bot: user steer arriving during a bridged MCP tool cancels the stale ACP turn immediately</code>
- [L694](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L694) <code>local ACP Bot: a chained loopback tool call fired before session/cancel lands is refused instead of entering the replacement turn</code>
- [L764](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L764) <code>local Claude Bot: user steer immediately interrupts a stalled turn and delivers the next prompt cleanly</code>
- [L792](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L792) <code>local Codex Bot: user steer immediately interrupts a held turn and starts the steered turn cleanly</code>
- [L820](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L820) <code>local ACP Bot: aborting before dispatch during cancel-ack wait rolls back handed cursor so no steer is dropped</code>
- [L869](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L869) <code>local ACP Bot: cancel-ack timeout isolates the next turn so late updates and permissions from the old peer cannot leak</code>
- [L931](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L931) <code>local Codex Bot: aborting after turn/start reaches the wire marks the steer handed and does not duplicate it</code>
- [L996](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L996) <code>local Codex Bot: interrupt timeout recovers seamlessly on a fresh process and delivers the steer without failing</code>
- [L1043](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1043) <code>local ACP Bot: secret card answer folds into the suspended request_secret call instead of emitting a stale waiting reply</code>
- [L1089](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1089) <code>local ACP Bot: ask_user answer folds into the suspended ask_user call via callId without a stale waiting reply</code>
- [L1133](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1133) <code>local ACP Bot: image-bearing user reply after request_secret cancels cleanly and forwards the image without a stale reply</code>
- [L1184](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1184) <code>local Claude Bot: secret card answer folds into the suspended request_secret call without a stale waiting reply</code>
- [L1221](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1221) <code>local ACP Bot: plain text user steer during non-concluding show_view still cancels immediately instead of folding</code>
- [L1262](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1262) <code>local ACP Bot: multiple ask_user cards route each callId answer to its own call and never fall back from an errored callId</code>
- [L1342](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1342) <code>local Codex Bot: secret card answer folds into the suspended request_secret call without a stale waiting reply</code>
- [L1379](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1379) <code>local ACP Bot: warm worker exit after folding a secret card answer reconnects once and preserves the answer</code>
- [L1420](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1420) <code>local ACP Bot: two request_secret cards route strictly by callId and refuse to guess when callId is absent</code>
- [L1498](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1498) <code>local ACP Bot: an unrelated still-open MCP call never steals a callId card answer or a plain human steer</code>
- [L1623](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1623) <code>local ACP Bot: mail_send receipt folds only on exact callId match and ignores older/callId-less mail notes</code>
- [L1709](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1709) <code>local ACP Bot: willInterruptAcp defers pending tool resolution past slow async image loading until cancel fires</code>
- [L1776](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1776) <code>local ACP Bot under a real PtcExecutor: a card answer folds by rootCallId into the suspended outer run_code call</code>
- [L1863](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1863) <code>local ACP Bot: mixed coordination redelivery folds the secret card receipt first without STALE_WAIT and preserves the plain message for the next turn</code>
- [L1999](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L1999) <code>local ACP Bot: a tools/call HTTP request started before stopTurn is refused even after startTurn dispatches the replacement prompt</code>
- [L2082](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L2082) <code>local ACP Bot: late async stdin.write callback from a cancelled turn must not reopen loopback admission</code>
- [L2155](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-loop.test.js#L2155) <code>local ACP Bot: replacement turn admits POST /mcp arriving before async stdin.write callback fires</code>

<a id="local-agents-mcp-body-cap-test-js"></a>

### [local-agents-mcp-body-cap.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js) · 13

- [L101](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L101) <code>loopback MCP body cap: defaults exist and constructor validation falls back to them</code>
- [L117](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L117) <code>loopback MCP body cap: initialize, tools/list and tools/call within the limit work normally</code>
- [L139](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L139) <code>loopback MCP body cap: exactly maxBodyBytes succeeds and maxBodyBytes + 1 is a 413, counted in UTF-8 bytes</code>
- [L153](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L153) <code>loopback MCP body cap: multi-byte characters cannot smuggle bytes past the cap through UTF-16 length</code>
- [L166](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L166) <code>loopback MCP body cap: an oversized Content-Length (including &gt;15-digit uint64 integers) fails fast with 413 and Connection: close</code>
- [L188](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L188) <code>loopback MCP body cap: a chunked body over the limit is rejected mid-stream with 413 and Connection: close</code>
- [L206](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L206) <code>loopback MCP body cap: heavily fragmented chunked body copies into bounded slabs cleanly at exact cap and +1</code>
- [L236](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L236) <code>loopback MCP body cap: a stalled body times out with 408 and Connection: close</code>
- [L255](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L255) <code>loopback MCP body cap: trickling bytes cannot extend the total read deadline</code>
- [L277](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L277) <code>loopback MCP body cap: a client destroying its socket mid-body during an active chunked read leaves the server healthy</code>
- [L308](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L308) <code>loopback MCP body cap: LoopbackMcp.close() aborts an in-flight body read cleanly without unhandled rejections</code>
- [L341](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L341) <code>loopback MCP body cap: transport guards and auth still answer before the body is read</code>
- [L355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-body-cap.test.js#L355) <code>loopback MCP admission epoch: a tools/call whose HTTP headers arrived before cancel is refused even after admission reopens for the next turn</code>

<a id="local-agents-mcp-reconnect-test-js"></a>

### [local-agents-mcp-reconnect.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js) · 43

- [L131](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L131) <code>LoopbackMcp detach fails in-flight calls, rejects direct detached calls safely, keeps SSE open, and rebind restores calls</code>
- [L207](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L207) 式 · <code>`shared-process ACP retains and rebinds ${transport} MCP across idle teardown and notifies tool changes (#3119)`</code>
- [L309](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L309) <code>shared-process ACP model and preset switch hot-recycle reuses the same MCP and PID</code>
- [L357](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L357) <code>shared CLI crash (SIGKILL) closes retained MCPs immediately and recovers on respawn</code>
- [L400](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L400) <code>explicit closeSession, closeRoute, dispose, and route switch clean up retained MCPs</code>
- [L498](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L498) <code>maintain() (note and compact) preserves an idle session retained MCP and unloads cold sessions so future tools are not poisoned</code>
- [L574](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L574) <code>cwdPerProcess shared ACP retains per-worker MCPs and closes them when the worker retires</code>
- [L639](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L639) <code>P1-1: stale session from crashed peer never cancels, closes, or wipes cache of a new peer session with the same CLI id</code>
- [L702](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L702) 式 · <code>`P1-2a: empty live after idle + no-new-input stream + closeSession never strands warm peer (${closeMode})`</code>
- [L783](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L783) 式 · <code>`P1-2b: cwdPerProcess cwd switch and switch back never leaves a warm worker holding a closed MCP (${closeMode})`</code>
- [L854](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L854) 式 · <code>`P1-2c: route switch and switch back never leaves a warm peer holding a closed MCP (${closeMode})`</code>
- [L907](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L907) 式 · <code>`P1-3: cold maintain() (note and compact) isolates from warm shared CLI when unload cannot be confirmed (${closeMode})`</code>
- [L963](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L963) <code>P1-4: concurrent stream() serializes behind async closeSession() and cold maintain() barriers</code>
- [L1018](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1018) <code>P2-1: explicit closeSession() retires the idle cwdPerProcess worker and kills its child process</code>
- [L1059](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1059) <code>P2-2: does not retain MCP when transport fell back to none (--reject-mcp) and rejects undefined cliSessionId claims</code>
- [L1101](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1101) <code>P2-3: interleaved LoopbackMcp.listen() and closeLive() never leaks a listening server</code>
- [L1141](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1141) <code>P2-4: LoopbackMcp POST headers arriving before rebind() and body finishing after rebind() never dispatch to new live</code>
- [L1216](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1216) <code>P2-5: LoopbackMcp tracks lastServedToolSig across detached tools/list so rebind detects A -&gt; B (detached) -&gt; A drift</code>
- [L1273](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1273) <code>R2 P1-1: concurrent maintain() calls on the same session serialize FIFO without deadlocking</code>
- [L1329](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1329) 式 · <code>`R2 P1-2a: closeSession() mid-session/load re-retains claimed MCP when unload is unavailable (${closeMode})`</code>
- [L1385](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1385) 式 · <code>`R2 P1-2b: claimRetainedMcp cliSessionId mismatch leaves retained MCP intact when unload fails (${closeMode})`</code>
- [L1425](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1425) <code>R2 P1-3: post-crash compact() preserves saved cliSessionId, only resumes, and never clears cliSessionId on failure</code>
- [L1488](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1488) <code>R2 P1-4: shared maintain() falls back to isolated worker if verified peer dies before openFor()</code>
- [L1545](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1545) <code>R2 P1-5: concurrent cold stream() with input + empty stream() across multi-route engines do not clobber each other</code>
- [L1582](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1582) <code>R2 P2-1: spawnIsolatedWorker uses isolated sessionEfforts and commands caches without mutating shared peer</code>
- [L1616](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1616) <code>R3 P1-1: same-tick stream() + note() and mid-setup note() never race on event-consumer ownership</code>
- [L1676](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1676) <code>R3 P1-2: closeSession() mid-session/load awaits open teardown and never closes a newly reopened session</code>
- [L1748](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1748) 式 · <code>`R3 P1-3: closeSession() mid-load on fresh attach (first resume of saved session) retains MCP when unload fails (${closeMode})`</code>
- [L1816](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1816) <code>R3 P1-4: shared maintain() falls back to isolated worker if retained MCP entry is unloaded between check and load on same peer</code>
- [L1889](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1889) <code>R3 P2-1: spawnIsolatedWorker clones catalog so isolated available_commands_update never mutates shared catalog.commands</code>
- [L1930](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L1930) <code>R4 P1-1: permission change during shared maintain() retry retires retained entry and falls back to isolated worker without losing MCP</code>
- [L2014](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2014) 式 · <code>`R4 P1-2: explicit ${closeKind}() during paused shared maintain() terminates immediately without spawning an isolated worker`</code>
- [L2103](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2103) 式 · <code>`R4 P1-3: non-timeout session/load auth failure + concurrent close preserves MCP liveness so next turn succeeds (${closeMode})`</code>
- [L2226](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2226) <code>R5 P1-1a: explicit closeSession() aborts shared maintain() stuck in cwd resolution and releases session barrier</code>
- [L2308](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2308) 式 · <code>`R5 P1-1b: explicit ${closeKind}() during shared maintain() note() holdMode rejects cleanly, never resolves "", and never sends session/prompt`</code>
- [L2389](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2389) 式 · <code>`R5 P1-2: interleaving claimRetainedMcp + closeSession() + reopen waits for old session/close before new session/load (${claimMode})`</code>
- [L2522](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2522) <code>R6 P1-2: toolsFor throw inside claimRetainedMcp onClaimed keeps retained MCP owned for retry and dispose cleanup</code>
- [L2608](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2608) <code>R6 P1-3: local session/close timeout keeps unload barrier active until delayed CLI close finishes</code>
- [L2675](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2675) <code>R6 P2: cancelling note() aborts in-flight open() config RPC and releases maintenance barrier immediately</code>
- [L2748](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2748) <code>R7 P1-1/P1-2/P1-3: failed prompt write sets reachedCli=false, detach() tolerates toolsFor throw, and close retry deduplicates session/close</code>
- [L2891](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L2891) <code>R8 P1-1/P1-2: wedged session/close recovers session A on isolated worker without disrupting B, and closed/async-failing stdin reports reachedCli=false</code>
- [L3182](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L3182) <code>R10: recovery worker fallback to shared after crash, nested recovery, late idle close retire, and cwdPerProcess pinned maintenance</code>
- [L3477](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-reconnect.test.js#L3477) <code>R11: peer-scoped unload never closes another cwd worker MCP, and returning to shared cleans nested recovery subtree</code>

<a id="local-agents-mcp-retry-dedup-test-js"></a>

### [local-agents-mcp-retry-dedup.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-retry-dedup.test.js) · 3

- [L85](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-retry-dedup.test.js#L85) <code>loopback MCP reconnect + retry of ask_user coalesces onto the pending card instead of emitting a duplicate (#2279)</code>
- [L148](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-retry-dedup.test.js#L148) <code>half-open duplicate ask_user before the first SSE closes still coalesces onto the open card (#2279)</code>
- [L167](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-retry-dedup.test.js#L167) <code>non-card tools coalesce only after disconnect, never when genuinely invoked concurrently (#2279)</code>

<a id="local-agents-mcp-schema-test-js"></a>

### [local-agents-mcp-schema.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-schema.test.js) · 6

- [L40](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-schema.test.js#L40) <code>tools/list over HTTP carries no array type union anywhere in the inputSchema (#2261)</code>
- [L123](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-schema.test.js#L123) <code>flattenSchema keeps its primitive and array passthrough while objects go through plainToolSchema</code>
- [L163](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-schema.test.js#L163) <code>LoopbackMcp without schemaBudget returns all tools verbatim with no meta-tools (#2212)</code>
- [L186](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-schema.test.js#L186) <code>LoopbackMcp progressive disclosure stays within schemaBudget, prioritizes core tools, and enforces live authorization (#2212)</code>
- [L302](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-schema.test.js#L302) <code>packMcpTools keeps full DS Bot teamTools safely under agy 16 KiB cap and stays bounded with 100+ deferred tools (#2212)</code>
- [L341](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-schema.test.js#L341) <code>LocalAgentAdapter.ensureMcp wires spec.mcpSchemaBudget into LoopbackMcp (#2212)</code>

<a id="local-agents-mcp-security-test-js"></a>

### [local-agents-mcp-security.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-security.test.js) · 5

- [L45](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-security.test.js#L45) <code>loopback MCP: the legitimate Host shapes pass with the bearer token</code>
- [L62](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-security.test.js#L62) <code>loopback MCP: rebound, look-alike, and wrong-port Host headers get 403 before auth</code>
- [L94](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-security.test.js#L94) <code>loopback MCP: non-loopback and opaque Origins get 403; loopback origins pass</code>
- [L118](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-security.test.js#L118) <code>loopback MCP: non-canonical loopback-looking Origins get 403 (userinfo, path, port 0)</code>
- [L142](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-mcp-security.test.js#L142) <code>loopback MCP: auth still applies after the transport guard passes</code>

<a id="local-agents-model-catalog-test-js"></a>

### [local-agents-model-catalog.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js) · 26

- [L32](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L32) <code>parseModelListing reads the recorded `agy models` output into all 27 concrete entries</code>
- [L43](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L43) <code>parseModelListing drops headers, progress lines and noise</code>
- [L62](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L62) <code>parseModelListing strips ANSI color codes before reading ids</code>
- [L73](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L73) <code>the full recorded session/new parses into per-model thinking levels, carbon and hydrogen included</code>
- [L97](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L97) <code>every advertised thinking level maps back to the exact concrete variant id the CLI takes</code>
- [L110](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L110) <code>variant parsing keeps canonical level order however the catalog orders its entries</code>
- [L117](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L117) <code>a config_option_update notice parsed against remembered variants does not flatten the levels</code>
- [L144](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L144) <code>a degraded session/new reply merged with the `agy models` listing yields the full catalog</code>
- [L180](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L180) <code>an empty-models reply merged with the listing still yields the full catalog</code>
- [L191](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L191) <code>agents without a variant map keep the flat thinking-level fallback</code>
- [L203](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L203) <code>an explicit empty per-model effort list means no reasoning levels, not the shared fallback</code>
- [L221](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L221) <code>per-model effort entries normalize strings and object ids, skipping empty ids</code>
- [L244](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L244) <code>legacy agents without a model config list their entries verbatim</code>
- [L302](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L302) 式 · <code>`a degraded ACP probe merged with the CLI listing restores the full catalog (cwdPerProcess=${cwdPerProcess})`</code>
- [L318](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L318) <code>without the listing command the same degraded probe still shows only the subset (control)</code>
- [L341](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L341) <code>a model switch notice does not flatten the cached catalog levels</code>
- [L364](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L364) <code>cwdPerProcess workers share the probe evidence: a live notice in any folder keeps the full catalog</code>
- [L417](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L417) <code>invalidateListed resets the shared catalog for the whole family and a re-probe repopulates it</code>
- [L488](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L488) <code>ACP empty catalog retries on a fresh worker and replaces the failed attachment</code>
- [L507](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L507) <code>ACP empty catalog recovers on the second graduated retry after two consecutive empty catalogs</code>
- [L524](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L524) <code>ACP repeated empty catalog reports a transient failure after default graduated retries</code>
- [L597](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L597) <code>aborting main chat or ask() during the second empty-catalog backoff does not spawn a third worker and reclaims idle live</code>
- [L764](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L764) <code>stale idle timer after cancelled cold start does not kill a subsequent pending open, and exhausted retries reclaim MCP</code>
- [L868](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L868) <code>ACP shared peer reports an empty catalog as transient and keeps other sessions usable</code>
- [L883](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L883) <code>ACP fresh worker uses the model config method learned by its family</code>
- [L895](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-model-catalog.test.js#L895) <code>empty adapter probes preserve a warm catalog and probe again after a cold empty reply</code>

<a id="local-agents-probe-hardening-test-js"></a>

### [local-agents-probe-hardening.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js) · 7

- [L92](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js#L92) <code>probeEnv injects MISE_OFFLINE=1 without affecting cleanEnv, and respects explicit overrides</code>
- [L144](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js#L144) <code>runProbeCommand force-kills SIGTERM-ignoring child and grandchild processes on timeout, abort, and output overflow</code>
- [L258](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js#L258) <code>probeVersion, probeSignIn fallback, and terminateChild force-kill SIGTERM-ignoring processes</code>
- [L362](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js#L362) <code>terminateChild on win32 invokes taskkill /T /F first without prematurely calling child.kill()</code>
- [L394](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js#L394) <code>ACP model probe injects MISE_OFFLINE=1 while live session keeps cleanEnv, and stale probes never overwrite refresh or live session models</code>
- [L591](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js#L591) <code>dropModelCache without immediate re-probe still discards an in-flight pre-refresh probe</code>
- [L630](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-probe-hardening.test.js#L630) <code>index.js probeVersions uses epoch guards so a slow pre-refresh version probe cannot overwrite refreshed version</code>

<a id="local-agents-profiles-test-js"></a>

### [local-agents-profiles.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js) · 8

- [L70](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L70) <code>profile route parsing, validation, env isolation, and sign-in hints</code>
- [L371](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L371) <code>client agent-routes inherit logos/badges for profiles and isolate model menus per profile</code>
- [L400](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L400) <code>two concurrent profiles of the same CLI spawn isolated processes with distinct config dirs (Claude, Codex)</code>
- [L551](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L551) <code>probeSignIn isolates profile env, file fallbacks, and skips macOS Keychain for isolated profiles</code>
- [L651](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L651) <code>profile CRUD endpoints create 0o700 dirs, register routes, probe independently, reload on update, and preserve files on remove</code>
- [L855](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L855) <code>updating or removing a profile during an active reply fails the stream explicitly and rolls back unread markers</code>
- [L1096](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L1096) <code>removing and recreating a profile with the same name allocates a fresh route and never silently rebinds existing Bots</code>
- [L1220](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-profiles.test.js#L1220) <code>liveFor re-resolves Codex profile after async secret preparation so retired CODEX_HOME is never spawned</code>

<a id="local-agents-quota-failover-test-js"></a>

### [local-agents-quota-failover.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js) · 11

- [L74](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L74) <code>parseQuotaCooldownMs parses real Antigravity reset durations, ISO timestamps, retryAfterMs, and bounded fallbacks</code>
- [L126](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L126) <code>QuotaFailoverPool enforces strict same-engine boundaries, sign-in/gate guards, ranking, and cooldown recovery</code>
- [L193](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L193) <code>LocalAgentAdapter automatically fails over across Antigravity accounts on LOCAL_AGENT_QUOTA without cross-account session bleed, and recovers after cooldown</code>
- [L368](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L368) <code>LocalAgentAdapter does NOT replay mid-stream after partial output on LOCAL_AGENT_QUOTA, and arms failover for next turn</code>
- [L449](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L449) <code>Antigravity and Devin named profile isolation contracts + profile fork capability fix</code>
- [L531](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L531) <code>models agent/request-error short-circuits LOCAL_AGENT_QUOTA without spinning on retry policies</code>
- [L602](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L602) <code>a late healthy stream completion does not erase a fresher cooldown written by a concurrent failure</code>
- [L669](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L669) <code>a late healthy auxiliary ask does not erase a fresher cooldown written by a concurrent failure</code>
- [L777](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L777) <code>a fully cooling pool fails a stream fast without spawning any CLI, naming the recovery window</code>
- [L811](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L811) <code>a fully cooling pool fails an auxiliary ask fast without spawning any CLI, naming the recovery window</code>
- [L838](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-failover.test.js#L838) <code>a lone signed-in account in cooldown fails fast consistently, while a healthy one is never blocked</code>

<a id="local-agents-quota-ui-test-js"></a>

### [local-agents-quota-ui.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js) · 7

- [L13](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js#L13) <code>LocalAgentsPage prefetches quotas on mount and shows one right-aligned floating popover on hover</code>
- [L213](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js#L213) <code>forced Refresh supersedes in-flight prefetch, readOnly disables Refresh, and profile/logout mutations invalidate client quota cache</code>
- [L342](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js#L342) <code>QuotaHoverRow pinned Escape yields to higher-priority SelectMenu and avoids ghost-pinning unsupported rows</code>
- [L467](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js#L467) <code>out-of-order LocalAgentsPage reload response cannot resurrect removed accounts or stale quotas</code>
- [L544](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js#L544) <code>overlapping Refresh + account removal still force-refreshes remaining routes without resurrecting removed account</code>
- [L616](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js#L616) <code>overlapping Refresh resolving BEFORE newer account-removal reload waits for newer view before probing quotas</code>
- [L686](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota-ui.test.js#L686) <code>UsageQuotasCard auto-loads quotas, supports multi-account labels, and stays hidden when empty</code>

<a id="local-agents-quota-test-js"></a>

### [local-agents-quota.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js) · 15

- [L37](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L37) <code>Antigravity quota keeps real zero distinct from disabled and unknown windows</code>
- [L67](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L67) <code>Antigravity quota puts weekly and five-hour windows in the same model group</code>
- [L85](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L85) <code>Antigravity &gt;= 1.5.22 prefers `usage --json` and never falls back to `-p /usage` on unknown command</code>
- [L107](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L107) <code>Antigravity latches unsupported if a CLI turns /usage into a billed model turn</code>
- [L117](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L117) <code>Antigravity quota keeps nested groups separate from each other and flat entries</code>
- [L150](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L150) <code>Antigravity quota rejects malformed buckets even when the group has a window</code>
- [L158](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L158) <code>Antigravity quota does not return raw CLI output on failure</code>
- [L165](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L165) <code>Antigravity quota times out and reaps the CLI</code>
- [L178](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L178) <code>Codex quota parser maps primary/secondary windows and ignores non-main sub-limits</code>
- [L217](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L217) <code>Codex quota probe speaks read-only app-server RPC and reuses live peer first</code>
- [L253](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L253) <code>Claude quota parser and control_request probe map rolling, scoped, spend, and live events</code>
- [L327](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L327) <code>Grok quota probe parses usage JSON and latches unsupported subcommands</code>
- [L339](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L339) <code>QuotaProbes keeps last good reading on transient errors, backs off, and accepts live ingestion</code>
- [L402](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L402) <code>probeGrokQuota passes --leader-socket for isolated profiles and fails closed on symlinked socketDir</code>
- [L428](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-quota.test.js#L428) <code>probeGrokQuota with socketDir rejecting flag does not permanently latch the global binary path</code>

<a id="local-agents-secrets-3755-test-js"></a>

### [local-agents-secrets-3755.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js) · 24

- [L155](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L155) <code>supportsSecretEnv declares explicit per-engine capability, disables shared external daemons, and preserves custom opt-out</code>
- [L176](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L176) <code>Antigravity ACP injects scoped secrets per session, blocks host leaks, isolates cross-Bot, and refreshes on grant/rotate/revoke (#3755)</code>
- [L277](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L277) <code>shared-process ACP isolates secret-bearing sessions away from shared peer, preserves sibling peer, and handles grant/revoke cleanly (#3755)</code>
- [L357](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L357) <code>shared-process ACP without session/close transitions cleanly between shared peer and isolated secret worker (#3755)</code>
- [L392](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L392) <code>ACP replaces its process cleanly when secrets change while suspended on a bridged call (#3755)</code>
- [L433](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L433) <code>Claude Code injects scoped secrets per session, blocks host leaks, isolates cross-Bot, and refreshes on grant/rotate/revoke (#3755)</code>
- [L518](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L518) <code>Claude Code replaces its process cleanly when secrets change while suspended on a bridged call (#3755)</code>
- [L556](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L556) <code>an engine opting out with supportsSecretEnv: false never receives secret env and list_secrets reports unavailability truthfully</code>
- [L626](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L626) <code>ephemeral ask() and cwdPerProcess ACP never borrow secret-isolated workers or leak session secrets (#3755)</code>
- [L663](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L663) <code>idle-closed shared-process ACP session with retained MCP cleanly evicts retained entry when granted a secret (#3755)</code>
- [L701](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L701) <code>P1-1a: secretsChanged() immediately terminates suspended secret sessions without waiting for a future stream()</code>
- [L756](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L756) <code>P1-1b: secretsChanged() during a running turn recycles before queued Turn 2 and closes immediately when queue is empty</code>
- [L881](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L881) <code>P1-2: closeRetainedSession honors forceRelease during concurrent closing, stale generation, and fires onUnloaded once</code>
- [L957](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L957) <code>P1-3: late forget(id, { expectedSession }) never poisons a concurrent in-flight secret open</code>
- [L1009](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1009) <code>P1-4: revoking secrets mid-open immediately kills hanging dedicated secret child and dispose() awaits closingWorkers</code>
- [L1077](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1077) <code>P2-2: openInSecretWorker drains and automatically retires a superseded recovery worker with active session or in-flight open</code>
- [L1185](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1185) <code>createRuntime end-to-end secret-set, file-mode 0600 creation, onSecretPrefsChanged, and secret-delete cleanup</code>
- [L1243](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1243) <code>probeModels() / listModels() never borrow secret-isolated workers or receive secret env</code>
- [L1295](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1295) <code>P2-1: list_secrets, request_secret, savedNote, and adapter instructions stay truthful for supportsSecretEnv: false and group local-agent sessions</code>
- [L1413](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1413) <code>secretsChangedPending re-entrancy processes mutations arriving during an in-flight secretsChanged() pass</code>
- [L1461](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1461) <code>R2 P1-2: aborting during slow openEngineSession or before sendInput inside reopenStaleLive preserves queued m3 and retries cleanly</code>
- [L1618](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1618) <code>R2 P1-3: non-fatal prompt error on a secretsStale live with pending calls still closes stale process immediately</code>
- [L1672](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1672) <code>R2 P2-2: synchronous re-entrant secretsChanged() during secretEnvForSession() awaits full completion</code>
- [L1730](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-secrets-3755.test.js#L1730) <code>closeLive rechecks engineInUse after awaiting worker exit so a sibling turn on the same cached route survives</code>

<a id="local-agents-signin-test-js"></a>

### [local-agents-signin.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js) · 24

- [L122](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L122) <code>conflicted custom agents stay manageable but are absent from CLI choices</code>
- [L147](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L147) <code>LocalAgentsPage renders a loading state while scanning and Retry on error instead of a blank void</code>
- [L162](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L162) <code>clicking Sign in says the command was copied and where to run it</code>
- [L178](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L178) <code>a refused clipboard write shows a visible error with the command</code>
- [L192](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L192) <code>a browser without a clipboard shows the error instead of doing nothing</code>
- [L203](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L203) <code>an agent that is already signed in shows Signed in without a Sign in button</code>
- [L229](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L229) <code>OpenCode reports a sign-in check and shows its Sign in button (#2918)</code>
- [L244](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L244) <code>Antigravity with unknown sign-in renders its logo, Sign in button, no state label, and copies agy acp --login</code>
- [L264](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L264) <code>a CLI with no sign-in check shows Sign-in unknown instead of looking signed out (#2648)</code>
- [L276](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L276) <code>a CLI whose sign-in check answered null still reads as signed out, not unknown (#2648)</code>
- [L286](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L286) <code>Antigravity detects sign-in via macOS Keychain, Windows Credential Manager, or file fallbacks (#2479, #2684)</code>
- [L394](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L394) <code>cmdkeyHasTarget matches exact Windows Credential Manager targets across locales and rejects spoofs (#2684)</code>
- [L416](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L416) <code>Grok CLI shows a cached browser login and clears it after logout (#2648)</code>
- [L456](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L456) <code>Grok CLI uses the selected auth file before GROK_HOME or the default home (#2648)</code>
- [L483](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L483) <code>CodeBuddy Code is signed in while its session file holds a login and it has not logged out (#1835)</code>
- [L507](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L507) <code>Local Agents detects Qoder CN sign-in without using its credential for global Qoder (#2179)</code>
- [L645](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L645) <code>Qoder sign-in lookup keeps POSIX paths case-sensitive end to end (#4139 R2)</code>
- [L709](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L709) <code>executable command keys fold case strictly by platform, never by extension (#4139 R2)</code>
- [L736](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L736) <code>AgentBadge adapts dark monochrome SVG logos to theme ink and preserves brand colors</code>
- [L747](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L747) <code>probeSignIn parses JSON status, auth error phrases, and credential file fallback (#1439)</code>
- [L779](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L779) <code>Devin CLI falls back to credentials.toml on status timeout, while explicit logout still wins</code>
- [L856](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L856) <code>Cursor CLI falls back to macOS Keychain then auth.json on timeout, while explicit logout wins</code>
- [L957](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L957) <code>probeSignIns retries inconclusive null after 20s, skips probe-less CLIs, deduplicates, and preserves refresh state</code>
- [L1061](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-signin.test.js#L1061) <code>a detected CLI without a sign-in check reports signInCheckable=false so the page can say unknown (#2648)</code>

<a id="local-agents-startup-test-js"></a>

### [local-agents-startup.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js) · 16

- [L39](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L39) <code>startup skips a taken CLI route and registers the other routes (#1390)</code>
- [L51](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L51) <code>OpenCode provider and detected local OpenCode CLI coexist (#1390)</code>
- [L60](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L60) <code>local agent quota is manual, cached and single-flight, even for refresh</code>
- [L110](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L110) <code>quota skips signed-out CLIs without spawning a probe</code>
- [L128](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L128) <code>quota does not run /usage on an older CLI</code>
- [L149](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L149) <code>replace skips a newly taken custom route and retains its own routes (#1390)</code>
- [L160](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L160) <code>startup with every detected route taken leaves the other adapter intact (#1390)</code>
- [L169](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L169) <code>initial scan failures are logged rather than unhandled (#1390)</code>
- [L177](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L177) <code>synchronous route registration failures do not abort installation (#1390)</code>
- [L187](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L187) <code>taken routes cannot be selected or probed as local agents (#1390)</code>
- [L201](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L201) 子 · <code>model probes skip routes owned by another adapter</code>
- [L207](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L207) 子 · <code>resolution rejects both the other adapter and CLI models</code>
- [L215](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L215) 子 · <code>local agent lists hide taken built-ins but retain custom agents for management</code>
- [L229](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L229) 式 · <code>`${kind}: concurrent opens wait for the same initialization (#1222)`</code>
- [L241](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L241) 式 · <code>`${kind}: rejected initialization clears the process and allows a retry (#1222)`</code>
- [L252](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents-startup.test.js#L252) 式 · <code>`${kind}: closing during initialization does not clear a replacement process (#1222)`</code>

<a id="local-agents-test-js"></a>

### [local-agents.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js) · 204

- [L159](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L159) <code>session-title and compaction stay deterministic, no CLI is started</code>
- [L191](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L191) <code>a first turn replays the conversation, a later one sends only the delta</code>
- [L207](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L207) <code>ACP prompts omit the DSH skill catalog and runtime context on replay and deltas</code>
- [L253](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L253) <code>ACP resumes from an older cursor without sending staged DSH-only context</code>
- [L275](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L275) <code>each DS Bot Session maps to its own CLI session</code>
- [L284](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L284) <code>the MCP bridge suspends the turn and the next stream answers it</code>
- [L304](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L304) <code>claude: input arriving while the CLI waits on a bridged tool result is queued, not dropped (#1170)</code>
- [L326](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L326) <code>claude: queued input is delivered as the next prompt inside the same step (#1170)</code>
- [L349](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L349) <code>claude: a settled answer and simultaneous input during the wait each arrive exactly once, in order (#1170)</code>
- [L379](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L379) <code>claude: input after the bridged turn ended starts its own turn (#1170)</code>
- [L400](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L400) <code>Devin idle resume reconnects team tools without interrupting a session in the same workspace</code>
- [L433](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L433) <code>Kimi ACP uses a process per session</code>
- [L439](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L439) 式 · <code>`Kimi idle resume reconnects ${transport} team tools without interrupting another session (#3119)`</code>
- [L539](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L539) 式 · <code>`Devin ACP retries the same session and bridge when the saved session is busy: ${busy}`</code>
- [L572](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L572) 式 · <code>`Devin ACP startup negotiates compatible arguments: ${variant}`</code>
- [L603](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L603) <code>queued calls finish later streams</code>
- [L618](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L618) <code>a permission prompt bridges to approve_agent_action and fails closed</code>
- [L634](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L634) <code>a call to the dsbot server is allowed once without asking; other servers still ask</code>
- [L645](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L645) <code>a permission answer that is not the structured allow fails closed</code>
- [L653](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L653) <code>a denied answer rejects the agent's action</code>
- [L661](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L661) <code>abort cancels the turn and the pending calls</code>
- [L671](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L671) <code>acp: a stalled prompt fails instead of ending normally or being replayed</code>
- [L699](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L699) <code>acp: tool output without a label or status change keeps the turn alive</code>
- [L729](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L729) <code>acp: a tool call running past the idle timeout keeps the turn alive</code>
- [L756](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L756) <code>acp: output after a tool call completed does not reopen it</code>
- [L777](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L777) <code>acp: Stop during a long tool call restores the idle timeout</code>
- [L806](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L806) <code>acp: a tool call silent past the tool timeout still fails as stalled</code>
- [L830](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L830) <code>claude: open tool_use stays alive past idleCloseMs and stalls only after activeToolCloseMs (#2556)</code>
- [L843](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L843) <code>claude: long tool_use that completes after idleCloseMs finishes cleanly (#2556)</code>
- [L851](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L851) <code>claude: late tool_result resets idle timer via idle event so model reply finishes cleanly (#2556)</code>
- [L867](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L867) <code>claude: silence after tool_result closes at idleCloseMs instead of activeToolCloseMs (#2556)</code>
- [L877](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L877) <code>claude: system/api_retry gets bounded activeToolCloseMs grace and clears on next stream_event/assistant (#2556)</code>
- [L897](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L897) <code>claude: clearing api_retry after idleCloseMs resets extended watchdog back to idleCloseMs (#2556)</code>
- [L915](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L915) <code>claude: result with subtype success and is_error true fails the turn instead of completing (#2555)</code>
- [L924](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L924) <code>acp: a stall after approval leaves the queued follow-up for explicit retry</code>
- [L956](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L956) <code>acp: a queued follow-up without instructions does not undo compaction invalidation</code>
- [L974](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L974) <code>acp: a forgotten stalled prompt releases its RPC without closing a shared peer</code>
- [L997](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L997) <code>acp: a stopped prompt cannot fail or finish the following turns</code>
- [L1025](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1025) <code>acp: a missing cancel acknowledgement cannot freeze subsequent turns</code>
- [L1026](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1026) 子 · 式 · <code>late ? 'late reply is ignored' : 'no reply'</code>
- [L1059](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1059) <code>acp: Stop interrupts a new prompt waiting for a missing cancel acknowledgement</code>
- [L1082](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1082) <code>after Stop the next turn receives its first text or permission event</code>
- [L1083](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1083) 子 · 式 · <code>type</code>
- [L1112](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1112) <code>acp: cancelled wire replies and notices are isolated until the next prompt</code>
- [L1113](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1113) 子 · 式 · <code>fails ? 'late error' : 'late success'</code>
- [L1148](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1148) <code>env sanitization drops agent and key variables</code>
- [L1162](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1162) <code>env sanitization matches the explicit denylist and host prefixes case-insensitively</code>
- [L1182](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1182) <code>agent env PATH includes the folders CLIs are found in</code>
- [L1198](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1198) <code>custom agent validation</code>
- [L1205](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1205) <code>routes and modes</code>
- [L1218](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1218) <code>ACP selects full_access only for the full-access preset</code>
- [L1225](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1225) <code>acp: a resumed session that lists no modes keeps the ones its CLI listed</code>
- [L1236](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1236) <code>acp: full access allows and read-only refuses a change without a card</code>
- [L1256](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1256) <code>acp: read-only auto-refusal surfaces a diagnostic when the CLI ends without replying</code>
- [L1276](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1276) <code>acp: read-only auto-refusal state survives a bridged team-tool suspension across drains</code>
- [L1291](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1291) <code>acp: a silent read-only refusal continues once and preserves output and usage</code>
- [L1318](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1318) <code>acp: a silent retry stops after one continuation and reports the refusal</code>
- [L1334](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1334) <code>acp: read-only retry stays limited after a bridged call suspends the retry</code>
- [L1352](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1352) <code>model review preserves read-only denials and suppresses full-access preset grants</code>
- [L1364](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1364) <code>devin: a call to the dsbot server is allowed once without asking; other servers still ask</code>
- [L1375](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1375) <code>acp: a request with no one-time allow is refused without a misleading approval card</code>
- [L1383](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1383) <code>acp: the preset picks among the modes the session lists</code>
- [L1396](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1396) <code>a changed permission preset reopens the local agent for the next turn</code>
- [L1410](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1410) <code>codex: a changed permission preset resumes the thread with the new sandbox and approval</code>
- [L1430](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1430) <code>probeModels reports the probe session's model options plus CLI default</code>
- [L1438](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1438) <code>codex app-server: thread per session, models from model/list</code>
- [L1448](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1448) <code>codex: a read-only refusal never picks a grant Codex lists before cancel (#2466)</code>
- [L1455](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1455) <code>codex gives only the authorized session its shell secret and drops it after revocation</code>
- [L1483](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1483) <code>codex replaces its process cleanly when secrets change while suspended on a bridged call</code>
- [L1519](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1519) <code>codex rechecks secret access after interrupting the previous turn</code>
- [L1548](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1548) <code>codex secretsChanged closes idle sessions whose secrets changed without disturbing others</code>
- [L1569](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1569) <code>codex app-server: failed thread start closes the bridge so the same session can retry</code>
- [L1589](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1589) <code>codex app-server: team tools load with a proxy that rejects loopback MCP (#2891)</code>
- [L1617](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1617) <code>codex app-server: idle resume reconnects team tools without disturbing another conversation</code>
- [L1647](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1647) <code>codex app-server: non-SSE client refreshes tools/list on next turn after create_group while preserving thread continuity (#2565)</code>
- [L1711](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1711) <code>codex app-server: idle tool scope change without notifyToolsChanged still refreshes tools/list on next turn (#2565)</code>
- [L1736](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1736) <code>codex app-server: active GET /mcp SSE listener receives list_changed without recycling the process (#2565)</code>
- [L1779](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1779) <code>codex app-server: SSE disconnect before tools/list still recycles on next non-SSE turn, while fetched tools/list does not (#2565)</code>
- [L1859](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1859) <code>codex app-server: permission downgrade during mid-recycle closeLive spawns replacement with tightened read-only policy (#2565)</code>
- [L1926](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L1926) <code>codex app-server: permission downgrade during maintain()/openFor() reopens with tightened policy before turn/start (#2565)</code>
- [L2014](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2014) <code>codex app-server: thread start and resume send the fields Codex reads</code>
- [L2073](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2073) <code>codex: a thread opens with the permission preset, instructions and tool server it reads</code>
- [L2089](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2089) <code>codex: the chosen thinking level reaches the turn</code>
- [L2099](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2099) <code>the catalog carries the thinking levels a codex model serves</code>
- [L2123](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2123) <code>an engine without levels reports none</code>
- [L2131](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2131) <code>codex app-server: approves tool calls on DS Bot's own MCP server, refuses others</code>
- [L2140](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2140) <code>claude stream-json: thinking, activity line, usage</code>
- [L2151](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2151) 式 · <code>`claude watchdog: silence ${hasResult ? 'after a tool result uses the idle timeout' : 'with a pending tool uses the tool timeout'}`</code>
- [L2186](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2186) <code>claude watchdog: a tool result during grace restores the idle timeout</code>
- [L2219](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2219) <code>claude watchdog: the engine still finishing a tool result at the idle deadline extends one idle window</code>
- [L2251](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2251) <code>a write to a CLI that has exited does not throw out of DS Bot</code>
- [L2278](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2278) <code>a CLI that cannot start fails its probe as a typed error, not the host</code>
- [L2298](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2298) <code>claude: another model restarts only that conversation's process, with its new tool server</code>
- [L2318](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2318) <code>claude: a CLI that sends init only after the first prompt still starts</code>
- [L2338](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2338) <code>claude: the session id from init is saved and the next host resumes it</code>
- [L2355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2355) <code>claude: a prompt written as the CLI dies becomes a typed error</code>
- [L2376](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2376) <code>claude: a failed resume keeps the saved session id</code>
- [L2400](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2400) <code>claude: a saved conversation the CLI no longer has starts over with the history</code>
- [L2419](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2419) <code>claude: print mode asks DS Bot for permission and lets team tools through</code>
- [L2430](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2430) <code>claude: a retry after a pre-init exit starts a new CLI</code>
- [L2443](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2443) <code>claude: the retry replays the input the dead CLI never read</code>
- [L2457](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2457) <code>claude: the retry flow replays the unanswered message</code>
- [L2476](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2476) <code>claude: an explicit retry includes the message from a pre-init stall</code>
- [L2501](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2501) <code>claude: a host restart after a failed start still replays the unread input</code>
- [L2520](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2520) <code>acp: a reopen after the process exits sends only the new input</code>
- [L2533](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2533) <code>codex: a resume after the process exits still delivers the reply text</code>
- [L2544](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2544) <code>MCP: bad token gets 401, tools/list flattens schemas</code>
- [L2557](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2557) <code>the adapter's MCP server lists the current turn's tools (#1061)</code>
- [L2579](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2579) <code>flattenSchema removes unions, refs and const</code>
- [L2591](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2591) <code>a running turn of a local-agent part is not checked before its steps</code>
- [L2632](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2632) <code>a run-mode change on a local agent carries the deterministic handoff</code>
- [L2717](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2717) <code>an open-ended request outlives the default deadline</code>
- [L2728](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2728) <code>an aborted JSON-RPC request is removed and its late reply is ignored</code>
- [L2746](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2746) <code>codex app-server: an answer whose turn already ended starts a new turn</code>
- [L2761](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2761) <code>codex app-server: a steer refused while the turn ends still gets a turn of its own</code>
- [L2772](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2772) <code>codex app-server: text answering a bridged call after the turn ended starts one</code>
- [L2788](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2788) <code>codex app-server: a late notice for an earlier turn keeps the running turn steerable</code>
- [L2807](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2807) <code>codex app-server: the approval answer rides along with Bot context in the new turn</code>
- [L2827](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2827) <code>codex app-server: a steer names the turn it steers, and a finished turn cannot be steered</code>
- [L2862](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2862) <code>Codex completion in the same JSON-RPC batch cannot resurrect a live turn</code>
- [L2876](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2876) <code>a late ACP decision discards old output and drains a continuation that asks again</code>
- [L2892](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2892) <code>replacing a completed Codex turn retains another queued approval</code>
- [L2904](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2904) <code>antigravity route, badge, avatar, modes, sign-in hint, and env stripping</code>
- [L2939](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L2939) <code>acp tries HTTP MCP when mcpCapabilities is omitted (#1073), bridges stdio MCP when HTTP is unsupported/rejected, and falls back to plain on total rejection (#1463)</code>
- [L3010](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3010) <code>LoopbackMcp answers JSON-RPC notifications with 202 and an empty body</code>
- [L3026](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3026) <code>acp exposes per-model thought_level efforts, maps Antigravity presets, and switches/restores them per turn</code>
- [L3061](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3061) <code>Antigravity isolates each ACP session while preserving its cwd and closing probe workers</code>
- [L3110](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3110) <code>Antigravity retires per-session and ephemeral workers and reconnects its own bridge</code>
- [L3178](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3178) <code>every built-in CLI in ENGINES has valid metadata, badge, valid ink, avatar, and mode mapping</code>
- [L3203](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3203) <code>AcpEngine.ensure deduplicates concurrent startups and cleans up after failed initialize</code>
- [L3227](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3227) <code>ownToolCall auto-approves generic mcp__dsbot__ and dsbot: calls without leaking to unrelated names</code>
- [L3247](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3247) <code>ClaudeEngine can_use_tool deny sends required message string (#1539)</code>
- [L3260](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3260) <code>stdioBridgePath extracts .asar bridges into a private directory and leaves unpacked files alone</code>
- [L3284](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3284) <code>ACP session/load falls back to stdio or plain sessions without dropping cliSessionId</code>
- [L3308](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3308) <code>sortEfforts normalizes the weak-to-strong ladder without trusting CLI order</code>
- [L3321](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3321) <code>isMetaToolCall matches discovery plumbing in every naming shape, sparing real work</code>
- [L3355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3355) <code>localTeamCall only marks lines whose leading tool is the dsbot server</code>
- [L3366](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3366) <code>a CLI reporting thought levels in reverse order exposes them weak-to-strong, per model</code>
- [L3383](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3383) <code>a config_option_update without models never widens a model's own effort list</code>
- [L3427](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3427) <code>recordDiscoveredModels normalizes any reverse-ordered reasoning list at the intake</code>
- [L3442](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3442) <code>acp: meta tools stay out of the reasoning stream, real work and failures stay in</code>
- [L3472](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3472) <code>acp: a team tool call through the dsbot server never doubles into the reasoning stream</code>
- [L3487](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3487) <code>resolveModel probes a named model before answering, so a saved effort survives a restart</code>
- [L3504](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3504) <code>an OpenCode Bot accepts a cold model and thinking level update without a turn</code>
- [L3539](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3539) <code>an OpenCode live catalog still probes levels for unselected models</code>
- [L3554](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3554) <code>the OpenCode picker keeps workspace models from the live catalog</code>
- [L3569](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3569) <code>OpenCode can list workspace models while using CLI default</code>
- [L3589](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3589) <code>OpenCode does not reuse unselected model thinking levels in another workspace</code>
- [L3608](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3608) <code>OpenCode CLI-default workspace listings refresh after a live catalog update</code>
- [L3634](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3634) <code>a reopened OpenCode Session refreshes probed levels only in its workspace</code>
- [L3662](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3662) <code>updateBot validates OpenCode thinking levels in the Bot’s own workspace</code>
- [L3719](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3719) <code>updateBot can move to a folder and select its workspace-only OpenCode model</code>
- [L3773](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3773) <code>OpenCode retries a model probe discarded after a workspace race</code>
- [L3806](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3806) <code>OpenCode probes an uninspected model after the catalog probe times out</code>
- [L3819](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3819) <code>the loopback bridge carries the DSH schedule tools alongside the team tools</code>
- [L3851](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3851) <code>clearing reasoningEffort restores ACP thought_level after session/load and Host restart</code>
- [L3887](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3887) <code>legacy ACP agents switch models via session/set_model and fail on unknown models</code>
- [L3938](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3938) <code>ACP empty catalog recovery respects peer and retained-entry pins</code>
- [L3950](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3950) 式 · <code>`ACP empty catalog backoff is cancelled by ${action}`</code>
- [L3971](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3971) <code>ACP empty catalog preserves model-switch authentication errors without a legacy fallback</code>
- [L3983](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3983) <code>ACP session/load can omit its catalog and still accept a model switch</code>
- [L3995](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L3995) <code>ACP advertised model catalog keeps an unknown-model refusal without retry</code>
- [L4004](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4004) <code>ACP worker keeps the model config protocol after a rejected switch with no known variants</code>
- [L4015](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4015) <code>switching ACP models resets effort tracking cleanly and ignores unapplied efforts</code>
- [L4043](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4043) <code>ACP compaction clears persisted effort so Host restart reapplies reasoningEffort cleanly</code>
- [L4070](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4070) <code>resuming an ACP session keeps its saved defaultEffort over another workspace default for the same model</code>
- [L4128](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4128) <code>codex receives image blocks on first replay turn, delta turn, and image-only turns</code>
- [L4150](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4150) <code>codex retries an unsent image prompt after a secret change closes the bridge</code>
- [L4181](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4181) <code>claude receives Anthropic base64 image blocks for text+image and image-only turns</code>
- [L4198](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4198) <code>ClaudeEngine.steer unwraps block arrays and strings without double-wrapping</code>
- [L4240](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4240) <code>acp receives {type:"image", mimeType, data} when promptCapabilities.image is true</code>
- [L4257](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4257) <code>acp without image capability degrades image to text and updates resolveModel inputModalities</code>
- [L4285](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4285) <code>offloaded or unreadable images degrade cleanly without calling readImage on offloaded blocks</code>
- [L4308](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4308) <code>replay drops images outside the replay window without reading their attachments</code>
- [L4334](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4334) <code>AcpEngine cwdPerProcess does not close a worker while another open is in-flight or a non-ephemeral session shared it</code>
- [L4479](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4479) <code>AcpEngine cwdPerProcess retires workers when concurrent opens fail after forget or ephemeral close</code>
- [L4604](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4604) <code>desktop CLI sign-in errors include the executable used by each running engine</code>
- [L4621](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4621) <code>Claude reports a local agent exit when closed during executable discovery</code>
- [L4630](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4630) <code>Codex reports a local agent exit when closed during executable discovery</code>
- [L4654](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4654) 式 · <code>`Codex completed failure preserves ${label}`</code>
- [L4666](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4666) <code>ACP classifies a definite input policy block at the source</code>
- [L4686](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4686) <code>ACP upstream error data preserves code, detail and status (#1806)</code>
- [L4733](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4733) 子 · 式 · <code>`upstream data case ${index + 1}`</code>
- [L4751](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4751) <code>ACP errors with numeric, empty or object codes keep their message and get a string code (#1777)</code>
- [L4769](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4769) <code>stream reports live thoughts, tool activities and end-of-stream idle to the turn tracker</code>
- [L4792](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4792) <code>stream reports idle in finally when a consumer terminates the generator early</code>
- [L4806](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4806) <code>Devin and Cursor recorded ACP team-MCP streams emit only team-marked activities</code>
- [L4828](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4828) <code>codex app-server ignores non-tool items and unwraps shell -lc wrappers</code>
- [L4848](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4848) <code>claude: meta tools stay out of the reasoning stream, real work stays visible</code>
- [L4865](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4865) <code>codex app-server: discovery items become transient status, dsbot calls keep the team mark</code>
- [L4886](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4886) <code>acp: when session/load fails and falls back to session/new, adapter replays history and instructions and resets stale context</code>
- [L4935](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4935) <code>codex: when thread/resume fails and falls back to thread/start, adapter sends developerInstructions and replays history</code>
- [L4974](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L4974) <code>replay keeps full group memory snapshot and assistant tool-call markers, and digest keeps newest messages</code>
- [L5004](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5004) <code>failed CLI resume preserves a &gt;2000-char request followed by a clock message, bounds memory updates, and rejects dropped resume during maintenance</code>
- [L5144](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5144) <code>bridge rules reach ACP prompts exactly once with a matching promptHash, and never the native channels</code>
- [L5180](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5180) <code>ClaudeEngine forwards extraDirs via --add-dir, deduplicates cwd, and falls back when --add-dir is unsupported</code>
- [L5258](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5258) <code>acp: mid-turn exit(1) drains and scrubs stderr without replaying confirmed work, while stdout before exit(1) settles cleanly (#3013)</code>
- [L5302](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5302) <code>acp: stderr causes classify Antigravity exit(1) into sign-in, quota, overload, and non-destructive load exit (#3013)</code>
- [L5347](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5347) <code>acp: warm Antigravity worker exit(1) before turn confirmation or after bridged tool settlement reconnects once (#3013)</code>
- [L5418](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5418) <code>a replayed offloaded image reads as delivered on its original turn, never as omitted</code>
- [L5448](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5448) <code>an offloaded image of the unanswered trailing input says it is not in this request</code>
- [L5468](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5468) <code>an offloaded image without a resolvable path asks for a re-attach and leaks nothing</code>
- [L5487](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5487) <code>offloaded wording in a live delta turn matches the position of the full history</code>
- [L5511](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js#L5511) <code>an answered offloaded position in a delta-bearing history keeps the delivered wording through the replay</code>

## 直接引用 local-agents 源文件的其他套件 · 19 文件，749 处

<a id="connectors-x-test-js"></a>

### [connectors-x.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js) · 23

- [L111](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L111) <code>runner validates handles, dates, limits, models, commands, queries, and post targets strictly</code>
- [L169](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L169) <code>parseGrokJsonOutput and classifyGrokError handle envelopes, nulls, plain JSON noise, overflow, and status-ID false positives</code>
- [L224](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L224) <code>runGrokHeadless isolates temp cwd, pins GROK_HOME/GROK_AUTH_PATH inside the connector namespace, passes an isolated --leader-socket, denies MCP/local tools, preserves launch options, and falls back on legacy flags</code>
- [L380](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L380) <code>probeGrokCli unpacks real probeVersion { ok, version } contract, rejects non-executable ok:false, and forwards custom env</code>
- [L462](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L462) <code>X connector never borrows personal Grok CLI credentials: real sign-in probe contract on disk</code>
- [L545](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L545) <code>X connector lifecycle: connect, request_connector settle hint, query tools, exact offFor gating, preserved settings on disconnect</code>
- [L713](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L713) <code>X connector transitions to needs-sign-in on runtime auth failure and guards revoked authMtimeMs until updated</code>
- [L748](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L748) <code>X connector concurrency queue, abort, offFor TOCTOU, disconnect-during-connect, and dispose wait</code>
- [L824](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L824) <code>installer helpers validate platforms, pinned URLs, and real grok device output</code>
- [L856](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L856) <code>installGrokCli downloads, falls back CDN + gzip, verifies binary, installs ~/.grok/bin/grok, and rejects bad redirects</code>
- [L921](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L921) <code>startGrokLogin parses device code output, completes on exit 0, supports cancel, passes an isolated --leader-socket, and pins the login to the connector credential namespace</code>
- [L1022](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1022) <code>X connector auto-installs Grok CLI on Connect, streams progress, transitions into device sign-in, and finishes ready</code>
- [L1088](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1088) <code>X Platform API v2 client validates tokens, pins api.x.com, refuses redirects, and formats search/user/thread responses</code>
- [L1187](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1187) <code>X connector X Platform API mode stores Bearer Token in Secrets vault, runs all 3 tools, handles 401, and cleans up on disconnect</code>
- [L1256](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1256) <code>X connector OAuth 2.0 PKCE completes callback, mounts all 14 tools, enforces Read-only, auto-refreshes on 401, and revokes on disconnect</code>
- [L1450](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1450) <code>X connector Grok CLI socket isolation gate: old or unknown CLI versions fail closed on connect and never sign in through the shared leader</code>
- [L1489](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1489) <code>X connector run receives the probed CLI version for the socket isolation gate</code>
- [L1506](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1506) <code>X OAuth duplicate loopback callback during an in-flight exchange does not abort the completing sign-in</code>
- [L1555](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1555) <code>X OAuth shared token refresh is bound to the connector lifecycle, not the first caller signal</code>
- [L1632](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1632) <code>X connector state machine fails closed on socketIsolated:false — currentState, downgrade via connector-set, and no request settlement</code>
- [L1686](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1686) <code>X connector executeQuery re-probes a cached socketIsolated:false failure instead of staying stuck after an in-place upgrade</code>
- [L1722](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1722) <code>X connector auto-install and device sign-in completion fail closed when the post-install probe reports socketIsolated:false</code>
- [L1831](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-x.test.js#L1831) <code>runGrokHeadless does not double-execute the legacy retry when a binary rejects --leader-socket</code>

<a id="context-pr3-runtime-test-js"></a>

### [context-pr3-runtime.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js) · 11

- [L147](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L147) <code>ContextRuntime exposes unified capabilities, window resolution, working vs log measurement, and persists state across restart</code>
- [L241](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L241) <code>R3 + B3: advancing context epoch after CLI self-compaction re-injects own memory, group memory, and resets autoRecall dedup while keeping system prompt byte-identical</code>
- [L300](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L300) <code>B4: group prompt sends full boilerplate once per epoch, shrinks unchanged rounds, sends deltas on change, and refreshes after compaction</code>
- [L372](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L372) <code>L2: system-prompt/assemble keeps only CLI-compatible sections for local CLIs and leaves API Bots unchanged</code>
- [L416](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L416) <code>L2: Codex and Claude receive instructions via their native channel without duplicating them in replay prompt, while ACP keeps prompt instructions</code>
- [L473](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L473) <code>L3: LoopbackMcp advertises tools.listChanged, streams notifications/tools/list_changed over GET SSE, and adapter batches parallel MCP calls into one DSH step</code>
- [L600](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L600) <code>regression: group-only memoryUpdate after restart succeeds when .seen has no in-memory seenAtIds</code>
- [L631](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L631) <code>regression: epoch opening on delegated wake still sends ROOM_CALLS on the first ordinary discussion turn</code>
- [L684](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L684) <code>regression: mcp-stdio.js subscribes to GET SSE after initialize and forwards notifications/tools/list_changed to stdout</code>
- [L731](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L731) <code>regression: incremental memory-update and memory-recall messages with form:snapshot are preserved in order in pendingContext and pruned on compaction</code>
- [L800](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr3-runtime.test.js#L800) <code>regression: notifyToolsChanged only fires when tool set changes and serves live updated tools over tools/list immediately</code>

<a id="context-pr4-pack-test-js"></a>

### [context-pr4-pack.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js) · 9

- [L50](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L50) <code>context-pack: extractToolTrail redacts secrets, tags call_id, and respects budget</code>
- [L69](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L69) <code>context-pack: buildHandoffPack, buildCheckpointPack, buildCompactDigest, buildFallbackContext, formatOwnChatBrief</code>
- [L179](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L179) <code>B14: read_own_chat recalls tool output by call_id and queries own group parts with membership isolation</code>
- [L296](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L296) <code>B14 regressions: pruned replacement never overwrites original tool output, and upgraded v5 sealed parts backfill tool_outputs</code>
- [L370](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L370) <code>D8 regressions: Claude rejected --fork-session retries once on fresh session with fallbackContext (never resuming parent); openTaskPart probes fork on demand and preserves parent inheritedSegments</code>
- [L506](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L506) <code>B14: normal part switch includes omitted-image notice when previous part had images, and omits it on text-only parts</code>
- [L560](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L560) <code>D8: versionSupportsFork, Codex thread/fork RPC + unsupported cache, and Claude --fork-session deferred fork</code>
- [L613](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L613) <code>L9/D9: forgetLocalAgentSession and pruneLocalAgentSessions remove stale state.localAgents.sessions entries</code>
- [L653](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr4-pack.test.js#L653) <code>B14/D8 review regressions: reused call_id + SQL throughSeq + offset pagination, and Codex forkSession reuses live parent engine</code>

<a id="context-switch-pruner-test-js"></a>

### [context-switch-pruner.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js) · 27

- [L245](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L245) <code>Codex update_bot saves a handoff note after interrupting its own suspended turn</code>
- [L270](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L270) <code>P0-1: slow idle steward deciding switch while a new multi-step turn runs does not kill or drop the turn</code>
- [L342](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L342) <code>P0-1: takeOverStep sets entry.switched=true on past/job takeovers so phantom turns never settle, and mid-turn joinSwitch promotes resume</code>
- [L474](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L474) <code>P1-1: checkpoint preserves route config on attempt 1 and steps down effort on max-tokens retry</code>
- [L505](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L505) <code>P1-1: writeCheckpoint spreads extra route config fields (temperature, stop) on attempt 1 and drops them on lowered-effort retry</code>
- [L587](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L587) <code>P1-1: mid-turn condense recovers via trimmed transcript on size error, and skips full-history writeNote if still overflowing</code>
- [L635](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L635) <code>P1-4: an idle check defers tool-result pruning to the next turn instead of writing outside one</code>
- [L679](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L679) <code>reported cancelled job_output and late settlement keep the real DSH log readable</code>
- [L722](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L722) <code>cold-loading a v4 log retains turns after a legacy idle prune</code>
- [L792](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L792) <code>decompressZstdFrames reads concatenated multi-frame streams and rejects truncated or corrupt frames</code>
- [L823](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L823) <code>P1-4: a Session whose idle check ran still loads through the DSH v4 reader</code>
- [L846](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L846) <code>P1-4: the prune deferred by an idle check lands inside the next turn and the log still loads</code>
- [L879](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L879) <code>P1-4: real DSH ToolResultPruner reclaims oversized tool outputs mid-turn past hard line without triggering LLM compaction</code>
- [L903](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L903) <code>P1-4: mid-turn condense prunes oversized tool result in retained tail before running a second overflow compaction</code>
- [L1022](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1022) <code>G-05: group own Session preserves configured room.workDir and only falls back to teamFolder when deleted</code>
- [L1100](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1100) <code>G-06: group own Session moves to a room.workDir configured after the Session started</code>
- [L1168](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1168) <code>F7: bare HANDOFF_ACK never swallows REPLY_KIND, schedule, tool-jobs, subagent-settled, or agent-message, handles null source, and forward() wakes them</code>
- [L1265](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1265) <code>F7: part switch keeps state.switching and defers archiving while schedulesPending() until schedule attaches, then moves and archives</code>
- [L1356](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1356) <code>F7: when schedule service never attaches (automation disabled), grace timer retires deferred part cleanly</code>
- [L1455](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1455) <code>handOnHeld skips active switches (no duplicate forwards or premature archive) and finishes retirement after schedule attaches mid-switch</code>
- [L1570](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1570) <code>joinSwitch-promoted mid-turn job restores PAUSE_NOTE and routing metadata when the switch fails</code>
- [L1662](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1662) <code>startSwitch .finally kicks heldBack when schedule attaches right after schedule/pending before switches.delete</code>
- [L1759](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1759) <code>real DSH runtime: idle compactNow overflow wraps cause in ManualCompactionError, isSizeError unwraps it and switches with 0 writeNote calls</code>
- [L1787](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1787) <code>real DSH runtime: consecutive idle overflow switches without user input are capped at AUTO_SWITCH_RESUME_LIMIT</code>
- [L1818](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1818) <code>real DSH runtime: pruneToolResults returns busy quietly without steward call when ReactLoopAgent is in maintenance</code>
- [L1873](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1873) <code>real DSH runtime: arriving user message cancels idle compactNow maintenance immediately and starts the user turn instead of stranding in next-turn</code>
- [L1927](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-switch-pruner.test.js#L1927) <code>real DSH runtime: redriveInbox wakes stranded next-turn user input after keepInbox cancel and refuses deleted Bots</code>

<a id="delegate-work-delivery-2761-test-js"></a>

### [delegate-work-delivery-2761.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js) · 20

- [L178](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L178) <code>#2761: normal when="now" delegation to idle Bot dispatches and returns delegated receipt</code>
- [L190](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L190) <code>#3973: manual new part in a Main Bot DM explains an outstanding delegation after the reply</code>
- [L212](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L212) <code>#2761: pre-enqueue EIO reports queued-for-retry instead of delegated and auto-retries on schedulerRetryInitialMs</code>
- [L250](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L250) <code>#2761: pre-enqueue EIO with when="queue" reports kept-queued-for-retry receipt</code>
- [L270](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L270) <code>#2761: pre-enqueue EIO with unreadable delivery status reports needs_verification and prevents duplicate retry</code>
- [L293](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L293) <code>#2761: non-EIO dispatch error with unreadable delivery status returns needs_verification receipt instead of throwing</code>
- [L315](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L315) <code>#2761: post-enqueue flush EIO preserves single delivery, running state, and delegated receipt</code>
- [L336](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L336) <code>#2761: adopt-live branch on non-EIO post-admission throw keeps claim intact and returns delegated receipt without throwing</code>
- [L361](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L361) <code>#2761: when="now" delegation to busy Bot reports queued while busy and dispatches once idle</code>
- [L389](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L389) <code>#2761: non-EIO pre-enqueue failure drops work, marks request_id unsent, and allows same-request_id retry</code>
- [L420](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L420) <code>#2761: deliver_to="user" propagates non-EIO rollback (freeing request_id) and maps EIO / needs_verification honestly</code>
- [L488](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L488) <code>#2761: synchronous pre-enqueue failed settlement (not-found session &amp; unresolvable address) does not double-wake caller, while async failure still wakes waiting caller</code>
- [L565](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L565) <code>#3204: profile edits stay silent and the first cold ACP prompt executes the newly delegated work</code>
- [L677](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L677) <code>#3204: a model Bot reads its edited instructions on the next turn without a self-edit notice or a wake</code>
- [L700](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L700) <code>#3061: a hung session activation cannot wedge the scheduler; delegation retries and dispatches</code>
- [L726](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L726) <code>#3061: scanning a cold card continuation does not starve a healthy ready work</code>
- [L770](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L770) <code>#3061: an activation-timeout card continuation rescans after silence and delivers</code>
- [L817](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L817) <code>#3061: a stale delivery-status timeout cannot pause a newer claim</code>
- [L867](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L867) <code>#3204: profile updates survive the SQLite note fallback after a delegated work finishes</code>
- [L913](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/delegate-work-delivery-2761.test.js#L913) <code>#3204: unaddressed own-chat notes use foreground without redirecting explicit finished work</code>

<a id="external-approval-cwd-test-js"></a>

### [external-approval-cwd.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js) · 11

- [L66](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L66) <code>identical Claude relative commands in different spawn directories produce distinct review evidence</code>
- [L97](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L97) 式 · <code>'external review requires an absolute trusted cwd: ' + value</code>
- [L107](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L107) <code>trusted callback evidence reaches the reviewer and cannot be supplied by tool arguments</code>
- [L148](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L148) <code>a pending driver callback supplies trusted evidence without accepting tool arguments</code>
- [L161](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L161) <code>a direct MCP approval call has no trusted runtime permission evidence</code>
- [L168](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L168) <code>Claude keeps the actual live process directory when open is called again</code>
- [L177](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L177) <code>Claude stops claiming the startup cwd after a possibly directory-changing tool</code>
- [L189](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L189) <code>Claude resume needs runtime cwd confirmation before automatic review</code>
- [L195](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L195) <code>ACP permission cwd follows host session/new and session/load, not rawInput</code>
- [L218](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L218) <code>Codex uses command execution cwd and the host thread cwd for file approvals</code>
- [L237](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-approval-cwd.test.js#L237) <code>missing external cwd opens an answerable manual card without invoking the reviewer</code>

<a id="group-status-test-js"></a>

### [group-status.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js) · 21

- [L111](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L111) <code>group work status hides vault tool arguments</code>
- [L129](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L129) <code>group native shell approval hides vault inputs before the resolver runs</code>
- [L150](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L150) <code>a group Session's approval waits in the team view, frees the round, and the late reply reaches the group</code>
- [L190](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L190) <code>an own chat's approval races DSH's card and is listed while it waits</code>
- [L209](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L209) <code>an own chat's approval propagates a DSH answerer failure and settles</code>
- [L222](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L222) <code>a member still going keeps its turn; one quiet for the whole wait is missed, and a later [PASS] stays out of the group</code>
- [L247](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L247) <code>stopping a round stops the member turn it started, and that turn posts nothing</code>
- [L262](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L262) <code>stopping a round withdraws a member turn that has not started</code>
- [L279](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L279) <code>deleting a group cancels its members' waiting approvals and stops their Sessions</code>
- [L290](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L290) <code>a report back waits through a member approval and delivers the final reply once allowed</code>
- [L319](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L319) <code>a member that fails after the round moved on shows the failure in the group, and nobody answers it</code>
- [L350](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L350) <code>a Bot running a PTC program shows the tool the program is in</code>
- [L374](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L374) <code>an approval asked inside a PTC program shows what that call does</code>
- [L388](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L388) <code>activityView ignores unanswerable approvals so foreground DM activity stays intact</code>
- [L403](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L403) <code>Bots cannot change permission modes and an invalid approval model leaves preferences unchanged</code>
- [L413](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L413) <code>a local CLI member streams live work, keeps the round alive, frees it after the grace and counts its tools</code>
- [L475](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L475) <code>a local CLI thought clears its DM tool activity before the turn ends</code>
- [L492](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L492) <code>an unmarked DS Bot MCP call from a local CLI is team work and starts no grace</code>
- [L508](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L508) <code>a dsbot/ path inside a local CLI command is the CLI's own work</code>
- [L525](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L525) <code>recorded Devin ACP team MCP sequence stays team work and starts no grace; non-team MCP counts</code>
- [L572](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-status.test.js#L572) <code>recorded Cursor ACP anonymous MCP placeholder defers counting until provider arrives</code>

<a id="group-work-test-js"></a>

### [group-work.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js) · 319

- [L142](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L142) <code>group history keeps a mention linked to the same Bot after its name is reused</code>
- [L167](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L167) <code>a group mention keeps its Bot when a rename shares its timestamp</code>
- [L207](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L207) <code>roster polls do not read mention history and transcript lookups return only requested messages</code>
- [L302](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L302) <code>work past the grace lets the round go on, and the member that asked answers the result</code>
- [L336](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L336) <code>same-room post_to_group points the Bot to delegate_work, which calls the member in the group</code>
- [L370](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L370) 式 · <code>`work cancellation stops a committed direct group delegation via ${entry}`</code>
- [L407](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L407) <code>stop_bot stops the original native turn after clearing a queued group delivery</code>
- [L409](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L409) 子 · 式 · <code>replaceTurn ? 'replacement turn stays running' : 'original turn stops'</code>
- [L444](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L444) 式 · <code>`a delegated group member asking back wakes the caller without another user message (${fastAnswer ? 'answer before yield' : 'answer after yield'})`</code>
- [L479](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L479) 式 · <code>`group clarification does not enqueue after its work or wait closes during delivery (${path})`</code>
- [L547](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L547) 式 · <code>`a group worker reacts when its clarification caller is ${end}`</code>
- [L605](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L605) 式 · <code>`a group worker receives its clarification after its last child ends (${childReply})`</code>
- [L644](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L644) <code>a late group worker posts progress and files before resuming with a clarification</code>
- [L681](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L681) <code>a queued clarification wakes its worker when a late child relay finishes</code>
- [L763](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L763) <code>startup adopts a queued group clarification before synthesizing unread child results</code>
- [L768](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L768) <code>a recovered group clarification turn publishes the files it presents</code>
- [L779](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L779) <code>a worker can ask a second question in its recovered group clarification turn</code>
- [L794](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L794) 式 · <code>`startup checks a consumed pending group question when its caller is ${end}`</code>
- [L847](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L847) 式 · <code>`startup checks an unconsumed group question that is ${state}`</code>
- [L904](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L904) 式 · <code>`startup delivers a saved group question ${queued ? 'parked in' : 'that never reached'} the caller inbox (${outcome})`</code>
- [L945](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L945) 式 · <code>`startup delivers an early saved answer when the original turn is ${outcome}${end ? ` then ${end}` : ''}`</code>
- [L982](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L982) <code>cancel recovery stops a committed group turn adopted from persisted events</code>
- [L1005](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1005) <code>startup does not replay a completed group clarification answer missing its inbox acknowledgement</code>
- [L1025](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1025) <code>replaying a queued group result after the batch closed cannot wake its caller again</code>
- [L1054](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1054) <code>a group Session made before the member's level applied gets it on the next sync</code>
- [L1073](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1073) <code>a member's group Session runs on the member's model and thinking level</code>
- [L1089](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1089) <code>delegate_work from a member the round moved on from calls the other member in a round of its own</code>
- [L1113](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1113) <code>delegate_work from a group does not reach a Bot outside it</code>
- [L1122](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1122) <code>ordinary group admins keep the guidance to edit their own group</code>
- [L1133](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1133) <code>a Bot a post called by name gets no delegate_work in that turn</code>
- [L1145](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1145) <code>read_group_chat shows a Bot named "User" apart from the user</code>
- [L1151](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1151) <code>read_group_chat reads textless events among messages and keeps seq reads consistent</code>
- [L1212](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1212) <code>late work whose result went out as a step line still tells the member that asked, which answers it</code>
- [L1231](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1231) <code>late work the user asked for directly ends without a post once its result is out</code>
- [L1237](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1237) <code>replies a post waits for are work handed on: the answer to the Bot that asked waits for them and carries them</code>
- [L1269](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1269) <code>giving up a wait for a group settles the wait immediately and late replies do not resurrect it</code>
- [L1298](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1298) <code>a report-back post a Bot wrote from another group comes back to that conversation</code>
- [L1319](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1319) <code>a report-back result reaches the caller chat even when its delegated parent work ended stopped (#3965)</code>
- [L1359](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1359) <code>a report-back result is not duplicated when the parent ended terminal and foreground already runs (#3965)</code>
- [L1389](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1389) <code>a report-back result reaches the caller chat normally while its delegated parent work is still waiting (#3965 baseline)</code>
- [L1419](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1419) <code>a caller deleted during long-report attachment is never re-anchored onto a foreground row (#3975-R2)</code>
- [L1490](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1490) <code>a report delivered live then orphaned by cancel_work wakes the caller foreground through the real scheduler (#3975-R3)</code>
- [L1544](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1544) <code>a cross-group report-back re-anchors onto the foreground when the origin group room work stops (#3975-R3)</code>
- [L1611](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1611) <code>deleting the caller Bot never creates or wakes its foreground row through the zombie scan (#3975-R3)</code>
- [L1652](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1652) <code>a report-back post whose origin background task has settled falls back to the current foreground chat</code>
- [L1677](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1677) <code>a member called while still at earlier work lets the round go on at once</code>
- [L1691](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1691) <code>a steered group call keeps the later caller when the earlier work ends</code>
- [L1722](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1722) <code>a quick team tool does not let the round go on</code>
- [L1744](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1744) <code>a PTC program that runs only team tools does not let the round go on</code>
- [L1762](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1762) <code>work inside a PTC program lets the round go on after the grace</code>
- [L1778](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1778) <code>work the user asked for is left for the user to read</code>
- [L1797](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1797) <code>a late post body @Name wakes nobody (zero-echo), while explicit delegate_work reaches the member every time</code>
- [L1869](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1869) <code>a body @Name in a group reply tells the sender in its room thread (#2659)</code>
- [L1894](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1894) <code>a body @ that names nobody in the room tells the sender nothing (#2659)</code>
- [L1909](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1909) <code>an in-round reply that names a member tells the sender in its room thread (#2659)</code>
- [L1923](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1923) <code>a body @ inside code is not a mention and explains nothing (#2659)</code>
- [L1938](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1938) <code>a body @ for a member delegate_work already woke is not hinted (#2659)</code>
- [L1952](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1952) <code>a post that lands in a running round still explains the unwoken @ (#2659)</code>
- [L1966](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1966) <code>a notice with no round running still explains the unwoken @ (#2659)</code>
- [L1983](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1983) <code>a member with no room thread is told in its own chat rather than losing the hint (#2659)</code>
- [L1992](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L1992) <code>a hint never lands in a room work bound to an older part (#2659)</code>
- [L2014](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2014) <code>a notice relayed into a new group stays an external post (#2659)</code>
- [L2036](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2036) <code>a hint never lands in a finished room work, which would archive it (#2659)</code>
- [L2058](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2058) <code>a parked late reply does not re-hint a member it already called (#2659)</code>
- [L2085](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2085) <code>a real caller work that finished does not swallow the hint (#2659)</code>
- [L2123](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2123) <code>a progress line through postToRoom does not re-hint a member already woken (#2659)</code>
- [L2150](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2150) <code>a post that really calls a member explains nothing (#2659)</code>
- [L2173](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2173) <code>a post during a running round is in the log at once, calls its members in that round, and queues no extra relay post (#663)</code>
- [L2193](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2193) <code>a post during a running round with report_back gets the replies of the members it called</code>
- [L2208](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2208) <code>a late reply during a running round is logged at once, called in that round and not repeated</code>
- [L2247](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2247) <code>a member stopped during a running round is logged at once and not repeated</code>
- [L2268](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2268) <code>a Main Bot outside the group posts into its running round, and a long post keeps its file line</code>
- [L2299](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2299) <code>a long group post masks the full text for Show all and the member relay</code>
- [L2330](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2330) <code>legacy group overflow masks deleted vault details only in the linked file</code>
- [L2365](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2365) 子 · <code>mobile download, whole and chunked</code>
- [L2372](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2372) 子 · <code>HTTP API download of the Show all file</code>
- [L2385](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2385) 子 · <code>member relay</code>
- [L2397](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2397) 子 · <code>locked vault withholds linked bytes and name</code>
- [L2417](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2417) <code>a long post calls a member named past the preview, and the preview stays the opening</code>
- [L2449](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2449) <code>a long post still calls a member named in its opening</code>
- [L2468](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2468) <code>a long post keeps Bot links in its preview and full attachment after a rename</code>
- [L2486](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2486) <code>an ordinary member's long post calls the member it names past the preview</code>
- [L2507](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2507) <code>an ordinary member's long post that names nobody still calls nobody</code>
- [L2521](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2521) <code>an ordinary member's long @all past the preview still calls nobody</code>
- [L2535](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2535) <code>a long post does not call a name that sits in code past the preview</code>
- [L2550](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2550) <code>a long @all past the preview calls every other member at once</code>
- [L2569](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2569) <code>a post between the preview and the file limit still calls who it names</code>
- [L2592](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2592) <code>a plain post between the preview and the file limit still calls the other members in turn</code>
- [L2611](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2611) <code>a post with no round running keeps the old way: queued, no logged mark</code>
- [L2625](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2625) <code>an ordinary member posts into its group from its own chat; nobody answers</code>
- [L2641](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2641) <code>a member post calls only the members it names</code>
- [L2654](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2654) <code>a post from a Bot with brackets in its name reaches the group and its member unchanged</code>
- [L2672](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2672) <code>a member post that names only itself calls nobody</code>
- [L2688](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2688) <code>a member post with @all calls nobody</code>
- [L2698](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2698) <code>a member post that names nobody is rejected with report_back</code>
- [L2707](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2707) <code>a member post during a running round is logged at once and calls nobody next</code>
- [L2721](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2721) <code>a member post that calls nobody does not pick the speakers over a user message</code>
- [L2735](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2735) <code>a member cannot post into a group it is not in</code>
- [L2746](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2746) <code>a reply to a message a group Session sent comes back there, and its turn posts in the group</code>
- [L2761](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2761) <code>the user stops a member's work in a group, and the group shows it</code>
- [L2772](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2772) <code>stopping pinned activity preserves both inbox queues</code>
- [L2798](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2798) <code>stopping pinned activity kills only the parent jobs launched by that turn</code>
- [L2832](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2832) <code>stopping a finished turn’s background jobs scopes secret cleanup to that turn</code>
- [L2859](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2859) <code>group activity clicked while the member is switching parts waits for and pins the resumed turn</code>
- [L2883](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2883) <code>a switch click pins the resumed turn, not a newer one, and ignores the handoff acknowledgment</code>
- [L2907](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2907) <code>a late first poll of a switch click selects resumed work in the new part</code>
- [L2924](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2924) <code>a switch click on an idle member reports no group work once only the acknowledgment ran</code>
- [L2944](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2944) <code>a pinned activity cannot stop or approve the member’s next turn</code>
- [L2985](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L2985) <code>group activity keeps the clicked parent turn when it ends before the first poll</code>
- [L3016](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3016) <code>pinned group activity stays readable after the event window drops the turn</code>
- [L3052](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3052) <code>stopping pinned activity cancels that turn’s approvals and group secret requests</code>
- [L3082](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3082) <code>pinned Stop preserves an earlier turn’s child approval and direct secret request</code>
- [L3119](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3119) <code>pinned Stop closes the yielded parent’s secret request while stopping its child</code>
- [L3142](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3142) <code>pinned Stop leaves requests from a turn that starts during job cleanup alone</code>
- [L3182](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3182) <code>PR #3128 R57 P1-5: session-group-activity-stop keeps failed background inbox flush retryable on the original handle without touching another turn</code>
- [L3258](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3258) <code>PR #3128 R58 P1-4: session-group-activity-stop retries exact failed Session object and clears stale job notice on swapped replacement Agent without touching newer turns</code>
- [L3373](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3373) <code>PR #3128 R59 P1-4: real SessionStore detaching old Session mid-flush retires old handle once replacement Session cleans and flushes without touching turn 2</code>
- [L3509](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3509) <code>PR #3128 R60 P1-4: replacement Session S2 swapping to S3 mid-flush keeps original handle pending until S3 cleans and flushes without touching turn 2</code>
- [L3660](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3660) <code>one press stops the group's round and every member at work there, and nothing elsewhere</code>
- [L3681](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3681) <code>a member that cannot be stopped leaves the others stopped and reports the failure</code>
- [L3693](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3693) <code>a subagent whose interrupt throws is still cancelled, and so is the member</code>
- [L3707](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3707) <code>stopping a member stops its subagents and leaves Sessions forked from it alone</code>
- [L3723](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3723) <code>a stopped round warns when a member turn cannot be stopped</code>
- [L3738](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3738) <code>members still at work show in the team view and in the prompts of the others</code>
- [L3756](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3756) <code>a member whose delivery failed sees the round it missed in its next prompt</code>
- [L3803](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3803) <code>room-progress answers for any part of the group's own Session</code>
- [L3813](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3813) <code>what a member writes while it works shows in the round at once; body @Name never wakes, only delegate_work does</code>
- [L3854](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3854) <code>one turn stores a repeated status line once, and a later turn may say it again</code>
- [L3891](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3891) <code>a repeated @ line in step text is deduplicated and wakes nobody (zero-echo)</code>
- [L3910](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3910) <code>a follow_up_to delegate_work wakes the member again after its earlier result returned</code>
- [L3934](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3934) <code>a directed wait-cycle ring rejects the delegate_work call that closes it</code>
- [L3962](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3962) <code>two post_to_group calls both store the same line</code>
- [L3994](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3994) <code>a final-only repeat is stored after the previous turn failed</code>
- [L3998](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L3998) <code>a final-only repeat is stored after the previous turn was aborted</code>
- [L4002](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4002) <code>a final that repeats an older flushed line is kept while a newer line is still held</code>
- [L4016](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4016) <code>a final that repeats the line still held is stored once</code>
- [L4030](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4030) <code>a member whose every message went out while it worked counts as posted, not passed</code>
- [L4067](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4067) <code>Codex RPC polling reads only complete records</code>
- [L4077](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4077) <code>a cold Codex group delegation still returns its result after 64 seconds of thread startup</code>
- [L4139](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4139) <code>Codex group turns show progress during a single CLI step and do not repeat it at completion</code>
- [L4161](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4161) <code>a Codex group turn retries a promise that was already shown before reasoning</code>
- [L4187](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4187) <code>a Codex written-call retry keeps buffered progress but holds back the unverified closing answer</code>
- [L4210](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4210) 式 · <code>priorCommand ? 'a Codex group turn retries a written read call after a real shell command' : 'a Codex group turn retries a written call followed only by reasoning'</code>
- [L4244](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4244) 式 · <code>`Codex retry decision: tool=${tool}, written=${written}, ending=${ending}, progress=${progress}`</code>
- [L4279](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4279) 式 · <code>`Native retry progress: buffered=${buffered}, repeated=${repeated}`</code>
- [L4309](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4309) <code>a Codex written-call retry preserves buffered group progress</code>
- [L4333](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4333) <code>a Codex group turn keeps a repeated conclusion after a correction without retrying</code>
- [L4399](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4399) 式 · <code>title</code>
- [L4436](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4436) <code>distinct assistant text blocks in one group reply remain separate paragraphs</code>
- [L4451](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4451) <code>a group reply that outlives the work grace records its duration</code>
- [L4474](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4474) <code>a member's messages carry how long its turn ran</code>
- [L4496](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4496) <code>after the round went on, lines a member writes close together reach the group as one message; only the result is answered</code>
- [L4541](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4541) <code>a step with body @Name after the round went on is visible and wakes nobody (zero-echo)</code>
- [L4555](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4555) <code>a step joins a round that is running in the group</code>
- [L4570](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4570) <code>a turn that a finished background job starts in a group Session posts to the group</code>
- [L4584](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4584) <code>a fresh part's opening line stays out of the group</code>
- [L4595](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4595) <code>a private message to a group Session is answered privately, without steps in the group</code>
- [L4607](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4607) <code>the team view says what a member is doing in the call's own words</code>
- [L4623](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4623) <code>the team view says when each Session's running turn began, for the clock at its tail</code>
- [L4637](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4637) <code>running group round publishes its server start timestamp in work.turns and clears it when done (#2656)</code>
- [L4656](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4656) <code>deleting a working Bot clears its activity and tells the Bots waiting for its reply</code>
- [L4682](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4682) <code>in-round tool work that finishes before the grace without @Caller still wakes the caller (#619)</code>
- [L4713](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4713) <code>a caller still in its own turn answers the batch result after that turn (#872)</code>
- [L4740](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4740) <code>a member's reply to the user that asks for a confirmation does not call the admin (#872)</code>
- [L4756](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4756) <code>parallel batch barrier posts each late reply at once and wakes the caller once when all finish</code>
- [L4801](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4801) <code>a member that only promises to start working without calling a tool gets one continuation turn (#469)</code>
- [L4827](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4827) <code>a Codex promise retry preserves both promises made in its original attempt</code>
- [L4854](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4854) <code>done work is no promise, and a plan of several sentences still is (#872)</code>
- [L4865](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4865) <code>a member that passes on the promise retry is posted once (#872)</code>
- [L4881](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4881) <code>a late member that passes on the promise retry still hands the work back (#872)</code>
- [L4898](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4898) <code>untranslated acknowledgements close the exchange without parking a future wake</code>
- [L4939](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L4939) <code>a group member with a running DSH subagent stays working and stop-room-work interrupts the subagent (#701)</code>
- [L5000](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5000) 式 · <code>`a failed child reaches the group once on the open anchor without synthesizing a round when its notice comes ${noticeFirst ? 'first' : 'last'} (#973)`</code>
- [L5042](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5042) 式 · <code>`a failure known only from its settlement notice still shows in the group (${reason}, #973)`</code>
- [L5088](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5088) <code>a child that runs again after settling gets its own failure row, and read-only hosts stay untouched (#973)</code>
- [L5118](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5118) <code>a helper failure in a running round preserves the idle guard, does not mark the member failed, and stays one event</code>
- [L5136](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5136) <code>approval keeps a member inside its parallel batch until all results arrive</code>
- [L5171](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5171) <code>stopping a group before its callee starts clears the pending batch</code>
- [L5196](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5196) <code>a member two Bots called wakes each of them for its own call when it finishes in the round</code>
- [L5237](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5237) <code>a member two Bots called wakes each of them for its own call when it finishes after the round went on</code>
- [L5344](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5344) <code>a late pass inside a parallel batch posts its change line quietly</code>
- [L5362](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5362) <code>a batch wake names who finished and carries a result that rolled out of the lines before the round</code>
- [L5391](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5391) <code>a batch wake does not repeat a result that its prompt shows anyway</code>
- [L5445](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5445) <code>a batch wake reads a result that left the room's log from the group's own log</code>
- [L5456](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5456) <code>a batch wake names the message of a result it cannot read</code>
- [L5470](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5470) <code>a batch wake brings the images and files of a result line along</code>
- [L5488](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5488) <code>a member three Bots called answers each call in a turn of its own and wakes each caller once</code>
- [L5524](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5524) <code>a batch that takes over from an emptied one keeps its finished work</code>
- [L5553](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5553) <code>a batch whose last member fails wakes the caller with the results of the others</code>
- [L5574](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5574) <code>an early member result in a parallel batch is logged directly and carried in the single final wake</code>
- [L5595](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5595) <code>a wake reads a long result that left the room's log whole</code>
- [L5607](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5607) <code>work a member does after it gave up its place in the round still counts for its batch</code>
- [L5634](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5634) <code>explicit calls from two Bots to the same member each settle independently for their own caller</code>
- [L5665](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5665) <code>a batch wake says which member finished with no closing message of its own</code>
- [L5689](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5689) <code>a reply announcing work with nothing running is marked, with its missing linked file (#977)</code>
- [L5704](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5704) <code>work that did run, a peer handoff and an existing file in a spaced folder carry no marker (#977)</code>
- [L5732](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5732) <code>a relative file link is checked in the group folder (#977)</code>
- [L5750](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5750) <code>a relative file link is checked in the member's own folder (#977)</code>
- [L5766](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5766) <code>a late reply and post_to_group keep missing-file claims when opening a group round</code>
- [L5789](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5789) <code>a late pass that changed files posts its completion line</code>
- [L5803](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5803) <code>a late pass that changed nothing posts nothing</code>
- [L5810](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5810) <code>the first completed member of a parallel batch keeps its file claim</code>
- [L5822](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5822) <code>a call batch is saved with the team while its member works</code>
- [L5842](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5842) <code>after a restart a batch whose last member is gone wakes the caller with the results it has</code>
- [L5865](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5865) <code>after a restart a batch nobody finished is dropped without waking anyone</code>
- [L5876](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5876) <code>the relay call returns at once and the round goes on without it</code>
- [L5892](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5892) <code>a message sent while a round runs joins it, and the rows after it show under it</code>
- [L5913](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5913) <code>a post waiting for the next round does not start one after the user stops the group</code>
- [L5938](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5938) <code>a message that comes in while a round finishes waits for it, and no two rounds run</code>
- [L5962](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5962) <code>two calls that start at the same seq each show only their own rows</code>
- [L5972](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5972) <code>the rows of the newest call say whether the group is still at work</code>
- [L5988](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L5988) <code>after a restart a batch whose finished member was renamed still wakes the caller</code>
- [L6054](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6054) <code>after a restart a member whose pick-up is still queued keeps its batch waiting</code>
- [L6061](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6061) 式 · <code>`a worker can ask back during an adopted original group delegation (${end})`</code>
- [L6080](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6080) 式 · <code>`startup does not wake a queued delegation stopped during ${phase}`</code>
- [L6117](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6117) <code>stopping a group while its round finishes starts nothing afterwards</code>
- [L6137](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6137) <code>post_to_group defaults to reporting back once finished, and report_back false opts out</code>
- [L6160](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6160) <code>post_to_group from Chief outside a group waits across &gt;15s parallel work, batch wake, and admin summary</code>
- [L6210](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6210) <code>post_to_group directly naming a member when Chief is outside the group still reports the late reply</code>
- [L6235](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6235) <code>stopping or restarting a group settles pending roomReports instead of hanging</code>
- [L6276](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6276) <code>deleting a group settles pending roomReports with deleted notice instead of empty result</code>
- [L6292](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6292) <code>ordinary member post_to_group without @mention stays quiet and rejects report_back: true (#1894)</code>
- [L6304](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6304) <code>stop-room-work with active group_goal and queued report settles cleanly without hanging (#1894)</code>
- [L6321](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6321) <code>post_to_group when room has paused no-progress work reports paused instead of saying nobody replied (#1894)</code>
- [L6338](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6338) <code>deleting a working group member settles pending roomReports cleanly (#1894)</code>
- [L6355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6355) <code>scoped mid-round post_to_group expands report.ids when called member starts a new round via delegate_work (#1894)</code>
- [L6402](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6402) <code>concurrent post_to_group posts do not leak the second opening post as a reply to the first (#1894)</code>
- [L6422](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6422) <code>roomRelayDiscarded ignores part-switch inbox moves and only settles genuine discards on the current room Session (#1894)</code>
- [L6462](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6462) <code>stop-room-work with active group_goal and idle tracking report preserves the stopped note (#1894)</code>
- [L6486](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6486) <code>stop-room-work withdraws queued post_to_group relays while preserving deferred user images (#1894)</code>
- [L6560](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6560) <code>group background task delegating to its own group via post_to_group settles without self-deadlock (#1894)</code>
- [L6602](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6602) <code>post_to_group reports waiting-for-user-answer when a named member opens ask_user (#1894)</code>
- [L6621](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6621) <code>scoped mid-round post_to_group expands report.ids when called member delegates in the same round (#1894)</code>
- [L6647](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6647) <code>startup settleRoomReports keeps queued reports still present in roomAgent.inbox and settles once after the round runs (#1894)</code>
- [L6727](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6727) <code>stopping an individual working member via stopMemberWork reports stopped instead of nobody replied (#1894)</code>
- [L6746](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6746) <code>startup settleRoomReports does not re-insert a relay consumed while resolving another room (#1894)</code>
- [L6794](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6794) <code>startup settleRoomReports preserves a queued report deferred into laterPosts during finalizing (#1894)</code>
- [L6837](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6837) <code>instant work tools record worked without 15s grace yield, while read_document yields past grace and bgRunning yields working</code>
- [L6888](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6888) <code>hard-signal stagnation pauses and resumes cleanly, stopRoomWork clears paused calls, and acyclic 6-member chains have no hop cap</code>
- [L6991](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L6991) <code>mid-turn group member part switch resolves live activeSid, turnChanges by turn, and real Session header for claimsOf</code>
- [L7036](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7036) <code>group member part switch in parts.js migrates pending state.questions and state.views to the fresh part</code>
- [L7082](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7082) <code>groupSearch works cold on unmigrated rooms, read_group_chat uses excerpt for deep query matches and paginates with before_seq</code>
- [L7177](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7177) <code>delegate_work callInGroup uses mention boundary check so @Bob2 does not suppress @Bob prefix</code>
- [L7195](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7195) <code>stopRoomWork cancels all busy members concurrently instead of waiting serially on a slow member</code>
- [L7220](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7220) <code>folded open posts in one round dispatch every user @mention, late reply, and batchEnd wake without dropping earlier posts</code>
- [L7251](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7251) <code>concurrent post_to_group calls with report_back folded into one round run every target and isolate reports per caller</code>
- [L7279](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7279) <code>stopping one member in a parallel batch via stopMemberWork wakes the caller with completed sibling results</code>
- [L7307](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7307) <code>lateRoomFailure wakes its caller with completed sibling results and reconcileStoppedRoomTask wakes every completed caller</code>
- [L7338](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7338) <code>missed inactive member exits its batch and removed non-member does not deadlock roomReports</code>
- [L7383](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7383) <code>joined role: room request settles its live roomWaiter immediately when the running turn aborts or fails</code>
- [L7416](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7416) <code>stopRoomRound and stopRoomWork during a partially-completed parallel batch close the batch without posting a wake relay</code>
- [L7483](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7483) <code>deleting a room mid-round with a partially-completed parallel batch closes cleanly without waking callers</code>
- [L7514](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7514) <code>nested group delegation (Chief -&gt; Writer -&gt; Tester) keeps upstream batch open and returns Writer summary to Chief as result</code>
- [L7554](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7554) <code>repeated zero-change group delegate_work cycles trip hard-signal stagnation pause</code>
- [L7599](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7599) <code>slow group turn past 15s grace preserves zero-echo so closing @Name in lateRoomReply does not double-wake</code>
- [L7638](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7638) <code>delegated member starting an active group background task downgrades its interim reply to visible without waking caller early</code>
- [L7664](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7664) <code>nested group delegation unwinds upstream batch cleanly when the child delegate passes without a result</code>
- [L7685](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7685) <code>queued new-round delegate_work(follow_up_to) preserves explicitDelegate and follows through turns.js</code>
- [L7729](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7729) <code>nested group delegation survives fast child finishing before parent Turn 1 ends and waiting-slot collisions on parent</code>
- [L7773](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7773) <code>slow (&gt;15s grace) nested delegation keeps upstream batch open across queued child relay</code>
- [L7822](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7822) <code>slow (&gt;15s grace) nested delegation unwinds orphaned upstream call on late child [PASS]</code>
- [L7851](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7851) <code>nested delegation parentWorkId scopes child holding and wakes so unrelated callers receive immediate results</code>
- [L7912](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L7912) <code>paused nested delegation preserves parent across Continue and user message, handles removed member, and clears on stopRoomWork</code>
- [L8071](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8071) <code>dual-parent direct requests from the same caller to the same worker survive Continue and folded runRoundFrom</code>
- [L8195](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8195) <code>busy worker receiving two waiterless room deliveries from the same caller for distinct live child works re-delivers both</code>
- [L8232](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8232) <code>concurrent nested calls settle strictly by workId and unwind orphaned parent while caller runs another parent</code>
- [L8298](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8298) <code>startup settleRoomBatches recovers completed cold delivery and keeps parents with unread child results</code>
- [L8392](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8392) <code>stopMemberWork and stopRoomWork kill running background shell jobs, isolate sessions, tolerate kill errors, suppress stopped job wakeups without dropping queued/joined work, and recover on REPLY_KIND/schedule</code>
- [L8495](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8495) <code>stopMemberWork cancels pending approvals (including real subagent lineage), stops subagent jobs without reviving disposed children, and does not supersede co-room task reviews</code>
- [L8567](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8567) <code>stopMemberWork/stopRoomWork surface resolveAgent failures after running cleanup, keep job suppression if inbox.remove returns false, and preserve ended subagent job lineage across agent/disposed</code>
- [L8649](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8649) <code>#2551: post_to_group with @mention of a member already executing the same task privately wakes nobody and merges the input</code>
- [L8680](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8680) <code>#2551: a fully duplicate delegate_work in a group honestly says no result returns, never promising one</code>
- [L8707](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8707) <code>#2551: a cold-round post_to_group mention of a member already executing the task wakes nobody when the round starts and never double-merges</code>
- [L8736](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8736) <code>#2551: an active group invite is visible to private dedup — a repeat private delegation launches no second execution</code>
- [L8767](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8767) <code>#2551: a queued cold-round group invite is visible to private dedup before its round even starts</code>
- [L8795](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8795) <code>#2551: a cold-round duplicate delegate_work in a group persists the accurate receipt and its request_id replay repeats it, never the false promise</code>
- [L8835](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8835) <code>#2551: a Bot-sent cold-round @mention registers as an active invite — private DM dedup sees the execution while it runs</code>
- [L8869](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8869) <code>#2551: round-end cleanup never erases a newer round's invite — the same task re-posted in the next round stays visible to private dedup</code>
- [L8901](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8901) <code>#2551: two cold-round duplicate explicit group delegations (progress posts) return the accurate duplicate receipt and its request_id replay repeats it</code>
- [L8954](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L8954) <code>#2551: an all-deduplicated cold-round nested delegation never strands the parent work in waiting</code>
- [L9006](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9006) <code>#2551: a partially deduped cold-round Bot invite registers the surviving Bot as an active invite</code>
- [L9045](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9045) <code>#2551: a work-grace timeout while the invited Bot still runs keeps the invite active until the turn ends</code>
- [L9080](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9080) <code>#2551: a duplicate delegation arriving inside the dequeued save window returns the accurate duplicate receipt</code>
- [L9168](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9168) <code>#2551: a target leaving the group while its delegation relay is queued never strands the parent in waiting</code>
- [L9222](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9222) <code>#2551: an all-deduplicated relay clearing during the parent late-reply save never strands the parent in running</code>
- [L9271](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9271) <code>#2551: a busy-delivered invite survives the older turn ending and retires only when its own handed-back turn ends</code>
- [L9319](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9319) <code>#2551: a turn abort racing the work-grace timer never strands a zombie invite</code>
- [L9341](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9341) <code>#2551: opening rt.save() rejection sweeps inflightDequeuedPosts so later delegations are not falsely deduped</code>
- [L9364](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9364) <code>#2551: a post-enqueue flush failure (delivered: true) during busy handback keeps the invite active until the handed-back turn ends</code>
- [L9416](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9416) <code>#2551: postToRoom returns exact logged seq so concurrent writes during rt.save() cannot shift progressSeq</code>
- [L9445](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9445) <code>#2551: repeated long Bot-authored group invite without claim refs matches active invite via fullText</code>
- [L9470](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9470) <code>a result the book did not keep is rolled back from the parent work</code>
- [L9526](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9526) <code>a refused line in a running round drops its queued report</code>
- [L9571](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9571) <code>a save that fails after a running-round post landed is marked delivered</code>
- [L9612](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9612) <code>a rollback watches the write of its own line, not the book tail</code>
- [L9675](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9675) <code>a refusal after a recovered one is told again</code>
- [L9699](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9699) <code>a retry loop that keeps failing tells the room once</code>
- [L9721](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9721) <code>the host absorbs a rejected late reply instead of dying on it</code>
- [L9754](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9754) <code>a refused last reply still hands unread child results to its parent</code>
- [L9803](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9803) <code>the write of a line is keyed per room, not per bare seq</code>
- [L9844](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9844) <code>a line is watched through its own room write, not another room line</code>
- [L9892](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9892) <code>recovering a large group ledger keeps the next message sequence unique</code>
- [L9913](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9913) <code>pre-user/message turn error on a group member clears unreadOf, settles its room-report, and leaves subsequent reports unblocked</code>
- [L9951](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9951) <code>agent/inbox/discarded for a queued room delivery clears unreadOf and settles open room-report</code>
- [L9978](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L9978) <code>agent/inbox/discarded for an unclaimed in-round room delivery resolves its roomWaiter</code>
- [L10015](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10015) <code>agent/inbox/discarded for a waiterless queued room_call settles the running work so the room-report can close</code>
- [L10069](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10069) <code>agent/inbox/discarded leaves a roomWaiter owned by another session</code>
- [L10105](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10105) <code>switched turn/end preserves unreadOf until the replayed delivery commits via user/message</code>
- [L10126](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10126) <code>pre-step abort on a group member clears unreadOf, resolves live roomWaiters, and settles room-report</code>
- [L10149](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10149) <code>late pre-user/message room failure without a live waiter passes the claimed room source to lateRoomFailure</code>
- [L10183](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10183) <code>suppressed group-member turn/end settles uncommitted claimed room_call and calls goalSettled</code>
- [L10232](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10232) <code>suppressed turn/end with joined and later items still settles the room info waiter and uncommitted claimed room_call</code>
- [L10329](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10329) <code>late pre-user/message room failure finishes the claimed exchange as publishing before lateRoomFailure</code>
- [L10370](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10370) <code>pre-step abort of a waiterless claimed room_call settles it through settleUnadmittedRoomCall</code>
- [L10403](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10403) <code>uncommitted sibling claimed room_call fails through settleUnadmittedRoomCall when the primary goes to lateRoomFailure</code>
- [L10448](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10448) <code>stopMemberWork with wake: true settles open room-report when member only held a pending approval</code>
- [L10477](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10477) <code>wakeParkedRoomDelivery non-idempotent fallback guards inbox removal so synchronous agent/inbox/discarded does not kill room_call</code>
- [L10542](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10542) <code>turns.js part-switch inRound failure does not double-settle a waiter matched by (botId, roomId)</code>
- [L10597](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-work.test.js#L10597) <code>turns.js stopped uncommitted claimed room error skips lateRoomFailure and finishes cleanly</code>

<a id="handoff-budget-test-js"></a>

### [handoff-budget.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js) · 12

- [L38](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L38) <code>computeHandoffBudget follows exact formula across varying context windows, attachments, and reserves</code>
- [L93](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L93) <code>truncateUtf8Bytes enforces exact UTF-8 byte limits without breaking CJK or surrogate pairs</code>
- [L109](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L109) <code>fitHandoffHistory preserves newest turn even at 0 budget and trims earlier -&gt; tools -&gt; oldest recent deterministically</code>
- [L203](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L203) <code>parts.js moveOn enforces target model UTF-8 byte budget and preserves newest turn on small-window switch</code>
- [L310](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L310) <code>parts.js moveOn accounts for session requestHeader/system prompt overhead in nativeUsedBytes</code>
- [L419](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L419) <code>adapter.js renderReplay truncates multi-byte CJK/emoji history safely and counts rendered tool-call bytes</code>
- [L518](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L518) <code>parts.js overflow handoff preserves initiating user request and attachments verbatim after interim assistant output and tool calls</code>
- [L665](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L665) <code>parts.js folder switch writes handoff summary note when destination byte budget trims history, and skips note only when all messages fit</code>
- [L819](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L819) <code>parts.js idle engine switch preserves the latest completed reply and does not reserve budget for unforwarded historical photos</code>
- [L945](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L945) <code>parts.js canMakeRoom uses idle mode on first-step rollover and idle group switch preserves latest request+reply pair</code>
- [L1171](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L1171) <code>parts.js runtime-lost recovery reserves budget for full unread request and attachments without duplicating it in handoff</code>
- [L1289](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-budget.test.js#L1289) <code>parts.js crash recovery (ensureHandoffDelivered) enforces handoff budget, activeTurn preservation, and runtime-lost unread reservation</code>

<a id="handoff-purpose-test-js"></a>

### [handoff-purpose.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-purpose.test.js) · 6

- [L242](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-purpose.test.js#L242) <code>a steward compaction decision refused like billion-context still lets the handoff note through under its own purpose</code>
- [L281](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-purpose.test.js#L281) <code>a steward switch decision never sends any purpose compaction request to the wire</code>
- [L296](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-purpose.test.js#L296) <code>a terminal 422 refusal of the handoff note itself is not retried as a shape failure and the part stays below its hard line</code>
- [L315](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-purpose.test.js#L315) <code>cache affinity maps prefix-reusable handoff onto the session key and steward into the compact namespace, own tags included</code>
- [L387](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-purpose.test.js#L387) <code>the local agents adapter digests handoff without opening a CLI session and rejects steward outright</code>
- [L436](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-purpose.test.js#L436) <code>handoff note with live image in history still passes through images.js for text-only models, keeps prefix cache affinity, and meters under compaction</code>

<a id="memory-governance-opt-test-js"></a>

### [memory-governance-opt.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js) · 18

- [L108](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L108) <code>clipAgentsMarkdown and readAgentsContext preserve full headings and tail rules on large AGENTS.md</code>
- [L154](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L154) <code>teamRepoNoiseProblem rejects single-repo volatile details while sparing standing rules</code>
- [L180](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L180) <code>memory-review injects Bot instructions and AGENTS.md, gates team repo noise, and keeps sidebar-hidden Bots on catch-up</code>
- [L239](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L239) <code>memory-tidy lowers threshold to 4, passes DS Bot-owned profile/teamCore context, triggers on profile/staleness drift, and keeps sidebar-hidden Bots active</code>
- [L331](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L331) <code>update_bot discloses leftover memory/skills without leaking private Bots, and attach_capability warns on local-agent skills</code>
- [L377](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L377) <code>agents-context blocks symlink escapes, non-files, and cold session wakes while falling back to teamFolder</code>
- [L425](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L425) <code>team tidy does not inject Main Bot single-repo AGENTS.md and tidyRequest sanitizes role newlines</code>
- [L460](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L460) <code>update_bot counts skills inherited via packs and built-in catalog skills</code>
- [L479](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L479) <code>agents-context rejects paths blocked by private Bot isolation and tidy discards stale profile results + defers profile audit while vault locked</code>
- [L558](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L558) <code>team memory auto-review allows editing pre-existing repo-ref team entry while still blocking new repo noise</code>
- [L593](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L593) <code>tidy discards stale results when team core changes mid-flight, aborts if Bot is deleted mid-flight, and preserves undo batch on same-day no-op</code>
- [L669](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L669) <code>memory review and tidy redact boundary-straddling secrets before clipping and isolate cross-provider routes including silent catalog fallback</code>
- [L854](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L854) <code>non-destructive AGENTS.md preview caps strictly within DSH 64 KiB budget and isolates live session project chain</code>
- [L906](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L906) <code>team tidy blocks laundering new repo noise via merge/about and no-op recheck keeps original batchTime</code>
- [L979](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L979) <code>teamCoreLinesAsync excludes expiring until entries, and first cross-provider skip persists profileAuditPending without starving regular tidy</code>
- [L1084](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L1084) <code>same-route account gate strips promptForRoute on switch, expiredOnly tidy preserves profileAuditPending, and cold archived review omits newer workDir AGENTS.md</code>
- [L1300](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L1300) <code>deep review hardening: orthogonal profileAttemptDay preserves drift/same-day writes, locked-vault first profile audit survives, omitted entries rotate, CLI failover-back/retry tracks origin epoch, and teamRepoNoise handles CJK/local-color/worktree/delta</code>
- [L1595](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-governance-opt.test.js#L1595) <code>first low-entry profile edit survives restart before first tick, and concurrent in-place edit is never marked audited by bare ID</code>

<a id="perf-subsystems-test-js"></a>

### [perf-subsystems.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js) · 31

- [L56](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L56) <code>browser mount reclaims idle standalone sessions, pauses during hold, and enforces LRU maxSessions</code>
- [L115](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L115) <code>browser mount respects session.hold when standalone caller omits getHold</code>
- [L170](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L170) <code>browser createSession.close removes context and browser event listeners</code>
- [L191](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L191) <code>runIsolatedScript aborts promptly on signal and clearTimeout cancels callback and host timer</code>
- [L219](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L219) <code>ClaudeSession.kill captures child before clearing so SIGKILL escalation fires on SIGTERM-ignoring process</code>
- [L272](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L272) <code>terminateChild clears SIGKILL timer on exit and error and skips unspawned children</code>
- [L312](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L312) <code>lineSplitter drops oversized newline-less chunks safely and recovers at next newline</code>
- [L321](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L321) <code>AcpEngine evicts terminal toolCalls, caps cache, cleans maps in forget(), and closes peer</code>
- [L359](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L359) <code>CodexEngine rejects approval requests for unknown threads and closes peer on close()</code>
- [L371](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L371) <code>LoopbackMcp cleans calls on client disconnect and flushes final error SSE frame on close()</code>
- [L413](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L413) <code>mcp-stdio delivers response for piped one-shot stdin request after immediate stdin close</code>
- [L438](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L438) <code>LocalAgentAdapter cleans up dsb-probe temp dir, preserves suspended sessions, and handles idleCloseMs &lt;= 0</code>
- [L495](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L495) <code>local-agents install deduplicates concurrent probeVersions and aborts superseded force probeSignIns</code>
- [L569](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L569) <code>connectors/mail Google OAuth callback delivers complete 200 HTML without TCP RST and dispose aborts in-flight beginGoogle</code>
- [L675](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L675) <code>IMAP read({ thread: true }) handles string UIDs, caps References seeds, and early-stops rejected SEARCH HEADER</code>
- [L797](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L797) <code>connectGmail 401 refresh retries at most once instead of recursing infinitely</code>
- [L817](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L817) <code>connectors gateway.close() aborts active upstream SSE requests without hanging</code>
- [L852](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L852) <code>weixin applies backoff on fast timeout and HTTP 429 without Retry-After header</code>
- [L894](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L894) <code>slack backs off on HTTP 429 without Retry-After header instead of 0ms spin loop</code>
- [L923](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L923) <code>qq refreshes expired token on 4004 reconnect and stops with refreshTimer cleared on permanent auth failure</code>
- [L1082](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1082) <code>discord stops reconnecting on fatal auth close code 4004 and skips oversized media</code>
- [L1147](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1147) <code>wecom stops on permanent auth errcode and retries with backoff on transient subscribe and 403 errors</code>
- [L1208](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1208) <code>im/index.js sends typing for IM-originated DM and group turns while suppressing Desktop turns</code>
- [L1323](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1323) <code>im/index.js failedSends evicts oldest images when buffered image bytes exceed 20 MB cap</code>
- [L1436](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1436) <code>preview-worker handles Buffer and plain Uint8Array (including subarrays) and rejects &gt;64MP PNG bombs</code>
- [L1461](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1461) <code>previewImage processes concurrent large PNG jobs cleanly through bounded queue</code>
- [L1481](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1481) <code>computer/index.js cursor-wait aborts cleanly, onBotDelete cleans maps, and get_window_state replaces stale tokens</code>
- [L1540](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1540) <code>plugins catalog hasExecutable handles POSIX X_OK, Windows PATHEXT, and separate force vs cache in-flight loads</code>
- [L1637](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1637) <code>plugins setSlot disables a browser DSH bundle we enabled when switching away</code>
- [L1676](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1676) <code>deepseek-services cancels and releases reader lock on oversized stream</code>
- [L1714](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/perf-subsystems.test.js#L1714) <code>web-search caps native response body size and cancels oversized stream</code>

<a id="prompt-side-index-test-js"></a>

### [prompt-side-index.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js) · 10

- [L35](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L35) <code>P0-2: local-agent /side runs in an isolated read-only dsbot-side-* session without touching the live CLI session or live.handed</code>
- [L214](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L214) <code>P0-2: HTTP callAside tags purpose: aside and LocalAgentAdapter.stream rejects purpose: aside directly</code>
- [L275](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L275) <code>P0-2: side.js plugin unload between persist() and complete() returns entry and preserves saved side chat on disk</code>
- [L345](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L345) <code>P1-2: real DSH SystemPrompt places shared bot-team-rules (640) and DSH static sections (800..10200) ahead of per-Bot tail (10300..10320)</code>
- [L451](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L451) <code>P1-2: capabilities feature-packs catalog stays byte-identical across MCP mounts with zero volatile tool counts</code>
- [L510](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L510) <code>P1-3: eventsBackwards reads archived multi-page sessions cold via sessionController.page without calling resolveAgent, and handles session/not-found cleanly</code>
- [L624](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L624) <code>P1-3 + P2-2: short (&lt;3-char) termQuery uses messages_session_time index (no FTS5 scan), upgrades v5 DB in place, and Tier-2 CJK bigram fallback recovers unsegmented queries</code>
- [L714](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L714) <code>P2-1: time-context.js scans eventsBackwards at most once on cold miss, refreshes without rescan, and clears on onBotDelete</code>
- [L773](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L773) <code>P2-1: browser/mount.js skips already-checked surface nodes in O(1) AND still fixes mid-array surfaceOp:replace nodes</code>
- [L897](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/prompt-side-index.test.js#L897) <code>P2-1: thinking.js caches closed turns, evicts deleted Bot sessions on onBotDelete, and bounds settled cache</code>

<a id="run-mode-test-js"></a>

### [run-mode.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js) · 42

- [L215](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L215) 式 · <code>`a local run ignores the saved ${pick} preset in every conversation`</code>
- [L249](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L249) <code>a Bot cannot move itself or another Bot across run modes</code>
- [L258](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L258) <code>a model inside the same run mode stays an ordinary change</code>
- [L266](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L266) <code>the user has to confirm a change of run mode</code>
- [L278](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L278) <code>a Bot without a model of its own still moves to a CLI only by the user, confirmed</code>
- [L298](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L298) <code>moving to a local agent preserves extra folders and group folders for the CLI prompt</code>
- [L316](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L316) <code>a Bot on a CLI keeps a model of it</code>
- [L327](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L327) <code>creating a local-agent Bot accepts only the selected engine’s exact SVG badge</code>
- [L356](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L356) <code>switching to another CLI applies the new engine’s exact badge and model together</code>
- [L379](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L379) <code>confirmed, the own chat and every group move on at once, with a handoff and no model call</code>
- [L404](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L404) <code>a group conversation that never made a request needs no new part</code>
- [L414](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L414) <code>a running turn moves on at its next step and keeps its input</code>
- [L431](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L431) <code>coming back to the same run mode moves on again, in both directions</code>
- [L447](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L447) <code>an earlier part of the other run mode, opened again, moves on at its next step</code>
- [L455](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L455) <code>a part already on the Bot's run mode just goes on</code>
- [L462](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L462) <code>a part whose new route cannot be selected does not move on at every step</code>
- [L491](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L491) <code>a fresh part whose run mode did not apply waits instead of running on the other side</code>
- [L515](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L515) <code>a fallback never crosses the line, in either direction</code>
- [L531](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L531) 式 · <code>'default model changes invalidate reviews opened during resolution; explicit reviewer=' + explicit</code>
- [L552](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L552) 式 · <code>'model saves keep the newest ' + field + '=' + next + ' while an older request waits in ' + stage</code>
- [L578](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L578) <code>a CLI cannot become the team default model</code>
- [L585](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L585) <code>a local Bot whose route is not registered yet keeps its applied model</code>
- [L593](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L593) <code>a route a Bot runs on stays registered when its CLI is gone</code>
- [L599](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L599) <code>a Bot created by a Bot on a CLI does not take that CLI</code>
- [L606](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L606) <code>a short name does not reach a CLI, a full ref does</code>
- [L616](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L616) <code>state, models and a model menu start no CLI; a local Bot's menu starts its own, once</code>
- [L670](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L670) <code>listing a route lists what DS Bot knows and starts nothing</code>
- [L677](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L677) <code>a probe that fails is tried again, and one that worked is not</code>
- [L693](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L693) <code>two looks at once ask the CLI once</code>
- [L701](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L701) <code>another model reopens the same CLI session and loses nothing of the answer</code>
- [L714](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L714) <code>a model the CLI does not take fails the turn and does not count as applied</code>
- [L729](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L729) <code>the process stopped for a reopen does not take the new one down</code>
- [L738](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L738) <code>a model change waits for the turn that runs</code>
- [L749](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L749) <code>closing a Session answers what its CLI waits on and lets the process go</code>
- [L784](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L784) <code>a fresh CLI session gets a long handoff word for word</code>
- [L805](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L805) <code>the sign-in check gives only yes, no or unknown</code>
- [L841](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L841) <code>a menu lists only what its Bot may pick</code>
- [L850](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L850) <code>the form never starts on a local agent</code>
- [L855](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L855) <code>a new local Bot wears its CLI's logo only when it has no look of its own</code>
- [L866](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L866) <code>a Bot wearing its old CLI's logo changes it along; its own picture stays</code>
- [L876](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L876) <code>the confirmation says what the change does to this Bot</code>
- [L892](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/run-mode.test.js#L892) <code>only prefixed routes count as local agents on the page</code>

<a id="scoped-tools-creation-test-js"></a>

### [scoped-tools-creation.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js) · 48

- [L192](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L192) <code>a Bot assembly can omit sections and tools without per-Agent hooks</code>
- [L230](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L230) <code>team-admin filtering preserves other tools and sessions, including empty and sessionless requests</code>
- [L259](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L259) 式 · <code>`real DSH ${group ? 'group' : 'own-chat'} turn freezes team-admin during ${main ? 'demotion' : 'promotion'}`</code>
- [L309](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L309) <code>an upgraded team's Main Bot keeps team-admin while an ordinary Bot's Agent is live</code>
- [L347](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L347) <code>Main Bot keeps team-admin across switched parts and background tasks while ordinary Bots are live</code>
- [L399](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L399) <code>team tools retry without a step, without registering successful tools twice</code>
- [L419](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L419) <code>a tool another scope already holds does not keep the retry timer running</code>
- [L444](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L444) <code>team tool retries stop at a bound and are cleaned up with their scope</code>
- [L481](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L481) <code>a Bot Session gets its eligible team tools in its own scope</code>
- [L490](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L490) <code>a Bot with no connector off never reads the served schemas for the mask</code>
- [L505](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L505) <code>an off connector masks all its tools in one scope</code>
- [L518](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L518) <code>two prefixes matching the same tool deny it once</code>
- [L531](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L531) <code>a Bot moved onto a local agent route gets the approval bridge, and loses it moving off</code>
- [L549](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L549) <code>a Session ds-bot does not own sees none of the team tools</code>
- [L562](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L562) <code>a group's own Session is scoped to group_relay alone</code>
- [L570](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L570) <code>a Bot Session receives bot_recall alongside another plugin's global recall</code>
- [L582](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L582) <code>a Bot made without a model has the scoped tools before its first step</code>
- [L592](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L592) <code>a group Session made for a member has the scoped tools before its first step</code>
- [L607](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L607) <code>a fresh part Session has the scoped tools before its first step</code>
- [L632](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L632) <code>a Session ds-bot does not own keeps only the global show_view</code>
- [L641](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L641) <code>a deleted Bot's Session keeps none of the scope when it is adopted as a plain one</code>
- [L659](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L659) <code>a member who leaves the group loses the scoped tools</code>
- [L679](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L679) <code>a deleted group loses its relay scope</code>
- [L689](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L689) <code>a Session that becomes a Bot's again gets the scope back</code>
- [L708](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L708) <code>a connector tool schema reaches the model without unions, and other tools are left alone</code>
- [L763](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L763) <code>a group Session the creation path missed is scoped at the step's assemble</code>
- [L775](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L775) <code>a Bot's own Session the creation path missed gets the whole scope at the assemble</code>
- [L790](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L790) <code>the assemble registers nothing twice in an already scoped Session</code>
- [L801](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L801) <code>the assemble passes an unowned Session through unchanged</code>
- [L810](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L810) <code>a Session the load itself scoped still gets its tools into the step's list</code>
- [L821](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L821) <code>a hybrid group Session keeps run_code and receives its native relay schema</code>
- [L829](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L829) <code>a PTC group Session gets its relay scoped but keeps run_code alone in the list</code>
- [L840](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L840) <code>a same-named global in the list is replaced by the scoped schema</code>
- [L852](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L852) <code>the assemble adds the recovered names once, not on every step</code>
- [L862](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L862) <code>enabling OCR after a Bot is scoped, then disabling it, removes the scoped schema</code>
- [L878](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L878) <code>removeTeamTool still unloads other live Bots when one disposer throws</code>
- [L900](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L900) <code>a live Bot Session gets its team tools back after a disable and re-enable</code>
- [L923](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L923) <code>the real DSH loop normalizes connector parameters after tool assembly</code>
- [L951](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L951) <code>the real DSH loop strips recursive $ref/$defs from cua, Notion MCP, and built-in tool schemas before llm/stream (#2657)</code>
- [L1033](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1033) <code>reapplying a connector mask keeps tools that the current scope already hides</code>
- [L1049](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1049) <code>a POST-only Codex Main Bot can update its first group without refreshing the catalog</code>
- [L1090](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1090) <code>role and context tool pruning adapts across groupless/group, Main/Worker, packs, and task transitions</code>
- [L1182](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1182) <code>real DSH ReactLoopAgent: background tasks prune task-blocked tools (team + global) while keeping defense-in-depth guards, and mid-turn state changes preserve KV cache until turn end</code>
- [L1342](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1342) <code>connector offFor unmounts and restores Agent-scoped team tools (mail_*) across live toggle, assemble, creation, addTeamTool, and removeTeamTool</code>
- [L1414](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1414) <code>real DSH ToolsService + ReactLoopAgent contract: mail_* unmount/restore with synchronous tools/change, global MCP mask, plugin overlap, and fast-path invariant</code>
- [L1534](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1534) <code>real DSH ToolsService: a tools/change burst masks a turned-off connector at once and re-masks the rest once per burst (#3000)</code>
- [L1638](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1638) <code>a prompt assembled during nested tools/change excludes the second Bot’s disabled connector</code>
- [L1692](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/scoped-tools-creation.test.js#L1692) <code>an attached MCP capability sharing a disabled custom connector prefix does not abort a Bot turn</code>

<a id="secrets-test-js"></a>

### [secrets.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js) · 59

- [L40](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L40) <code>names are normalized, then checked</code>
- [L48](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L48) <code>secret variable references stay case-sensitive by default and fold for PowerShell or Windows</code>
- [L58](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L58) <code>scope is every Bot or a list</code>
- [L67](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L67) <code>redaction replaces the longest value first, JSON-escaped forms too, and skips short values</code>
- [L83](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L83) <code>redaction replaces URL-encoded values</code>
- [L92](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L92) <code>a short key (4 to 7 characters) is replaced only where it stands alone</code>
- [L173](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L173) <code>a card saves a key the Bot never sees, and the shell gets it</code>
- [L232](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L232) <code>shell commands receive only the secret variables they explicitly reference</code>
- [L258](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L258) <code>a Bot outside the scope gets an allow card, and allowing resolves it</code>
- [L312](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L312) <code>a key's purpose can be changed or cleared on its own</code>
- [L333](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L333) <code>own-chat cards supersede earlier requests; canceling tells the Bot</code>
- [L351](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L351) 式 · <code>`group secret cards stay private and ${outcome} resumes only the original group Session`</code>
- [L400](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L400) <code>saving a private group request does not disclose it through list_secrets</code>
- [L421](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L421) <code>a group task cannot list another Bot’s group-private key saved for All Bots</code>
- [L442](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L442) 式 · <code>`${endpoint} preserves private catalog access for each approved requester`</code>
- [L473](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L473) <code>a rejected secret delivery is retried only on the original group work</code>
- [L492](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L492) 式 · <code>`${endpoint} retries a failed vault write before resuming group work`</code>
- [L519](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L519) 式 · <code>`${endpoint} does not reopen a request canceled during the vault write`</code>
- [L545](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L545) <code>a persistently rejected private answer stays available for retry</code>
- [L566](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L566) 式 · <code>`restart delivers a settled private answer once (${withWork ? 'room work' : 'direct invite'})`</code>
- [L591](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L591) <code>restart never delivers a superseded direct-invite private request</code>
- [L613](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L613) 式 · <code>`${endpoint} silently closes private requests for the dropped group Session`</code>
- [L637](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L637) <code>the Inbox hides a legacy private group request whose Session no longer exists</code>
- [L648](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L648) <code>stopping delegated group work silently closes its private request</code>
- [L667](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L667) 式 · <code>`${endpoint} closes a direct-invite card with no coordination wait`</code>
- [L687](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L687) <code>a private request survives a group member part switch and resumes the same work</code>
- [L707](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L707) <code>group secret requests never fall back to a foreground work or expose non-vault delivery</code>
- [L736](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L736) <code>a deleted Bot leaves every scope list and takes its cards along</code>
- [L748](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L748) <code>replacement values exposed to the shell are redacted while the vault write is in flight</code>
- [L776](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L776) 式 · <code>`${endpoint} masks the previous value until persistence${duplicate ? ' and while another key saves it' : fail ? ' and after a failed write' : ''}`</code>
- [L806](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L806) <code>group local agents cannot open vault cards or answer existing ones</code>
- [L828](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L828) <code>group shells that could background and local CLI sessions receive no vault environment</code>
- [L843](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L843) <code>Codex replaces a group CLI process that previously received vault values</code>
- [L872](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L872) <code>group shell results hide key names and values across a completed rotation</code>
- [L904](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L904) <code>group vault shell masks short values inside stdout and stderr</code>
- [L916](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L916) <code>group shell results mask the vault environment name, bare key, and purpose</code>
- [L930](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L930) <code>settings can save a key after its linked group work fails</code>
- [L950](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L950) <code>tool results and model requests lose the values</code>
- [L1025](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1025) <code>model message memo invalidates when a secret is added</code>
- [L1036](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1036) <code>model message memo invalidates when a secret is replaced or deleted</code>
- [L1051](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1051) <code>mutable model messages are redacted fresh after mutation</code>
- [L1064](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1064) <code>shallow-frozen model messages are redacted fresh after nested mutation</code>
- [L1077](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1077) <code>frozen accessor model messages are redacted fresh</code>
- [L1089](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1089) <code>frozen arrays with custom prototypes are redacted fresh</code>
- [L1103](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1103) <code>frozen sparse array proxies are redacted fresh</code>
- [L1126](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1126) <code>cached redacted copies reject downstream mutation</code>
- [L1138](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1138) <code>memoized model messages equal the original deep redaction path</code>
- [L1164](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1164) <code>a restarted host resolves its team Sessions and their keys before the first shell call</code>
- [L1177](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1177) <code>a secrets file that cannot be read blocks every write instead of being overwritten</code>
- [L1197](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1197) <code>secretEnvForSession returns empty when the encrypted store is locked and resolves once unlocked</code>
- [L1222](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1222) <code>a room ledger keeps deleted vault matches without member sessions</code>
- [L1247](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1247) <code>encrypted group tombstones survive restart and are purged only after retained posts are scrubbed</code>
- [L1292](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1292) <code>the group model stream masks text without rewriting executable tool chunks</code>
- [L1317](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1317) <code>a secrets file that is not JSON is kept aside, and the store goes on</code>
- [L1344](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1344) <code>real Cordis ShellEnvRegistry resolves secrets after restart and reload across session shapes</code>
- [L1416](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1416) <code>read-only host with secrets loaded before store.load does not touch files and picks up external updates</code>
- [L1493](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1493) <code>multiline secrets normalize line endings, preserve internal lines into subprocess env, and reject null bytes</code>
- [L1527](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1527) <code>multiline redaction covers LF, CRLF, JSON-escaped, URL-encoded, and space-folded shell output</code>
- [L1595](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secrets.test.js#L1595) <code>redactor handles large multiline secrets past V8 RegExp size limits without throwing or crashing</code>

<a id="session-folder-3103-test-js"></a>

### [session-folder-3103.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js) · 12

- [L79](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L79) <code>a local Agent Bot works in its own folder, not the team folder DSH reported (#3103)</code>
- [L85](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L85) <code>a local Agent Bot in a group works in the group folder (#3103)</code>
- [L91](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L91) <code>a host model Bot keeps the folder DSH reported (#3103)</code>
- [L99](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L99) <code>an archived local Agent segment keeps the folder it ran in (#3103)</code>
- [L115](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L115) <code>a local Agent ignores the workingDirectory projection, a host model keeps it (#3103)</code>
- [L125](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L125) <code>a live or prepared Session view keeps the projected folder without waking the Agent (#3822)</code>
- [L151](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L151) <code>a DSH 0.3 cold observation reads the workingDirectory projection without a Session view (#3822)</code>
- [L186](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L186) <code>a header-only cold lookup falls back without calling the strict projection or waking the Agent (#3822)</code>
- [L207](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L207) <code>a projection failure on a real Session view is not swallowed as a header fallback (#3822)</code>
- [L226](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L226) <code>a cold local Agent start keeps its configured folder with a strict projection service (#3822)</code>
- [L251](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L251) <code>a missing folder falls back to the Session folder and then the team folder (#3103)</code>
- [L266](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-folder-3103.test.js#L266) <code>cwdFor starts the CLI in a folder that exists (#3103)</code>

<a id="session-pool-test-js"></a>

### [session-pool.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js) · 25

- [L319](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L319) <code>real DSH SessionController: idle Bots, groups, and forked tasks automatically unload to 0 live Agents and transparently resume with full history</code>
- [L394](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L394) <code>real DSH SessionController: cold reads (boot catchUp, capabilities, chatPage, roomChat, readSessionHeader/Seq/Folder/Inbox, stopChat) wake 0 Agents</code>
- [L484](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L484) <code>real DSH SessionController: workspace/session-archived yields outside registry lock and disposes archived handle without re-emitting api-session/added</code>
- [L517](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L517) <code>real DSH SessionController: active holds (running turn, lease, DSH job/subagent, UI follow) block eviction including forceIds unless allowFollowed, while dormant schedule allows it</code>
- [L620](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L620) <code>real DSH SessionController: concurrent resolveAgent and delivery during handle.dispose() wait cleanly with 0 lost messages and 0 errors</code>
- [L651](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L651) <code>real DSH SessionController: loaded feature packs actually re-mount after idle unload + resume and clear on permanent archive</code>
- [L695](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L695) <code>real DSH SessionController: in-place hot reload restores Cordis Proxy wrappers cleanly, preserves running turns and active follow holds, and adopts handles into replacement runtime</code>
- [L764](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L764) <code>real DSH SessionController: idle unload restores cold SessionSummary via api-session/added, and internal fileUploads / Typert / fork / error propagation route through SessionPool</code>
- [L887](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L887) <code>real DSH SessionController: flush failure aborts unload safely, isCheckingContext holds eviction, idle activity sweep does not trigger keepCurrent, and learning preserves noted across idle unload</code>
- [L965](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L965) <code>real DSH SessionController: concurrent rt.save() / syncScopedTools during idle unload or after Agent disposal never throws INACTIVE_EFFECT</code>
- [L1018](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1018) <code>real DSH SessionController: cancelled cold activation is not handed out before rollback, and dispose clears hard-cancel timers</code>
- [L1088](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1088) <code>real DSH SessionController: hot reload re-arms an inherited hard-cancel timer and unwedges activation</code>
- [L1131](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1131) <code>real DSH SessionController: historical fork derives initial model route from the forked seed prefix, matching post-restart behavior (#3109)</code>
- [L1255](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1255) <code>real DSH SessionController: pre-write cold activation cancellation lets a retry start while the stale observation is still hung</code>
- [L1299](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1299) <code>real DSH SessionController: hot reload inherits unready activation ownership and never hands out the temporary Agent</code>
- [L1344](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1344) <code>real DSH SessionController: a caller joined before hard cancellation exits with activation-stuck while the temporary Agent stays isolated</code>
- [L1390](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1390) <code>real DSH cold snapshot: an unreadable earlier part never causes a second delivery key</code>
- [L1459](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1459) <code>real DSH cold snapshot: a found earlier part hands on independently of startup recovery</code>
- [L1543](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1543) <code>real DSH cold snapshot: pending handoff capability activation is bounded and later targets are independent</code>
- [L1649](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1649) <code>real DSH retarget during an unacknowledged forward does not duplicate the transferred input</code>
- [L1713](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1713) <code>real DSH cold snapshot: queued legacy direct card waits for upgrade migration</code>
- [L1779](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1779) <code>real DSH retired legacy task switching entry shares foreground heldBack ownership across B-&gt;C retarget</code>
- [L1867](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1867) <code>real DSH cold startup: heldBack automatically hands off to the new foreground key when legacy task migration rekeys a sampled source</code>
- [L1978](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L1978) <code>real DSH SessionPool distinguishes archived sessions (archived: true), retries transient disposal, and cold-recovers archived held input</code>
- [L2083](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-pool.test.js#L2083) <code>real DSH SessionPool respects warm idle local-agent CLI keepalive, never pins suspended sessions, and unloads on force or post-expiry</code>

<a id="tools-capabilities-2553-2576-test-js"></a>

### [tools-capabilities-2553-2576.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js) · 45

- [L122](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L122) <code>#2553 toolSchemasOf reads schemas() on DSH 0.2.2 hosts</code>
- [L130](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L130) <code>#2553 toolSchemasOf reads getAll() on DSH 0.2.3 hosts and projects schema fields only</code>
- [L149](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L149) <code>#2553 toolSchemasOf reads definitions() when neither schemas nor getAll exist</code>
- [L154](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L154) <code>#2553 toolSchemasOf returns undefined when the host offers no enumeration and when it throws</code>
- [L160](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L160) <code>#2553 scoping a Bot Agent never throws when schemas is absent (DSH 0.2.3)</code>
- [L162](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L162) 子 · 式 · <code>variant</code>
- [L186](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L186) <code>#2553 agent/created never crashes new-part flows when enumeration is missing or throwing</code>
- [L205](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L205) <code>#2553 syncScopedTools sweeps live Agents without throwing when schemas is absent</code>
- [L215](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L215) <code>#2553 system-prompt assembly never throws when schemas is absent</code>
- [L238](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L238) <code>#2576 attach then detach persists to state.json and reload shows the capability gone</code>
- [L260](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L260) <code>#2576 detach unmounts the skill from the live Agent without a manual reconcile</code>
- [L299](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L299) <code>#2576 a failed save rejects the detach and rolls the attachment back in memory</code>
- [L322](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L322) <code>#2576 detach of a never-attached capability does not claim success</code>
- [L333](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L333) <code>#2576 detach of a pack-inherited skill reports the inheritance instead of success</code>
- [L355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L355) <code>#2576 the detach tool output is honest about no-ops and pack inheritance</code>
- [L382](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L382) <code>#2576 read-only hosts refuse the detach instead of reporting success</code>
- [L398](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L398) <code>#2576 a mid-flight lock takeover rejects the save and rolls the detach back</code>
- [L415](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L415) <code>#2576 capability approval and deletion also ride required saves</code>
- [L433](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L433) <code>#2553 toolSchemasOf treats a PTC run_code-only list as non-enumerable</code>
- [L440](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L440) <code>#2553 toolSchemasOf filters invalid entries and detaches parameters</code>
- [L460](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L460) <code>#2553 a PTC run_code-only transport list does not disarm the hidden or exact masks</code>
- [L477](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L477) <code>#2553 exact-name masks apply blind under PTC and still lift when the rules clear</code>
- [L519](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L519) <code>#2553 maskHiddenTools does not latch restricted when every blind restrict() throws</code>
- [L547](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L547) <code>#2553 the tools guard denies connector-off tools even when masking cannot enumerate</code>
- [L571](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L571) <code>#2553 the local-agent bridge falls back to stream tools under a PTC run_code-only list</code>
- [L601](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L601) <code>#2576 concurrent attach/detach mutations serialize and roll back independently</code>
- [L630](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L630) <code>#2576 a failed catalog detach never drops bot.packs in memory so scoped pack tools stay served</code>
- [L657](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L657) <code>#2576 a catalog-only pack reads as available, not mounted, after a detach</code>
- [L692](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L692) <code>#2576 P1-1 concurrent delete + attach serializes existence checks and leaves no dangling attachment</code>
- [L737](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L737) <code>#2576 P1-2 failed detach never exposes uncommitted state to concurrent rt.save() callers</code>
- [L784](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L784) <code>#2576 P1-3 lock takeover adopting external state rejects required save instead of reporting changed: true</code>
- [L827](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L827) <code>#2553 P1-4 maskHiddenTools retries after total enumerable failure and after partial PTC group failure</code>
- [L828](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L828) 子 · <code>enumerable host: total restrict() failure retries on next pass without duplicating succeeded masks</code>
- [L866](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L866) 子 · <code>PTC non-enumerable host: partial group failure retries only the failed group via reapplyToolMasks</code>
- [L902](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L902) <code>#2553 toolSchemasOf detaches parameters even when structuredClone throws on non-cloneable fields</code>
- [L917](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L917) <code>#2553 P1-5 real DSH PtcExecutor root: local-agent bridge discovers and executes bridged tools end-to-end</code>
- [L929](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L929) 子 · 式 · <code>variant.label</code>
- [L1157](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1157) <code>#2576 R2b Bot deletion orphan cleanup serializes behind an in-flight attach</code>
- [L1210](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1210) <code>#2553 R2b transient enumeration failure preserves existing plugin-prefix restrictions</code>
- [L1246](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1246) <code>#2576 R2b real PtcExecutor partial sandbox output still allows Allow once through the structured channel</code>
- [L1393](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1393) <code>#2553 toolSchemasByName resolves registrations through registered() on DSH 0.2.3, preferring it over the root-entry get()</code>
- [L1411](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1411) <code>#2553 toolSchemasByName keeps scope restrictions through registered(): a denied inherited tool reads as absent</code>
- [L1421](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1421) <code>#2553 P1a DSH 0.2.3-alpha.3 PTC output contract: discardCompletion discards return values, inspect() carries the bridge result</code>
- [L1430](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1430) 子 · 式 · <code>`alpha.3 contract on ${format}`</code>
- [L1654](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-capabilities-2553-2576.test.js#L1654) <code>#2553 P1b DSH 0.2.3-alpha.3 root: inherited scheduling tools enter the local-agent bridge catalog through registered()</code>

## 其他套件中的候选声明（待判定） · 83 文件，177 处

<a id="agent-activity-test-js"></a>

### [agent-activity.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/agent-activity.test.js) · 2

- [L86](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/agent-activity.test.js#L86) <code>real working actions map onto the same phrases as DSH tools</code>
- [L121](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/agent-activity.test.js#L121) <code>local subagent actions map onto subagent running and waiting phrases instead of shell commands</code>

<a id="agent-preset-menu-test-js"></a>

### [agent-preset-menu.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/agent-preset-menu.test.js) · 1

- [L122](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/agent-preset-menu.test.js#L122) <code>local agent settings do not offer a DSH Agent preset</code>

<a id="approval-past-owners-4119-test-js"></a>

### [approval-past-owners-4119.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-past-owners-4119.test.js) · 3

- [L360](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-past-owners-4119.test.js#L360) <code>waits for rt.load() during cold start for approval/request and requestLocalApproval, and honors abort/rejection</code>
- [L2417](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-past-owners-4119.test.js#L2417) <code>P1-2 (extra folders): a write waiting on path checks is not auto-approved once the Session turns read-only or moves</code>
- [L2613](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-past-owners-4119.test.js#L2613) <code>P1-2 (Always allow): a sandbox, workspace, cwd, or engine change revokes the permanent grant and keeps the approval open</code>

<a id="approval-review-test-js"></a>

### [approval-review.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-review.test.js) · 3

- [L772](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-review.test.js#L772) <code>question reply: a native blocking answer arriving invalidates the review</code>
- [L819](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-review.test.js#L819) 式 · <code>'nested lineage: intermediate ' + root + ' ' + kind + ' input invalidates the review'</code>
- [L885](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/approval-review.test.js#L885) <code>nested lineage: sibling input and native question answers stay out of this branch</code>

<a id="blocking-question-test-js"></a>

### [blocking-question.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/blocking-question.test.js) · 3

- [L164](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/blocking-question.test.js#L164) <code>a profile without the tool gets no mask, which restrict() would refuse</code>
- [L185](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/blocking-question.test.js#L185) <code>a new Bot that rules out question tools opens without one and cannot block on dsh's</code>
- [L292](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/blocking-question.test.js#L292) <code>Bot Sessions filter the hidden tools and their guidance out of the prompt assembly</code>

<a id="bot-agent-preset-test-js"></a>

### [bot-agent-preset.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-agent-preset.test.js) · 1

- [L1406](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-agent-preset.test.js#L1406) <code>a local CLI Bot whose recorded preset is missing cold-resumes on the default fallback</code>

<a id="bot-model-batch-test-js"></a>

### [bot-model-batch.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-model-batch.test.js) · 1

- [L38](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-model-batch.test.js#L38) <code>a Bot on a local agent is skipped and never sent a DS Bot model</code>

<a id="bot-models-page-test-js"></a>

### [bot-models-page.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-models-page.test.js) · 3

- [L60](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-models-page.test.js#L60) <code>the page unifies batch toolbar and Bot list in one Section, hiding local-agent hint when none use local agents</code>
- [L86](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-models-page.test.js#L86) <code>each result names its outcome, and a failure keeps the reason</code>
- [L94](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-models-page.test.js#L94) <code>the summary counts changed and failed Bots</code>

<a id="bot-plugin-tools-test-js"></a>

### [bot-plugin-tools.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-plugin-tools.test.js) · 1

- [L554](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-plugin-tools.test.js#L554) <code>local-agent bridge includes plugin_manager and background tasks guard plugin_manager</code>

<a id="bot-plugins-test-js"></a>

### [bot-plugins.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-plugins.test.js) · 1

- [L695](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-plugins.test.js#L695) <code>real DSH ToolsService + SystemPromptService + Cordis provide contract</code>

<a id="bot-settings-test-js"></a>

### [bot-settings.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-settings.test.js) · 3

- [L103](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-settings.test.js#L103) <code>RunModeCard keeps Model API row in global Settings while omitting redundant engine label in the right drawer</code>
- [L153](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-settings.test.js#L153) <code>working folder uses a fixed-height staged multi-select picker without layout-shifting chips</code>
- [L289](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/bot-settings.test.js#L289) <code>local CLI Bots hide inapplicable MCP connectors without a note while keeping Mailbox and bridged connectors interactive</code>

<a id="browser-settings-layout-test-js"></a>

### [browser/settings-layout.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/browser/settings-layout.test.js) · 1

- [L429](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/browser/settings-layout.test.js#L429) <code>narrow Bot/group/task/IM settings cards stack inputs and pickers instead of squeezing labels into vertical columns</code>

<a id="capabilities-test-js"></a>

### [capabilities.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/capabilities.test.js) · 1

- [L1417](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/capabilities.test.js#L1417) <code>list_capabilities marks local-agent Bots unavailable instead of ready and skips DSH session skills</code>

<a id="channel-registry-test-js"></a>

### [channel-registry.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/channel-registry.test.js) · 1

- [L433](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/channel-registry.test.js#L433) <code>local-agent account routes register outside the inline switch with accounts and login-status read-only</code>

<a id="chatgpt-test-js"></a>

### [chatgpt.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/chatgpt.test.js) · 1

- [L185](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/chatgpt.test.js#L185) <code>ChatGPT models expose selectable reasoning efforts through real DSH pi-ai and relay, preserving Default semantics and prompt cache prefix</code>

<a id="claims-test-js"></a>

### [claims.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claims.test.js) · 1

- [L94](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claims.test.js#L94) <code>multi-backtick examples stay unchanged and do not produce group claims</code>

<a id="code-mode-ui-test-js"></a>

### [code-mode-ui.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/code-mode-ui.test.js) · 1

- [L135](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/code-mode-ui.test.js#L135) <code>BotSettingsForm renders Code mode for model Bots and omits it for local-agent Bots</code>

<a id="code-mode-test-js"></a>

### [code-mode.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/code-mode.test.js) · 1

- [L356](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/code-mode.test.js#L356) <code>hideBotUnusedTools isolates scopeCodeMode errors without aborting team tool scoping or masks</code>

<a id="connectors-engine-test-js"></a>

### [connectors-engine.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-engine.test.js) · 2

- [L2016](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-engine.test.js#L2016) <code>import scan returns env names only and never writes the source files</code>
- [L3580](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-engine.test.js#L3580) <code>list_connectors inspects peer Bot connector availability and enforces private Bot boundaries</code>

<a id="connectors-gateway-hardening-test-js"></a>

### [connectors-gateway-hardening.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-gateway-hardening.test.js) · 1

- [L160](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-gateway-hardening.test.js#L160) <code>connector-import skips non-https non-loopback addresses and still imports the rest</code>

<a id="connectors-page-test-js"></a>

### [connectors-page.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-page.test.js) · 2

- [L661](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-page.test.js#L661) <code>BotConnectors drawer hides inapplicable MCP connectors without a note for local CLI routes while keeping Mailbox interactive</code>
- [L705](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/connectors-page.test.js#L705) <code>BotConnectors keeps native X connector interactive on local CLI routes while hiding unbridged MCP connectors</code>

<a id="content-block-provider-test-js"></a>

### [content-block-provider.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/content-block-provider.test.js) · 1

- [L29](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/content-block-provider.test.js#L29) <code>local CLI policy refusals report input blocks without matching ordinary CLI errors</code>

<a id="context-pr1-durability-test-js"></a>

### [context-pr1-durability.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js) · 8

- [L2811](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L2811) <code>immediate handoff claim during moveOn still forwards parked prompts ahead of newer prompts and preserves IM origin across deferred recovery</code>
- [L3160](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L3160) <code>#4057: a wire-level 400 rejection of the explicit off thinking level is repaired the same way</code>
- [L3259](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L3259) <code>#4057: the steward retries only when its rejected ask actually carried off</code>
- [L3318](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L3318) <code>#4057: a degraded checkpoint chain recovers when its first off ask is rejected</code>
- [L3352](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L3352) <code>#4057 review: a proven off refusal suppresses the level durably until the user picks again</code>
- [L3390](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L3390) <code>#4057 review: a user selection during the recovery wait suppresses the step-up</code>
- [L3516](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L3516) <code>#4057 review P1-4: failed compatWrite never writes durable effortRefusals so desiredEffort cannot bypass compatReady</code>
- [L3545](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-pr1-durability.test.js#L3545) <code>#4057 review P1-3: summaryThrough splits offRetried from sizeRetried, and askSteward preserves structured fields &amp; honors offRefusalOf</code>

<a id="context-window-fallback-test-js"></a>

### [context-window-fallback.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-window-fallback.test.js) · 1

- [L1282](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/context-window-fallback.test.js#L1282) <code>local CLI overflow never learns a DSH-log heuristic ceiling and keeps cli-reported windows authoritative</code>

<a id="create-bot-form-test-js"></a>

### [create-bot-form.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js) · 7

- [L105](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js#L105) <code>the form opens on Model API and can create at once</code>
- [L126](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js#L126) <code>Runs on switch sits below Working folder and right above Model / Local agent</code>
- [L138](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js#L138) <code>a name another Bot has blocks Create on both sides</code>
- [L147](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js#L147) <code>on Local agent, Create waits for a CLI</code>
- [L161](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js#L161) <code>a thinking level picked for a local agent reaches the creation payload</code>
- [L183](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js#L183) <code>picking the CLI default level on a local agent clears the effort to null</code>
- [L216](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/create-bot-form.test.js#L216) <code>re-picking the current model keeps the selected thinking level on both modes</code>

<a id="diagnostics-test-js"></a>

### [diagnostics.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/diagnostics.test.js) · 1

- [L750](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/diagnostics.test.js#L750) <code>a local-agent error is reported and blocks the Bot</code>

<a id="dsh-adapter-transient-failure-test-js"></a>

### [dsh-adapter-transient-failure.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/dsh-adapter-transient-failure.test.js) · 2

- [L158](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/dsh-adapter-transient-failure.test.js#L158) <code>retries HTTP 429, HTTP 529, overloaded, and TRANSPORT failures once without settling failed first</code>
- [L278](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/dsh-adapter-transient-failure.test.js#L278) <code>keeps blocking auth and quota failures immediate and sweeps queued works unchanged</code>

<a id="external-api-security-test-js"></a>

### [external-api-security.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-api-security.test.js) · 2

- [L416](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-api-security.test.js#L416) <code>API turns do not leak to IM outbound and tag apiVia instead of imVia</code>
- [L559](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/external-api-security.test.js#L559) <code>legacy v0.3.9 mcp.json migrates seamlessly into api-config/api-tokens and keeps old tokens working</code>

<a id="failure-labels-test-js"></a>

### [failure-labels.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/failure-labels.test.js) · 1

- [L69](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/failure-labels.test.js#L69) <code>plain-text stderr keeps its source marker while structured payloads drop noise prefixes</code>

<a id="frontend-audit-regressions-test-js"></a>

### [frontend-audit-regressions.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/frontend-audit-regressions.test.js) · 1

- [L832](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/frontend-audit-regressions.test.js#L832) <code>room-chat adapter renders distinct group members and round events in ChatRows without merging or "Message from" misrenders</code>

<a id="group-new-part-test-js"></a>

### [group-new-part.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-new-part.test.js) · 2

- [L157](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-new-part.test.js#L157) <code>group-new-part rotates all idle members cleanly, anchors room.seen, preserves room state, and forgets local CLI threads</code>
- [L387](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/group-new-part.test.js#L387) <code>group-new-part rolls back lost-session recovery on required save failure and isolates per-member errors</code>

<a id="handoff-note-budget-test-js"></a>

### [handoff-note-budget.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-note-budget.test.js) · 1

- [L376](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/handoff-note-budget.test.js#L376) <code>#4057: a shape-rejected full-prefix note never asks for the unverifiable off level again</code>

<a id="i18n-test-js"></a>

### [i18n.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/i18n.test.js) · 2

- [L649](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/i18n.test.js#L649) <code>localAgentHostText matches only local-agent rules in zh/zh-TW and leaves unmatched text raw</code>
- [L690](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/i18n.test.js#L690) <code>localAgentHostText never prints a doubled period before the Traditional Chinese guidance</code>

<a id="im-outbound-images-test-js"></a>

### [im-outbound-images.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/im-outbound-images.test.js) · 2

- [L162](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/im-outbound-images.test.js#L162) <code>extractLocalMarkdownImages preserves Windows home-relative destinations (#2405)</code>
- [L414](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/im-outbound-images.test.js#L414) <code>IM outbound delivers private and group workspace images, blocks traversal/mixed-source, and retries partial failures without duplicates (#1761)</code>

<a id="images-test-js"></a>

### [images.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/images.test.js) · 2

- [L142](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/images.test.js#L142) <code>imagesForGroup stays neutral when no OCR model is available, while text-only members still receive the fallback warning</code>
- [L875](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/images.test.js#L875) <code>llm/stream leaves offloaded images of local-agent Bot sessions to the adapter projection</code>

<a id="inbox-client-test-js"></a>

### [inbox-client.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/inbox-client.test.js) · 1

- [L148](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/inbox-client.test.js#L148) <code>dismissing a blocked item clears it from Inbox, updates the badge, and batch Dismiss all appears for 2+ blocked items</code>

<a id="inbox-test-js"></a>

### [inbox.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/inbox.test.js) · 1

- [L446](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/inbox.test.js#L446) <code>dismiss-blocked clears a blocked Bot from inbox, persists across restarts, preserves chat failures, and re-surfaces future failures</code>

<a id="install-test-js"></a>

### [install.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/install.test.js) · 4

- [L55](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/install.test.js#L55) <code>apply registers listeners and effects in a fixed order</code>
- [L472](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/install.test.js#L472) <code>a custom agent keeps the local agents adapter live after install</code>
- [L483](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/install.test.js#L483) <code>a Bot on DSH's opencode provider is not taken for a local agent</code>
- [L494](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/install.test.js#L494) <code>a Bot saved on an old local-agent route moves to the prefixed one</code>

<a id="learning-test-js"></a>

### [learning.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/learning.test.js) · 2

- [L1304](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/learning.test.js#L1304) <code>local-agent Bots skip skill review while still reviewing project AGENTS.md</code>
- [L1721](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/learning.test.js#L1721) <code>named-profile and custom ACP local-agent Bots skip skill review, and config.learning=false disables availability</code>

<a id="links-test-js"></a>

### [links.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/links.test.js) · 1

- [L54](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/links.test.js#L54) <code>multi-backtick spans preserve code and keep real links writable and idempotent</code>

<a id="maintenance-skills-test-js"></a>

### [maintenance-skills.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/maintenance-skills.test.js) · 1

- [L148](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/maintenance-skills.test.js#L148) <code>bundled skills follow progressive disclosure, line budgets, valid references, required tokens, and docs hygiene</code>

<a id="memory-recall-tidy-test-js"></a>

### [memory-recall-tidy.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-recall-tidy.test.js) · 1

- [L463](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory-recall-tidy.test.js#L463) <code>P1-1: noteWindow applies steward usable floor, reads localAgentContext only for local routes, clears stale caps, and caches negative lookups</code>

<a id="memory-test-js"></a>

### [memory.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory.test.js) · 4

- [L1353](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory.test.js#L1353) <code>a local agent Bot's memory summary is written by its own CLI and model</code>
- [L1368](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory.test.js#L1368) <code>an empty answer from a local agent Bot's CLI is no summary</code>
- [L1380](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory.test.js#L1380) <code>a local agent Bot whose CLI fails keeps the failure, and no API model stands in</code>
- [L3266](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/memory.test.js#L3266) <code>a selected review API model reports failure without falling back and does not replace a local CLI</code>

<a id="migrate-local-routes-test-js"></a>

### [migrate-local-routes.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js) · 7

- [L33](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js#L33) <code>a plugin provider that shares the Antigravity CLI name keeps its model</code>
- [L45](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js#L45) <code>a plugin default named like the Antigravity CLI keeps its model</code>
- [L55](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js#L55) <code>a route already on local-antigravity is left alone</code>
- [L64](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js#L64) <code>a CLI that no provider shares is still migrated for every Bot</code>
- [L80](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js#L80) <code>a CLI added after the prefix never had an old route</code>
- [L90](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js#L90) <code>a ref saved after the team moved its routes is never migrated</code>
- [L100](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/migrate-local-routes.test.js#L100) <code>a migrated team is marked so later loads leave its refs alone</code>

<a id="mobile-test-js"></a>

### [mobile.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/mobile.test.js) · 1

- [L1771](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/mobile.test.js#L1771) <code>markdown-image expands home links but limits default artifacts to the Antigravity author (#2405)</code>

<a id="model-group-overload-retry-test-js"></a>

### [model-group-overload-retry.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/model-group-overload-retry.test.js) · 1

- [L344](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/model-group-overload-retry.test.js#L344) <code>local-agent routes, retryPolicy mode=off, and non-group user turns do not get group overload retries</code>

<a id="model-menu-inline-test-js"></a>

### [model-menu-inline.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/model-menu-inline.test.js) · 1

- [L145](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/model-menu-inline.test.js#L145) <code>an API model picker keeps the unset choice separate and marks keys that need setup</code>

<a id="model-menu-search-test-js"></a>

### [model-menu-search.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/model-menu-search.test.js) · 1

- [L106](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/model-menu-search.test.js#L106) <code>a local default is found by its translated label, not only its raw name</code>

<a id="models-test-js"></a>

### [models.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/models.test.js) · 2

- [L1668](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/models.test.js#L1668) <code>a group Session picks an image-capable route when the team default is text-only</code>
- [L1738](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/models.test.js#L1738) <code>selectRoomSession checks resolveModelInfo when listModels omits inputModalities, handles fresh parts, and catches catalog errors</code>

<a id="parts-active-signals-test-js"></a>

### [parts-active-signals.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/parts-active-signals.test.js) · 1

- [L291](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/parts-active-signals.test.js#L291) <code>checkLocal condensedUnmeasured respects activeWorkSignals below lines.hard and resumes switching once activity clears</code>

<a id="phone-test-js"></a>

### [phone.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/phone.test.js) · 4

- [L60](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/phone.test.js#L60) <code>a phone pairs with the QR code and calls the same endpoints as the window</code>
- [L129](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/phone.test.js#L129) <code>local agent quota is readable in a read-only computer window</code>
- [L209](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/phone.test.js#L209) <code>the host enforces a default-deny browser allowlist across every channel route, and fails closed on unknown devices</code>
- [L594](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/phone.test.js#L594) <code>paired phones and browsers cannot opt into IM-only Antigravity artifacts (#2405)</code>

<a id="plugin-security-test-js"></a>

### [plugin-security.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/plugin-security.test.js) · 1

- [L1444](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/plugin-security.test.js#L1444) <code>a blocked engine bundle warns about consent drift without pointing to Settings</code>

<a id="plugins-page-test-js"></a>

### [plugins-page.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/plugins-page.test.js) · 1

- [L596](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/plugins-page.test.js#L596) <code>PluginsPage hides uninstalled engine bundles and internal DSH profile/subagent bundles from Discover while keeping real catalog plugins</code>

<a id="privacy-test-js"></a>

### [privacy.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/privacy.test.js) · 2

- [L669](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/privacy.test.js#L669) <code>list_bot_models shows Main the static defaults of installed CLIs without accessible Bots on those routes</code>
- [L742](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/privacy.test.js#L742) <code>list_bot_models does not trust live discoveries from a route without workspace probing</code>

<a id="provider-logos-test-js"></a>

### [provider-logos.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/provider-logos.test.js) · 2

- [L44](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/provider-logos.test.js#L44) <code>matchProviderId distinguishes provider-first (Providers page) vs model-first (Usage page)</code>
- [L167](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/provider-logos.test.js#L167) <code>UsagePage renders model-family logos on neutral tiles and preserves monogram fallback</code>

<a id="providers-page-test-js"></a>

### [providers-page.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers-page.test.js) · 5

- [L380](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers-page.test.js#L380) <code>a local-agent Bot does not hold up the save</code>
- [L965](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers-page.test.js#L965) <code>adding a long delimiter-separated or multi-line pasted list of model ids adds unique new models with default reasoning</code>
- [L1027](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers-page.test.js#L1027) <code>built-in pi-ai catalog providers show Reasoning controls, persist false when disabling inherited reasoning, and support swipe customization</code>
- [L1166](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers-page.test.js#L1166) <code>cold-start built-in catalog overrides: re-enabling after false clears override to restore native levels, and disabling a custom override writes false</code>
- [L1459](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers-page.test.js#L1459) <code>AddChooser keeps Popular and More providers unified while filtering by API/Token Plan and CN/Global and searching aliases</code>

<a id="providers-test-js"></a>

### [providers.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js) · 9

- [L252](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L252) <code>local OpenAI-compatible routes keep images inline in PNG/JPEG instead of WebP (#3964)</code>
- [L720](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L720) <code>a catalog route without a stored protocol does not inherit the openai fallback for image backfill (#3964)</code>
- [L969](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L969) <code>an empty list on a catalog route serves its catalog again, and null restores a field</code>
- [L1149](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L1149) <code>built-in pi-ai providers expose reasoningLevels, cache native catalog reasoning across false overrides, and reject &gt;MAX_MODELS on custom create</code>
- [L1316](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L1316) <code>testProvider probes drafts across protocols with no redirects, retries max_completion_tokens, rejects non-JSON/HTML/proxy errors, and isolates stored keys</code>
- [L1507](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L1507) <code>built-in ModelGo preset respects explicit models and refuses failed or empty discovery without storing keys</code>
- [L1531](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L1531) <code>built-in ModelGo preset handles pre-configured env keys, catalog enrichment, and SETTINGS_CONFLICT cleanly</code>
- [L1590](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L1590) <code>openai-codex is replaced by ChatGPT Plan in addable while preserving already-configured openai-codex routes</code>
- [L1946](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/providers.test.js#L1946) <code>#4057: enableAdaptiveCompat writes the flag only onto the one model entry, leaf-faithful per shape</code>

<a id="release-milestone-test-js"></a>

### [release-milestone.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/release-milestone.test.js) · 2

- [L234](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/release-milestone.test.js#L234) <code>blocks PRs with needs-product-ok and blocks dev PRs with a future Milestone ahead of the active dev Milestone</code>
- [L579](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/release-milestone.test.js#L579) <code>verifies HTTP pagination, same-origin guard, dev-fixed issue detection, fork restricted-token fallback, and CLI exit codes</code>

<a id="release-notes-test-js"></a>

### [release-notes.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/release-notes.test.js) · 1

- [L1419](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/release-notes.test.js#L1419) <code>SettingsShell keeps keyboard focus inside Settings dialog after sponsor Configure navigates from About to configured provider</code>

<a id="request-registry-test-js"></a>

### [request-registry.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/request-registry.test.js) · 1

- [L100](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/request-registry.test.js#L100) <code>cold probes match active request state accurately across all request kinds</code>

<a id="right-panel-test-js"></a>

### [right-panel.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/right-panel.test.js) · 1

- [L354](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/right-panel.test.js#L354) <code>no Bot shows a Sessions list or New session control, including local-agent Bots</code>

<a id="roster-test-js"></a>

### [roster.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/roster.test.js) · 2

- [L237](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/roster.test.js#L237) 式 · <code>`the ${kind} kickoff asks in plain text and gives way to the Bot's instructions`</code>
- [L2169](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/roster.test.js#L2169) <code>API Bot and group avatars use the roster raster validator and exact badge rules</code>

<a id="secret-providers-test-js"></a>

### [secret-providers.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secret-providers.test.js) · 2

- [L256](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secret-providers.test.js#L256) <code>readSecretsSync stays synchronous with mixed vault + external entries, and tools/execute resolves on-demand &amp; rebuilds redactor</code>
- [L381](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/secret-providers.test.js#L381) 子 · <code>a Codex launch resolves only its authorized external references on a cold cache</code>

<a id="session-controls-test-js"></a>

### [session-controls.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-controls.test.js) · 4

- [L491](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-controls.test.js#L491) <code>session-model and session-permission update owned Classic sessions, validate presets, and refuse Bot sessions</code>
- [L1232](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-controls.test.js#L1232) <code>ContextMeter uses local CLI occupancy in both cold and live sessions without waking the cold Agent</code>
- [L1268](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-controls.test.js#L1268) <code>ContextMeter uses the cold Classic session route without waking its Agent</code>
- [L1307](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-controls.test.js#L1307) <code>ContextMeter trusts a cold group member session route over its Bot defaults</code>

<a id="session-lifecycle-perf-test-js"></a>

### [session-lifecycle-perf.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-lifecycle-perf.test.js) · 1

- [L194](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/session-lifecycle-perf.test.js#L194) <code>models.js skips full listSessions() for live sessions and unmatched routes, and coalesces concurrent listings</code>

<a id="settings-redesign-test-js"></a>

### [settings-redesign.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/settings-redesign.test.js) · 5

- [L459](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/settings-redesign.test.js#L459) <code>SettingsDialog opens on Overview, lists 10 nav groups, and switches discrete domain tabs for every legacy deep link</code>
- [L802](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/settings-redesign.test.js#L802) <code>SettingsTour auto-runs once on first open, catches Escape before Settings, and replays from About and per-section header</code>
- [L1361](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/settings-redesign.test.js#L1361) <code>Overview fixes a missing API key in place, marks the Bots it stops, and sums the last 7 days</code>
- [L1446](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/settings-redesign.test.js#L1446) <code>Overview lists a Bot the model stopped once, and the Bots list shows engine, privacy, fix and model from the roster</code>
- [L1680](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/settings-redesign.test.js#L1680) <code>search names a model by provider when two share a name, and offers no switch when no Bot would move</code>

<a id="sidebar-approval-status-test-js"></a>

### [sidebar-approval-status.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/sidebar-approval-status.test.js) · 1

- [L956](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/sidebar-approval-status.test.js#L956) <code>the row keeps the engine badge next to the name and puts the role tag after it, as the settings page does</code>

<a id="switch-keeps-input-test-js"></a>

### [switch-keeps-input.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/switch-keeps-input.test.js) · 2

- [L309](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/switch-keeps-input.test.js#L309) <code>a foreground chat receives a later result after its engine changes</code>
- [L1103](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/switch-keeps-input.test.js#L1103) <code>CLI thread bindings survive archive, deleteBot, deleteRoom, and background pruneLocalAgentSessions until restored</code>

<a id="telemetry-test-js"></a>

### [telemetry.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/telemetry.test.js) · 3

- [L1192](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/telemetry.test.js#L1192) <code>prev_day settlement reports coarse non-private model usage and full turns for full post-consent days only</code>
- [L1457](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/telemetry.test.js#L1457) <code>prev_day survives restart across midnight and integrates with real usage.sqlite ledger</code>
- [L1520](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/telemetry.test.js#L1520) <code>provider alias normalization, prototype safety, 100B cap, and fail-closed mixed-room privacy</code>

<a id="tool-cells-test-js"></a>

### [tool-cells.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tool-cells.test.js) · 1

- [L377](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tool-cells.test.js#L377) <code>every call that draws nothing leaves only the empty mark, so its seat can hide</code>

<a id="tool-schema-test-js"></a>

### [tool-schema.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tool-schema.test.js) · 1

- [L78](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tool-schema.test.js#L78) <code>refs and const are removed, as the local agent bridge already did</code>

<a id="tools-mask-perf-3000-test-js"></a>

### [tools-mask-perf-3000.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-mask-perf-3000.test.js) · 4

- [L245](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-mask-perf-3000.test.js#L245) <code>#3000 real DSH ToolsService 50-bot startup &amp; 50-tool burst eliminate O(N_bots * N_tools^2) CPU storm</code>
- [L456](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-mask-perf-3000.test.js#L456) <code>#3000 shared per-agent served reader avoids duplicate reads across overlapping masks and clearing masks reads 0 schemas</code>
- [L564](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-mask-perf-3000.test.js#L564) <code>#3000 overlapping mask lift keeps tools masked by earlier masks in one pass</code>
- [L634](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/tools-mask-perf-3000.test.js#L634) <code>#3000 re-entrant external global tools/change during withToolMutation masks other bots and broadcasts notification</code>

<a id="transcript-polish-test-js"></a>

### [transcript-polish.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/transcript-polish.test.js) · 1

- [L210](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/transcript-polish.test.js#L210) <code>FailureCell and GroupFailureEvent render ×N badge with visual-only count and .bt-sr localized text</code>

<a id="turn-error-test-js"></a>

### [turn-error.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-error.test.js) · 6

- [L813](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-error.test.js#L813) <code>Chinese LOCAL_AGENT_MODEL card uses 本地 Agent copy and localizes host reason while preserving raw Technical details</code>
- [L952](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-error.test.js#L952) <code>English LOCAL_AGENT_MODEL JSON errors unwrap only the inner payload and preserve Agent name, model ID, and guidance</code>
- [L977](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-error.test.js#L977) <code>Chinese host templates cover stopped-reading-input, mid-run stops, and keep the localized guidance</code>
- [L1047](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-error.test.js#L1047) <code>a JSON message the host cut at 500 characters reads as text, never as a raw JSON body</code>
- [L1075](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-error.test.js#L1075) <code>Claude "stopped reading input" keeps its meaning when stderr carries JSON or HTML</code>
- [L1092](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-error.test.js#L1092) <code>removing a running local agent profile reads in Chinese on the desktop card</code>

<a id="turn-overload-blocking-test-js"></a>

### [turn-overload-blocking.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-overload-blocking.test.js) · 2

- [L96](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-overload-blocking.test.js#L96) <code>a Bot turn ending with LOCAL_AGENT_BUSY or overload LOCAL_AGENT_ERROR does not set bot.blocked</code>
- [L167](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/turn-overload-blocking.test.js#L167) <code>wakeFailedTurnInbox normalizes raw codes: capacity LOCAL_AGENT_ERROR wakes queued input, true blocking codes do not (#2555)</code>

<a id="unified-model-agent-test-js"></a>

### [unified-model-agent.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/unified-model-agent.test.js) · 6

- [L130](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/unified-model-agent.test.js#L130) <code>engineOfRef, botEngineOf and isEngineSwitch distinguish same-engine vs cross-engine picks</code>
- [L162](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/unified-model-agent.test.js#L162) <code>localAgentModelsFor, mergeLocalAgents and filterLocalAgents support fallback defaults and search</code>
- [L194](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/unified-model-agent.test.js#L194) <code>InlineModelMenu with allowEngineSwitch handles same-engine direct save and cross-engine inline confirmation</code>
- [L294](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/unified-model-agent.test.js#L294) <code>CLI Bot switches same-CLI models directly and stages confirmation when returning to built-in models</code>
- [L355](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/unified-model-agent.test.js#L355) <code>LocalAgentMenuList keeps hook order stable across loading, empty, auto-expanded single CLI, and no-match search</code>
- [L394](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/unified-model-agent.test.js#L394) <code>EngineSwitchConfirm keeps origin/dev default card layout and scopes integrated compact layout to the right drawer</code>

<a id="usage-chart-test-js"></a>

### [usage-chart.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/usage-chart.test.js) · 1

- [L42](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/usage-chart.test.js#L42) <code>Usage Chart renders cohesive hairline-seamed stacks, legend cross-highlighting, and tooltip share %</code>

<a id="usage-test-js"></a>

### [usage.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/usage.test.js) · 2

- [L511](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/usage.test.js#L511) <code>foldCalls preserves multi-step local CLI usage.calls and recovers pre-PR local stream steps without inflating non-local providers</code>
- [L568](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/usage.test.js#L568) <code>SQLite v5 call_slots triggers and usageView accurately sum, replace, and delete multi-call rows</code>

<a id="user-message-test-js"></a>

### [user-message.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/user-message.test.js) · 1

- [L238](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/user-message.test.js#L238) <code>API messages display via API · TokenName from apiVia and post-restart roster.api.tokens in both DSH modes</code>

<a id="view-reply-test-js"></a>

### [view-reply.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/view-reply.test.js) · 1

- [L348](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/view-reply.test.js#L348) <code>show_view permits display, choice and typed views in IM-origin groups</code>

<a id="web-dm-send-durability-test-js"></a>

### [web-dm-send-durability.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/web-dm-send-durability.test.js) · 4

- [L991](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/web-dm-send-durability.test.js#L991) <code>Issue #3035: local-agent route Bot confirms Web DM durability cleanly without hanging or false-failing</code>
- [L1691](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/web-dm-send-durability.test.js#L1691) <code>Issue #3078: same-host retry with same requestId never acks ok:true from an inbox-only durable cache after part switch retires oldSid</code>
- [L1777](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/web-dm-send-durability.test.js#L1777) <code>Issue #3078: same-host retry fails closed when part switch commits during the await gap after cached inbox-only lookup</code>
- [L1852](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/web-dm-send-durability.test.js#L1852) <code>Issue #3078: HTTP and IM durability guards reject inbox-only proof if part switch commits across the confirmSessionFlushed await boundary</code>

<a id="web-search-test-js"></a>

### [web-search.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/web-search.test.js) · 1

- [L553](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/web-search.test.js#L553) <code>real provider model 404s are rejections, not endpoint absence</code>

<a id="work-dir-test-js"></a>

### [work-dir.test.js](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/work-dir.test.js) · 1

- [L2191](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/work-dir.test.js#L2191) <code>a Bot on a local agent keeps extra folders in its prompt without DSH sandbox auto-approval</code>
