# 三内核共享适配器与 MCP 行为核对表

核对对象：DS Bot `ds-bot/src/host/local-agents/` 与本仓库 `src/host/`。下表 `A` 表示上游 `adapter.js`，`M` 表示上游 `mcp.js`；`P` 表示插件 `adapter/index.ts`，`S` 表示插件 `mcp/server.ts`。测试均相对各自的 `test/`，省略上游 `.test.js` 和插件 `.test.ts` 后缀。行号为本次核对时的位置，配合场景或函数名定位。上游是源码、测试断言参照，**未运行上游测试**。插件栏的“通过”只覆盖实际运行的断言；“静查”不计为通过。

## 挂起、跨内核和会话恢复

| 核对项 | 上游实现与测试 | 插件实现与验证 | 差距或结论 |
| --- | --- | --- | --- |
| 同一步回执与后续输入（#1170） | A:2765–2772、3417–3448；`local-agents`:304–398 要求旧答在前、后续输入恰好一次 | P:1499–1536、2145–2186、2459–2486；`claude-parity-extra`:86–140 真实子进程夹具 + HTTP MCP，另有 `adapter-parity`:485 和 `adapter-suspension`:121 | **已修复并通过**。修前 workspace-write、full-access 都只收到 blue；修后旧轮有输出则不重复拼回执，只在 drain 消费 done、等旧 promise 结束后下发 also green。旧轮无输出时保留续接摘要。 |
| 死进程挂起、返回工具答案 | A:991–1027、1113–1126、2133–2153、2557–2584；`local-agents`:5347–5396、`local-agents-loop`:1379 | P:1372–1484、1662–1664、1730–1740；`adapter-orphaned`:105–167 覆盖 MCP、主动及被动问题、重复/无关回执、跳过、取消、换目录、丢绑定及错误线程 | **部分修复并通过**。仅恢复仍有同会话同内核挂起记录且整批 callId 匹配、同 cwd、原 CLI ID 已确认、重新打开确认为同一线程的情况。死通道仅收到清理失败，不把旧操作作为新任务。非进程重启后的持久孤儿收件箱；也不覆盖“刚交回执后才崩溃”的自动重连。 |
| 另一内核已答的请求 | A:1063–1075、1129–1154 按会话切换 live；`local-agents-mcp-reconnect`:400、854 检查路由切换清理 | P:1310–1327、1399–1413、2192–2230 按会话及内核分键；`adapter-recovery`:130、`adapter-orphaned`:124、148 | **已修复已答过滤并通过**。空闲和挂起均不把后面已有 assistant 的旧用户请求再次作为指令；不同会话或内核不能领取这张挂起卡。与上游策略不同，切换不会主动销毁所有其他内核的连接。未把普通对话历史回放当成跨内核回执恢复。 |
| 迟到的回答与观察卡 | A:2460–2499、3417–3448；`local-agents`:2876、2892 | P:1067–1163、1441–1463、1545–1618；`adapter-suspension`:105–166、`adapter-parity`:386、1075、1148、1322 | **通过**。旧轮已结束或 done 在队列时丢弃旧回答并续接；同步产生的新回答只消费一次；纯观察 ACK 只排空旧输出，不作为模型输入。观察工具是插件特有机制。 |
| 回执与 ACP 转向的先后 | A:2211–2226、2736–2762；`local-agents-loop`:648、694、1709–1774 检查读图完成、先关入口及发 cancel 再释放旧调用 | `interruptOnSteer`、`cancelActiveTurn`：保留回执快照、关闭旧 MCP 入口、取消并释放旧调用、等待旧提示结束，再读取新图片并续接；见 `agy-acp`、`adapter-suspension`、`mcp-adapter` | **实现顺序有差异**。本插件先取消再读图，避免慢读图期间旧任务继续执行；已分开验证慢读图、回执隔离、旧入口失效和取消确认。未运行上游完整链式调用场景。 |
| 卡片和工具结果的相关性 | A:107–126、2127–2209；`local-agents-loop`:1089、1623、1776 测 callId、rootCallId、无关来信 | P:1079–1159 根据 `role=tool` 与 `toolCallId` 匹配，`adapter-question-contract`:87–153、`adapter-suspension`:105、`mcp-adapter`:91 | **部分对齐**。支持结构化工具回执及 PTC 外层工具 ID、图像读取取消；普通用户消息不会成为审批授权。未实现 Bot 邮件、跨角色卡片、占位结果和后续 `source.rootCallId` 折叠。 |
| 原生问答及保密输入 | A:71–92、1836–1866、2154–2176；`local-agents-mcp-retry-dedup`:85、`local-agents-loop`:1089 | P:773–844、1753–1759、`queueQuestion`；`adapter-question-contract`:87–153、`adapter-parity`:1173、1225 | **插件等价路径通过**。Codex/agy 选项、自由文本、提交跳过、超时字段、PTC inspect 均有断言。拒绝公开收集秘密；问题 ID 不齐、取消、报错不视为答案。不是 Bot `ask_user` 全协议。 |
| 单次审批与策略收紧 | A:3386–3408、4405–4428；`local-agents`:618、645、1375 | P:667–694、`presetDecision` 与 `requestApproval` 回调；`adapter-parity`:323、556、617、705、`claude-parity-extra`:143 起 | **适配器侧通过**。用宿主 `allowed-once` 对应 `allow_once`，不升级拒绝、取消、缺服务或只有永久授权的请求，回调时重新校验只读与 never。不同于 Bot 的 `approve_agent_action` 及审批证据存储；未验真实审批 UI。 |
| 只读自动拒绝后沉默 | A:3449–3485；`local-agents`:1276、1318、1334 | P:`presetDecision`、done 分支；`adapter-parity`:617 只验证策略降级 | **差距**。只读阻断有提示，未实现上游“无正文时最多一次安全只读续问并跨卡片保存重试标志”；不可将工具续接逻辑当成该项通过。 |
| 恢复失败、游标与重试 | A:1714、2520–2618；`context-pr2-local-agents`:428、876，`local-agents`:4886、4935、5347 | P:`confirmDelivery`、`resumeDropped`、`openedResume`；`adapter-recovery`:69–105、`adapter-parity`:840、946–988 | **部分对齐**。未确认开局保留游标及快照，接受/输出/工具后不重发；Claude 首次失效恢复有限制，ID 变化时清计数并有界回放。无通用 ACP 热进程退出自动重连；不把显式重试称为自动恢复。 |
| 回放预算、上下文与分叉 | A:1630–1713、4500–4517、4552–4576；`context-pr2-local-agents`:1085–1159、`local-agents`:207、253 | `latestUnansweredUserTurn`、`buildTurnBlocks`；`adapter-recovery`、`adapter-parity` | **部分对齐**。历史限制 12 条对话、36 条总量、24 KiB、单条 2,000 字节；过滤 runtime/skill，父绑定需 cwd、游标相符。冷启动将末尾连续未答用户消息放在历史预算外，保留顺序；不把已有回答或孤立工具回执前的操作当作新指令。 |
| 停止、迟到事件与维护互斥 | A:762–810、1474–1538、3629；`local-agents`:661、1082，`local-agents-mcp-reconnect`:963、1273、1676 | P:1220–1285、`withMaintenance`、`closeSession`、`closeKernel`；`adapter-parity`:297、355、527、1252，`maintenance`:79–118 | **部分对齐**。批量发卡中断不再吐工具调用，旧轮 ID 被过滤，迟开子进程会关闭；冲突维护直接返回 busy，不是上游 FIFO 屏障，未验证关闭与重新打开严格串行。 |
| 空闲、使用量及压缩 | A:53–60、1231–1303、4726；`local-agents`:729、830–897，`local-agents-antigravity-retry`:176、217 | P:`handleIdleTimeout`、`mergeTokenUsage`、compaction；`adapter-parity`:769、795、1019 | **部分对齐**。累计用量、压缩快照和停滞退出通过；活动工具宽限与挂起卡续期有分支，但该组未逐一验证所有 CLI 重试/长工具时间边界。 |

## MCP 回环、桥和工具范围

| 核对项 | 上游实现与测试 | 插件实现与验证 | 差距或结论 |
| --- | --- | --- | --- |
| 监听、Host/Origin 与 Bearer | M:18–50、251–263、411–427；`local-agents-mcp-security`:45–142 | S:68–106、368–397、480–513；`mcp-server`:234 | **通过所测边界**。仅回环动态端口；先拒绝非本机 Host、错误端口和非规范 Origin，再核对会话令牌；插件另限 `/mcp`。 |
| 请求体限额与超时 | M:59–63、441–477、722–821；`local-agents-mcp-body-cap`:139–341 | S:51–55、175–275、541–572；`mcp-server`:455 | **部分验证**。读前检查 Content-Length，分块按字节累计，定时器不因续传重置；实测超限与停滞，未逐一复测碎片、精确边界、多字节、超长整数及中途断流。 |
| 轮次隔离、显式取消 | M:289–311、433–441、642–646、701–707；`local-agents-mcp-body-cap`:355、`local-agents-loop`:694 | S:426–459、516、605–609、741–746、822–842，P:1003–1008、1273–1284；`mcp-server`:277、319、407，`mcp-bridge`:123 | **通过所测边界**。上传头到达即固定 epoch；取消再开放时旧上传不分发。插件另按 stdio 客户端、请求 ID 取消，最后一名订阅者离开才中止共享工具。此项不覆盖主动 steer。 |
| 断线重附与并发副作用 | A:1836–1866、M:694–699；`local-agents-mcp-retry-dedup`:85、148、167 | S:767–816、875–895，P:1010–1064；`mcp-server`:347、383，`adapter-parity`:433，`mcp-adapter`:58、79 | **通过**。同 epoch 规范参数复用脱离连接的调用；仍在线只合并相同提问，两次并发写操作独立；仅断开 socket 不取消卡。不是已完成操作的幂等缓存。 |
| 初始化、列表、进度和错误 | M:481–500、608–624、628–692；`local-agents-mcp-body-cap`:117，`context-pr3-runtime`:473 | S:584–681、844–936；`mcp-server`:99、143、204 | **部分对齐**。实测列表、SSE 进度、工具异常、通知；混合批次里上游只处理首个 tools/call，插件明确拒绝混合工具调用，不宣称协议行为全同。 |
| 工具 schema 与预算 | M:98–111、161–213、507–605；`local-agents-mcp-schema`:40、186、302、341 | S:659–674、753–766，`mcp/tool-schema.ts`，P:967–979；`mcp-bridge`:260–300、`mcp-server`:482 | **部分对齐**。扁平化 union、const、引用、递归断环通过；插件默认只桥接 `ask_user_question`，无按 16 KiB 预算打包与延迟查询/调用元工具，大型自定义白名单未验证。 |
| 目录变化、空闲连接保留 | A:1078–1094、1783–1825，M:275–287、314–352；`context-pr3-runtime`:800、`local-agents-mcp-reconnect`:131、309、1216 | S:402–422、684–739，P `refreshMcp`、`mcpSignature`、空闲 `toolsChanged`；`mcp-server`:429、`mcp-bridge`:147、187、`adapter-parity` | **部分对齐**。空闲时按名称、描述与 schema 判定重建，挂起回执前更新工具目录并按需通知。未证明所有 CLI 及时消费 SSE；无上游共享 ACP 进程保留 MCP 的 detach/rebind。 |
| ASAR 提取、stdio 转发和退出 | `mcp-bridge.js`:11–22、`mcp-stdio.js`:25–46、84–174、182–214；`local-agents`:3267–3281、`context-pr3-runtime`:684 | `mcp/bridge.ts`:17–48、`mcp/stdio.ts`:19–27、51–76、120–235、245–286；`mcp-bridge`:114–255 | **通过所测边界**。私有临时文件缓存、普通路径、通知开关、进度和结果转发、stdin 关闭等待已有调用。插件还限制规范回环 URL、禁止重定向。未测试真实打包安装及操作系统退出清理。 |

## 验证记录

离线局部回归：以下命令在核对时 **10 个文件、125 个测试通过**。其中 `adapter-orphaned` 新增 14 例；Claude 联调只运行本地假 CLI 和回环 HTTP，不调用真实模型。另对新测试及其依赖做严格 TypeScript `--noEmit` 检查，对适配器和新增测试运行 ESLint，均退出 0。未更改配置、未执行全量构建。

```sh
node node_modules/vitest/vitest.mjs run --no-cache test/adapter-orphaned.test.ts test/adapter-parity.test.ts test/adapter-suspension.test.ts test/adapter-question-contract.test.ts test/adapter-recovery.test.ts test/claude-parity-extra.test.ts test/mcp-adapter.test.ts test/mcp-server.test.ts test/mcp-bridge.test.ts test/maintenance.test.ts
```
