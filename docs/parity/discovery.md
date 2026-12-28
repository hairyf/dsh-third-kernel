# 本地内核的登录探测

`codex login status` 只回答 OpenAI 账户是否登录，不能回答另一个提供商是否可用。发现阶段将两者分开；只有账户状态明确为否、且所选提供商明确不要求 OpenAI 登录时，才设置 `authViaProvider: true`。这是允许尝试该路由的依据，不是提供商凭据、网络连通性或模型调用已经验证的证明。

| Codex 探测结果 | `auth` | `authViaProvider` |
| --- | --- | --- |
| 退出码为 0，且 JSON 布尔值或独立状态行明确表示已登录 | `ok` | 无 |
| 明确未登录，所选提供商不要求 OpenAI 登录 | `unknown` | `true` |
| 明确未登录，仍需 OpenAI 登录，或配置无法可靠解析 | `missing` | 无 |
| 仅退出码、空输出、诊断信息、成功文本但非零退出、超时、启动失败或超出输出上限 | `unknown` | 无 |

刷新登录状态时只复用安装信息；之前的提供商标志不跨探测保留。取消时终止探测，不写回缓存。登录命令即使返回 0，也必须复查到 `ok` 才完成。登出绕过提供商判断，直接核实账户状态；登出命令非零退出但账户明确已退出时仍视为成功。之后重新发现，不能将该路由固定为 `missing`。

`agy login --status` 的网关模式会输出 `Signed in via Enterprise LLM Gateway (<gateway-host>).`；状态行中的 `Signed in`/`Logged in` 支持 `as`、`using`、`with`、`via`，且 `Authenticated` 也接受这四种限定方式。肯定状态必须同时满足退出码为 0 且没有网络错误；非零退出、空输出、未知文本、矛盾状态、超时、启动失败或输出溢出都保持 `unknown`。旧版 `agy` 的 `ok` 与旧版 Claude 的空输出回退仅用于非 `raw` 的清单探测并要求退出码为 0；登录完成核验不复用这些回退，认证探测始终只执行状态查询，不会触发登录。

## 对照 DS Bot

以下行号相对 DS Bot 仓库的 `ds-bot/` 子目录。

| 上游条目 | 本插件处理方式及差距 |
| --- | --- |
| `src/host/local-agents/engines.js:61–62`、`discover.js:707–734,1692–1726` | 同样使用 Codex `login status` 和 Claude `auth status`，识别五种 JSON 布尔字段及否定短语。插件额外检查 stderr 的 JSON、`signed/logged out` 和 Codex 完整肯定行。Codex 对非零退出的肯定文本保守返回未知。 |
| `discover.js:934–1434`、`test/local-agents-codex-custom-provider-signin-4080.test.js:84–287` | 对齐 #4080 的选中 profile、引号与点号键、内联表、内置提供商和显式 `requires_openai_auth`。上游用 `null` 表达无法从 OpenAI 状态推断；本插件额外区分有确凿提供商配置的 `unknown` 与普通 `unknown`。 |
| `src/host/local-agents/accounts.js:505–523,1137–1173,1386–1431`、上述 #4080 测试 `383–442` | 同样防止无凭据的假登录、支持幂等登出及登出后重新探测。上游允许 `completed` 携带 `verified: null`；本插件不把未核实的 Codex 登录标为完成。 |
| `test/local-agents-signin.test.js:747–777`（#1439） | 保留 Claude 原有退出码语义与文件回退；仅在命令正常结束、输出不明确且未以 0 退出时尝试回退。上游样例中空对象也能作为文件存在的信号，插件要求 JSON 中有非空字符串。明确否定或超时不会被旧文件覆盖。 |
| `engines.js:104–125`、`test/local-agents-signin.test.js:286–415`（#2479、#2684） | agy 仍用 `login --status` 及退出码，不查询系统钥匙串、Windows Credential Manager 或令牌文件。没有移植上游其他内核或独立账户目录管理。 |

## 配置读取边界

- 仅在 Codex 明确否定登录的发现探测中读取 `config.toml`。以同一个子进程环境中的绝对 `CODEX_HOME` 为准；指定了相对路径或该目录没有配置时，不猜测工作目录、不回退到全局配置。未指定时才查用户主目录下的 `.codex`。不读取 `auth.json`、不访问提供商、不输出配置值。
- 只读普通文件，限制 256 KiB，拒绝无效 UTF-8。解析器逐项消费语法，不在注释、数组或字符串中搜索配置行。支持 BOM、LF/CRLF、两类多行字符串、续行、转义、嵌套内联表及尾逗号。不是通用 TOML 库：不支持裸日期时间，点号路径和集合嵌套有 48 层保护；遇到不支持的语法、重复键或错误字段类型，不授予提供商例外。
- 所选 `profiles.<profile>.model_provider` 优先于顶层 `model_provider`，缺省为 `openai`。`openai` 仅在显式 `requires_openai_auth = false` 时例外。`oss`、`ollama`、`lmstudio` 或确有对应表的其他提供商，只有未声明 `requires_openai_auth = true` 时才例外。任意未知名称本身不算配置证据。

## 离线复核

使用临时目录、临时配置和 Node CLI 替身，不需要真实账号、模型、凭据或网络。测试覆盖列表状态、缓存内复查、坏配置、输出溢出、无凭据登录及两种登出路径。

```sh
node node_modules/vitest/vitest.mjs run test/discovery-custom-provider.test.ts test/discovery.test.ts test/auth.test.ts
node node_modules/vitest/vitest.mjs run test/process-parity.test.ts -t 'classifies DS Bot sign-in|uses a credential-file fallback'
```
