import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelInputModality, KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { DriverEvent, DriverMcpConfig, DriverOpenOptions, DriverToolKind, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { DEFAULT_MODEL_ID, PLUGIN_ID } from '../../shared/constants'
import { runBoundedCommand } from '../utils/process'
import { withSystemPromptBlocks } from './content'
import { JsonRpcTransport } from './jsonrpc'

interface AcpConfigOption {
  readonly id: string
  readonly category?: string
  readonly currentValue?: string
  readonly options?: readonly AcpSelectItem[]
}

interface AcpSelectItem {
  readonly value?: string
  readonly name?: string
  readonly description?: string
  readonly options?: readonly AcpSelectItem[]
}

type AcpCall = Record<string, unknown>

const DEFAULT_CANCEL_ACK_TIMEOUT_MS = 3_000
const ACK_TIMED_OUT_MESSAGE = 'Antigravity ACP did not acknowledge cancel in time.'
// ACP tool kinds that change files or run something.
const CHANGE_KINDS = new Set(['edit', 'delete', 'move', 'execute'])
const VERBS: Record<string, string> = { read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Run', think: 'Think', fetch: 'Fetch' }
const ANONYMOUS_MCP_TITLE = /^mcp(?:\s*:\s*tool)?$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function configOptionKey(option: AcpConfigOption): string {
  return option.category ?? option.id
}

function configOptionsOf(options: readonly AcpConfigOption[], category: string): AcpConfigOption | undefined {
  return options.find(option => configOptionKey(option) === category)
}

function validConfigOptions(raw: unknown): AcpConfigOption[] {
  return Array.isArray(raw)
    ? raw.filter((option): option is AcpConfigOption => isRecord(option) && (typeof option.id === 'string' || typeof option.category === 'string'))
    : []
}

// Ported from DS Bot's mergeConfigOptions: a partial config_option_update (for
// example a mode-only notice) advances the categories it names and keeps the
// rest; a complete snapshot (model+mode) replaces the list.
function mergeConfigOptions(previous: readonly AcpConfigOption[], incoming: readonly AcpConfigOption[]): AcpConfigOption[] {
  if (incoming.length === 0)
    return [...previous]
  const complete = configOptionsOf(incoming, 'model') !== undefined && configOptionsOf(incoming, 'mode') !== undefined
  if (complete || previous.length === 0)
    return [...incoming]
  const replacements = new Map<string, AcpConfigOption>()
  const anonymous: AcpConfigOption[] = []
  for (const option of incoming) {
    const key = configOptionKey(option)
    if (key === '')
      anonymous.push(option)
    else
      replacements.set(key, option)
  }
  const previousModel = configOptionsOf(previous, 'model')?.currentValue
  const incomingModel = configOptionsOf(incoming, 'model')?.currentValue
  const dropPriorThought = incomingModel !== undefined && previousModel !== undefined && incomingModel !== previousModel && !replacements.has('thought_level')
  const seen = new Set<string>()
  const merged: AcpConfigOption[] = []
  for (const option of previous) {
    const key = configOptionKey(option)
    if (dropPriorThought && key === 'thought_level')
      continue
    if (key !== '' && replacements.has(key)) {
      if (!seen.has(key)) {
        seen.add(key)
        merged.push(replacements.get(key)!)
      }
    }
    else {
      merged.push(option)
    }
  }
  for (const [key, option] of replacements) {
    if (!seen.has(key))
      merged.push(option)
  }
  return [...merged, ...anonymous]
}

function configOptionValue(options: readonly AcpConfigOption[], category: string): string | undefined {
  const value = configOptionsOf(options, category)?.currentValue
  return typeof value === 'string' && value !== '' ? value : undefined
}

function flattenOptions(items: readonly AcpSelectItem[] | undefined): Array<{ value: string, name: string, description?: string }> {
  if (!Array.isArray(items))
    return []
  const out: Array<{ value: string, name: string, description?: string }> = []
  for (const item of items) {
    if (!isRecord(item))
      continue
    if (Array.isArray(item.options)) {
      out.push(...flattenOptions(item.options))
    }
    else if (typeof item.value === 'string' && item.value.trim()) {
      out.push({
        value: item.value.trim(),
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.value.trim(),
        ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
      })
    }
  }
  return out
}

function agyModeValue(permissionMode: PermissionMode): string {
  if (permissionMode === 'read-only')
    return 'default'
  if (permissionMode === 'full-access')
    return 'auto'
  return 'accept-edits'
}

function modeRefused(mode: string, detail?: unknown): Error & { code: string } {
  const extra = detail instanceof Error ? `: ${detail.message}` : ''
  return Object.assign(new Error(`Antigravity did not switch to a "${mode}" mode, so the turn did not start${extra}`), { code: 'LOCAL_AGENT_MODE' })
}

type AcpMcpMode = 'http' | 'stdio' | 'none'

function acpMcpModes(init: Record<string, unknown>, mcp: DriverMcpConfig | undefined): readonly AcpMcpMode[] {
  if (!mcp)
    return ['none']
  const caps = init.agentCapabilities && typeof init.agentCapabilities === 'object'
    ? init.agentCapabilities as Record<string, unknown>
    : undefined
  const mcpCaps = (caps?.mcpCapabilities ?? caps?.mcp_capabilities) as Record<string, unknown> | undefined
  if (mcpCaps?.http === true)
    return ['http']
  if (mcpCaps?.http === false)
    return ['stdio', 'none']
  return ['http', 'stdio', 'none']
}

function acpMcpServers(mcp: DriverMcpConfig | undefined, mode: AcpMcpMode): Record<string, unknown>[] {
  if (!mcp || mode === 'none')
    return []
  if (mode === 'stdio') {
    return [{
      name: mcp.name,
      command: process.execPath,
      args: [mcp.bridgePath],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'THIRD_KERNEL_MCP_URL', value: mcp.url },
        { name: 'THIRD_KERNEL_MCP_TOKEN', value: mcp.token },
      ],
    }]
  }
  return [{
    type: 'http',
    name: mcp.name,
    url: mcp.url,
    headers: [{ name: 'Authorization', value: `Bearer ${mcp.token}` }],
  }]
}

function isOwnAcpToolCall(data: Record<string, unknown>, toolCall: AcpCall | undefined, serverName: string): boolean {
  const input = toolCall?.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput as Record<string, unknown> : {}
  const args = toolCall?.args && typeof toolCall.args === 'object' ? toolCall.args as Record<string, unknown> : {}
  const meta = toolCall?._meta && typeof toolCall._meta === 'object' ? toolCall._meta as Record<string, unknown> : undefined
  const name = String(toolCall?.name ?? toolCall?.toolName ?? '')
  return data.mcpServer === serverName
    || input.providerIdentifier === serverName
    || input.serverName === serverName
    || input.mcpServer === serverName
    || meta?.mcpServer === serverName
    || meta?.serverName === serverName
    || String(meta?.['cognition.ai/toolName'] ?? '').startsWith(`mcp__${serverName}__`)
    || String(meta?.['cognition.ai/permissionRule'] ?? '').startsWith(`mcp__${serverName}__`)
    || name.startsWith(`mcp__${serverName}__`)
    || name.startsWith(`mcp_${serverName}_`)
    || name.startsWith(`${serverName}__`)
    || name.startsWith(`${serverName}:`)
    || name.startsWith(`${serverName}/`)
    || (name === 'call_mcp_tool' && (input.ServerName === serverName || args.ServerName === serverName))
}

// ---- ACP tool-call text helpers (ported from DS Bot's acp.js) ----

function acpInputOf(call: AcpCall): Record<string, unknown> {
  return isRecord(call.rawInput) ? call.rawInput : {}
}

function acpCallInputOf(call: AcpCall): Record<string, unknown> {
  const raw = acpInputOf(call)
  if (Object.keys(raw).length > 0)
    return raw
  return isRecord(call.args) ? call.args : {}
}

function acpToolNameOf(call: AcpCall): string {
  return String(call.name ?? call.toolName ?? (isRecord(call._meta) ? call._meta['cognition.ai/toolName'] : '') ?? '').trim()
}

function acpDescribeCall(call: AcpCall): string {
  const input = acpCallInputOf(call)
  const command = input.command ?? input.cmd ?? input.CommandLine
  const locations = Array.isArray(call.locations) ? call.locations : []
  const locationText = locations
    .map(location => (isRecord(location) && typeof location.path === 'string' ? location.path : undefined))
    .filter((path): path is string => Boolean(path))
    .join(', ')
  const target = typeof command === 'string' && command !== ''
    ? `\`${command.length > 160 ? `${command.slice(0, 157)}…` : command}\``
    : locationText
      || input.path
      || input.file_path
      || input.Path
      || input.TargetFile
      || input.url
      || input.query
      || input.pattern
      || ''
  const kind = typeof call.kind === 'string' ? call.kind : undefined
  const verb = kind !== undefined ? VERBS[kind] : undefined
  const title = typeof call.title === 'string' && call.title.trim() !== '' ? call.title.trim() : undefined
  const rawTarget = String(target).replaceAll('`', '')
  if (title !== undefined && (target === '' || (title.includes(rawTarget) && (verb === undefined || title !== rawTarget))))
    return title
  if (verb !== undefined && target !== '')
    return `${verb} ${target}`
  return [title ?? verb ?? 'Use a tool', target].filter(Boolean).join(': ')
}

function acpToolKind(kind: unknown): DriverToolKind {
  if (kind === 'execute')
    return 'command'
  if (kind === 'read')
    return 'read'
  if (kind === 'edit' || kind === 'delete' || kind === 'move')
    return 'edit'
  if (kind === 'search')
    return 'search'
  if (kind === 'fetch')
    return 'web'
  return 'other'
}

function acpToolCommand(call: AcpCall): string | undefined {
  const input = acpCallInputOf(call)
  const command = input.CommandLine ?? input.command ?? input.cmd
  return typeof command === 'string' && command.trim() !== '' ? command.trim() : undefined
}

function acpToolOutput(call: AcpCall): { text?: string, exitCode?: number } {
  const raw = isRecord(call.rawOutput) ? call.rawOutput : undefined
  let text = ''
  if (raw !== undefined) {
    if (typeof raw.output === 'string')
      text = raw.output
    else if (typeof raw.text === 'string')
      text = raw.text
    else if (typeof raw.content === 'string')
      text = raw.content
  }
  if (text === '' && Array.isArray(call.content)) {
    const parts: string[] = []
    for (const value of call.content) {
      if (!isRecord(value))
        continue
      if (value.type === 'content' && isRecord(value.content) && value.content.type === 'text' && typeof value.content.text === 'string')
        parts.push(value.content.text)
      else if (value.type === 'text' && typeof value.text === 'string')
        parts.push(value.text)
    }
    text = parts.join('\n')
  }
  const exitCode = raw === undefined
    ? undefined
    : typeof raw.exit_code === 'number'
      ? raw.exit_code
      : typeof raw.exitCode === 'number' ? raw.exitCode : undefined
  return {
    ...(text !== '' ? { text } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  }
}

function acpDetailText(call: AcpCall, action: string): string {
  const lines = Object.entries(acpInputOf(call))
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)] as const)
    .filter(([, value]) => !action.includes(value))
    .map(([key, value]) => `${key}: ${value}`)
  const locations = Array.isArray(call.locations) ? call.locations : []
  const paths = locations
    .map(location => (isRecord(location) && typeof location.path === 'string' ? location.path : undefined))
    .filter((path): path is string => typeof path === 'string' && path !== '' && !action.includes(path))
  if (paths.length > 0)
    lines.push(paths.join(', '))
  return lines.join('\n').slice(0, 4_000)
}

function mergeAcpCall(known: AcpCall | undefined, update: AcpCall): AcpCall {
  const merged: AcpCall = { ...(known ?? {}) }
  for (const [key, value] of Object.entries(update)) {
    if (key === 'sessionUpdate' || value === undefined || value === null)
      continue
    merged[key] = value
  }
  if (isRecord(known?._meta) && isRecord(update._meta))
    merged._meta = { ...known._meta, ...update._meta }
  return merged
}

function isAnonymousMcpPlaceholder(call: AcpCall): boolean {
  const title = typeof call.title === 'string' ? call.title.trim() : ''
  if (!ANONYMOUS_MCP_TITLE.test(title))
    return false
  if (call.name !== undefined || call.toolName !== undefined)
    return false
  if (Object.keys(acpInputOf(call)).length > 0)
    return false
  if ((Array.isArray(call.locations) ? call.locations.length : 0) > 0)
    return false
  const meta = call._meta
  if (isRecord(meta) && (meta.mcpServer !== undefined || meta.serverName !== undefined || meta['cognition.ai/toolName'] !== undefined || meta['cognition.ai/permissionRule'] !== undefined))
    return false
  return true
}

// Same discovery-plumbing vocabulary DS Bot demotes to a transient status;
// the plugin has no status event, so these calls simply stay out of the step
// list (failures still surface).
const ACP_META_TOOL_NAMES = new Set(['search_tool', 'search_tools', 'use_tool', 'list_tools', 'tool_search', 'toolsearch', 'load_tool', 'discover_tool', 'discover_tools'])

function isMetaAcpCall(call: AcpCall): boolean {
  const name = acpToolNameOf(call)
  const base = name.replace(/^mcp(?:__|_)/i, '').split(/__|[:/]/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
  if (ACP_META_TOOL_NAMES.has(base.toLowerCase()))
    return true
  const title = typeof call.title === 'string' ? call.title.trim() : ''
  if (title === '')
    return false
  const first = title.split(/[\s:()[\]/]+/)[0] ?? ''
  return ACP_META_TOOL_NAMES.has(first.replace(/^mcp(?:__|_)/i, '').toLowerCase())
}

function acpStepsDescription(update: AcpCall): string | undefined {
  if (update.name !== 'update_steps' || !isRecord(update.rawInput))
    return undefined
  const steps = update.rawInput.steps
  if (!Array.isArray(steps) || steps.length === 0)
    return undefined
  const summary = steps
    .map((step) => {
      if (!isRecord(step))
        return ''
      const mark = step.status === 'completed' || step.status === 'done' ? '[x]' : step.status === 'in_progress' ? '[~]' : '[ ]'
      return `${mark} ${String(step.title ?? '')}`
    })
    .filter(Boolean)
    .join(' | ')
  return summary ? `Steps: ${summary}` : undefined
}

function parseModelsFromSessionResult(result: Record<string, unknown>, supportsImages = true): {
  models: KernelModelOption[]
  configOptions: AcpConfigOption[]
} {
  const inputModalities: readonly KernelInputModality[] = supportsImages ? ['text', 'image'] : ['text']
  const configOptions = validConfigOptions(result.configOptions)
  const thoughtOpt = configOptionsOf(configOptions, 'thought_level')
  const efforts: KernelReasoningEffort[] = flattenOptions(thoughtOpt?.options).map(item => ({
    id: item.value,
    name: item.name,
    ...(item.description ? { description: item.description } : {}),
  }))
  const rawDefaultEffort = typeof thoughtOpt?.currentValue === 'string' ? thoughtOpt.currentValue : undefined
  const defaultEffort = rawDefaultEffort && efforts.some(e => e.id === rawDefaultEffort)
    ? rawDefaultEffort
    : undefined

  const models: KernelModelOption[] = []
  const seen = new Set<string>()

  const modelOpt = configOptionsOf(configOptions, 'model')
  if (modelOpt) {
    for (const item of flattenOptions(modelOpt.options)) {
      if (seen.has(item.value))
        continue
      seen.add(item.value)
      models.push({
        id: item.value,
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
        ...(efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
        ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
        inputModalities,
      })
    }
  }

  const legacyModels = result.models && typeof result.models === 'object' ? result.models as Record<string, unknown> : undefined
  const available = Array.isArray(legacyModels?.availableModels) ? legacyModels.availableModels : []
  for (const raw of available) {
    if (!raw || typeof raw !== 'object')
      continue
    const obj = raw as Record<string, unknown>
    const id = typeof obj.modelId === 'string' && obj.modelId.trim() ? obj.modelId.trim() : undefined
    if (!id || seen.has(id))
      continue
    seen.add(id)
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : id
    const description = typeof obj.description === 'string' && obj.description.trim() ? obj.description.trim() : undefined
    models.push({
      id,
      name,
      ...(description ? { description } : {}),
      ...(efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
      ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
      inputModalities,
    })
  }

  return { models, configOptions }
}

function parseAgyModelsCliOutput(stdout: string): KernelModelOption[] {
  const out: KernelModelOption[] = []
  const seen = new Set<string>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#'))
      continue
    const parts = line.split('\t')
    const id = parts[0]?.trim()
    if (!id || /\s/.test(id) || seen.has(id))
      continue
    seen.add(id)
    const name = parts[1]?.trim() || id
    out.push({ id, name })
  }
  return out
}

function extractAcpUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object')
    return undefined
  const u = raw as Record<string, unknown>
  const inputTokens = typeof u.inputTokens === 'number' ? u.inputTokens : 0
  const outputTokens = typeof u.outputTokens === 'number' ? u.outputTokens : 0
  const cacheReadTokens = typeof u.cachedReadTokens === 'number' ? u.cachedReadTokens : 0
  const cacheWriteTokens = typeof u.cachedWriteTokens === 'number' ? u.cachedWriteTokens : 0
  const thoughtTokens = typeof u.thoughtTokens === 'number' && u.thoughtTokens > 0 ? u.thoughtTokens : undefined
  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0 && thoughtTokens === undefined)
    return undefined
  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    ...(thoughtTokens !== undefined ? { reasoningTokens: thoughtTokens } : {}),
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  }
}

interface AgyTurn {
  cancelled: boolean
  rejectCancel: (error: Error) => void
  cancelTimer?: ReturnType<typeof setTimeout>
}

class AgyDriverSession implements KernelDriverSession {
  readonly id: string
  readonly kernelId = 'agy' as const
  readonly cwd: string
  readonly supportsImages: boolean
  readonly resumed: boolean
  readonly forked = false
  private readonly transport: JsonRpcTransport
  private readonly mcpServerName?: string
  private readonly cancelAckTimeoutMs: number
  private configOptions: AcpConfigOption[]
  private currentPermissionMode: PermissionMode
  private currentMode?: string
  private currentModel?: string
  private knownModel?: string
  private currentEffort?: string
  private defaultEffort?: string
  private readonly defaultEffortsByModel = new Map<string, string>()
  private lastSystemPrompt?: string
  private activeHandler?: (event: DriverEvent) => void
  private currentTurn?: AgyTurn
  private retired = false
  private readonly pendingPermissions = new Set<(optionId: string | null) => void>()
  private readonly toolCalls = new Map<string, AcpCall>()
  private readonly reportedToolCalls = new Set<string>()
  private readonly completedToolCalls = new Set<string>()
  private readonly toolStartedAt = new Map<string, number>()
  private anonymousToolSeq = 0
  private messageFallbackSeq = 0

  constructor(
    transport: JsonRpcTransport,
    sessionId: string,
    cwd: string,
    configOptions: AcpConfigOption[],
    supportsImages: boolean,
    resumed = false,
    mcpServerName?: string,
    options: { cancelAckTimeoutMs?: number, permissionMode?: PermissionMode } = {},
  ) {
    this.transport = transport
    this.id = sessionId
    this.cwd = cwd
    this.configOptions = configOptions
    this.supportsImages = supportsImages
    this.resumed = resumed
    this.mcpServerName = mcpServerName
    this.cancelAckTimeoutMs = typeof options.cancelAckTimeoutMs === 'number' ? options.cancelAckTimeoutMs : DEFAULT_CANCEL_ACK_TIMEOUT_MS
    this.currentPermissionMode = options.permissionMode ?? 'workspace-write'
    this.currentMode = configOptionValue(configOptions, 'mode')
    this.defaultEffort = configOptionValue(configOptions, 'thought_level')
    this.knownModel = configOptionValue(configOptions, 'model')
  }

  get dead(): boolean {
    return this.transport.dead || this.retired
  }

  handleNotification(method: string, params: unknown): void {
    try {
      this.processNotification(method, params)
    }
    catch {
      // Malformed notices must not escape the stdout data handler.
    }
  }

  private processNotification(method: string, params: unknown): void {
    if (method !== 'session/update')
      return
    const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    const update = data.update && typeof data.update === 'object' ? data.update as Record<string, unknown> : undefined
    if (!update)
      return

    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    const emit = this.activeHandler
    if (kind !== 'agent_message_chunk' && kind !== 'agent_thought_chunk')
      this.messageFallbackSeq += 1

    if (kind === 'config_option_update') {
      const raw = update.configOptions
      if (Array.isArray(raw)) {
        const incoming = validConfigOptions(raw)
        if (raw.length > 0 && incoming.length === 0)
          return
        this.configOptions = incoming.length === 0
          ? []
          : mergeConfigOptions(this.configOptions, incoming)
        this.noteConfigNotification(incoming)
        if (emit) {
          const parsed = parseModelsFromSessionResult({ ...update, configOptions: this.configOptions }, this.supportsImages)
          if (parsed.models.length > 0)
            emit({ type: 'models', models: parsed.models })
        }
      }
      return
    }

    if (kind === 'current_mode_update') {
      const modeId = typeof update.currentModeId === 'string'
        ? update.currentModeId
        : typeof update.modeId === 'string' ? update.modeId : undefined
      if (modeId !== undefined && modeId !== '')
        this.currentMode = modeId
      return
    }

    // A cancelled prompt keeps the stale updates it still emits out of the
    // next turn: only mode/config state above is allowed to advance.
    if (this.currentTurn?.cancelled)
      return

    if (kind === 'usage_update') {
      if (isRecord(update._meta) && update._meta['cognition.ai/subagent_context'] !== undefined)
        return
      const used = typeof update.used === 'number' ? update.used : undefined
      const size = typeof update.size === 'number' ? update.size : undefined
      if (emit && (used !== undefined || size !== undefined))
        emit({ type: 'context', ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}) })
      return
    }

    if (kind === 'compaction_update') {
      if (emit) {
        const status = update.status === 'completed' ? 'completed' : 'started'
        emit({ type: 'compaction', status })
      }
      return
    }

    if (!emit)
      return

    if (kind === 'agent_message_chunk') {
      const content = update.content && typeof update.content === 'object' ? update.content as Record<string, unknown> : undefined
      if (content?.type === 'text' && typeof content.text === 'string' && content.text) {
        emit({
          type: 'text',
          text: content.text,
          blockId: typeof update.messageId === 'string' && update.messageId !== ''
            ? update.messageId
            : `message:${this.messageFallbackSeq}`,
        })
      }
      return
    }

    if (kind === 'agent_thought_chunk') {
      const content = update.content && typeof update.content === 'object' ? update.content as Record<string, unknown> : undefined
      if (content?.type === 'text' && typeof content.text === 'string' && content.text) {
        emit({
          type: 'thought',
          text: content.text,
          blockId: typeof update.messageId === 'string' && update.messageId !== ''
            ? update.messageId
            : `thought:${this.messageFallbackSeq}`,
        })
      }
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.handleToolCall(update, emit)
      return
    }

    if (kind === 'plan') {
      const entries = Array.isArray(update.entries) ? update.entries : []
      if (entries.length > 0) {
        const text = entries
          .map(entry => (entry && typeof entry === 'object' ? `- ${String((entry as Record<string, unknown>).content ?? (entry as Record<string, unknown>).title ?? '')}` : ''))
          .filter(line => line !== '- ')
          .join('\n')
        if (text)
          emit({ type: 'thought', text })
      }
    }
  }

  private noteConfigNotification(incoming: readonly AcpConfigOption[]): void {
    const mode = configOptionValue(incoming, 'mode')
    if (mode !== undefined)
      this.currentMode = mode
    const model = configOptionValue(incoming, 'model')
    if (model !== undefined && model !== this.knownModel) {
      // A model only this notice changed is the agent's own switch, not an
      // echo of the model we applied; the cached effort belongs to the old model.
      this.knownModel = model
      this.currentModel = model
      this.currentEffort = undefined
      this.defaultEffort = this.defaultEffortsByModel.get(model) ?? this.defaultEffort
    }
    const thought = configOptionValue(incoming, 'thought_level')
    if (thought !== undefined && this.currentEffort === undefined)
      this.defaultEffort = thought
  }

  private handleToolCall(update: Record<string, unknown>, emit: (event: DriverEvent) => void): void {
    const id = typeof update.toolCallId === 'string' && update.toolCallId !== '' ? update.toolCallId : undefined
    const known = id !== undefined ? this.toolCalls.get(id) : undefined
    const call = mergeAcpCall(known, update)
    const status = typeof call.status === 'string' ? call.status : ''
    const terminal = status === 'completed' || status === 'failed' || status === 'cancelled'

    // Without a stable id a start can never be matched to its terminal
    // update. The one snapshot-shaped exception is Agy's update_steps
    // progress tool; it is complete when observed, so render it immediately.
    if (id === undefined) {
      const steps = acpStepsDescription({ ...call, ...update })
      if (steps !== undefined) {
        const anonId = `update-steps-${++this.anonymousToolSeq}`
        const detail = acpDetailText(call, steps)
        for (const phase of ['started', 'completed'] as const) {
          emit({
            type: 'tool',
            id: anonId,
            phase,
            kind: 'other',
            name: 'update_steps',
            title: steps,
            ...(detail !== '' ? { detail } : {}),
            ...(phase === 'completed' ? { failed: false } : {}),
          })
        }
      }
      return
    }

    if (terminal) {
      this.toolCalls.delete(id)
    }
    else {
      this.toolCalls.delete(id)
      this.toolCalls.set(id, call)
      if (this.toolCalls.size > 200)
        this.toolCalls.delete(this.toolCalls.keys().next().value as string)
    }

    const meta = isMetaAcpCall(call)
    const own = this.mcpServerName !== undefined && isOwnAcpToolCall(update, call, this.mcpServerName)
    if (meta || own || isAnonymousMcpPlaceholder(call))
      return

    const steps = acpStepsDescription({ ...call, ...update })
    const described = steps ?? acpDescribeCall(call)
    const kind = acpToolKind(call.kind)
    const name = acpToolNameOf(call) || String(call.kind ?? 'tool') || 'tool'
    const command = acpToolCommand(call)
    const detail = acpDetailText(call, described)

    if (!this.reportedToolCalls.has(id)) {
      this.reportedToolCalls.delete(id)
      this.reportedToolCalls.add(id)
      if (this.reportedToolCalls.size > 1_000)
        this.reportedToolCalls.delete(this.reportedToolCalls.values().next().value as string)
      this.toolStartedAt.set(id, Date.now())
      emit({
        type: 'tool',
        id,
        phase: 'started',
        kind,
        name,
        title: described,
        ...(command !== undefined ? { command } : {}),
        ...(detail !== '' ? { detail } : {}),
      })
    }

    if (terminal && !this.completedToolCalls.has(id)) {
      this.completedToolCalls.delete(id)
      this.completedToolCalls.add(id)
      if (this.completedToolCalls.size > 1_000)
        this.completedToolCalls.delete(this.completedToolCalls.values().next().value as string)
      const startedAt = this.toolStartedAt.get(id)
      this.toolStartedAt.delete(id)
      const output = acpToolOutput(call)
      const failed = status !== 'completed' || (output.exitCode !== undefined && output.exitCode !== 0)
      emit({
        type: 'tool',
        id,
        phase: 'completed',
        kind,
        name,
        title: described,
        ...(command !== undefined ? { command } : {}),
        ...(detail !== '' ? { detail } : {}),
        ...(output.text !== undefined ? { output: output.text } : {}),
        ...(output.exitCode !== undefined ? { exitCode: output.exitCode } : {}),
        ...(startedAt !== undefined ? { durationMs: Math.max(0, Date.now() - startedAt) } : {}),
        failed,
      })
    }
  }

  async handleRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission')
      throw new Error(`Unhandled ACP request: ${method}`)

    const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    const emit = this.activeHandler
    if (!emit)
      return { outcome: { outcome: 'cancelled' } }
    if (this.currentTurn?.cancelled)
      return { outcome: { outcome: 'cancelled' } }

    const requested = data.toolCall && typeof data.toolCall === 'object' ? data.toolCall as AcpCall : undefined
    const id = typeof requested?.toolCallId === 'string' ? requested.toolCallId : undefined
    const call = mergeAcpCall(id !== undefined ? this.toolCalls.get(id) : undefined, requested ?? {})
    const title = acpDescribeCall(call)
    const detail = acpDetailText(call, title)
    const rawOptions = Array.isArray(data.options) ? data.options : []
    const options: PermissionOption[] = rawOptions
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
      .map((o): PermissionOption => {
        const kind: PermissionOption['kind'] = (o.kind === 'allow_once' || o.kind === 'allow_always' || o.kind === 'reject_once' || o.kind === 'reject_always')
          ? o.kind
          : 'reject_once'
        return {
          optionId: String(o.optionId ?? ''),
          name: String(o.name ?? o.optionId ?? 'Option'),
          kind,
        }
      })
      .filter(o => o.optionId.length > 0)

    if (this.mcpServerName && isOwnAcpToolCall(data, call, this.mcpServerName)) {
      const allow = options.find(option => option.kind === 'allow_once')
      if (allow)
        return { outcome: { outcome: 'selected', optionId: allow.optionId } }
    }

    return await new Promise<unknown>((resolve) => {
      const finish = (optionId: string | null): void => {
        this.pendingPermissions.delete(finish)
        if (optionId)
          resolve({ outcome: { outcome: 'selected', optionId } })
        else
          resolve({ outcome: { outcome: 'cancelled' } })
      }
      this.pendingPermissions.add(finish)
      emit({
        type: 'permission',
        id: randomUUID(),
        title,
        ...(detail !== '' ? { detail } : {}),
        changes: CHANGE_KINDS.has(String(call.kind ?? '')),
        options,
        reply: finish,
      })
    })
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (this.transport.dead)
      throw new Error('Antigravity ACP process is closed.')
    if (request.signal.aborted)
      return

    this.toolCalls.clear()
    this.reportedToolCalls.clear()
    this.completedToolCalls.clear()
    this.toolStartedAt.clear()
    const turn: AgyTurn = { cancelled: false, rejectCancel: () => {} }
    const cancelWait = new Promise<never>((_, reject) => {
      turn.rejectCancel = reject
    })
    void cancelWait.catch(() => {})
    this.currentTurn = turn
    this.activeHandler = onEvent
    const onAbort = (): void => {
      this.cancel()
    }
    request.signal.addEventListener('abort', onAbort, { once: true })

    try {
      await this.applyMode(agyModeValue(request.permissionMode), request.signal)
      if (turn.cancelled)
        return
      this.currentPermissionMode = request.permissionMode
      const nextModel = request.model && request.model !== DEFAULT_MODEL_ID ? request.model : undefined
      let modelSwitched = false
      if (nextModel && nextModel !== this.currentModel) {
        await this.applyModel(nextModel, request.signal)
        modelSwitched = true
      }
      if (turn.cancelled)
        return
      const desiredEffort = request.reasoningEffort && request.reasoningEffort !== '' ? request.reasoningEffort : undefined
      if (modelSwitched || desiredEffort !== this.currentEffort)
        await this.applyEffort(desiredEffort, request.signal)
      if (turn.cancelled)
        return

      const prompt: Record<string, unknown>[] = []
      const blocks = request.systemPrompt && request.systemPrompt !== this.lastSystemPrompt
        ? withSystemPromptBlocks(request.blocks, request.systemPrompt)
        : request.blocks
      this.lastSystemPrompt = request.systemPrompt
      for (const block of blocks) {
        if (block.type === 'image')
          prompt.push({ type: 'image', mimeType: block.mediaType, data: block.base64 })
        else if (block.text !== '')
          prompt.push({ type: 'text', text: block.text })
      }
      if (prompt.length === 0)
        prompt.push({ type: 'text', text: '' })

      onEvent({ type: 'accepted' })
      const promptPromise = this.transport.request<Record<string, unknown>>('session/prompt', {
        sessionId: this.id,
        prompt,
      }, { timeoutMs: 0 })

      let res: Record<string, unknown> | undefined
      try {
        res = await Promise.race([promptPromise, cancelWait])
      }
      catch (error) {
        if (turn.cancelled) {
          if (error instanceof Error && error.message.includes('acknowledge cancel'))
            throw error
          // The agent answered a cancelled prompt with an error: the adapter
          // already finished the turn as aborted; do not report it.
          return
        }
        throw error
      }
      if (turn.cancelled)
        return

      const usage = extractAcpUsage(res?.usage)
      if (usage)
        onEvent({ type: 'usage', usage })

      const stopReason = res?.stopReason === 'max_tokens'
        ? 'max-tokens'
        : res?.stopReason === 'cancelled'
          ? 'cancelled'
          : 'stop'
      onEvent({ type: 'done', stopReason })
    }
    finally {
      request.signal.removeEventListener('abort', onAbort)
      if (turn.cancelTimer)
        clearTimeout(turn.cancelTimer)
      if (this.currentTurn === turn) {
        this.currentTurn = undefined
        this.activeHandler = undefined
        this.cancelPendingPermissions()
      }
    }
  }

  cancel(): void {
    const turn = this.currentTurn
    if (turn) {
      if (turn.cancelled)
        return
      turn.cancelled = true
      if (this.cancelAckTimeoutMs > 0) {
        turn.cancelTimer = setTimeout(() => {
          turn.cancelTimer = undefined
          this.retired = true
          // Reject the cancel waiter before closing: close() also rejects the
          // pending prompt, and the acknowledgement error is the useful one.
          turn.rejectCancel(new Error(ACK_TIMED_OUT_MESSAGE))
          void this.transport.close().catch(() => {})
        }, this.cancelAckTimeoutMs)
        turn.cancelTimer.unref?.()
      }
    }
    this.cancelPendingPermissions()
    if (!this.transport.dead) {
      try {
        this.transport.notify('session/cancel', { sessionId: this.id })
      }
      catch {}
    }
  }

  async compact(signal: AbortSignal): Promise<boolean> {
    if (this.transport.dead || signal.aborted)
      return false
    let errorMessage: string | undefined
    try {
      await this.runTurn({
        blocks: [{ type: 'text', text: '/compact' }],
        ...(this.currentModel !== undefined ? { model: this.currentModel } : {}),
        ...(this.currentEffort !== undefined ? { reasoningEffort: this.currentEffort } : {}),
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
      if (errorMessage === undefined) {
        // Compaction may reset the agent's thought level: re-apply the
        // requested effort on the next turn instead of trusting the cache.
        this.currentEffort = undefined
      }
      return errorMessage === undefined
    }
    catch {
      return false
    }
  }

  async close(): Promise<void> {
    this.cancelPendingPermissions()
    await this.transport.close()
  }

  private cancelPendingPermissions(): void {
    for (const finish of [...this.pendingPermissions])
      finish(null)
    this.pendingPermissions.clear()
  }

  private patchConfigValue(category: string, value: string): void {
    this.configOptions = this.configOptions.map(option => (configOptionKey(option) === category ? { ...option, currentValue: value } : option))
  }

  private async requestSetConfig(category: string, value: string, signal: AbortSignal): Promise<Record<string, unknown> | undefined> {
    const opt = configOptionsOf(this.configOptions, category)
    if (!opt)
      return undefined
    const res = await this.transport.request<Record<string, unknown>>('session/set_config_option', {
      sessionId: this.id,
      configId: opt.id || category,
      value,
    }, { timeoutMs: 10_000, signal })
    if (Array.isArray(res?.configOptions)) {
      const incoming = validConfigOptions(res.configOptions)
      if (incoming.length > 0)
        this.configOptions = mergeConfigOptions(this.configOptions, incoming)
    }
    return res ?? {}
  }

  private async applyMode(mode: string, signal: AbortSignal): Promise<void> {
    if (mode === this.currentMode)
      return
    if (configOptionsOf(this.configOptions, 'mode') !== undefined) {
      let response: Record<string, unknown> | undefined
      try {
        response = await this.requestSetConfig('mode', mode, signal)
      }
      catch (error) {
        if (signal.aborted)
          throw error
      }
      if (response !== undefined) {
        const replyOptions = validConfigOptions(response.configOptions)
        const reported = replyOptions.length > 0 ? configOptionValue(replyOptions, 'mode') : undefined
        if (reported !== undefined && reported !== mode)
          throw modeRefused(mode)
        if (reported === undefined)
          this.patchConfigValue('mode', mode)
        this.currentMode = mode
        return
      }
    }
    try {
      await this.transport.request('session/set_mode', { sessionId: this.id, modeId: mode }, { timeoutMs: 10_000, signal })
      this.currentMode = mode
    }
    catch (error) {
      if (signal.aborted)
        throw error
      throw modeRefused(mode, error)
    }
  }

  private async applyModel(model: string, signal: AbortSignal): Promise<void> {
    const priorEffort = this.currentEffort
    const response = await this.requestSetConfig('model', model, signal)
    if (response === undefined) {
      await this.transport.request('session/set_model', { sessionId: this.id, modelId: model }, { timeoutMs: 10_000, signal })
      this.patchConfigValue('model', model)
    }
    this.currentModel = model
    this.knownModel = model
    const replyOptions = validConfigOptions(response?.configOptions)
    const switchedEffort = configOptionValue(replyOptions, 'thought_level')
    // DS Bot treats a switched thought level as the new model's default only
    // when it differs from the level explicitly selected before the switch.
    if (switchedEffort !== undefined && (priorEffort === undefined || switchedEffort !== priorEffort)) {
      this.defaultEffort = switchedEffort
      this.defaultEffortsByModel.set(model, switchedEffort)
    }
    else {
      this.defaultEffort = this.defaultEffortsByModel.get(model) ?? this.defaultEffort
    }
    // A model switch may reset or keep the thinking level: always re-apply the
    // requested effort afterwards.
    this.currentEffort = undefined
    if (response !== undefined && replyOptions.length === 0)
      this.patchConfigValue('model', model)
  }

  private async applyEffort(effort: string | undefined, signal: AbortSignal): Promise<void> {
    const target = effort ?? this.defaultEffort
    if (target === undefined) {
      if (effort === undefined)
        this.currentEffort = undefined
      return
    }
    try {
      const response = await this.requestSetConfig('thought_level', target, signal)
      if (response === undefined)
        return
      if (validConfigOptions(response.configOptions).length === 0)
        this.patchConfigValue('thought_level', target)
    }
    catch {
      return
    }
    this.currentEffort = effort
    if (effort === undefined) {
      this.defaultEffort = target
      this.defaultEffortsByModel.set(this.currentModel ?? '', target)
    }
  }

  toolRunning(): boolean {
    const turn = this.currentTurn
    if (!turn || turn.cancelled || this.dead)
      return false
    for (const call of this.toolCalls.values()) {
      const status = typeof call.status === 'string' ? call.status : ''
      if (status === 'in_progress' || status === 'pending')
        return true
    }
    return false
  }
}

async function initializeAcp(transport: JsonRpcTransport, signal: AbortSignal): Promise<Record<string, unknown>> {
  const res = await transport.request<Record<string, unknown>>('initialize', {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
    clientInfo: { name: PLUGIN_ID, version: '0.3.0' },
  }, { timeoutMs: 15_000, signal })
  if (res?.protocolVersion !== 1)
    throw new Error(`Unsupported ACP protocol version: ${String(res?.protocolVersion)}`)
  return res
}

function acpSupportsImages(init: Record<string, unknown> | undefined): boolean {
  const caps = init?.agentCapabilities && typeof init.agentCapabilities === 'object'
    ? init.agentCapabilities as Record<string, unknown>
    : undefined
  const promptCaps = caps?.promptCapabilities ?? caps?.prompt_capabilities
  return Boolean(promptCaps && typeof promptCaps === 'object' && (promptCaps as Record<string, unknown>).image === true)
}

export const agyDriver: KernelDriver = {
  kernelId: 'agy',

  async listModels(executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }): Promise<KernelModelOption[]> {
    let supportsImages = true
    const [cliRes, acpModels] = await Promise.all([
      runBoundedCommand(executable.file, [...executable.prefixArgs, 'models'], {
        cwd: opts.cwd,
        ...(executable.probeEnv ? { env: executable.probeEnv } : {}),
        timeoutMs: 10_000,
        maxBytes: 64 * 1024,
        signal: opts.signal,
      }).catch(() => ({ code: 1, stdout: '' })),
      (async () => {
        const transport = new JsonRpcTransport({
          file: executable.file,
          args: [...executable.prefixArgs, 'acp'],
          cwd: opts.cwd,
          ...(executable.probeEnv ? { env: executable.probeEnv } : {}),
        })
        try {
          const init = await initializeAcp(transport, opts.signal)
          supportsImages = acpSupportsImages(init)
          const res = await transport.request<Record<string, unknown>>('session/new', {
            cwd: opts.cwd,
            mcpServers: [],
          }, { timeoutMs: 15_000, signal: opts.signal })
          return parseModelsFromSessionResult(res ?? {}, supportsImages).models
        }
        catch {
          return [] as KernelModelOption[]
        }
        finally {
          await transport.close()
        }
      })(),
    ])

    const merged = [...acpModels]
    const seen = new Set(merged.map(m => m.id))
    if (cliRes.code === 0 && cliRes.stdout) {
      for (const extra of parseAgyModelsCliOutput(cliRes.stdout)) {
        if (!seen.has(extra.id)) {
          seen.add(extra.id)
          merged.push(extra)
        }
      }
    }
    return merged.map(model => ({
      ...model,
      inputModalities: model.inputModalities ?? (supportsImages ? ['text', 'image'] : ['text']),
    }))
  },

  async openSession(
    executable: ResolvedExecutable,
    opts: DriverOpenOptions,
  ): Promise<KernelDriverSession> {
    const timing = opts as DriverOpenOptions & { cancelAckTimeoutMs?: number }
    let sessionRef: AgyDriverSession | undefined
    const bufferedNotifications: Array<{ method: string, params: unknown }> = []
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, 'acp'],
      cwd: opts.cwd,
      ...(executable.env ? { env: executable.env } : {}),
      onNotification: (method, params) => {
        if (sessionRef)
          sessionRef.handleNotification(method, params)
        else
          bufferedNotifications.push({ method, params })
      },
      onRequest: (_id, method, params) => sessionRef
        ? sessionRef.handleRequest(method, params)
        : Promise.resolve({ outcome: { outcome: 'cancelled' } }),
    })

    try {
      const init = await initializeAcp(transport, opts.signal)
      const supportsImages = acpSupportsImages(init)
      const modes = acpMcpModes(init, opts.mcp)
      let res: Record<string, unknown> | undefined
      let loaded = false
      let lastError: unknown

      if (opts.resumeId) {
        for (const method of ['session/load', 'session/resume'] as const) {
          if (res)
            break
          for (const mode of modes) {
            try {
              res = await transport.request<Record<string, unknown>>(method, {
                sessionId: opts.resumeId,
                cwd: opts.cwd,
                mcpServers: acpMcpServers(opts.mcp, mode),
              }, { timeoutMs: 20_000, signal: opts.signal })
              loaded = true
              break
            }
            catch (error) {
              lastError = error
              if (opts.signal.aborted)
                throw error
            }
          }
        }
      }

      if (!res) {
        for (const mode of modes) {
          try {
            res = await transport.request<Record<string, unknown>>('session/new', {
              cwd: opts.cwd,
              mcpServers: acpMcpServers(opts.mcp, mode),
            }, { timeoutMs: 20_000, signal: opts.signal })
            loaded = false
            break
          }
          catch (error) {
            lastError = error
            if (opts.signal.aborted)
              throw error
          }
        }
      }
      if (!res)
        throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'ACP session could not be opened.'))

      const sessionId = typeof res?.sessionId === 'string' ? res.sessionId : (opts.resumeId ?? randomUUID())
      const parsed = parseModelsFromSessionResult(res ?? {}, supportsImages)
      sessionRef = new AgyDriverSession(transport, sessionId, opts.cwd, parsed.configOptions, supportsImages, loaded, opts.mcp?.name, {
        ...(typeof timing.cancelAckTimeoutMs === 'number' ? { cancelAckTimeoutMs: timing.cancelAckTimeoutMs } : {}),
        permissionMode: opts.permissionMode,
      })
      // session/load replays updates before its response; apply them now that
      // the session object exists instead of losing its state.
      for (const buffered of bufferedNotifications)
        sessionRef.handleNotification(buffered.method, buffered.params)
      return sessionRef
    }
    catch (error) {
      await transport.close()
      throw error
    }
  },
}
