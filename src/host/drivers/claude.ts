import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { DriverContentBlock, DriverEvent, DriverMcpConfig, DriverOpenOptions, DriverToolKind, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { DEFAULT_MODEL_ID } from '../../shared/constants'
import { activityDiagnostic } from '../utils/activity-diagnostic'
import { isNetworkError } from '../utils/network'
import { withLoopbackNoProxy } from '../utils/process'
import { JsonRpcTransport } from './jsonrpc'

const CLAUDE_BASE_ARGS = [
  '--print',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--permission-prompt-tool',
  'stdio',
]

// Claude Code tools that only read; the rest may change files or run something.
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'NotebookRead'])
// Stop reasons that end an assistant message without expecting a tool result
// or automatic continuation (note: `max_tokens` triggers Claude Code's
// `max_output_tokens_recovery` continuation in the same turn).
const TERMINAL_STOP_REASONS = new Set(['end_turn', 'stop_sequence', 'refusal', 'model_context_window_exceeded'])
const DEFAULT_RESULT_GRACE_MS = 30_000
const DEFAULT_RESULT_FALLBACK_MS = 60_000
const DEFAULT_CANCEL_ACK_MS = 3_000
const DEFAULT_MCP_RECONNECT_MS = 10_000
const INTERRUPTED_MESSAGE = 'The turn was interrupted.'
const ASK_USER_QUESTION_DENIAL = 'AskUserQuestion is unavailable in headless mode. Ask the user directly in plain text.'

// Keep fallbacks local to a launch: different profiles or an upgraded CLI
// must not inherit the capabilities of a previous executable.
const defaultFlags = {
  partialMessages: true,
  hookEvents: true,
  disallowedTools: true,
  systemPromptFile: true,
}

function noteUnsupportedClaudeFlags(claudeFlags: typeof defaultFlags, stderr: string): boolean {
  if (stderr === '')
    return false
  let changed = false
  if (claudeFlags.partialMessages && /unknown option.*include-partial-messages|unrecognized option.*include-partial-messages/i.test(stderr)) {
    claudeFlags.partialMessages = false
    changed = true
  }
  if (claudeFlags.hookEvents && /unknown option.*include-hook-events|unrecognized option.*include-hook-events/i.test(stderr)) {
    claudeFlags.hookEvents = false
    changed = true
  }
  if (claudeFlags.disallowedTools && /unknown option.*disallowed-?tools|unrecognized option.*disallowed-?tools/i.test(stderr)) {
    claudeFlags.disallowedTools = false
    changed = true
  }
  if (claudeFlags.systemPromptFile && /unknown option.*append-system-prompt-file|unrecognized option.*append-system-prompt-file/i.test(stderr)) {
    claudeFlags.systemPromptFile = false
    changed = true
  }
  return changed
}

function claudeFeatureArgs(claudeFlags: typeof defaultFlags): string[] {
  const args: string[] = []
  if (claudeFlags.partialMessages)
    args.push('--include-partial-messages')
  if (claudeFlags.hookEvents)
    args.push('--include-hook-events')
  if (claudeFlags.disallowedTools)
    args.push('--disallowedTools', 'AskUserQuestion')
  return args
}

function claudeOptionError(message: string, code: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function permissionModeArg(mode: PermissionMode): string {
  if (mode === 'full-access')
    return 'bypassPermissions'
  if (mode === 'read-only')
    return 'plan'
  return 'acceptEdits'
}

function claudeSystemPromptArgs(systemPrompt: string | undefined, tempFiles: string[], useFile: boolean): string[] {
  if (!systemPrompt)
    return []
  const threshold = process.platform === 'win32' ? 4000 : 64_000
  if (systemPrompt.length <= threshold || !useFile)
    return ['--append-system-prompt', systemPrompt]
  const file = join(tmpdir(), `dsh-tk-sys-${randomUUID()}.txt`)
  writeFileSync(file, systemPrompt, { flag: 'wx', mode: 0o600 })
  tempFiles.push(file)
  return ['--append-system-prompt-file', file]
}

function cleanupTempFiles(files: string[]): void {
  for (const file of files.splice(0)) {
    try {
      rmSync(file, { force: true })
    }
    catch {
      files.push(file) // Retry a locked Windows file after the child exits.
    }
  }
}

function claudeMcpArgs(mcp: DriverMcpConfig | undefined): string[] {
  if (!mcp)
    return []
  return [
    '--mcp-config',
    JSON.stringify({
      mcpServers: {
        [mcp.name]: {
          type: 'http',
          url: mcp.url,
          headers: { Authorization: `Bearer ${mcp.token}` },
        },
      },
    }),
    '--allowedTools',
    `mcp__${mcp.name}`,
  ]
}

function claudeContentFor(blocks: readonly DriverContentBlock[]): Record<string, unknown>[] {
  const content: Record<string, unknown>[] = []
  for (const block of blocks) {
    if (block.type === 'image') {
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: block.mediaType,
          data: block.base64,
        },
      })
    }
    else if (block.text !== '') {
      content.push({ type: 'text', text: block.text })
    }
  }
  if (content.length === 0)
    content.push({ type: 'text', text: '' })
  return content
}

function validContextWindow(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function normalizeClaudeModels(raw: unknown, resolvedModels: Map<string, string>): KernelModelOption[] {
  if (!Array.isArray(raw))
    return []
  const out: KernelModelOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object')
      continue
    const obj = item as Record<string, unknown>
    const id = typeof obj.value === 'string' && obj.value.trim()
      ? obj.value.trim()
      : typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : undefined
    if (!id || seen.has(id))
      continue
    seen.add(id)
    // set_model may acknowledge an alias with the concrete ID advertised by this CLI.
    if (typeof obj.resolvedModel === 'string' && obj.resolvedModel.trim())
      resolvedModels.set(id, obj.resolvedModel.trim())
    const name = typeof obj.displayName === 'string' && obj.displayName.trim()
      ? obj.displayName.trim()
      : typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim()
        : id
    const description = typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim()
      : undefined
    const rawEfforts = Array.isArray(obj.supportedEffortLevels) ? obj.supportedEffortLevels : []
    const reasoningEfforts: KernelReasoningEffort[] = rawEfforts
      .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
      .map(e => ({ id: e.trim(), name: e.trim() }))
    out.push({
      id,
      name,
      ...(description ? { description } : {}),
      ...(validContextWindow(obj.contextWindow) ? { contextWindow: obj.contextWindow } : {}),
      ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    })
  }
  // A CLI can list both a short alias and a versioned ID but report the
  // window on only one row. Never infer an alias from a family prefix.
  const windows = new Map(out.filter(m => m.contextWindow !== undefined).map(m => [m.id, m.contextWindow]))
  for (const [alias, resolved] of resolvedModels) {
    if (!windows.has(resolved) && windows.has(alias))
      windows.set(resolved, windows.get(alias))
  }
  return out.map((model) => {
    const size = windows.get(resolvedModels.get(model.id) ?? model.id)
    return model.contextWindow === undefined && size !== undefined ? { ...model, contextWindow: size } : model
  })
}

function extractClaudeUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object')
    return undefined
  const u = raw as Record<string, unknown>
  const inputTokens = typeof u.input_tokens === 'number' ? u.input_tokens : 0
  const outputTokens = typeof u.output_tokens === 'number' ? u.output_tokens : 0
  const cacheReadTokens = typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : 0
  const cacheWriteTokens = typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : 0
  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0)
    return undefined
  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  }
}

// One line a person can act on for a Claude tool call: the tool name plus the
// salient input (command, file, query, description). Ported from DS Bot's
// claudeActivity; subagents keep their kind and description.
function claudeActivityText(block: Record<string, unknown>): string {
  const name = typeof block.name === 'string' && block.name ? block.name : 'tool'
  const input = block.input && typeof block.input === 'object' && !Array.isArray(block.input)
    ? block.input as Record<string, unknown>
    : {}
  if (/^(?:Agent|Task)$/i.test(name)) {
    const kind = [input.subagent_type, input.subagentType]
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .map(value => value.trim().slice(0, 48))[0]
    const detail = [input.description, input.prompt]
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .map(value => value.replace(/\s+/g, ' ').trim().slice(0, 120))[0]
    const head = kind ? `Subagent (${kind})` : 'Subagent'
    return detail ? `${head}: ${detail}` : head
  }
  const command = input.command ?? input.cmd
  const detail = typeof command === 'string' && command.trim() !== ''
    ? `\`${command.trim().slice(0, 160)}\``
    : [input.description, input.file_path, input.path, input.pattern, input.url, input.query]
        .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        .map(value => value.trim().slice(0, 120))[0]
  return detail ? `${name} ${detail}` : name
}

// Claude Code's own discovery plumbing (search_tool/use_tool and friends) is
// noise in the user's chat: not a work step. Ported from DS Bot.
const META_TOOL_NAMES = new Set([
  'search_tool',
  'search_tools',
  'use_tool',
  'list_tools',
  'tool_search',
  'toolsearch',
  'load_tool',
  'discover_tool',
  'discover_tools',
])

function bareToolName(name: string): string {
  let base = name.trim()
  base = base.replace(/^mcp(?:__|_)/i, '')
  const parts = base.split(/__|[:/]/).map(part => part.trim()).filter(part => part !== '')
  base = parts.at(-1) ?? ''
  if (base.toLowerCase().startsWith('dsbot_') && base.toLowerCase() !== 'dsbot')
    base = base.slice('dsbot_'.length)
  return base
}

function isMetaToolName(name: string): boolean {
  return META_TOOL_NAMES.has(bareToolName(name).toLowerCase())
}

function claudeToolKind(name: string): DriverToolKind {
  if (/^mcp(?:__|_)/i.test(name))
    return 'mcp'
  const base = bareToolName(name).toLowerCase()
  if (base === 'bash' || base === 'shell' || base === 'terminal')
    return 'command'
  if (base === 'edit' || base === 'write' || base === 'multiedit' || base === 'notebookedit')
    return 'edit'
  if (base === 'read' || base === 'notebookread' || base === 'ls')
    return 'read'
  if (base === 'glob' || base === 'grep')
    return 'search'
  if (base === 'webfetch' || base === 'websearch')
    return 'web'
  return 'other'
}

function claudeToolResultText(content: unknown): string {
  if (typeof content === 'string')
    return content
  if (!Array.isArray(content))
    return ''
  return content
    .map((raw) => {
      const block = raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined
      if (block?.type === 'text' && typeof block.text === 'string')
        return block.text
      if (block?.type === 'image')
        return '[image]'
      return ''
    })
    .filter(text => text !== '')
    .join('\n')
}

function isOwnMcpToolName(name: string, serverName: string | undefined): boolean {
  if (!serverName)
    return false
  return name.startsWith(`mcp__${serverName}__`)
    || name.startsWith(`mcp_${serverName}_`)
    || name.startsWith(`${serverName}__`)
    || name.startsWith(`${serverName}:`)
    || name.startsWith(`${serverName}/`)
}

function pickClaudeContextWindow(modelUsage: unknown, model: string | undefined, resolvedModels: ReadonlyMap<string, string>): number | undefined {
  if (!modelUsage || typeof modelUsage !== 'object')
    return undefined
  const resolved = model && (resolvedModels.get(model) ?? model)
  let matched: number | undefined
  let largest: number | undefined
  for (const [name, raw] of Object.entries(modelUsage as Record<string, unknown>)) {
    const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).contextWindow : undefined
    if (!validContextWindow(value))
      continue
    if (model !== undefined && name === model)
      return value
    if ((resolvedModels.get(name) ?? name) === resolved)
      matched = value
    if (largest === undefined || value > largest)
      largest = value
  }
  return matched ?? largest
}

function usageUsedTotal(raw: unknown): number {
  if (!raw || typeof raw !== 'object')
    return 0
  const u = raw as Record<string, unknown>
  let used = 0
  for (const key of ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens']) {
    const value = u[key]
    if (typeof value === 'number')
      used += value
  }
  return used
}

interface PendingControl {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  acceptSystemInit?: boolean
  timer?: ReturnType<typeof setTimeout>
}

interface ClaudeToolInfo {
  readonly name: string
  readonly kind: DriverToolKind
  readonly title: string
}

interface ClaudeTurnState {
  cancelled: boolean
  apiFailure?: Extract<DriverEvent, { type: 'error' }>
  inMessage: boolean
  messageHasToolUse: boolean
  messageStopReason: string | null
  messageStopped: boolean
  turnSawStreamEvent: boolean
  turnHasAssistantOutput: boolean
  pendingToolUses: Set<string>
  awaitingToolResult: boolean
  retryingApi: boolean
  pendingHooks: Set<string>
  compacting: boolean
  turnUsage?: Record<string, unknown>
  turnCalls: Set<string>
  streamMessageId?: string
  lastMessageId?: string
  messageSeq: number
  emittedBlockText: Map<string, string>
  emittedToolUses: Set<string>
  toolCalls: Map<string, ClaudeToolInfo>
  timer?: ReturnType<typeof setTimeout>
  cancelTimer?: ReturnType<typeof setTimeout>
}

// Do not match a helper's error, API error, or an unrelated session ID. This
// diagnostic can authorize a single replay of the actual user's prompt.
function missingConversation(detail: string, expected: string): boolean {
  const match = /^(?:error:\s*)?(?:no conversation found|(?:conversation|session) (?:not found|does not exist))(?: with session ID:\s*([\w-]+))?[.!]?$/i.exec(detail.trim())
  return !!match && (!match[1] || match[1] === expected)
}

function claudeFailure(frame: Record<string, unknown>, detail: string, prior?: ClaudeTurnState['apiFailure']): Extract<DriverEvent, { type: 'error' }> {
  const error = frame.error && typeof frame.error === 'object' ? frame.error as Record<string, unknown> : undefined
  const reason = typeof frame.error === 'string' ? frame.error : typeof error?.type === 'string' ? error.type : ''
  const raw = detail || (typeof error?.message === 'string' ? error.message : '') || prior?.message || reason || 'Claude turn failed.'
  const explicit = [frame.status, frame.status_code, frame.statusCode, error?.status, error?.status_code, error?.statusCode].find(value => /^[45]\d\d$/.test(String(value)))
  const match = raw.match(/(?:^|\bHTTP(?:\/\d(?:\.\d)?)?|\bstatus(?: code)?(?:\s*[:=])?|\bAPI Error:)\s*([45]\d\d)\b/i)
  const currentStatus = Number(explicit ?? match?.[1]) || undefined
  // A generic terminal summary must not overwrite the earlier API verdict.
  const status = currentStatus ?? prior?.status
  const message = (!currentStatus && prior?.status ? prior.message : activityDiagnostic(raw)) || 'Claude turn failed.'
  const diagnostic = `${reason} ${message}`
  const network = status === undefined && isNetworkError(`${reason}\n${raw}\n${diagnostic}`)
  const authentication = !network && /authentication[_ -](?:error|failed)|unauthenticated|unauthorized|login required|not logged in|\boauth2?\b.+\b(?:failed|expired|invalid)\b/i.test(diagnostic)
  let code: string | undefined
  if (network)
    code = 'TRANSPORT'
  else if (status === 401)
    code = 'LOCAL_AGENT_SIGNIN'
  else if (status === 403)
    code = authentication || (prior?.status === 403 && prior.code === 'LOCAL_AGENT_SIGNIN') ? 'LOCAL_AGENT_SIGNIN' : 'LOCAL_AGENT_ERROR'
  else if (status === 429)
    code = 'LOCAL_AGENT_QUOTA'
  else if (status === 529 || status === 503)
    code = 'LOCAL_AGENT_BUSY'
  else if (authentication)
    code = 'LOCAL_AGENT_SIGNIN'
  else if (/rate[_ -]limit|quota[_ -]exceeded|too many requests/i.test(diagnostic))
    code = 'LOCAL_AGENT_QUOTA'
  else if (/overloaded|service_unavailable/i.test(diagnostic))
    code = 'LOCAL_AGENT_BUSY'
  else
    code = prior?.code
  return { type: 'error', message, ...(code ? { code } : {}), ...(status ? { status } : {}) }
}

class ClaudeDriverSession implements KernelDriverSession {
  readonly kernelId = 'claude' as const
  readonly cwd: string
  readonly resumed: boolean
  readonly forked: boolean
  idConfirmed: boolean
  private readonly transport: JsonRpcTransport
  private readonly tempFiles: string[]
  private readonly resultGraceMs: number
  private readonly resultFallbackMs: number
  private readonly cancelAckTimeoutMs: number
  private readonly mcpServerName?: string
  private readonly mcpReconnectTimeoutMs: number
  private mcpReconnectSent = false
  private mcpUnavailableWarned = false
  private pendingMcpWarning?: string
  private awaitingResume: boolean
  private readonly resumeOnly: boolean
  private permissionCwd?: string
  private readonly pendingControls = new Map<string, PendingControl>()
  private readonly pendingPermissionDecisions = new Map<string, (optionId: string | null) => void>()
  private readonly resolvedModels = new Map<string, string>()
  private sessionId: string
  private currentModel?: string
  private currentEffort?: string
  private currentPermissionMode: PermissionMode
  private permissionModeConfirmed = true
  private modelConfirmed = true
  private initModel?: string
  private activeHandler?: (event: DriverEvent) => void
  private finishTurn?: () => void
  private failTurn?: (error: Error) => void
  private runningTurn = false
  private pendingPrompts = 0
  private currentTurn?: ClaudeTurnState
  private retired = false

  constructor(
    transport: JsonRpcTransport,
    sessionId: string,
    cwd: string,
    tempFiles: string[],
    permissionMode: PermissionMode,
    options: { resumed?: boolean, resumeOnly?: boolean, forked?: boolean, idConfirmed?: boolean, resultGraceMs?: number, resultFallbackMs?: number, cancelAckTimeoutMs?: number, mcpServerName?: string, mcpReconnectTimeoutMs?: number } = {},
  ) {
    this.transport = transport
    this.sessionId = sessionId
    this.cwd = cwd
    this.tempFiles = tempFiles
    this.currentPermissionMode = permissionMode
    this.resumed = options.resumed === true
    this.resumeOnly = options.resumeOnly === true
    this.forked = options.forked === true
    this.awaitingResume = this.resumed || this.forked
    this.permissionCwd = this.resumed || this.forked ? undefined : resolve(cwd)
    this.idConfirmed = options.idConfirmed === true
    this.resultGraceMs = typeof options.resultGraceMs === 'number' ? options.resultGraceMs : DEFAULT_RESULT_GRACE_MS
    this.resultFallbackMs = typeof options.resultFallbackMs === 'number' ? options.resultFallbackMs : DEFAULT_RESULT_FALLBACK_MS
    this.mcpServerName = options.mcpServerName
    this.mcpReconnectTimeoutMs = options.mcpReconnectTimeoutMs ?? DEFAULT_MCP_RECONNECT_MS
    this.cancelAckTimeoutMs = options.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_MS
    if (tempFiles.length > 0)
      process.once('exit', this.cleanupPrompt)
  }

  private readonly cleanupPrompt = (): void => {
    process.off('exit', this.cleanupPrompt)
    cleanupTempFiles(this.tempFiles)
  }

  get id(): string {
    return this.sessionId
  }

  get dead(): boolean {
    return this.transport.dead || this.retired
  }

  async initialize(acceptSystemInit = false): Promise<KernelModelOption[]> {
    const init = await this.sendControlRequest({ subtype: 'initialize' }, 60_000, acceptSystemInit)
    return normalizeClaudeModels(init.models, this.resolvedModels)
  }

  // Only the disposable listModels process may change models for discovery.
  // get_context_usage describes the active model, even if passed another ID.
  async probeModels(signal: AbortSignal): Promise<KernelModelOption[]> {
    const models = await this.initialize()
    const fable = models.find(m => m.id === 'fable') ?? models.find(m => /^claude-fable-\d/.test(m.id))
    if (!fable || fable.contextWindow !== undefined || signal.aborted)
      return models

    try {
      const selected = await this.sendControlRequest({ subtype: 'set_model', model: fable.id }, 1_500)
      const resolved = this.resolvedModels.get(fable.id) ?? fable.id
      if (signal.aborted || (selected.model !== undefined && selected.model !== fable.id && selected.model !== resolved))
        return models
      const usage = await this.sendControlRequest({ subtype: 'get_context_usage' }, 4_000)
      const contextWindow = usage.maxTokens
      if ((usage.model === resolved || usage.model === fable.id) && validContextWindow(contextWindow)) {
        return models.map(m => (m.id === fable.id || m.id === resolved) && m.contextWindow === undefined
          ? { ...m, contextWindow }
          : m)
      }
    }
    catch {
      // Older CLIs may not support the control request. Keep the catalog usable.
    }
    return models
  }

  private sendControlRequest(request: Record<string, unknown>, timeoutMs = 15_000, acceptSystemInit = false): Promise<Record<string, unknown>> {
    const requestId = randomUUID()
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingControls.delete(requestId)
        reject(new Error(`Claude control request "${String(request.subtype)}" timed out.`))
      }, timeoutMs)
      timer.unref?.()
      this.pendingControls.set(requestId, { resolve, reject, timer, acceptSystemInit })
      try {
        this.transport.sendRaw({
          type: 'control_request',
          request_id: requestId,
          request,
        })
      }
      catch (error) {
        clearTimeout(timer)
        this.pendingControls.delete(requestId)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  handleMessage(msg: Record<string, unknown>): void {
    try {
      this.processMessage(msg)
    }
    catch {
      // A malformed frame must not escape the stdout data handler and take the host down.
    }
  }

  private processMessage(msg: Record<string, unknown>): void {
    if (this.retired)
      return
    const type = typeof msg.type === 'string' ? msg.type : ''
    // A failure after init or any sign of work is not safe to replay, even
    // when the CLI error includes a different conversation's missing ID.
    if (type === 'assistant' || type === 'user' || type === 'stream_event' || type === 'control_request' || type === 'system')
      this.awaitingResume = false

    if (type === 'control_response') {
      const resp = msg.response && typeof msg.response === 'object' ? msg.response as Record<string, unknown> : undefined
      const reqId = typeof resp?.request_id === 'string' ? resp.request_id : undefined
      if (!reqId)
        return
      const entry = this.pendingControls.get(reqId)
      if (!entry)
        return
      this.pendingControls.delete(reqId)
      if (entry.timer)
        clearTimeout(entry.timer)
      if (resp?.subtype !== 'success') {
        const error = new Error(typeof resp?.error === 'string' ? resp.error : 'Claude control request failed.')
        if (resp?.subtype === 'error')
          error.name = 'ClaudeControlRefused'
        entry.reject(error)
      }
      else {
        entry.resolve((resp?.response && typeof resp.response === 'object' ? resp.response : {}) as Record<string, unknown>)
      }
      return
    }

    if (type === 'control_request') {
      this.handleIncomingControlRequest(msg)
      return
    }

    if (type === 'control_cancel_request' && typeof msg.request_id === 'string') {
      this.pendingPermissionDecisions.delete(msg.request_id)
      return
    }

    // A nested agent cannot change our session ID, consume a pending prompt,
    // or publish its private answer as the main assistant's reply.
    if (msg.parent_tool_use_id != null)
      return

    if (type === 'system') {
      this.handleSystemMessage(msg)
      return
    }

    const emit = this.activeHandler
    const turn = this.currentTurn
    if (!emit || !turn || this.pendingPrompts === 0)
      return

    if (type === 'stream_event') {
      if (turn.cancelled)
        return
      const ev = msg.event && typeof msg.event === 'object' ? msg.event as Record<string, unknown> : undefined
      if (!ev)
        return
      this.handleStreamEvent(ev, turn, emit)
      return
    }

    if (type === 'assistant') {
      this.handleAssistantMessage(msg, turn, emit)
      return
    }

    if (type === 'user') {
      if (turn.cancelled)
        return
      const message = msg.message && typeof msg.message === 'object' ? msg.message as Record<string, unknown> : undefined
      const content = Array.isArray(message?.content) ? message.content as unknown[] : undefined
      if (!content)
        return
      const hadOpenTool = turn.pendingToolUses.size > 0 || turn.awaitingToolResult
      let sawToolResult = false
      for (const raw of content) {
        if (!raw || typeof raw !== 'object')
          continue
        const block = raw as Record<string, unknown>
        if (block.type !== 'tool_result')
          continue
        sawToolResult = true
        this.cancelResultTimer(turn)
        if (typeof block.tool_use_id === 'string' && block.tool_use_id !== '') {
          const toolId = block.tool_use_id
          turn.pendingToolUses.delete(toolId)
          const info = turn.toolCalls.get(toolId)
          if (info) {
            turn.toolCalls.delete(toolId)
            emit({
              type: 'tool',
              id: toolId,
              phase: 'completed',
              kind: info.kind,
              name: info.name,
              title: info.title,
              output: claudeToolResultText(block.content),
              failed: block.is_error === true,
            })
          }
        }
        turn.awaitingToolResult = false
        turn.messageHasToolUse = false
        turn.messageStopReason = null
      }
      if (sawToolResult) {
        if (hadOpenTool && !this.toolRunning())
          emit({ type: 'idle' })
        this.maybeScheduleResultFallback(turn)
      }
      return
    }

    if (type === 'result') {
      this.handleResult(msg, turn, emit)
    }
  }

  private checkMcpServers(servers: unknown): void {
    if (!this.mcpServerName || !Array.isArray(servers) || this.mcpReconnectSent || this.currentTurn?.cancelled)
      return
    const server = servers.find(item => item?.name === this.mcpServerName)
    if (server?.status === 'connected' || server?.status === 'pending')
      return
    if (!server) {
      this.warnMcpUnavailable('server missing from initialization')
      return
    }
    if (server.status !== 'failed')
      return
    // Repeated init frames (including an empty list) cannot preempt the
    // verdict. Only the matching control response or deadline can settle it.
    this.mcpReconnectSent = true
    void this.sendControlRequest({ subtype: 'mcp_reconnect', serverName: this.mcpServerName }, this.mcpReconnectTimeoutMs).catch((error: unknown) => {
      if (this.dead)
        return
      // A CLI diagnostic can contain headers or the MCP token. Only relay a
      // known network error code, never the arbitrary control response text.
      const message = error instanceof Error ? error.message : ''
      const code = message.match(/\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND)\b/)?.[0]
      this.warnMcpUnavailable(code ?? (message.includes('timed out') ? 'reconnect timed out' : 'reconnect failed'))
    })
  }

  private warnMcpUnavailable(reason: string): void {
    if (this.mcpUnavailableWarned)
      return
    this.mcpUnavailableWarned = true
    const text = `Claude Code: DSH MCP tools unavailable (${reason}).`
    if (this.activeHandler && this.pendingPrompts && !this.currentTurn?.cancelled)
      this.activeHandler({ type: 'status', text, warning: true })
    else
      this.pendingMcpWarning = text
  }

  private handleSystemMessage(msg: Record<string, unknown>): void {
    const subtype = typeof msg.subtype === 'string' ? msg.subtype : ''
    const turn = this.currentTurn
    // Any system event means the CLI is still active; disarm fallback until a
    // terminal point. Mirrors ClaudeEngine.
    if (turn)
      this.cancelResultTimer(turn)

    if (subtype === 'init') {
      const sessionId = typeof msg.session_id === 'string' && msg.session_id ? msg.session_id : undefined
      const mode = msg.permissionMode ?? msg.permission_mode
      if ((mode === 'bypassPermissions' && this.currentPermissionMode !== 'full-access')
        || (this.currentPermissionMode === 'read-only' && (mode === 'acceptEdits' || mode === 'auto'))) {
        const mismatch = claudeOptionError('Claude Code announced a more permissive mode than requested.', 'LOCAL_AGENT_MODE')
        this.rejectControls(mismatch)
        this.rejectTurn(mismatch)
        void this.close()
        return
      }
      if (this.resumed && sessionId && sessionId !== this.sessionId) {
        // A mismatched ID is not a missing session: the CLI may already be
        // executing the prompt in another thread. Never invite a replay.
        const lost = claudeOptionError('Claude Code resumed a different conversation.', this.resumeOnly ? 'LOCAL_AGENT_SESSION_LOST' : 'LOCAL_AGENT_ERROR')
        this.rejectControls(lost)
        this.rejectTurn(lost)
        void this.close()
        return
      }
      // Older stream-json CLIs can announce readiness without answering
      // initialize. Only openSession accepts this in lieu of a catalog.
      if (sessionId) {
        for (const [id, pending] of this.pendingControls) {
          if (!pending.acceptSystemInit)
            continue
          this.pendingControls.delete(id)
          clearTimeout(pending.timer)
          pending.resolve({})
        }
      }
      this.initModel = typeof msg.model === 'string' && msg.model !== '' ? msg.model : undefined
      if (typeof msg.cwd === 'string' && isAbsolute(msg.cwd))
        this.permissionCwd = msg.cwd
      this.checkMcpServers(msg.mcp_servers)
      if (sessionId && sessionId !== this.sessionId) {
        this.sessionId = sessionId
        this.idConfirmed = true
        this.activeHandler?.({ type: 'session-id', id: sessionId })
      }
      else if (sessionId) {
        this.idConfirmed = true
      }
      return
    }
    // Only init is session-scoped. Late progress during interrupt draining or
    // after the final result must not revive the completed turn.
    if (!turn || turn.cancelled || !this.pendingPrompts)
      return
    if (subtype === 'compact_boundary') {
      turn.compacting = false
      this.activeHandler?.({ type: 'compaction', status: 'completed' })
      this.maybeScheduleResultFallback(turn)
      return
    }
    if (subtype === 'status' && msg.status === 'compacting') {
      turn.compacting = true
      this.activeHandler?.({ type: 'compaction', status: 'started' })
      return
    }
    if (subtype === 'status' && turn.compacting) {
      turn.compacting = false
      this.maybeScheduleResultFallback(turn)
      return
    }
    if (subtype === 'hook_started') {
      turn.pendingHooks.add(String(msg.hook_id ?? msg.uuid ?? 'hook'))
      return
    }
    if (subtype === 'hook_response') {
      if (msg.hook_id !== undefined || msg.uuid !== undefined)
        turn.pendingHooks.delete(String(msg.hook_id ?? msg.uuid))
      else
        turn.pendingHooks.clear()
      this.maybeScheduleResultFallback(turn)
      return
    }
    if (subtype === 'api_retry')
      turn.retryingApi = true
  }

  private handleStreamEvent(ev: Record<string, unknown>, turn: ClaudeTurnState, emit: (event: DriverEvent) => void): void {
    // A top-level stream event clears an api_retry watch; silence while
    // retrying stays alive until the stream moves again.
    const wasRetrying = turn.retryingApi
    turn.retryingApi = false
    if (wasRetrying && !this.toolRunning())
      emit({ type: 'idle' })
    turn.turnSawStreamEvent = true
    const index = typeof ev.index === 'number' ? ev.index : 0

    if (ev.type === 'message_start') {
      this.cancelResultTimer(turn)
      turn.inMessage = true
      turn.messageHasToolUse = false
      turn.messageStopReason = null
      turn.messageStopped = false
      turn.turnHasAssistantOutput = false
      const message = ev.message && typeof ev.message === 'object' ? ev.message as Record<string, unknown> : undefined
      turn.streamMessageId = typeof message?.id === 'string' && message.id !== ''
        ? message.id
        : `anon-${++turn.messageSeq}`
      this.recordTurnUsage(turn, message?.usage)
      return
    }
    if (ev.type === 'content_block_start') {
      this.cancelResultTimer(turn)
      const block = ev.content_block && typeof ev.content_block === 'object' ? ev.content_block as Record<string, unknown> : undefined
      if (block?.type === 'tool_use') {
        turn.messageHasToolUse = true
        turn.turnHasAssistantOutput = false
      }
      return
    }
    if (ev.type === 'content_block_delta') {
      this.cancelResultTimer(turn)
      const delta = ev.delta && typeof ev.delta === 'object' ? ev.delta as Record<string, unknown> : undefined
      if (!delta)
        return
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        // The CLI can recover from api_retry using only stream events and a
        // successful result, with no intervening assistant snapshot.
        turn.apiFailure = undefined
        if (!turn.messageHasToolUse)
          turn.turnHasAssistantOutput = true
        this.appendStreamedBlockText(turn, index, delta.text)
        emit({ type: 'text', text: delta.text, blockId: `${turn.streamMessageId ?? ''}:${index}` })
      }
      else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        this.appendStreamedBlockText(turn, index, delta.thinking)
        emit({ type: 'thought', text: delta.thinking, blockId: `${turn.streamMessageId ?? ''}:${index}` })
      }
      return
    }
    if (ev.type === 'content_block_stop') {
      this.cancelResultTimer(turn)
      return
    }
    if (ev.type === 'message_delta') {
      this.cancelResultTimer(turn)
      const delta = ev.delta && typeof ev.delta === 'object' ? ev.delta as Record<string, unknown> : undefined
      if (typeof delta?.stop_reason === 'string')
        turn.messageStopReason = delta.stop_reason
      this.recordTurnUsage(turn, ev.usage)
      this.maybeScheduleResultFallback(turn)
      return
    }
    if (ev.type === 'message_stop') {
      turn.inMessage = false
      turn.messageStopped = true
      this.maybeScheduleResultFallback(turn)
    }
  }

  private handleAssistantMessage(msg: Record<string, unknown>, turn: ClaudeTurnState, emit: (event: DriverEvent) => void): void {
    if (turn.cancelled)
      return
    const wasRetrying = turn.retryingApi
    const message = msg.message && typeof msg.message === 'object' ? msg.message as Record<string, unknown> : undefined
    // The CLI can mirror a provider diagnostic in a synthetic assistant
    // message before result. Never filter ordinary text by its wording.
    if (msg.isApiErrorMessage === true || message?.isApiErrorMessage === true || msg.error) {
      this.cancelResultTimer(turn)
      const texts = Array.isArray(message?.content) ? message.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text) : []
      turn.apiFailure = claudeFailure(msg, texts.join('\n'))
      return
    }
    const usage = message?.usage
    turn.apiFailure = undefined
    turn.retryingApi = false
    this.cancelResultTimer(turn)
    if (typeof message?.id === 'string' && message.id && turn.lastMessageId !== message.id) {
      turn.lastMessageId = message.id
      if (!turn.inMessage && turn.streamMessageId !== message.id) {
        turn.messageHasToolUse = false
        turn.messageStopReason = null
        turn.messageStopped = false
      }
    }
    if (typeof message?.stop_reason === 'string')
      turn.messageStopReason = message.stop_reason
    const messageId = typeof message?.id === 'string' && message.id !== ''
      ? message.id
      : (turn.streamMessageId ?? `anon-${++turn.messageSeq}`)
    if (usage !== undefined) {
      if (typeof message?.id === 'string' && message.id !== '')
        turn.turnCalls.add(message.id)
      this.recordTurnUsage(turn, usage)
      const used = usageUsedTotal(usage)
      if (used > 0)
        emit({ type: 'context', used })
    }
    const content = Array.isArray(message?.content) ? message.content as unknown[] : []
    let sawToolUse = false
    let sawText = false
    content.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object')
        return
      const block = raw as Record<string, unknown>
      if (block.type === 'text') {
        if (typeof block.text !== 'string' || block.text === '')
          return
        sawText = true
        this.emitAssistantBlockText(turn, messageId, index, block.text, 'text', emit)
      }
      else if (block.type === 'thinking') {
        if (typeof block.thinking !== 'string' || block.thinking === '')
          return
        this.emitAssistantBlockText(turn, messageId, index, block.thinking, 'thought', emit)
      }
      else if (block.type === 'tool_use') {
        // A repeated snapshot can arrive after tool_result. Do not mark an
        // already completed tool as pending again and block stdin steering.
        const toolId = typeof block.id === 'string' && block.id !== '' ? block.id : undefined
        if (toolId) {
          if (turn.emittedToolUses.has(toolId))
            return
          turn.emittedToolUses.add(toolId)
          turn.pendingToolUses.add(toolId)
        }
        else {
          turn.awaitingToolResult = true
        }
        sawToolUse = true
        if (typeof block.name !== 'string' || !READ_TOOLS.has(block.name))
          this.permissionCwd = undefined
        turn.messageHasToolUse = true
        turn.turnHasAssistantOutput = false
        if (typeof block.name === 'string' && isMetaToolName(block.name))
          return
        const toolName = typeof block.name === 'string' && block.name !== '' ? block.name : 'tool'
        if (toolName === 'AskUserQuestion' || isOwnMcpToolName(toolName, this.mcpServerName))
          return
        const input = block.input && typeof block.input === 'object' && !Array.isArray(block.input)
          ? block.input as Record<string, unknown>
          : {}
        const commandValue = input.command ?? input.cmd
        const command = typeof commandValue === 'string' && commandValue.trim() !== '' ? commandValue.trim() : undefined
        const detail = typeof input.description === 'string' && input.description.trim() !== '' ? input.description.trim() : undefined
        const info: ClaudeToolInfo = {
          name: toolName,
          kind: claudeToolKind(toolName),
          title: claudeActivityText(block),
        }
        // Legacy assistant blocks need an observer identity even when there
        // is no wire ID. Their activity settles at the turn boundary; never
        // add that local ID to a set awaiting a matching tool_result.
        if (toolId)
          turn.toolCalls.set(toolId, info)
        emit({
          type: 'tool',
          id: toolId ?? `claude-anonymous-${randomUUID()}`,
          phase: 'started',
          kind: info.kind,
          name: info.name,
          title: info.title,
          ...(command !== undefined ? { command } : {}),
          ...(detail !== undefined ? { detail } : {}),
          ...(typeof input.cwd === 'string' && input.cwd !== '' ? { cwd: input.cwd } : {}),
        })
      }
      // redacted_thinking carries only encrypted data: there is nothing
      // readable to show and the turn is still tracked by its message state.
    })
    if (sawToolUse)
      turn.turnHasAssistantOutput = false
    else if (sawText)
      turn.turnHasAssistantOutput = true
    if (wasRetrying && !this.toolRunning())
      emit({ type: 'idle' })
    this.maybeScheduleResultFallback(turn)
  }

  private emitAssistantBlockText(
    turn: ClaudeTurnState,
    messageId: string,
    index: number,
    full: string,
    kind: 'text' | 'thought',
    emit: (event: DriverEvent) => void,
  ): void {
    let key = `${messageId}:${index}`
    if (messageId === '' && turn.streamMessageId !== undefined)
      key = `${turn.streamMessageId}:${index}`
    let already = turn.emittedBlockText.get(key)
    if (already === undefined && messageId !== '' && turn.streamMessageId === undefined) {
      // A CLI whose stream events carried no message id (or no message_start)
      // still streams deltas under the anonymous key; reuse them for dedupe.
      const anonymous = turn.emittedBlockText.get(`:${index}`)
      if (anonymous !== undefined) {
        already = anonymous
        key = `:${index}`
      }
    }
    already ??= ''
    if (full === already)
      return
    let remainder: string | undefined
    if (already === '')
      remainder = full
    else if (full.startsWith(already))
      remainder = full.slice(already.length)
    if (remainder === undefined || remainder === '')
      return
    turn.emittedBlockText.set(key, full)
    if (kind === 'text')
      emit({ type: 'text', text: remainder, blockId: key })
    else
      emit({ type: 'thought', text: remainder, blockId: key })
  }

  private appendStreamedBlockText(turn: ClaudeTurnState, index: number, delta: string): void {
    const key = `${turn.streamMessageId ?? ''}:${index}`
    turn.emittedBlockText.set(key, `${turn.emittedBlockText.get(key) ?? ''}${delta}`)
  }

  private handleResult(msg: Record<string, unknown>, turn: ClaudeTurnState, emit: (event: DriverEvent) => void): void {
    this.cancelResultTimer(turn)
    if (this.pendingPrompts === 0)
      return
    const awaitingResume = this.awaitingResume
    this.awaitingResume = false
    this.cancelPendingPermissions()
    if (turn.cancelled) {
      // Results have no turn ID. Drain every steered prompt before reuse.
      if (--this.pendingPrompts === 0)
        this.resolveTurn()
      return
    }
    const errors = Array.isArray(msg.errors) ? msg.errors.filter((e): e is string => typeof e === 'string') : []
    const detail = typeof msg.result === 'string' && msg.result.trim() ? msg.result.trim() : errors.join('; ')
    const failed = msg.is_error === true || (typeof msg.subtype === 'string' && msg.subtype.startsWith('error_')) || turn.apiFailure !== undefined
    const usage = extractClaudeUsage(msg.usage)
    const failure = failed ? claudeFailure(msg, detail, turn.apiFailure) : undefined
    if (awaitingResume && msg.is_error === true && msg.num_turns === 0 && this.pendingPrompts === 1
      && !usage && !failure?.status && !failure?.code && !msg.error && !msg.total_cost_usd
      && (msg.modelUsage == null || (typeof msg.modelUsage === 'object' && !Object.keys(msg.modelUsage).length))
      && (msg.permission_denials == null || (Array.isArray(msg.permission_denials) && !msg.permission_denials.length))
      && (msg.errors == null || (Array.isArray(msg.errors) && msg.errors.length === errors.length))
      && (!msg.session_id || msg.session_id === this.sessionId)
      && missingConversation(detail, this.sessionId) && errors.every(text => missingConversation(text, this.sessionId))) {
      this.rejectTurn(claudeOptionError('Claude Code no longer has this conversation.', 'LOCAL_AGENT_SESSION_LOST'))
      void this.close()
      return
    }
    const contextWindow = pickClaudeContextWindow(msg.modelUsage, this.initModel ?? this.currentModel, this.resolvedModels)
    // Settle the prompt before callbacks can re-enter steer() or cancel().
    // A failed prompt with other input in flight retires the entire child.
    const retireChild = failed && this.pendingPrompts > 1
    this.pendingPrompts = failed ? 0 : this.pendingPrompts - 1
    this.resetTurnState(turn)
    if (contextWindow !== undefined)
      emit({ type: 'context', size: contextWindow })
    if (usage)
      emit({ type: 'usage', usage })
    if (this.pendingPrompts > 0)
      return
    if (failure) {
      emit(failure)
    }
    else {
      emit({ type: 'done', stopReason: 'stop' })
    }
    this.resolveTurn()
    if (retireChild)
      void this.close()
  }

  private recordTurnUsage(turn: ClaudeTurnState, usage: unknown): void {
    if (!usage || typeof usage !== 'object')
      return
    const u = usage as Record<string, unknown>
    const previous = turn.turnUsage ?? {}
    const pick = (key: string): number | undefined => (typeof u[key] === 'number' ? u[key] as number : (typeof previous[key] === 'number' ? previous[key] as number : undefined))
    const next: Record<string, unknown> = {}
    const input = pick('input_tokens')
    const output = pick('output_tokens')
    const cacheRead = pick('cache_read_input_tokens')
    const cacheWrite = pick('cache_creation_input_tokens')
    if (input !== undefined)
      next.input_tokens = input
    if (output !== undefined)
      next.output_tokens = output
    if (cacheRead !== undefined && cacheRead > 0)
      next.cache_read_input_tokens = cacheRead
    if (cacheWrite !== undefined && cacheWrite > 0)
      next.cache_creation_input_tokens = cacheWrite
    turn.turnUsage = next
  }

  private cancelResultTimer(turn: ClaudeTurnState): void {
    if (turn.timer !== undefined) {
      clearTimeout(turn.timer)
      turn.timer = undefined
    }
  }

  private resetTurnState(turn: ClaudeTurnState): void {
    this.cancelResultTimer(turn)
    turn.apiFailure = undefined
    turn.turnCalls.clear()
    turn.pendingToolUses.clear()
    turn.pendingHooks.clear()
    turn.awaitingToolResult = false
    turn.retryingApi = false
    turn.inMessage = false
    turn.messageHasToolUse = false
    turn.messageStopReason = null
    turn.messageStopped = false
    turn.turnSawStreamEvent = false
    turn.turnHasAssistantOutput = false
    turn.turnUsage = undefined
    turn.streamMessageId = undefined
    turn.lastMessageId = undefined
    turn.messageSeq = 0
    turn.emittedBlockText.clear()
    turn.emittedToolUses.clear()
    turn.toolCalls.clear()
  }

  private canFinishWithoutResult(turn: ClaudeTurnState): boolean {
    if (this.pendingPrompts !== 1 || this.retired || turn.cancelled)
      return false
    if (!turn.turnHasAssistantOutput || turn.apiFailure)
      return false
    if ((turn.inMessage && !TERMINAL_STOP_REASONS.has(turn.messageStopReason ?? '')) || turn.messageHasToolUse)
      return false
    if (turn.messageStopReason !== null && !TERMINAL_STOP_REASONS.has(turn.messageStopReason))
      return false
    if (turn.pendingToolUses.size > 0 || turn.awaitingToolResult)
      return false
    if (this.pendingPermissionDecisions.size > 0 || turn.pendingHooks.size > 0 || turn.compacting || turn.retryingApi)
      return false
    return true
  }

  private maybeScheduleResultFallback(turn: ClaudeTurnState): void {
    this.cancelResultTimer(turn)
    if (this.dead || !this.canFinishWithoutResult(turn))
      return
    const definitive = turn.messageStopped || TERMINAL_STOP_REASONS.has(turn.messageStopReason ?? '')
    if (!definitive && turn.turnSawStreamEvent)
      return
    const delay = definitive ? this.resultGraceMs : this.resultFallbackMs
    if (!(delay > 0))
      return
    turn.timer = setTimeout(() => {
      turn.timer = undefined
      if (this.dead || !this.canFinishWithoutResult(turn))
        return
      this.finishWithoutResult(turn, true)
    }, delay)
    turn.timer.unref?.()
  }

  private finishWithoutResult(turn: ClaudeTurnState, retireChild: boolean): void {
    if (this.pendingPrompts === 0 || this.currentTurn !== turn)
      return
    this.cancelResultTimer(turn)
    const usage = extractClaudeUsage(turn.turnUsage)
    this.pendingPrompts = 0
    this.resetTurnState(turn)
    this.pendingPermissionDecisions.clear()
    if (usage && this.activeHandler)
      this.activeHandler({ type: 'usage', usage })
    if (this.activeHandler)
      this.activeHandler({ type: 'done', stopReason: 'stop' })
    this.resolveTurn()
    if (retireChild)
      void this.close()
  }

  private resolveTurn(): void {
    const finish = this.finishTurn
    this.finishTurn = undefined
    this.failTurn = undefined
    finish?.()
  }

  private rejectTurn(error: Error): void {
    const fail = this.failTurn
    this.finishTurn = undefined
    this.failTurn = undefined
    fail?.(error)
  }

  private writePrompt(blocks: readonly DriverContentBlock[]): void {
    const turn = this.currentTurn
    try {
      this.transport.sendRaw({
        type: 'user',
        message: { role: 'user', content: claudeContentFor(blocks) },
      }, (error) => {
        // EPIPE arrives asynchronously when the CLI stops reading a large
        // prompt. The process may still be alive, so don't wait for exit.
        if (error && this.currentTurn === turn && this.pendingPrompts && !this.dead) {
          this.rejectTurn(claudeOptionError(`Claude stopped reading input: ${error.message}`, 'LOCAL_AGENT_EXIT'))
          void this.close()
        }
      })
    }
    catch (error) {
      throw claudeOptionError(`Claude stopped reading input: ${error instanceof Error ? error.message : String(error)}`, 'LOCAL_AGENT_EXIT')
    }
  }

  handleExit(error: Error): void {
    this.cleanupPrompt()
    if (!this.retired)
      error = claudeOptionError(error.message, 'LOCAL_AGENT_EXIT')
    this.rejectControls(error)
    const turn = this.currentTurn
    if (!turn)
      return
    this.cancelResultTimer(turn)
    const complete = error.message === 'CLI process exited.' && this.canFinishWithoutResult(turn)
    this.cancelPendingPermissions()
    if (turn.cancelled) {
      this.resolveTurn()
      return
    }
    if (this.pendingPrompts === 0)
      return
    if (complete) {
      this.finishWithoutResult(turn, false)
      return
    }
    if (!this.retired && turn.apiFailure && this.activeHandler) {
      this.activeHandler(turn.apiFailure)
      this.resolveTurn()
      return
    }
    // After writing a prompt, stderr and exit code alone cannot prove zero
    // turns. Only the structured result above can signal safe recovery.
    this.rejectTurn(error)
  }

  private rejectControls(error: Error): void {
    for (const [, entry] of this.pendingControls) {
      if (entry.timer)
        clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pendingControls.clear()
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (this.dead)
      throw claudeOptionError('Claude session process is closed.', 'LOCAL_AGENT_EXIT')
    if (request.signal.aborted)
      return
    if (this.runningTurn)
      throw new Error('Claude session already has a running turn.')
    this.runningTurn = true
    const onAbort = (): void => this.cancel()
    request.signal.addEventListener('abort', onAbort, { once: true })
    try {
      await this.dispatchTurn(request, onEvent)
    }
    finally {
      request.signal.removeEventListener('abort', onAbort)
      this.runningTurn = false
    }
  }

  private async dispatchTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (!this.permissionModeConfirmed || request.permissionMode !== this.currentPermissionMode) {
      let response: Record<string, unknown>
      try {
        response = await this.sendControlRequest({
          subtype: 'set_permission_mode',
          mode: permissionModeArg(request.permissionMode),
        }, 10_000)
      }
      catch (error) {
        // An explicit rejection leaves the previous mode unchanged. A timeout
        // or mismatched acknowledgement can leave the CLI in a different mode.
        if (!(error instanceof Error && error.name === 'ClaudeControlRefused'))
          this.permissionModeConfirmed = false
        throw claudeOptionError(
          `Claude did not apply permission mode "${request.permissionMode}": ${error instanceof Error ? error.message : String(error)}`,
          'LOCAL_AGENT_MODE',
        )
      }
      const reported = typeof response.mode === 'string'
        ? response.mode
        : typeof response.permissionMode === 'string' ? response.permissionMode : undefined
      if (reported !== undefined && reported !== permissionModeArg(request.permissionMode)) {
        this.permissionModeConfirmed = false
        throw claudeOptionError(
          `Claude did not apply permission mode "${request.permissionMode}" (reported "${reported}").`,
          'LOCAL_AGENT_MODE',
        )
      }
      this.currentPermissionMode = request.permissionMode
      this.permissionModeConfirmed = true
    }
    if (request.signal.aborted)
      return

    const nextModel = request.model && request.model !== DEFAULT_MODEL_ID ? request.model : undefined
    if (!this.modelConfirmed || nextModel !== this.currentModel) {
      let response: Record<string, unknown>
      this.modelConfirmed = false
      try {
        response = await this.sendControlRequest({ subtype: 'set_model', model: nextModel ?? null }, 10_000)
      }
      catch (error) {
        throw claudeOptionError(
          `Claude did not switch to model ${nextModel ?? 'default'}: ${error instanceof Error ? error.message : String(error)}`,
          'LOCAL_AGENT_MODEL',
        )
      }
      const reported = typeof response.model === 'string' ? response.model : undefined
      if (reported !== undefined && nextModel !== undefined && reported !== nextModel && reported !== this.resolvedModels.get(nextModel)) {
        throw claudeOptionError(
          `Claude did not switch to model ${nextModel} (reported "${reported}").`,
          'LOCAL_AGENT_MODEL',
        )
      }
      this.currentModel = nextModel
      this.initModel = undefined
      this.modelConfirmed = true
    }
    if (request.signal.aborted)
      return

    if (request.reasoningEffort !== this.currentEffort) {
      try {
        await this.sendControlRequest({
          subtype: 'apply_flag_settings',
          settings: request.reasoningEffort ? { effortLevel: request.reasoningEffort } : {},
        }, 10_000)
      }
      catch (error) {
        throw claudeOptionError(
          `Claude did not apply reasoning effort "${request.reasoningEffort ?? 'default'}": ${error instanceof Error ? error.message : String(error)}`,
          'LOCAL_AGENT_OPTION',
        )
      }
      this.currentEffort = request.reasoningEffort
    }
    if (request.signal.aborted)
      return

    const turn: ClaudeTurnState = {
      cancelled: false,
      inMessage: false,
      messageHasToolUse: false,
      messageStopReason: null,
      messageStopped: false,
      turnSawStreamEvent: false,
      turnHasAssistantOutput: false,
      pendingToolUses: new Set<string>(),
      awaitingToolResult: false,
      retryingApi: false,
      pendingHooks: new Set<string>(),
      compacting: false,
      turnCalls: new Set<string>(),
      messageSeq: 0,
      emittedBlockText: new Map<string, string>(),
      emittedToolUses: new Set<string>(),
      toolCalls: new Map<string, ClaudeToolInfo>(),
    }

    const turnFinished = new Promise<void>((resolve, reject) => {
      this.finishTurn = resolve
      this.failTurn = reject
    })

    this.currentTurn = turn
    this.activeHandler = onEvent
    try {
      this.pendingPrompts += 1
      this.writePrompt(request.blocks)
      onEvent({ type: 'accepted' })
      if (this.pendingMcpWarning) {
        onEvent({ type: 'status', text: this.pendingMcpWarning, warning: true })
        this.pendingMcpWarning = undefined
      }
      await turnFinished
    }
    finally {
      this.cancelResultTimer(turn)
      clearTimeout(turn.cancelTimer)
      this.cancelPendingPermissions()
      if (this.currentTurn === turn)
        this.currentTurn = undefined
      this.activeHandler = undefined
      this.finishTurn = undefined
      this.failTurn = undefined
      this.pendingPrompts = 0
    }
  }

  cancel(): void {
    const turn = this.currentTurn
    if (!turn) {
      // An in-flight option change has no interrupt protocol. Discard the
      // process rather than sending a prompt under an unconfirmed mode.
      if (this.runningTurn)
        void this.close()
      return
    }
    if (turn.cancelled || !this.pendingPrompts || this.dead)
      return
    turn.cancelled = true
    this.cancelResultTimer(turn)
    this.cancelPendingPermissions()
    turn.cancelTimer = setTimeout(() => {
      if (this.currentTurn === turn && this.pendingPrompts > 0)
        void this.close()
    }, this.cancelAckTimeoutMs)
    turn.cancelTimer.unref?.()
    try {
      // Only a result, not a control acknowledgement, ends a prompt.
      this.transport.sendRaw({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
    }
    catch {
      void this.close()
    }
  }

  private cancelPendingPermissions(): void {
    for (const finish of [...this.pendingPermissionDecisions.values()])
      finish(null)
    this.pendingPermissionDecisions.clear()
  }

  private steerDropsInput(turn: ClaudeTurnState): boolean {
    return (turn.pendingToolUses.size > 0 || turn.awaitingToolResult)
      && this.pendingPermissionDecisions.size === 0
      && turn.pendingHooks.size === 0
  }

  async steer(blocks: readonly DriverContentBlock[], signal?: AbortSignal): Promise<boolean> {
    const turn = this.currentTurn
    if (this.dead || !this.pendingPrompts || !this.runningTurn || !this.activeHandler || !turn || turn.cancelled || signal?.aborted)
      return false
    // The real CLI never reads stdin while a tool_use awaits its tool_result
    // (the loopback MCP answer blocks it). Input written then is silently lost
    // (#1170): tell the adapter to queue it for the next prompt instead.
    if (this.steerDropsInput(turn))
      return false
    try {
      this.pendingPrompts += 1
      this.writePrompt(blocks)
      this.cancelResultTimer(turn)
      return true
    }
    catch {
      if (this.pendingPrompts > 0)
        this.pendingPrompts -= 1
      return false
    }
  }

  async compact(signal: AbortSignal): Promise<boolean> {
    if (this.dead || signal.aborted || this.runningTurn)
      return false
    let errorMessage: string | undefined
    try {
      await this.runTurn({
        blocks: [{ type: 'text', text: '/compact' }],
        model: this.currentModel,
        reasoningEffort: this.currentEffort,
        cwd: this.cwd,
        permissionMode: this.currentPermissionMode,
        approvalPolicy: 'never',
        signal,
      }, (event) => {
        if (event.type === 'error')
          errorMessage = event.message
        else if (event.type === 'permission')
          event.reply(null)
      })
      return !signal.aborted && errorMessage === undefined
    }
    catch {
      return false
    }
  }

  async close(): Promise<void> {
    // JsonRpcTransport intentionally doesn't fire onExit on explicit close;
    // our own stream-json waiters must therefore be settled here as well.
    if (!this.retired) {
      this.retired = true
      this.handleExit(claudeOptionError('Claude session closed.', 'LOCAL_AGENT_EXIT'))
    }
    await this.transport.close()
    this.cleanupPrompt()
  }

  toolRunning(): boolean {
    const turn = this.currentTurn
    if (!turn || turn.cancelled || !this.runningTurn || this.dead)
      return false
    return turn.pendingToolUses.size > 0 || turn.awaitingToolResult || turn.retryingApi
  }

  private handleIncomingControlRequest(msg: Record<string, unknown>): void {
    const requestId = typeof msg.request_id === 'string' ? msg.request_id : ''
    const req = msg.request && typeof msg.request === 'object' ? msg.request as Record<string, unknown> : undefined
    if (!requestId || !req)
      return

    if (req.subtype === 'can_use_tool') {
      const toolName = typeof req.tool_name === 'string' ? req.tool_name : ''
      if (!toolName || toolName !== toolName.trim() || (req.input != null && (typeof req.input !== 'object' || Array.isArray(req.input)))) {
        this.replyControl(requestId, { behavior: 'deny', message: 'Malformed tool request.' })
        return
      }
      const input = req.input ?? {}
      const emit = this.activeHandler
      const turn = this.currentTurn
      if (!emit || !turn || !this.pendingPrompts) {
        this.replyControl(requestId, { behavior: 'deny', message: 'No active turn.' })
        return
      }
      this.cancelResultTimer(turn)
      // Defense in depth: older/fallback CLIs may still route the built-in
      // AskUserQuestion through can_use_tool. Print mode has nobody to ask.
      if (toolName === 'AskUserQuestion') {
        const hint = this.mcpServerName ? ` Alternatively use mcp__${this.mcpServerName}__ask_user_question if available.` : ''
        this.replyControl(requestId, { behavior: 'deny', message: ASK_USER_QUESTION_DENIAL + hint })
        return
      }
      if (turn.cancelled) {
        this.replyControl(requestId, { behavior: 'deny', message: INTERRUPTED_MESSAGE })
        return
      }
      // Plan mode may still ask via stdio despite --allowedTools. Only the
      // exact host question is interactive, not a request for write access.
      if (this.mcpServerName && toolName === `mcp__${this.mcpServerName}__ask_user_question`) {
        this.replyControl(requestId, { behavior: 'allow', updatedInput: input })
        return
      }
      const options: PermissionOption[] = [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ]
      const changes = !READ_TOOLS.has(toolName)
      const finish = (optionId: string | null): void => {
        if (this.pendingPermissionDecisions.get(requestId) !== finish)
          return
        this.pendingPermissionDecisions.delete(requestId)
        if (optionId === 'allow' && this.currentTurn === turn && !turn.cancelled && !this.dead) {
          if (changes)
            this.permissionCwd = undefined
          this.replyControl(requestId, { behavior: 'allow', updatedInput: input })
        }
        else {
          this.replyControl(requestId, { behavior: 'deny', message: turn.cancelled ? INTERRUPTED_MESSAGE : 'The user denied this action.' })
        }
      }
      this.pendingPermissionDecisions.set(requestId, finish)
      try {
        emit({
          type: 'permission',
          id: requestId,
          title: `Claude tool: ${toolName}`,
          detail: JSON.stringify({ cwd: this.permissionCwd, input }),
          changes,
          options,
          reply: finish,
        })
      }
      catch {
        finish(null)
      }
      return
    }

    this.replyControl(requestId, {})
  }

  private replyControl(requestId: string, response: Record<string, unknown>): void {
    try {
      this.transport.sendRaw({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response,
        },
      })
    }
    catch {}
  }
}

function claudeInitErrorText(error: unknown, stderr: string[]): string {
  return `${error instanceof Error ? error.message : String(error)}\n${stderr.join('\n')}`
}

export const claudeDriver: KernelDriver = {
  kernelId: 'claude',

  async listModels(executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }): Promise<KernelModelOption[]> {
    let lastError: unknown
    const features = { ...defaultFlags }
    for (let attempt = 0; attempt < 4; attempt++) {
      opts.signal.throwIfAborted()
      let sessionRef: ClaudeDriverSession | undefined
      const transport = new JsonRpcTransport({
        file: executable.file,
        args: [...executable.prefixArgs, ...CLAUDE_BASE_ARGS, ...claudeFeatureArgs(features)],
        cwd: opts.cwd,
        ...(executable.probeEnv ? { env: executable.probeEnv } : {}),
        onMessage: msg => sessionRef?.handleMessage(msg),
        onExit: err => sessionRef?.handleExit(err),
      })
      sessionRef = new ClaudeDriverSession(transport, randomUUID(), opts.cwd, [], 'workspace-write')
      const onAbort = (): void => {
        void sessionRef?.close()
      }
      opts.signal.addEventListener('abort', onAbort, { once: true })
      try {
        const models = await sessionRef.probeModels(opts.signal)
        opts.signal.throwIfAborted()
        return models
      }
      catch (error) {
        opts.signal.throwIfAborted()
        lastError = error
        if (noteUnsupportedClaudeFlags(features, claudeInitErrorText(error, transport.stderrTail())))
          continue
        throw error
      }
      finally {
        opts.signal.removeEventListener('abort', onAbort)
        await sessionRef.close()
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Claude model listing failed.'))
  },

  async openSession(
    executable: ResolvedExecutable,
    opts: DriverOpenOptions,
  ): Promise<KernelDriverSession> {
    if (opts.resumeOnly && (!opts.resumeId || opts.forkFromId))
      throw claudeOptionError('Claude requires a saved session to resume.', 'LOCAL_AGENT_SESSION_LOST')
    const timing = opts as DriverOpenOptions & { resultGraceMs?: number, resultFallbackMs?: number, cancelAckTimeoutMs?: number, mcpReconnectTimeoutMs?: number }
    const features = { ...defaultFlags }
    const spawnAttempt = async (
      extraArgs: readonly string[],
      flags: { resumed: boolean, forked: boolean, idConfirmed: boolean },
    ): Promise<KernelDriverSession> => {
      let lastError: unknown
      for (let attempt = 0; attempt <= Object.keys(features).length; attempt++) {
        opts.signal.throwIfAborted()
        const tempFiles: string[] = []
        let sessionRef: ClaudeDriverSession | undefined
        let transport: JsonRpcTransport | undefined
        const onAbort = (): void => {
          void sessionRef?.close()
        }
        try {
          const args = [
            ...executable.prefixArgs,
            ...CLAUDE_BASE_ARGS,
            ...claudeFeatureArgs(features),
            '--permission-mode',
            permissionModeArg(opts.permissionMode),
            ...claudeSystemPromptArgs(opts.systemPrompt, tempFiles, features.systemPromptFile),
            ...claudeMcpArgs(opts.mcp),
            ...extraArgs,
          ]
          transport = new JsonRpcTransport({
            file: executable.file,
            args,
            cwd: opts.cwd,
            env: opts.mcp && executable.env ? withLoopbackNoProxy(executable.env) : executable.env,
            onMessage: msg => sessionRef?.handleMessage(msg),
            onExit: err => sessionRef?.handleExit(err),
          })
          const sessionId = flags.resumed && opts.resumeId ? opts.resumeId : randomUUID()
          sessionRef = new ClaudeDriverSession(transport, sessionId, opts.cwd, tempFiles, opts.permissionMode, {
            ...flags,
            resumeOnly: opts.resumeOnly,
            resultGraceMs: timing.resultGraceMs,
            resultFallbackMs: timing.resultFallbackMs,
            cancelAckTimeoutMs: timing.cancelAckTimeoutMs,
            mcpServerName: opts.mcp?.name,
            mcpReconnectTimeoutMs: timing.mcpReconnectTimeoutMs,
          })
          opts.signal.addEventListener('abort', onAbort, { once: true })
          await sessionRef.initialize(true)
          opts.signal.throwIfAborted()
          if (opts.resumeOnly && sessionRef.dead)
            throw claudeOptionError('Claude Code could not resume the original conversation.', 'LOCAL_AGENT_SESSION_LOST')
          return sessionRef
        }
        catch (error) {
          lastError = error
          const stderr = claudeInitErrorText(error, transport?.stderrTail() ?? [])
          if (sessionRef) {
            await sessionRef.close()
          }
          else {
            await transport?.close()
            cleanupTempFiles(tempFiles)
          }
          opts.signal.throwIfAborted()
          if (noteUnsupportedClaudeFlags(features, stderr))
            continue
          throw error
        }
        finally {
          opts.signal.removeEventListener('abort', onAbort)
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Claude session could not start.'))
    }

    const resumeArgs = opts.forkFromId
      ? ['--resume', opts.forkFromId, '--fork-session']
      : opts.resumeId
        ? ['--resume', opts.resumeId]
        : []
    try {
      return await spawnAttempt(resumeArgs, {
        resumed: Boolean(opts.resumeId) && !opts.forkFromId,
        forked: Boolean(opts.forkFromId),
        idConfirmed: Boolean(opts.resumeId) && !opts.forkFromId,
      })
    }
    catch (error) {
      opts.signal.throwIfAborted()
      const message = error instanceof Error ? error.message : String(error)
      const targetId = opts.forkFromId ?? opts.resumeId
      const missing = targetId && missingConversation(message.replace(/^CLI process exited \(code=\d+, signal=none\): /, ''), targetId)
      const unsupportedFork = opts.forkFromId && /(?:unknown|unrecognized) option.*fork-session/i.test(message)
      if (opts.resumeOnly || (!opts.resumeId && !opts.forkFromId) || (!missing && !unsupportedFork))
        throw error
      return await spawnAttempt([], { resumed: false, forked: false, idConfirmed: false })
    }
  },
}

export function writeLongPromptTempFile(content: string): string {
  const path = join(tmpdir(), `dsh-tk-prompt-${randomUUID()}.txt`)
  writeFileSync(path, content, { mode: 0o600 })
  return path
}
