# Codex app-server 行为对照

基线为本次核对的 DS Bot 工作树 `ds-bot/`，不是对所有 Codex 版本的兼容声明。**原生提问是插件扩展，定制 provider 是探测与准入逻辑**，两者都不能从上游 Codex 的审批分支推断。本文按请求、应答和最终状态核对；未运行上游套件，未连接模型、真实账号或浏览器。

## 如何读证据

- 上游行号：C = `src/host/local-agents/codex.js`，E = `test/codex-engine.test.js`，L = `test/local-agents.test.js`，P = `test/local-agents-codex-custom-provider-signin-4080.test.js`。表内测试编号是用例起始行，带范围时含断言所在行。
- 本仓实现：D = [Codex 驱动](../../src/host/drivers/codex.ts)，A = [适配器](../../src/host/adapter/index.ts)，J = [JSON-RPC](../../src/host/drivers/jsonrpc.ts)，S = [服务](../../src/host/service/kernel.ts)。实现以函数名定位，避免其他内核改动造成行号漂移。
- **管道**：X = [新增测试](../../test/codex-parity-extra.test.ts)，T = [已有驱动对照](../../test/codex-driver-parity.test.ts)，R = [各驱动管道](../../test/drivers.test.ts)。`process.execPath` 拉起临时 Node 对端，真实 stdin/stdout、逐行 JSON-RPC、真实驱动；X 中 `adapterStream` 还走真实 A，发现结果、附件或宿主回传可控，日志写在测试临时目录。不是调用真实 CLI 生成回复。
- **分层**：B = [适配器对照](../../test/adapter-parity.test.ts)，Q = [提问契约](../../test/adapter-question-contract.test.ts)，U = [挂起恢复](../../test/adapter-suspension.test.ts)，H = [恢复策略](../../test/adapter-recovery.test.ts)，这些使用模拟驱动，不能单独证明 Codex 线协议。F = [进程与传输](../../test/process-parity.test.ts)，V = [RPC 生命周期](../../test/jsonrpc-transport.test.ts)，P′ = [定制 provider](../../test/discovery-custom-provider.test.ts)。**部分**或**未验证**指没有重现该上游场景的全部条件，不计作等价通过。

## 提问与审批是两条不同的链路

**真实 CLI 补测**：`scripts/check-cli-loopback.ts codex` 用本地 Responses 模拟模型向 0.177.4 发出工具请求，发现 `approvalPolicy=never` 会在向插件询问前阻断 MCP。插件额外在自己的 `config.mcp_servers` 子表为 `tools.ask_user_question.approval_mode` 设置 `approve`，不改其他工具的默认值。修后单次发卡、回执及最终文本均已验证。这是插件扩展，不是上游 C20 的原行为，也不是远端模型实测通过。

| 上游依据 | 插件实际行为 | 验证及差异 |
| --- | --- | --- |
| C401–433：只处理命令、改文件和自有 MCP 工具审批；其他方法 `-32601`。L2131 断言的是 MCP elicitation，不是提问 | D `handleRequest` 收到 `item/tool/requestUserInput` → `codexQuestionItems` → A 将声明的 `ask_user_question` 作为 DSH 工具发出；下个 stream 带相同调用 ID 的工具结果，按题号重排并回复原 RPC | **插件扩展，管道 X81**：第一段没有向对端提前作答；第二段只有一个回答，选项 `Blue`、自填 `answer`、跳过 `[]`，原 turn 输出 `thanks`，无二次 `turn/start` 或 `turn/steer`。修正普通对象漏掉 `__proto__` 题号，改用无原型字典。只证明 RPC 和工具契约，不证明 CLI 在何种模式主动出题或卡片的视觉呈现 |
| C408–410 只谈取消后的审批，无原生题目映射 | D 按每个问题构造 `{answers: string[]}`；取消、无有效回答、过期请求不给答案。A 不把秘密题公开，也不把跳过当授权 | **管道** X113 秘密题不出卡、无题文、回复空数组；T474、832、1035 核对回答、整批跳过及旧 turn；**分层** Q87–153 覆盖无工具、PTC、超时字段、取消、错误结果。PTC 包装没有接真实工具执行器；无工具时普通题仅文本提示，不会伪造工具 |
| L1448；C403–424、715–727：只读拒绝不能误选策略修改；命令以服务端 cwd 为准 | D `approvalChoices` 过滤策略变更和未知选项，`approvalDecision` 区分现代与旧式返回；A `presetPermissionAnswer`、审批服务及复查决定是否准许 | **管道** X113：修改策略和 `accept` 在 `cancel` 前，实际回 `cancel`。T524、695、918、993、1035、1083 覆盖数组命令、补丁别名、cwd、过期、取消与待答清理；B 的单次授权、降权与服务不可用为分层证据。插件走宿主审批，不派发 DS Bot 的 `approve_agent_action` |
| L2131；C425–432：仅 `dsbot` + `mcp_tool_call` 自动允许，其他服务器和表单返回 `-32601` | D 仅当前活动轮、配置的桥名和对应 `_meta` 可直接放行；外部 MCP 进入权限决策，普通表单明确 `decline`，动态工具及未知方法 `-32601` | **差异，管道** T1035 和 R105 核对自有/过期、外部允许与拒绝、表单及未知方法。外部工具可能依宿主策略获准，并非一律不支持；表单不作为原生问题展示 |

## 定制 provider（#4080）

上游 `src/host/local-agents/discover.js:1390–1434` 先取选中 profile，再取顶层 provider，再默认 OpenAI。登录状态的否定结果在无需 OpenAI 登录时变为 `null`，不是已登录。插件在 [配置解析](../../src/host/discovery/codex-provider.ts)、[探测](../../src/host/discovery/index.ts) `probeAuth`、[可用性判断](../../src/shared/constants.ts) `canUseKernel` 和 [登录管理](../../src/host/auth/index.ts) 分工，D 不读账号文件、不替用户指定 `modelProvider`。

| 上游测试 | 本仓检查 |
| --- | --- |
| P84、94、100、111、164、204 | P′59、100、122：自定义已定义的 provider、`oss/ollama/lmstudio`、OpenAI 显式 `requires_openai_auth=false` 可豁免；未定义、显式要求 OpenAI、无配置不豁免。确切登录仍为 `ok`，含糊结果不能取得豁免。**管道 X325** 独立注入探测结果，普通 `unknown` 被拒，只有 Codex `unknown + authViaProvider` 可开线程，未覆盖 provider/config；不是对定制服务可达性、密钥或模型有效性的检验 |
| P119、144、171、230、252、266、273、280 | P′100、122：BOM、引用点号键、profile 覆盖、注释和多行字符串的伪配置、嵌套内联表、续行、转义及非法输入。插件使用有深度限制的 TOML 子集，非完整 TOML 实现；不支持的值可保守地使豁免失效 |
| P190、195、209 | P′87：只读指定绝对 `CODEX_HOME`，相对路径不猜测，不向全局目录回退；目录与超过 256 KiB 的文件不采信。非 DS Bot 的多账号隔离系统 |
| P383、405、423 | P′148：真实测试子进程模拟无凭据成功退出、已登出时非零退出、成功登出和状态不明；登录/登出以原始账号结果核验，随后列表可恢复 `unknown + authViaProvider`。未对真实 OpenAI 账号操作 |

## 进程、活动与计量

| 上游测试及实现 | 插件实现与验证 |
| --- | --- |
| E112、153；C817–915：孙进程保留 stdout，关闭与临时探测不能挂住 | D `listModels` 总是独立探测并在 `finally` 关闭；J `close/handleProcessEnded` 主动清理管道，意外退出留 250ms 排空。F387、417 覆盖继承 stdout 后退出与关闭在途 RPC；T610、633 覆盖待启动时死亡和中途关闭。**部分**：未按 E153 在 Codex 探测进程内另起孙进程计时，也未重复 E112 的全部句柄断言 |
| E172、195；L2251、2278、4630；C153–245 | D `initializeCodex` 将 spawn 失败标成 `LOCAL_AGENT_EXIT`，已取消信号在构造 J 前检查；J 负责写失败和关闭，`utils/process.ts` 的 `terminateChild` 在 Windows 用 `taskkill /T /F`，POSIX 按进程组升级信号。X227、V57、88、F291；B 的 pending open 场景覆盖撤销。**部分**：D 接收已解析的可执行文件，无上游 `ensure` 共享启动；合成僵死进程、发现阶段完全相同的竞态未重放，F301 的 POSIX 场景在 Windows 跳过 |
| E255；C104–151、253–284 | D `handleItems` 按 id 或匿名计数追踪并行工具，合并只有 id 的结束事件，最后一个结束才发 `idle`。X168：命令结束时仍有隐藏 MCP 占用，最后归零；T1227 核对仅 id 完成仍保留命令。用户、开发者、消息、推理、压缩不当工具 |
| E303、372；C286–336 | D `handleTurnCompleted/handleLegacyTerminal/cancelTurnId/handleExit` 清理状态。X234 两个进程同工具 id，结束一个不清另一个，过期完成不取消当前 steer；T88、233、373、610、633 补充。**部分**：两会话独立进程，不是同一 peer 的两线程；未逐项重放死进程仍持未完成工具和 `forget` 引用 |
| E405 | A `scheduleIdleClose` 查询 `toolRunning()` 并在 `idle` 重置。B 的 stalled 用例和 X168 分别验证超时、最后一项的 idle；**未验证**上游假时钟 500/3000ms 两个精确截止点 |
| L1438、4828、4865；C267–282、939–964 | D `unwrapShellCommand/emitToolItem` 发结构化开始/结束，不把工具伪装成思考。X168、T373、782、1227：字符串/argv 去壳、输出/耗时、隐藏 meta 的原始参数，发通用 `status`，自有 MCP 不重复出卡。无 DS Bot `team:true` 事件；未验证瞬时状态的界面展示 |
| L4828；C267–271 | D `anonymousSnapshotId/reconcileSnapshots` 修复无 id 的完成文本丢失，按通道和相对序号合并增量、结束快照、整轮快照。X168 得到 `why` 和 `done`、`tw`、`ice`，无重复；T303、336、734、866、953 覆盖具名消息、分段、修订和整轮补齐。匿名并发交错缺少协议身份，不保证可无歧义合并 |
| C337–395、967–977（上述两份上游主测试无对应独立用例） | D `handleTokenUsage` 以 `last.totalTokens` 更新上下文，累计值做差、读写缓存拆桶、恢复前只建基线。T415、1154 实测重复总数不重计、恢复只计 55。**缺口**：C48–62、337–340 的 `account/rateLimits/read` 与额度推送未接入，不应与 token 计量混淆 |

## 开线程、恢复、输入与桥接

| 上游测试及实现 | 插件实现与验证 |
| --- | --- |
| L1410、2014、2073、5144；C435–508 | D `openSession` 为 start/resume/fork 传 `cwd/model/sandbox/approvalPolicy/config.mcp_servers`，`default` 不写 model，只有新建/分叉带 `developerInstructions` 和可选 `ephemeral`。X81、127 实测 A 传模型、三种模式字段、原文及桥参数；T659、1154 检查每轮 `sandboxPolicy`。**差异**：插件可在复用进程的轮次重发策略，不要求每次变更都像 L1410 那样 resume；无 DS Bot review 专属开关 |
| L1438、2089、2099；C576–595、795–831 | D `listModels` 支持分页、去重、模型独立努力级别、弱到强排序、不公布默认 effort；A `resolveModel` 投影到 DSH。R25、T454 验证模型和 `high` 到达、默认不公布；A 提供 `default`。D 优先 `model`，上游优先 `id`；两者不同时属差异。未重放 DS Bot catalog UI |
| L1455、1483、1519、1548、4150 | **非等价**：插件有净化环境、进程隔离和未确认投递恢复（F34、64、H69），无 DS Bot `secretEnvForSession`、`secretsChanged` 的按 Bot 授权、吊销、等待时轮换、读取图片中途撤销重试，不能由环境过滤推断这些场景通过 |
| L1569、1589、1617；C15–31 | D 启动异常关闭 J；A `prepareMcp` 与开线程 catch 关闭服务。X127 检查 `process.execPath`、桥参数、上下行 `NO_PROXY`；F87–122 检查环境。**部分**：未实际接拒绝代理、失败启动后复用端口、双会话空闲重连；插件用 `THIRD_KERNEL_MCP_*`，非 `DSBOT_MCP_*` |
| L1647、1711、1736、1779 | A `currentMcpToolSignature` 比较允许的工具名称，空闲时变更销毁旧进程，依赖存储恢复；D 使用 `--no-notification-stream`。**差异**：默认仅桥接提问，不模拟群组工具解锁；未重演 DS Bot SSE 活跃、断开及是否实际拉取 `tools/list` 的回收判定。名称不变的 schema 更新不能由该签名识别 |
| L1859、1926 | D 每个 `turn/start` 按请求重建沙箱；S `withMaintenanceSession` 固定只读、禁止审批。T1154 验证高权限恢复后只读轮次。**部分**：未重放关闭已开始而降权恰好抵达的时序；维护不先以旧高权限重开 |
| L2533、4935、5004（5095–5138）；C452–481、510–521 | 正常恢复失败可新建，A 重置游标并回放；维护 `resumeOnly` 失败直接 `LOCAL_AGENT_SESSION_LOST`，不发 `thread/start`。X156、273 检查 RPC 次序、历史回复、原生规则、新游标；T1154 验证更新指令注入失败后重试，T1203 验证无效 fork。**部分**：未重演进程退出后同存储二次恢复或团队记忆刷新；无上游旧版本 fork 不支持缓存 |
| L2746、2761、2772、2807、2892；C647–654、708–713 | A 对已结束的桥接结果构造新一轮，拒绝 steer 后保留结果和排队输入。B 的 late tool / failed steer 和 U121–146 为**分层**证据；X81 只证明仍活跃的原生回答。宿主审批不会当成普通工具结果复投；未验证浏览器纯文本交接、Bot 上下文搭载审批、双审批旧轮留队 |
| L2788、2827、2862；C576–645、708–765 | D `steer` 带 `expectedTurnId`，结束后返回 `false` 而非抛错；J `onReply` 在同批后续行前绑定轮次。X234、T88、139 检查过期完成不干扰、同批结束不复活、完结后无多余 RPC |
| L2717、2728；C523–645、681–706、715–793 | T179、233、271、563、1083、1118 及 V88：迟到的启动须 interrupt、重复取消只发一次、无确认不重叠、压缩只认本轮、旧取消也释放。D 的 `turn/start` 关闭 J 默认超时，但另设 60s 启动上限，故不同于无限期；压缩另有 120s 上限 |
| L4128、4285、4308、5418、5448、5468、5487、5511；C924–935 | A `resolveImageBlock/formatOffloadedImageBlock` 与历史窗口决定读取，D `codexInputFor` 转 data URL。X273：超窗和已卸载附件未读，损坏项降级，正常首轮及纯图增量保留字节，已回答历史提示先前已见并给可读路径，待答无路径提示重新附上。未逐个复刻原测试的路径转换与所有格式；驱动入口是 base64 而非任意 URL |
| L4604、4644–4664；C303–307 | X201 通过 A 复现八组失败：两种 usage 枚举、misalignment、嵌套 code、额外说明均归 `INPUT_CONTENT_BLOCKED`；容量枚举与 HTTP 403/500 归 `LOCAL_AGENT_ERROR`，两个状态码保留。插件输出 `finish.reason.failure` 而非上游抛错；只处理结构化状态和明确拒绝句式，不是上游全部错误分类器。登录前置错误指引插件设置，不拼 Windows 可执行命令 |

## 离线复验

在项目根目录运行下列指定文件。本次 Windows 执行记录为 **10 文件，144 通过、1 跳过**（F301 仅 POSIX），其中 X 为 10 项；包含共享层和其他驱动用例，不是 144 项上游等价声明。另执行 `tsc --noEmit` 和改动 TS 文件的 ESLint，通过。

```sh
node node_modules/vitest/vitest.mjs run test/codex-parity-extra.test.ts test/codex-driver-parity.test.ts test/drivers.test.ts test/adapter-question-contract.test.ts test/adapter-parity.test.ts test/adapter-suspension.test.ts test/process-parity.test.ts test/jsonrpc-transport.test.ts test/adapter-recovery.test.ts test/discovery-custom-provider.test.ts
```
