import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { KernelBinding } from '../../shared/types'
import { runtime } from '../config/runtime'
import { getHostContext } from '../context'
import { loadNativeToolRegistry } from '../utils/runtime-modules'
import { identity } from './identity'

/**
 * The native tool catalogue: every tool call a bridged kernel may hand to DSH,
 * per kernel, declared once in this repository.
 *
 * DSH 0.2.3 captures a `ToolStep` before each model step and admits only the
 * entries it captured (see the official upgrade guide
 * `v0.2.3-alpha.2/tool-registry-roots`); a tool registered while the model
 * responds fails its own step as `UNKNOWN_TOOL` and only takes effect in the
 * next one. A bridged kernel reports its tool call inside the response, so the
 * placeholder has to exist before the turn starts: this catalogue is the only
 * source for that pre-registration. Nothing here probes the local CLI — the
 * names come from the reference implementation in `source/dsh-tui`, and an
 * unlisted name fails loudly instead of degrading.
 *
 * `toolName()` maps the two names that cannot be presented verbatim (see
 * `nativeToolName`); the catalogue stores the presented (DSH-facing) names.
 */
export interface NativeToolCatalog {
  /** Kernel line the names were taken from, and where that evidence lives. */
  readonly kernel: string
  readonly names: readonly string[]
}

/**
 * The presented name of one kernel tool call.
 *
 * `run_code` is the reserved PTC program entry, so a kernel that names a tool
 * `run_code` is presented as `native_run_code`; `AskUserQuestion` is the
 * structured questionnaire the DSH user-questions surface answers, and it
 * reaches that surface under the DSH tool name.
 */
export function nativeToolName(name: string): string {
  if (name === 'AskUserQuestion')
    return 'ask_user_question'
  return name === 'run_code' ? 'native_run_code' : name
}

/**
 * Claude Code built-ins, taken from `source/dsh-tui` v0.17.0
 * (`src/backends/claude/tools.ts` META and `claudeToolRole`,
 * `src/backends/claude/permissions.ts` tool cases, and `TODO_PANEL_TOOLS` in
 * `src/backends/claude/options.ts`). The task family replaced `TodoWrite` in
 * CLI 2.1.284 and both families are listed, so the catalogue covers every CLI
 * in the `^2.1` line the reference was cut from.
 */
const CLAUDE_TOOLS: readonly string[] = [
  'Agent',
  'Task',
  'TaskStop',
  'ask_user_question',
  'Bash',
  'PowerShell',
  'Read',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Glob',
  'Grep',
  'WebFetch',
  'WebSearch',
  'Skill',
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'EnterPlanMode',
  'ExitPlanMode',
  'native_run_code',
]

/**
 * Codex tools, taken from `source/dsh-tui` v0.17.0
 * (`src/backends/codex/translate/presentation.ts`: `toolCallOf` records
 * `shell`/`user_shell` for `commandExecution`, `apply_patch` for `fileChange`,
 * `web_search`, `view_image`, `image_generation`, `sleep`, and `collab_agent`),
 * against the codex app-server 0.162 protocol generated types in
 * `src/backends/codex/protocol/generated`.
 *
 * Codex `mcpToolCall` items (`mcp__<server>__<tool>`) and `dynamicToolCall`
 * labels are deliberately absent: they are only known at call time and cannot
 * be pre-registered. `assertNativeTool` names that limitation explicitly.
 */
const CODEX_TOOLS: readonly string[] = [
  'shell',
  'user_shell',
  'apply_patch',
  'web_search',
  'view_image',
  'image_generation',
  'sleep',
  'collab_agent',
  'native_run_code',
]

export const NATIVE_TOOL_CATALOG: Readonly<Record<KernelBinding['backend'], NativeToolCatalog>> = Object.freeze({
  claude: Object.freeze({ kernel: 'Claude Code CLI 2.1.x (source/dsh-tui v0.17.0 backends/claude)', names: Object.freeze(CLAUDE_TOOLS) }),
  codex: Object.freeze({ kernel: 'codex app-server 0.162 (source/dsh-tui v0.17.0 backends/codex generated protocol)', names: Object.freeze(CODEX_TOOLS) }),
})

/** Whether one presented name is a pre-registered tool of this kernel. */
export function isNativeTool(backend: KernelBinding['backend'], name: string): boolean {
  return NATIVE_TOOL_CATALOG[backend].names.includes(name)
}

/**
 * Refuse a native call whose name was never pre-registered. A bridged turn may
 * not run a tool the step did not declare, so the alternative to failing here
 * is an untraceable `UNKNOWN_TOOL` from the official pipeline.
 * @param backend - kernel that produced the call.
 * @param native - the kernel's own tool name, for the diagnostic.
 * @returns the presented (registered) name of that call.
 * @throws Error naming the MCP limitation, or the catalogue miss.
 */
export function assertNativeTool(backend: KernelBinding['backend'], native: string): string {
  const name = nativeToolName(native)
  if (isNativeTool(backend, name))
    return name
  if (name.startsWith('mcp__')) {
    throw new Error(`BRIDGE_MCP_TOOL_UNSUPPORTED: DSH 0.2.3 的模型步工具快照只能预注册发请求前就存在的工具，MCP 工具 ${native} 暂不支持（见 README 的已知限制）。`)
  }
  throw new Error(`BRIDGE_NATIVE_TOOL_UNSUPPORTED: 内核 ${backend} 调用了工具目录外的 ${native}；请先在 native-tools 目录补登，再重试该回合。`)
}

/**
 * The placeholder DSH registers for one catalogued native tool. The bridged
 * turn never runs these bodies: `tools/pre-execute`, `tools/execute`, and
 * `tools/post-execute` settle the call with the kernel's own result, so a body
 * that throws only proves the routing did not happen.
 */
function placeholder(name: string): ToolDefinition {
  return {
    name,
    description: '等待本机内核已经发起的工具结果；不执行 DSH 工具。',
    parameters: { type: 'object', additionalProperties: true },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    isConcurrencySafe: () => true,
    async execute(): Promise<never> {
      throw new Error('BRIDGE_TOOL_ROUTE_UNAVAILABLE: 原生调用未经过官方工具检查。')
    },
  }
}

/**
 * Install the native tool presentation for one bridged Agent.
 *
 * DSH 0.2.3 replaced the per-scope executor with a root tool registry: the
 * scope's registrations are what its model steps declare, and `setRoot()` is
 * how a scope selects the native root that offers them as model-direct
 * entries. This runs on `agent/created` — after the binding commit — because a
 * step captures its declarations before every request and the catalogue has to
 * be in place before the first one.
 * @param agent - newly announced Agent; non-bridged Agents return untouched.
 */
export async function installNativeTools(agent: Agent): Promise<void> {
  const binding = identity.stateOf(agent.session)?.binding
  if (binding === null || binding === undefined)
    return
  if (runtime.nativeTools.has(agent))
    return
  const ctx = getHostContext()
  const lifetime = runtime.lifetime
  const NativeToolRegistry = await loadNativeToolRegistry(ctx.loader)
  lifetime.signal.throwIfAborted()
  if (runtime.lifetime !== lifetime || getHostContext() !== ctx)
    throw new Error('BRIDGE_DISPOSED: 原生工具根注册表在加载期间失效。')
  // Registrations and the root are effects of the Agent scope, so they leave
  // with the Agent and never strand the next prompt assembly without a root.
  for (const name of NATIVE_TOOL_CATALOG[binding.backend].names)
    agent.ctx.tools.register(placeholder(name))
  try {
    agent.ctx.tools.setRoot(new NativeToolRegistry('dsh-third-kernel native bridge'))
  }
  catch (cause) {
    // A preset that already selected another root leaves model-direct calls
    // without the native presentation, which would surface as UNKNOWN_TOOL.
    throw new Error('BRIDGE_TOOL_PRESENTATION_UNSUPPORTED: 此会话的预设已选定其它工具根注册表，原生内核不能回放工具调用。', { cause })
  }
  runtime.nativeTools.add(agent)
}
