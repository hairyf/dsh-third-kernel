import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { DriverContentBlock, DriverEvent, DriverMcpConfig, DriverOpenOptions, DriverToolKind, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { DEFAULT_MODEL_ID } from '../../shared/constants'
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
const INTERRUPTED_MESSAGE = 'The turn was interrupted.'
const ASK_USER_QUESTION_DENIAL = 'AskUserQuestion is unavailable in headless mode. Ask the user directly in plain text.'

// The CLI build is the same for every session in this host process, so a flag
// it rejected once stays off. Mirrors ClaudeEngine's noPartialMessages etc.
const claudeFlags = {
  partialMessages: true,
  hookEvents: true,
  disallowedTools: true,
  systemPromptFile: true,
}

function noteUnsupportedClaudeFlags(stderr: string): boolean {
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

function claudeFeatureArgs(): string[] {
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
  return 'default'
}

function claudeSystemPromptArgs(systemPrompt: string | undefined, tempFiles: string[]): string[] {
  if (!systemPrompt)
    return []
  const threshold = process.platform === 'win32' ? 4000 : 64_000
  if (systemPrompt.length <= threshold || !claudeFlags.systemPromptFile)
    return ['--append-system-prompt', systemPrompt]
  const file = join(tmpdir(), `dsh-tk-sys-${randomUUID()}.txt`)
  writeFileSync(file, systemPrompt, { mode: 0o600 })
  tempFiles.push(file)
  return ['--append-system-prompt-file', file]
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
  return out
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

function pickClaudeContextWindow(modelUsage: unknown, model: string | undefined): number | undefined {
  if (!modelUsage || typeof modelUsage !== 'object')
    return undefined
  let largest: number | undefined
  for (const [name, raw] of Object.entries(modelUsage as Record<string, unknown>)) {
    const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).contextWindow : undefined
    if (!validContextWindow(value))
      continue
    if (model !== undefined && name === model)
      return value
    if (largest === undefined || value > largest)
      largest = value
  }
  return largest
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
  timer?: ReturnType<typeof setTimeout>
}

interface ClaudeToolInfo {
  readonly name: string
  readonly kind: DriverToolKind
  readonly title: string
}

interface ClaudeTurnState {
  cancelled: boolean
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
  messageSeq: number
  emittedBlockText: Map<string, string>
  emittedToolUses: Set<string>
  toolCalls: Map<string, ClaudeToolInfo>
  timer?: ReturnType<typeof setTimeout>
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
  private readonly mcpServerName?: string
  private readonly pendingControls = new Map<string, PendingControl>()
  private readonly pendingPermissionDecisions = new Map<string, (optionId: string | null) => void>()
  private readonly resolvedModels = new Map<string, string>()
  private sessionId: string
  private currentModel?: string
  private currentEffort?: string
  private currentPermissionMode: PermissionMode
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
    options: { resumed?: boolean, forked?: boolean, idConfirmed?: boolean, resultGraceMs?: number, resultFallbackMs?: number, mcpServerName?: string } = {},
  ) {
    this.transport = transport
    this.sessionId = sessionId
    this.cwd = cwd
    this.tempFiles = tempFiles
    this.currentPermissionMode = permissionMode
    this.resumed = options.resumed === true
    this.forked = options.forked === true
    this.idConfirmed = options.idConfirmed === true
    this.resultGraceMs = typeof options.resultGraceMs === 'number' ? options.resultGraceMs : DEFAULT_RESULT_GRACE_MS
    this.resultFallbackMs = typeof options.resultFallbackMs === 'number' ? options.resultFallbackMs : DEFAULT_RESULT_FALLBACK_MS
    this.mcpServerName = options.mcpServerName
  }

  get id(): string {
    return this.sessionId
  }

  get dead(): boolean {
    return this.transport.dead || this.retired
  }

  async initialize(): Promise<KernelModelOption[]> {
    const init = await this.sendControlRequest({ subtype: 'initialize' }, 60_000)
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

  private sendControlRequest(request: Record<string, unknown>, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    const requestId = randomUUID()
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingControls.delete(requestId)
        reject(new Error(`Claude control request "${String(request.subtype)}" timed out.`))
      }, timeoutMs)
      timer.unref?.()
      this.pendingControls.set(requestId, { resolve, reject, timer })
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
    const type = typeof msg.type === 'string' ? msg.type : ''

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
      if (resp?.subtype === 'error') {
        entry.reject(new Error(typeof resp.error === 'string' ? resp.error : 'Claude control request failed.'))
      }
      else {
        entry.resolve((resp?.response && typeof resp.response === 'object' ? resp.response : {}) as Record<string, unknown>)
      }
      return
    }

    if (type === 'control_request') {
      void this.handleIncomingControlRequest(msg)
      return
    }

    if (type === 'system') {
      this.handleSystemMessage(msg)
      return
    }

    const emit = this.activeHandler
    const turn = this.currentTurn
    if (!emit || !turn)
      return

    if (type === 'stream_event') {
      if (msg.parent_tool_use_id != null || turn.cancelled)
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
      if (msg.parent_tool_use_id != null || turn.cancelled)
        return
      const message = msg.message && typeof msg.message === 'object' ? msg.message as Record<string, unknown> : undefined
      const content = Array.isArray(message?.content) ? message.content as unknown[] : undefined
      if (!content)
        return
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
      if (sawToolResult)
        this.maybeScheduleResultFallback(turn)
      return
    }

    if (type === 'result') {
      this.handleResult(msg, turn, emit)
    }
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
      this.initModel = typeof msg.model === 'string' && msg.model !== '' ? msg.model : undefined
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
    if (subtype === 'compact_boundary') {
      if (turn)
        turn.compacting = false
      this.activeHandler?.({ type: 'compaction', status: 'completed' })
      if (turn)
        this.maybeScheduleResultFallback(turn)
      return
    }
    if (subtype === 'status' && msg.status === 'compacting') {
      if (turn)
        turn.compacting = true
      this.activeHandler?.({ type: 'compaction', status: 'started' })
      return
    }
    if (subtype === 'status' && turn?.compacting) {
      turn.compacting = false
      this.maybeScheduleResultFallback(turn)
      return
    }
    if (!turn)
      return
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
    turn.retryingApi = false
    turn.turnSawStreamEvent = true
    const index = typeof ev.index === 'number' ? ev.index : 0

    if (ev.type === 'message_start') {
      this.cancelResultTimer(turn)
      turn.inMessage = true
      turn.messageHasToolUse = false
      turn.messageStopReason = null
      turn.messageStopped = false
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
    const topLevel = msg.parent_tool_use_id == null
    const message = msg.message && typeof msg.message === 'object' ? msg.message as Record<string, unknown> : undefined
    const usage = message?.usage
    if (topLevel) {
      turn.retryingApi = false
      this.cancelResultTimer(turn)
      if (typeof message?.stop_reason === 'string')
        turn.messageStopReason = message.stop_reason
    }
    const messageId = typeof message?.id === 'string' && message.id !== ''
      ? message.id
      : (turn.streamMessageId ?? `anon-${++turn.messageSeq}`)
    if (topLevel && usage !== undefined) {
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
        sawToolUse = true
        if (topLevel) {
          turn.messageHasToolUse = true
          turn.turnHasAssistantOutput = false
          if (typeof block.id === 'string' && block.id !== '')
            turn.pendingToolUses.add(block.id)
          else
            turn.awaitingToolResult = true
        }
        if (typeof block.id === 'string' && block.id !== '') {
          if (turn.emittedToolUses.has(block.id))
            return
          turn.emittedToolUses.add(block.id)
        }
        if (typeof block.name === 'string' && isMetaToolName(block.name))
          return
        const toolName = typeof block.name === 'string' && block.name !== '' ? block.name : 'tool'
        const toolId = typeof block.id === 'string' && block.id !== '' ? block.id : undefined
        if (!topLevel || toolId === undefined || isOwnMcpToolName(toolName, this.mcpServerName))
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
        turn.toolCalls.set(toolId, info)
        emit({
          type: 'tool',
          id: toolId,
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
    if (topLevel) {
      if (sawToolUse)
        turn.turnHasAssistantOutput = false
      else if (sawText)
        turn.turnHasAssistantOutput = true
      this.maybeScheduleResultFallback(turn)
    }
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
    if (turn.cancelled) {
      // The adapter already finished this turn as aborted; release its wait
      // without producing a second terminal event.
      this.resetTurnState(turn)
      this.pendingPrompts = 0
      this.pendingPermissionDecisions.clear()
      this.resolveTurn()
      return
    }
    const contextWindow = pickClaudeContextWindow(msg.modelUsage, this.initModel)
    if (contextWindow !== undefined)
      emit({ type: 'context', size: contextWindow })
    const usage = extractClaudeUsage(msg.usage)
    if (usage)
      emit({ type: 'usage', usage })
    this.resetTurnState(turn)
    this.pendingPrompts -= 1
    if (this.pendingPrompts > 0)
      return
    if (msg.is_error === true || msg.subtype === 'error_during_execution' || msg.subtype === 'error_max_turns') {
      const errors = Array.isArray(msg.errors) ? msg.errors.filter((e): e is string => typeof e === 'string') : []
      const detail = typeof msg.result === 'string' && msg.result.trim()
        ? msg.result.trim()
        : errors.join('; ') || 'Claude turn failed.'
      emit({ type: 'error', message: detail })
    }
    else {
      emit({ type: 'done', stopReason: 'stop' })
    }
    this.pendingPermissionDecisions.clear()
    this.resolveTurn()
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
    turn.messageSeq = 0
    turn.emittedBlockText.clear()
    turn.emittedToolUses.clear()
    turn.toolCalls.clear()
  }

  private canFinishWithoutResult(turn: ClaudeTurnState): boolean {
    if (this.pendingPrompts === 0 || this.retired)
      return false
    if (!turn.turnHasAssistantOutput)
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
    if (usage && this.activeHandler)
      this.activeHandler({ type: 'usage', usage })
    this.pendingPrompts = 0
    this.resetTurnState(turn)
    this.pendingPermissionDecisions.clear()
    if (this.activeHandler)
      this.activeHandler({ type: 'done', stopReason: 'stop' })
    if (retireChild && !this.retired) {
      this.retired = true
      void this.transport.close().catch(() => {})
    }
    this.resolveTurn()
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

  handleExit(error: Error): void {
    for (const [, entry] of this.pendingControls) {
      if (entry.timer)
        clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pendingControls.clear()
    for (const finish of [...this.pendingPermissionDecisions.values()])
      finish(null)
    this.pendingPermissionDecisions.clear()
    const turn = this.currentTurn
    if (!turn)
      return
    this.cancelResultTimer(turn)
    if (turn.cancelled) {
      this.resolveTurn()
      return
    }
    if (this.pendingPrompts === 0)
      return
    // A clean exit 0 with the whole answer already streamed usually means the
    // CLI never emitted `result` (#2382): report the answer, not a crash.
    if (error.message === 'CLI process exited.' && this.canFinishWithoutResult(turn)) {
      this.finishWithoutResult(turn, false)
      return
    }
    this.rejectTurn(error)
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (this.transport.dead)
      throw new Error('Claude session process is closed.')
    if (request.signal.aborted)
      return

    if (request.permissionMode !== this.currentPermissionMode) {
      let response: Record<string, unknown>
      try {
        response = await this.sendControlRequest({
          subtype: 'set_permission_mode',
          mode: permissionModeArg(request.permissionMode),
        }, 10_000)
      }
      catch (error) {
        throw claudeOptionError(
          `Claude did not apply permission mode "${request.permissionMode}": ${error instanceof Error ? error.message : String(error)}`,
          'LOCAL_AGENT_MODE',
        )
      }
      const reported = typeof response.mode === 'string'
        ? response.mode
        : typeof response.permissionMode === 'string' ? response.permissionMode : undefined
      if (reported !== undefined && reported !== permissionModeArg(request.permissionMode)) {
        throw claudeOptionError(
          `Claude did not apply permission mode "${request.permissionMode}" (reported "${reported}").`,
          'LOCAL_AGENT_MODE',
        )
      }
      this.currentPermissionMode = request.permissionMode
    }
    if (request.signal.aborted)
      return

    const nextModel = request.model && request.model !== DEFAULT_MODEL_ID ? request.model : undefined
    if (nextModel !== this.currentModel) {
      let response: Record<string, unknown>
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
    const onAbort = (): void => {
      this.cancel()
    }
    request.signal.addEventListener('abort', onAbort, { once: true })

    try {
      this.runningTurn = true
      this.pendingPrompts += 1
      this.transport.sendRaw({
        type: 'user',
        message: { role: 'user', content: claudeContentFor(request.blocks) },
      })
      onEvent({ type: 'accepted' })
      await turnFinished
    }
    finally {
      request.signal.removeEventListener('abort', onAbort)
      if (turn.timer)
        clearTimeout(turn.timer)
      turn.timer = undefined
      if (this.currentTurn === turn)
        this.currentTurn = undefined
      this.activeHandler = undefined
      this.finishTurn = undefined
      this.failTurn = undefined
      this.runningTurn = false
      this.pendingPrompts = 0
    }
  }

  cancel(): void {
    const turn = this.currentTurn
    if (turn) {
      if (turn.cancelled)
        return
      turn.cancelled = true
      this.cancelResultTimer(turn)
    }
    this.cancelPendingPermissions()
    if (!this.transport.dead)
      void this.sendControlRequest({ subtype: 'interrupt' }, 5000).catch(() => {})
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
    if (this.transport.dead || !this.runningTurn || !this.activeHandler || !turn || turn.cancelled || signal?.aborted)
      return false
    // The real CLI never reads stdin while a tool_use awaits its tool_result
    // (the loopback MCP answer blocks it). Input written then is silently lost
    // (#1170): tell the adapter to queue it for the next prompt instead.
    if (this.steerDropsInput(turn))
      return false
    try {
      this.pendingPrompts += 1
      this.transport.sendRaw({
        type: 'user',
        message: { role: 'user', content: claudeContentFor(blocks) },
      })
      return true
    }
    catch {
      if (this.pendingPrompts > 0)
        this.pendingPrompts -= 1
      return false
    }
  }

  async compact(signal: AbortSignal): Promise<boolean> {
    if (this.transport.dead || signal.aborted)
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
      return errorMessage === undefined
    }
    catch {
      return false
    }
  }

  async close(): Promise<void> {
    await this.transport.close()
    for (const file of this.tempFiles)
      rmSync(file, { force: true })
  }

  toolRunning(): boolean {
    const turn = this.currentTurn
    if (!turn || turn.cancelled || !this.runningTurn || this.dead)
      return false
    return turn.pendingToolUses.size > 0 || turn.awaitingToolResult || turn.retryingApi
  }

  private async handleIncomingControlRequest(msg: Record<string, unknown>): Promise<void> {
    const requestId = typeof msg.request_id === 'string' ? msg.request_id : ''
    const req = msg.request && typeof msg.request === 'object' ? msg.request as Record<string, unknown> : undefined
    if (!requestId || !req)
      return

    if (req.subtype === 'can_use_tool') {
      const toolName = typeof req.tool_name === 'string' ? req.tool_name : 'tool'
      const input = req.input && typeof req.input === 'object' ? req.input as Record<string, unknown> : {}
      const emit = this.activeHandler
      const turn = this.currentTurn
      if (!emit || !turn) {
        this.replyControl(requestId, { behavior: 'deny', message: 'No active turn.' })
        return
      }
      // Defense in depth: older/fallback CLIs may still route the built-in
      // AskUserQuestion through can_use_tool. Print mode has nobody to ask.
      if (toolName === 'AskUserQuestion') {
        this.replyControl(requestId, { behavior: 'deny', message: ASK_USER_QUESTION_DENIAL })
        return
      }
      if (turn.cancelled) {
        this.replyControl(requestId, { behavior: 'deny', message: INTERRUPTED_MESSAGE })
        return
      }
      const options: PermissionOption[] = [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ]
      const decision = await new Promise<string | null>((resolve) => {
        const finish = (optionId: string | null): void => {
          if (this.pendingPermissionDecisions.get(requestId) === finish)
            this.pendingPermissionDecisions.delete(requestId)
          resolve(optionId)
        }
        this.pendingPermissionDecisions.set(requestId, finish)
        emit({
          type: 'permission',
          id: requestId,
          title: `Claude tool: ${toolName}`,
          detail: JSON.stringify(input).slice(0, 240),
          changes: !READ_TOOLS.has(toolName),
          options,
          reply: finish,
        })
      })
      if (decision === 'allow')
        this.replyControl(requestId, { behavior: 'allow', updatedInput: input })
      else
        this.replyControl(requestId, { behavior: 'deny', message: 'User declined tool execution.' })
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

function claudeCommandArgs(): string[] {
  return [...CLAUDE_BASE_ARGS, ...claudeFeatureArgs()]
}

function claudeInitErrorText(error: unknown, stderr: string[]): string {
  return `${error instanceof Error ? error.message : String(error)}\n${stderr.join('\n')}`
}

export const claudeDriver: KernelDriver = {
  kernelId: 'claude',

  async listModels(executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }): Promise<KernelModelOption[]> {
    let lastError: unknown
    for (let attempt = 0; attempt < 4; attempt++) {
      let sessionRef: ClaudeDriverSession | undefined
      const transport = new JsonRpcTransport({
        file: executable.file,
        args: [...executable.prefixArgs, ...claudeCommandArgs()],
        cwd: opts.cwd,
        ...(executable.probeEnv ? { env: executable.probeEnv } : {}),
        onMessage: msg => sessionRef?.handleMessage(msg),
        onExit: err => sessionRef?.handleExit(err),
      })
      sessionRef = new ClaudeDriverSession(transport, randomUUID(), opts.cwd, [], 'workspace-write')
      try {
        return await sessionRef.probeModels(opts.signal)
      }
      catch (error) {
        lastError = error
        if (noteUnsupportedClaudeFlags(claudeInitErrorText(error, transport.stderrTail())))
          continue
        throw error
      }
      finally {
        await sessionRef.close()
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Claude model listing failed.'))
  },

  async openSession(
    executable: ResolvedExecutable,
    opts: DriverOpenOptions,
  ): Promise<KernelDriverSession> {
    const timing = opts as DriverOpenOptions & { resultGraceMs?: number, resultFallbackMs?: number }
    const spawnAttempt = async (
      extraArgs: readonly string[],
      flags: { resumed: boolean, forked: boolean, idConfirmed: boolean },
    ): Promise<KernelDriverSession> => {
      let lastError: unknown
      for (let attempt = 0; attempt < 4; attempt++) {
        const tempFiles: string[] = []
        const args = [
          ...executable.prefixArgs,
          ...CLAUDE_BASE_ARGS,
          ...claudeFeatureArgs(),
          '--permission-mode',
          permissionModeArg(opts.permissionMode),
          ...claudeSystemPromptArgs(opts.systemPrompt, tempFiles),
          ...claudeMcpArgs(opts.mcp),
          ...extraArgs,
        ]
        let sessionRef: ClaudeDriverSession | undefined
        const transport = new JsonRpcTransport({
          file: executable.file,
          args,
          cwd: opts.cwd,
          ...(executable.env ? { env: executable.env } : {}),
          onMessage: msg => sessionRef?.handleMessage(msg),
          onExit: err => sessionRef?.handleExit(err),
        })
        const sessionId = opts.resumeId ?? opts.forkFromId ?? randomUUID()
        sessionRef = new ClaudeDriverSession(transport, sessionId, opts.cwd, tempFiles, opts.permissionMode, {
          ...flags,
          ...(typeof timing.resultGraceMs === 'number' ? { resultGraceMs: timing.resultGraceMs } : {}),
          ...(typeof timing.resultFallbackMs === 'number' ? { resultFallbackMs: timing.resultFallbackMs } : {}),
          ...(opts.mcp?.name ? { mcpServerName: opts.mcp.name } : {}),
        })
        try {
          await sessionRef.initialize()
          return sessionRef
        }
        catch (error) {
          lastError = error
          const stderr = claudeInitErrorText(error, transport.stderrTail())
          await sessionRef.close()
          if (noteUnsupportedClaudeFlags(stderr))
            continue
          throw error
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
      if (!opts.resumeId && !opts.forkFromId)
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
