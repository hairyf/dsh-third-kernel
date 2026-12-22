# Claude Code：DS-Bot 行为对照

**结论：提问走法一致，但不是整套引擎等价。** DS-Bot 并未在 `--print` 中代用户回答 Claude 原生 `AskUserQuestion`。它先通过 `--disallowedTools` 隐藏这个工具，旧 CLI 仍发 `can_use_tool` 时直接回 `deny`，不出审批卡。插件也这样做。DSH 提问卡只在 CLI 另行调用已提供的 MCP 工具后出现；没有 MCP 时，只提示用普通文本提问。**拒绝原生调用并不保证模型一定会改用 MCP**。

## 阅读和复验范围

按本地 DS-Bot `e818174f1d48b06150989ee21239c2ed5bf05e66` 对照。下列字母后为测试声明起始行或实现范围，便于定位断言；不是关键词统计，也没有把上游测试数当成本插件通过数。

- 上游：[C 引擎](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/src/host/local-agents/claude.js)、[Q 原生提问](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-ask-user-question.test.js)、[M 回环与重连](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-mcp-no-proxy.test.js)、[N 缺失 result](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/claude-no-result.test.js)、[L 综合用例](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test/local-agents.test.js)。
- 本地：[D Claude 驱动](../../src/host/drivers/claude.ts)、[A 适配器](../../src/host/adapter/index.ts)、[T 传输层](../../src/host/drivers/jsonrpc.ts)、[P 环境与进程](../../src/host/utils/process.ts)。测试：[X 本次新增](../../test/claude-parity-extra.test.ts)、[S 控制协议](../../test/claude-code-protocol.test.ts)、[F 事件与会话](../../test/claude-agy-parity.test.ts)、[V 基础驱动](../../test/drivers.test.ts)、[E 进程](../../test/process-parity.test.ts)、[R 投递恢复](../../test/adapter-recovery.test.ts)、[B 适配器](../../test/adapter-parity.test.ts)。
- X 使用 `process.execPath` 启动可控的模拟 CLI 子进程，实际交换换行 JSON。涉及宿主的场景走 `LocalKernelAdapter.stream`，发现、授权回调、工具声明和返回结果由测试提供；并未连接真实模型、实际 GUI 或用户账号。其它用例中基于伪驱动的验证单列为间接证据。

## 提问、审批和中途输入

**真实 CLI 补测**：`scripts/check-cli-loopback.ts claude` 将本地模拟模型接入真实 2.1.351，开启只读与禁止弹审批。原先 `can_use_tool` 将桥接问题当作写操作，返回拒绝。修复后只有已配置的 `mcp__dsh_third_kernel__ask_user_question` 获得单次允许，其他服务同名工具及后缀相似工具仍拒绝。它与上游禁用的内置 `AskUserQuestion` 是两种调用。CLI 实际收到 `Blue`，远端 OAuth 403 则未解决。下文 X 的行号为新增这条回归之前的快照。

| 上游用例 / 引擎 | 插件行为、验证与边界 |
| --- | --- |
| Q191、L2419，C246–254、291–310 | D15–24、72–80、118–134：`--print`、双向 `stream-json`、`--permission-prompt-tool stdio`；有无 MCP 都禁用内置提问。X88、147 从子进程 argv 检查禁用项、允许项与无桥配置。插件允许 `mcp__dsh_third_kernel`，不是 `mcp__dsbot`。 |
| Q232，C368–371 | D47–69、1655 起：同次打开仅关闭被明确拒绝的可选参数。X88 记录两次启动，X175 连续拒绝 partial、hook、disallowed 后再报同名错误，断言共 4 次而非死循环。上游按引擎记忆，不同于本地按打开操作重试。 |
| Q287、337，C618–635 | D964、1544–1549 在审批之前回同一 `request_id` 的 `success/deny`，也过滤旧版 `assistant.tool_use` 的虚假观察卡。X88 对工作区可写、完全访问分别运行：旧 CLI 回退、内置提问被拒、审批回调 0 次；模拟 CLI **主动**改调真实回环 `initialize`、`tools/list`、`tools/call`，三者 HTTP 200，SSE 带回答。DSH 只产出一次 `ask_user_question`；X147 无桥时只给纯文本指引。不是把内置选项自动翻译成卡。 |
| Q371、L3247、L1214，C648–663 | D1524–1606、A `presetPermissionAnswer` / `requestApproval`：工作区可写下 Bash、Edit 分别实际触发一次宿主回调；X147 验证允许回原样 `updatedInput`，拒绝带 `The user denied this action.`。S62、77、211 验证模式 ACK、cwd、撤销、重复回答和取消。DS-Bot 的 `approve_agent_action` 并非本插件调用名；未验证图形卡外观。 |
| L304、326、349、379，C127–144 | D1452–1478 在工具等待时拒绝 steer，权限、hook 等待例外。X88 的模拟 CLI 会丢弃等待期间的 stdin，实际验证 HTTP 回答 `blue` 之后同一步新 prompt `also green`，各一次且顺序正确。此前实际只收到前者；共享适配器修复后复测通过。F234 验证后续新轮正常。L349 把没有 tool result 的第一条普通 user 当回答，这种 DS-Bot 消息约定不等同于本地凭 `toolCallId` 关联的测试。 |

## 回环与重连（#3347）

| 上游用例 / 引擎 | 插件行为、验证与边界 |
| --- | --- |
| M347、355、375、398 | P62–127；E87、99、106 覆盖 POSIX 分列、Windows 合并和字面 `*`。源码区分空串与空白，未穷举上游全部奇异大小写和通配符组合。 |
| M426、452、470、488，C302–339 | D118–134、`openSession` 与 P140–164。S112、X232 检查原域名保留、大小写及回环项，实际使用 argv 内 URL/Bearer。显式传入的环境在无桥时不再修改；默认 `cleanEnv` 本身就合并回环，不能据此声称所有无桥环境均与上游相同。 |
| M520、556、718 | X232 用 Node 内置代理支持和本地拒绝代理做正反对照。无桥对照访问回环先被拒；加桥后同一目标 `initialize`、`tools/list` 获得 200 且列出 1 工具，非豁免 `.invalid` 仍命中代理。代理命中顺序也有断言，不用环境字符串推断网络可用。依赖支持 `--use-env-proxy` 的 Node；本次实际执行。 |
| M576、609、631、788，C739–805 | D544–569、696–731，X188：重复失败和空列表不抢先报警，只重连一次；错误 ID 不消耗等待，正确成功静默，失败只提示一次且不泄漏模拟 Bearer。区别：不展示重连中和成功的瞬态消息，仅报告失败和允许的网络错误码。 |
| M656、670、682、691、704 | X213 覆盖已连接、待连接、无列表、空列表、无 MCP；缺服务器不重连，启动期告警到下一轮才送出，只一次。未知状态不贸然报错。 |
| M756、816、837 | X188 缩短生产 10 秒时限，验证超时一次、迟到的成功不反转判定；D `rejectControls` 在退出清定时器。S198 和 E291 验证关闭、进程终止；未精确复刻重连中退出和上游测试辅助函数慢退出计时。无活跃轮时的告警要等下一轮，若不再使用该进程则不可见。 |

## 结束、卡住和错误

| 上游用例 / 引擎 | 插件行为、验证与边界 |
| --- | --- |
| N57、136，C876–935 | D1147–1197：单 prompt、有正文、无未决工作时，终止信号等待 30 秒、非 partial 静默等 60 秒；超时合成一次结束并淘汰子进程。F109、151，S250，X386 缩短计时检查文本去重、usage、零退出、无 `message_stop`、压缩后重新计时。X304 单测重开后的 ID；未串行复刻 N57 全五轮。 |
| N172、266、530 | D733–881、T156–175。X386 让 Stop hook、`max_tokens` 和压缩均长于宽限窗口，仍收到尾段。X417 延迟错误不误判成功。T 等 `close` 或退出后最多 250ms 排空，E364、387 验证残行与后代持管；不是上游无限等 `close`，未按 N266 故意暂停 stdout 或按 N530 测 POSIX 延迟 SIGTERM。 |
| N393、L4181、4198 | D137–155、1051–1093、1458–1478，X417 对比子进程收到的图文和纯图 base64 块，首个结果不提前结束，第二个错误不丢。S229 检查中断后排空多结果。插件仅接收块数组，合并为一个 DSH 终态，不像上游每 prompt 各发一个 `done`，不支持直接传裸字符串。 |
| N472 | F525、X175 证明旧参数能逐项移除；未完整跑上游侧问、维护链。老 CLI 若既不主动发 `system/init`，也不应答 `initialize`，本地仍会等控制请求超时。 |
| L830、843、851、867、877、897、2151、2186、2219，C120–125、502–506、583–609 | D684、817、962、1517，A `scheduleIdleClose` / `armIdleTimer`。X367 精确断言最后一个隐藏工具完成、顶层 stream 或 assistant 清除重试才发 `idle`，子代理不重置。B1019 是伪驱动卡住测试。源码默认空闲 10 分钟、工具上限 60 分钟；未复刻每个临界毫秒和上游事件泵调度。 |
| L915，C715–723；[上游适配器错误分类](https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/src/host/local-agents/adapter.js#L4602-L4651) | D407、882、1051：即使 `subtype=success`，`is_error=true` 也失败。X417、440、458 走管道验证 401/403 → `LOCAL_AGENT_SIGNIN`，429 → `LOCAL_AGENT_QUOTA`，529 → `LOCAL_AGENT_BUSY`，保留 HTTP 状态。明确标注 `isApiErrorMessage` 或 `assistant.error` 的诊断不再兼作普通回答；正常解释 403 的文本仍保留。分类是本地适配，不推断 403 一定可由登录解决；已输出的无标记流式 delta 无法事后撤回。 |

## 会话、模型与其它差异

| 上游用例 / 引擎 | 插件行为、验证与边界 |
| --- | --- |
| L2140、4848，C544–587、1073–1088 | V226–283、F186、448、912、1002、X288。D238–304、882–1006 保留思考、正文、上下文及真实工作；无 ID 的 Read/Write 各给独立观察 ID，发现工具不展示。本地用可选的观察工具卡，不是思考行，也不显示 `Working…`。上游 C670 的配额回调及 C715 的 `calls` 统计没有完整映射。 |
| L2126、2298，C169–171、289–290 | D512–542、1288 起。S137、F286、322、360、484 和 V226：动态目录/推理强度、运行中 `set_model` 与 ACK 校验，`/compact` 保留选择。上游为固定目录、换模型后仅该会话重启并传 `--model`；不是同一策略。 |
| L2318、2338、2376，C456–464、476–481 | X88 模拟首个 user 才发 init，X304 模拟主动发 init 但不答控制请求并跨适配器复用 ID；S167 登录失败不擅自改开新会话。D512、733、1655：启动可接受携带 ID 的主动 init，探测目录仍要求控制应答。上游仅等 spawn，本地无法覆盖完全静默直到 user 的旧实现。 |
| L2251、2356、2430、2443、2457、2476、2501 | D1213–1258 处理异步写入失败，X359 对关闭 stdin 的 200 万字符 prompt 断言 `LOCAL_AGENT_EXIT`。R69、96、107 和 B1019 间接覆盖未确认重试、已确认不重放、看门狗；不等同于所有上游崩溃与重启场景。本地等投递证据再推进游标，不是上游先写后回滚。 |
| L2400，C376–378、689–699 | X317、346，S176：明确丢失且未有实际工作才允许重放；断言新进程收到前后文并更新 ID，登录失败和已输出时不重放。`resumeOnly` 禁止降级，异 ID 拒绝；普通 fork 不支持时新开而非借父 ID。区别：仅零轮 `is_error` 不足以判定丢失，还要求明确缺失诊断。 |
| L4604、4621、5144、5180，C268–287、313–324 | S187、198 验证启动取消和长提示文件清理。发现、登录属于独立服务，未证明 Windows 登录提示与上游相同。L5144 注释提到 Claude，但实际只断言 ACP 和 Codex；不作 Claude 通过证据。插件无 `extraDirs` / `--add-dir` 多目录传递及其回退。 |

## 本次离线执行

Windows，Node 24.24.0，Vitest 4.1.12。以下 7 文件合计 **137 通过，1 跳过**（POSIX 进程组用例），包含其它内核与公共代码，不能当成 Claude 通过率。X 的 22 例均通过。

```bash
node node_modules/vitest/vitest.mjs run test/claude-parity-extra.test.ts test/claude-agy-parity.test.ts test/claude-code-protocol.test.ts test/drivers.test.ts test/adapter-recovery.test.ts test/process-parity.test.ts test/adapter-parity.test.ts
```
