# DS-Bot 与第三方内核插件：哪些行为真的跑通了？

对照版本：[DS-Bot 0.4.15 · e818174f1](https://github.com/Fei-Craft/DS-Bot/tree/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/src/host/local-agents)。本文记录插件 `0.4.2` 的发布前验证（基线 `f3052c0`，本地候选包 `0.4.2-rc.2`）。验证环境：Windows，Node 24.24.0。

**没有证明三个内核与上游完全等价。** 两个真实 CLI 在只读模式下都曾拒绝提问，即使离线模拟进程可以正常交互。修复后用本地模拟模型重测，两者都完成了一次问答。两次厂商远端路径仍未得到成功证据。下表区分“工具请求已交给 DSH 适配器”和“用户在桌面看到并点击了卡片”；本次没有做后者。

## 三个内核放在一起看

| 行为 | Codex | Claude Code | Antigravity | 证据和限制 |
| --- | --- | --- | --- | --- |
| 原生问题 | 插件比上游多处理 `item/tool/requestUserInput`，按题号回填，自填和跳过分别处理，秘密题不公开 | 与上游一样，`--print` 禁用内置 `AskUserQuestion`，收到旧式请求也不会弹审批；要靠模型改调 MCP 或文本 | 原生 `ask_question` 从活动卡改成提问，当前轮结束后在同一会话提交答案，旧 completed 不再发第二张卡 | [问答契约](../../test/adapter-question-contract.test.ts)、[原生 ACP](../../test/agy-native-question.test.ts)、[Claude 控制请求](../../test/claude-parity-extra.test.ts)；不保证模型每次选择工具 |
| 只读且禁止弹审批 | 原先 CLI 在发送审批 RPC 前阻断 MCP；现在只给自有服务器的 `ask_user_question` 单独配置 `approve` | 原先 `plan` 会再次发 `can_use_tool`，被误判成写操作；现在只放行精确的桥接提问，不包括其他服务器和相似后缀 | 原生问题与文件、命令审批分别处理，取消或全部跳过不自动续发 | [真实 CLI 本地模型脚本](../../scripts/check-cli-loopback.ts)、[Codex 参数断言](../../test/codex-parity-extra.test.ts)、[审批边界](../../test/permissions.test.ts)；没有改用户权限预设 |
| 会话及模型 | `start/resume/fork` 带用户选择的模型，临时请求使用 ephemeral，维护禁建替代线程 | 只在恢复首轮明确报告会话不存在且尚无任何交付证据时允许一次冷启动；普通错误、有输出、已确认发送不重试 | 维护恢复失败不转 `session/new`，保留原始会话遗失原因；防止较旧模式及思考配置覆盖新选择 | [维护](../../test/maintenance.test.ts)、[投递保护](../../test/adapter-parity.test.ts)、[ACP 更新](../../test/agy-parity-extra.test.ts) |
| 输出和错误 | 无编号消息、并行活动结束、HTTP 状态及跨轮隔离 | 仅初始化通知也可启动；区分 401/403、429、529；已标注的 API 错误不再同时当作回答 | 数组块、压缩失败、嵌套 RPC 错误、进程退出；文件确实不存在时显示路径和错误类别 | [Codex](codex.md) · [Claude Code](claude-code.md) · [Antigravity](agy.md) 各表逐条列上游位置与本地测试；文件缺失不是拒绝权限，插件不会自动创建文件 |
| 账号与可用性 | 明确选用不依赖 OpenAI 登录的服务时可选择，仍显示“自定义服务”而非“已登录” | CLI 登录检测成功不代表 API 允许请求 | 保留 CLI 状态探测，不复制上游钥匙串读取 | [探测边界](discovery.md)、[模型撤销](../../test/host-probes.test.ts)；未经确认的普通未知状态仍不放行 |

## 回答与下一条指令会不会丢失？

- **后续工作区修复：执行中插话**（不属于上面的 0.4.2 发布验证）。收到真人 `next-step` 通知时，插件只让宿主有机会进入下一步，不提前发送消息内容。展示卡仍在等待时返回“工具仍在运行”；没有自然工具边界时使用一次只读观察卡。仅在当前步骤声明并启用了观察工具时可提前让步；真实宿主工具、审批和未启用观察卡的模式仍受宿主步骤边界限制。见[收件筛选](../../test/host-request-session.test.ts)和[挂起测试](../../test/adapter-suspension.test.ts)。
- **三种协议分别验证**：[ACP](../../test/agy-acp.test.ts) 等旧提示取消确认后同会话发送新输入；[Codex](../../test/codex-stability.test.ts) 等目标轮次明确再转向；[Claude Code](../../test/claude-code-protocol.test.ts) 拒绝终态重入，工具忙时明确拒收的输入在空闲时重试。测试采用本地协议夹具，不表示桌面、真实厂商服务或已安装版本已经验证。取消不能回滚已完成的文件修改。
- **实际复现 #1170**：同一步回传 `blue` 又追加 `also green`，修前在工作区可写、完全访问两种模式下都只看到答案。修后旧回合结束并排完输出再启动下一回合，顺序和次数都有断言。模拟 CLI 使用真实子进程和回环 HTTP/SSE，见[回归用例](../../test/claude-parity-extra.test.ts#L86-L145)。
- **挂起后 CLI 已死亡**：仅在原会话、内核、目录、已确认 CLI 编号和完整回执均匹配时恢复。换目录、错误线程、取消或其他会话不得领取。不承诺插件重启后还能找回内存里的卡。见[失效连接回执](../../test/adapter-orphaned.test.ts)。
- **工具变动与降权**：回执前更新工具目录，同名工具的 schema 变化也会触发更新；进程回收后重新读取权限。仅有进度提示时不写进回答，脱敏后的桥接失败告警仍可见。见[共享适配器逐项表](shared.md)。

## 实测分层

| 测试对象 | 结果 | 不能据此推断 |
| --- | --- | --- |
| Codex 0.177.4 + 既有远端配置 | 登录检测成功；只读最小请求在 85 秒内无问题卡或正文，在测试时限取消 | 未定位为网络、模型还是 CLI；不能证明新修复解决了这次超时 |
| Claude Code 2.1.351 + 既有远端配置 | 登录检测成功；两次均未发卡，复核捕获 OAuth HTTP 403 `Request not allowed` | 仅修复错误识别和展示，没有解决外部拒绝，也没有更改账号 |
| 同两套真实 CLI + 独立临时配置 + 本地模拟模型 | 先复现两者拒绝，再分别验证 `tool-calls` 1 次 → 模拟用户选 `Blue` → 本地模型收到该工具结果 → 最终 `Blue`、0 次新调用、`stop`，脚本退出 0 | 模型响应由脚本指定；不验证远端、账号、桌面渲染或用户点击 |
| agy 1.6.1 + 真实模型 | 前一阶段空目录只读实测：两题合一张工具请求，模拟用户选 `Blue`、`Box` 后真实模型回答 `Blue Box`；另验证缺失文件 | 本轮未重复计费；最后的 ACP 修改以离线回归验证 |
| DS-Bot 原始模拟进程 | 未改动的 `fake-codex.mjs`、`fake-claude.mjs`、`fake-acp.mjs` 分别通过 10、7、9 项：普通输入、图片、拒绝、取消再用、维护等。含明确标记的插件策略差异 | 是用原始进程测试本地驱动，不是直接运行上游整套断言 |
| 插件全量 | 35 个测试文件，432 通过，1 个 POSIX 用例在 Windows 跳过。类型、构建、ESLint、publint、空白检查通过 | 不代表跨平台、桌面集成或安装验证通过 |

## 还缺什么

1. ACP 已覆盖先取消再释放旧调用；仍需在真实桌面验证长工具、图片和连续插话。不会对已收到回执但随后崩溃的工作自动重发，以免重复执行。
2. agy 同会话乱序配置有回归；跨会话目录证据排序、跨 Host 恢复默认思考档仍不等价。只读拒绝后没有照搬上游自动再问一次的行为。
3. 大工具集的预算和延迟查询、共享 ACP 进程、Bot 团队成员和多账号额度管理不在本轮等价证明内。完整差异按上方分表查阅。
4. [上游声明索引](upstream.md)扫描 620 个测试文件，收录 145 个文件的 1,736 处测试声明，包括直接引用和候选项。**它是定位表，不是逐条运行清单**；其中包括不属于插件的场景，不能用 432 或 26 除以 1,736 算覆盖率。

## 复现命令

在插件根目录，使用已信任的上游检出。两条 `check-cli-loopback` 命令需本机已安装对应 CLI，使用隔离临时目录和模拟服务，不调用实际模型。索引命令会重建索引文件。

```bash
pnpm run typecheck
pnpm run lint
pnpm run build
node node_modules/vitest/vitest.mjs run --reporter=dot
node node_modules/publint/src/cli.js
node --import tsx scripts/check-ds-bot.ts ../DS-Bot/ds-bot
node --import tsx scripts/check-cli-loopback.ts codex
node --import tsx scripts/check-cli-loopback.ts claude
node --import tsx scripts/index-ds-bot.ts ../DS-Bot
```
