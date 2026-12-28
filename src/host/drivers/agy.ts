import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelInputModality, KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { DriverContextWindowQuery, DriverEvent, DriverMcpConfig, DriverOpenOptions, DriverQuestionItem, DriverToolKind, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util'
import { DEFAULT_MODEL_ID, PLUGIN_ID } from '../../shared/constants'
import { activityDiagnostic, displayFilePath } from '../utils/activity-diagnostic'
import { isNetworkError } from '../utils/network'
import { runBoundedCommand } from '../utils/process'
import { effectiveAgyContextWindow, readContextWindow, resolveAgyContextWindow, validContextWindow } from './agy-context'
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
  // A currentValue-only delta is not a replacement catalog. Keep the
  // selector's choices, but never move one model's tiers to a different one.
  const priorModel = configOptionsOf(previous, 'model')
  const nextModel = configOptionsOf(incoming, 'model')
  if (nextModel && nextModel.options === undefined && priorModel?.options) {
    incoming = incoming.map(option => option === nextModel ? { ...option, options: priorModel.options } : option)
  }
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

function acpChunkText(content: unknown): string {
  const blocks = Array.isArray(content) ? content : [content]
  return blocks.map(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : '').join('')
}

function flattenOptions(items: readonly AcpSelectItem[] | undefined): Array<{ value: string, name: string, description?: string, contextWindow?: number }> {
  if (!Array.isArray(items))
    return []
  const out: Array<{ value: string, name: string, description?: string, contextWindow?: number }> = []
  for (const item of items) {
    if (!isRecord(item))
      continue
    if (Array.isArray(item.options)) {
      out.push(...flattenOptions(item.options))
    }
    else if (typeof item.value === 'string' && item.value.trim()) {
      const contextWindow = readContextWindow(item)
      out.push({
        value: item.value.trim(),
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.value.trim(),
        ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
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
  if (mcpCaps?.http === false)
    return ['stdio', 'none']
  return ['http', 'stdio', 'none']
}

function fatalSessionError(error: unknown): boolean {
  if (isRecord(error) && ['LOCAL_AGENT_MODEL', 'LOCAL_AGENT_EXIT', 'LOCAL_AGENT_SIGNIN', 'LOCAL_AGENT_QUOTA', 'LOCAL_AGENT_BUSY', 'TRANSPORT', 'INPUT_CONTENT_BLOCKED', 'CONTEXT_WINDOW_EXCEEDED'].includes(String(error.code)))
    return true
  // Replacing the MCP transport or the saved session cannot fix a provider
  // rejection. In particular, HTTP 403 is not evidence of a signed-out CLI.
  if (isRecord(error) && typeof error.status === 'number' && ([401, 403, 408, 429].includes(error.status) || error.status >= 500))
    return true
  const data = isRecord(error) ? error.data : undefined
  return [error, data, isRecord(data) ? data.error : undefined].some((item) => {
    if (!isRecord(item))
      return false
    const detail = `${item.message ?? item.detail ?? ''} ${item.code ?? ''}`
    return isNetworkError(detail) || /not signed in|not logged in|login required|unauthorized|authentication|unauthenticated|auth failed|local agent signin|timed out|timeout/i.test(detail.replace(/[_-]/g, ' ')) || item.code === -32000
  })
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

function isOwnAcpToolCall(data: Record<string, unknown>, toolCall: AcpCall, serverName: string): boolean {
  // The agent controls ordinary tool arguments. A serverName argument on a
  // run_command or file edit must never turn that operation into a bridge call.
  if ((toolCall.kind !== undefined && toolCall.kind !== 'other' && toolCall.kind !== 'mcp') || acpToolCommand(toolCall) !== undefined)
    return false
  const meta = isRecord(toolCall._meta) ? toolCall._meta : undefined
  const declared = [data.mcpServer, data.serverName, toolCall.mcpServer, toolCall.serverName, meta?.mcpServer, meta?.serverName]
    .filter(value => value !== undefined)
  if (declared.some(value => value !== serverName))
    return false
  const name = acpToolNameOf(toolCall)
  if (name === 'call_mcp_tool') {
    const targets = [toolCall.rawInput, toolCall.args]
      .filter(isRecord)
      .flatMap(input => [input.ServerName, input.serverName, input.mcpServer])
      .filter(value => value !== undefined)
    return targets.length > 0 && targets.every(value => value === serverName)
  }
  if (name !== '') {
    return name.startsWith(`mcp__${serverName}__`)
      || name.startsWith(`mcp_${serverName}_`)
      || name.startsWith(`${serverName}__`)
      || name.startsWith(`${serverName}:`)
      || name.startsWith(`${serverName}/`)
  }
  return data.mcpServer === serverName
    || meta?.mcpServer === serverName
    || meta?.serverName === serverName
    || String(meta?.['cognition.ai/permissionRule'] ?? '').startsWith(`mcp__${serverName}__`)
}

// ---- ACP tool-call text helpers (ported from DS Bot's acp.js) ----

function acpInputOf(call: AcpCall): Record<string, unknown> {
  return isRecord(call.rawInput) ? call.rawInput : {}
}

function acpCallInputOf(call: AcpCall): Record<string, unknown> {
  const raw = acpInputOf(call)
  return isRecord(call.args) ? { ...call.args, ...raw } : raw
}

function acpToolNameOf(call: AcpCall): string {
  return String(call.name ?? call.toolName ?? (isRecord(call._meta) ? call._meta['cognition.ai/toolName'] : '') ?? '').trim()
}

function nativeQuestions(call: AcpCall): DriverQuestionItem[] | undefined {
  let raw = acpCallInputOf(call).questions
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    }
    catch {
      return undefined
    }
  }
  if (!Array.isArray(raw) || !raw.length)
    return undefined
  const questions: DriverQuestionItem[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.question !== 'string' || !item.question.trim())
      return undefined
    const options = []
    if (item.options !== undefined && !Array.isArray(item.options))
      return undefined
    for (const option of item.options ?? []) {
      const label = typeof option === 'string' ? option : isRecord(option) ? option.label : undefined
      if (typeof label !== 'string' || !label.trim())
        return undefined
      options.push({ label, ...(isRecord(option) && typeof option.description === 'string' ? { description: option.description } : {}) })
    }
    questions.push({
      id: `q${questions.length + 1}`,
      question: item.question.trim(),
      ...(typeof item.header === 'string' ? { header: item.header } : {}),
      ...(options.length ? { options } : {}),
      multiSelect: item.is_multi_select === true || item.multi_select === true || item.multiSelect === true,
      isSecret: item.is_secret === true || item.isSecret === true,
    })
  }
  return questions
}

function acpDescribeCall(call: AcpCall): string {
  const input = acpCallInputOf(call)
  const command = input.command ?? input.cmd ?? input.CommandLine
  const hasCommand = typeof command === 'string' && command !== ''
  const locations = Array.isArray(call.locations) ? call.locations : []
  const locationText = locations
    .map(location => (isRecord(location) && typeof location.path === 'string' ? location.path : undefined))
    .filter((path): path is string => Boolean(path))
    .join(', ')
  const target = hasCommand
    ? `\`${command.length > 160 ? `${command.slice(0, 157)}…` : command}\``
    : locationText
      || input.path
      || input.file_path
      || input.Path
      || input.TargetFile
      || input.AbsolutePath
      || input.FilePath
      || input.url
      || input.query
      || input.pattern
      || ''
  const kind = typeof call.kind === 'string' ? call.kind : undefined
  const verb = kind !== undefined ? VERBS[kind] : undefined
  const display = (value: string): string => hasCommand ? value : displayFilePath(value)
  const title = typeof call.title === 'string' && call.title.trim() !== '' ? display(call.title.trim()) : undefined
  const label = display(String(target))
  const rawTarget = label.replaceAll('`', '')
  if (title !== undefined && (target === '' || (title.includes(rawTarget) && (verb === undefined || title !== rawTarget))))
    return title
  if (verb !== undefined && target !== '')
    return `${verb} ${label}`
  return [title ?? verb ?? 'Use a tool', label].filter(Boolean).join(': ')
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
  const exitCode = [raw?.exit_code, raw?.exitCode, call.exitCode, call.exit_code].find((code): code is number => typeof code === 'number' && Number.isFinite(code))
  const failed = call.status === 'failed' || call.status === 'cancelled' || (exitCode !== undefined && exitCode !== 0)
  const parts: string[] = []
  for (const content of [call.content, raw?.content]) {
    if (!Array.isArray(content))
      continue
    for (const value of content) {
      if (!isRecord(value))
        continue
      if (value.type === 'content' && isRecord(value.content) && value.content.type === 'text' && typeof value.content.text === 'string')
        parts.push(value.content.text)
      else if (value.type === 'text' && typeof value.text === 'string')
        parts.push(value.text)
    }
    if (parts.length > 0)
      break
  }
  const firstText = (...values: unknown[]): string => values.find((value): value is string => typeof value === 'string' && value.trim() !== '') ?? ''
  let text = firstText(call.rawOutput, raw?.output, raw?.text, raw?.content, parts.join('\n'))
  if (failed) {
    // ACP rawOutput is implementation-defined. Prefer a typed failure over
    // generic output, which may be a partial file, diff or unrelated stdout.
    const error = raw?.error ?? call.error
    const detail = isRecord(error) ? error : undefined
    const code = detail?.code ?? raw?.errorCode ?? raw?.error_code ?? raw?.code ?? call.errorCode ?? call.code
    const label = typeof code === 'number' || typeof code === 'string' ? String(code).trim() : ''
    const message = firstText(error, detail?.message, detail?.reason, raw?.errorMessage, raw?.error_message, call.errorMessage, raw?.stderr, call.stderr, raw?.message, call.message, raw?.reason, call.reason)
    const reason = message || (label ? '' : firstText(...parts, text))
    text = activityDiagnostic([label && !reason.includes(label) ? label : '', reason].filter(Boolean).join(': '))
    if (!text && call.status === 'cancelled')
      text = 'Cancelled by the kernel.'
  }
  return {
    ...(text !== '' ? { text } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  }
}

function acpDetailText(call: AcpCall, action: string): string {
  const lines = Object.entries(acpCallInputOf(call))
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)] as const)
    .filter(([, value]) => !action.includes(value) && !action.includes(displayFilePath(value)))
    .map(([key, value]) => `${key}: ${value}`)
  const locations = Array.isArray(call.locations) ? call.locations : []
  const paths = locations
    .map(location => (isRecord(location) && typeof location.path === 'string' ? location.path : undefined))
    .filter((path): path is string => typeof path === 'string' && path !== '' && !action.includes(displayFilePath(path)))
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
  for (const key of ['_meta', 'args', 'rawInput']) {
    if (isRecord(known?.[key]) && isRecord(update[key]))
      merged[key] = { ...known[key], ...update[key] }
  }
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

const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function variantLevel(id: string, base: string): string | undefined {
  return EFFORT_ORDER.find(level => id === `${base}-${level}`)
}

function modelUnavailable(model: string): Error {
  return Object.assign(new Error(`Antigravity 无法选择模型或思考档位“${model}”。请刷新模型列表并重新选择。`), { code: 'LOCAL_AGENT_MODEL' })
}

function rememberAvailableModels(catalog: Map<string, KernelModelOption>, result: Record<string, unknown>): void {
  const available = isRecord(result.models) && Array.isArray(result.models.availableModels) ? result.models.availableModels : []
  for (const raw of available) {
    if (!isRecord(raw))
      continue
    const modelId = raw.modelId ?? raw.id
    const id = typeof modelId === 'string' ? modelId.trim() : ''
    if (!id)
      continue
    const reportedWindow = readContextWindow(raw)
    // A later metadata-poor update must not erase a lower window already
    // observed for this model; missing values still get the Gemini fallback.
    const contextWindow = reportedWindow !== undefined
      ? effectiveAgyContextWindow(id, reportedWindow)
      : validContextWindow(catalog.get(id)?.contextWindow) ?? effectiveAgyContextWindow(id)
    const native = isRecord(raw._meta) ? raw._meta.reasoningEfforts : undefined
    const efforts: KernelReasoningEffort[] = []
    if (Array.isArray(native)) {
      for (const item of native) {
        const entry: Record<string, unknown> = isRecord(item) ? item : { id: item, name: item }
        const value = entry.id ?? entry.value ?? entry.name
        if (typeof value === 'string' && value.trim())
          efforts.push({ id: value.trim(), name: String(entry.name ?? entry.label ?? value) })
      }
    }
    catalog.set(id, {
      ...catalog.get(id),
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
      ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(Array.isArray(native) ? { reasoningEfforts: efforts } : {}),
    })
  }
}

// agy 1.5.x publishes selectable bases in configOptions and one concrete id
// per level in availableModels / `agy models`. The current model's thought
// options are not a global menu: in particular, Orchestrator has no levels.
function modelsFromCatalog(config: readonly AcpConfigOption[], catalog: ReadonlyMap<string, KernelModelOption>, supportsImages: boolean, observed?: ReadonlyMap<string, readonly KernelReasoningEffort[]>, defaultModelId?: string): KernelModelOption[] {
  const inputModalities: readonly KernelInputModality[] = supportsImages ? ['text', 'image'] : ['text']
  const bases = new Map<string, KernelModelOption>()
  for (const { value: id, ...item } of flattenOptions(configOptionsOf(config, 'model')?.options))
    bases.set(id, { id, ...item })
  const thought = configOptionsOf(config, 'thought_level')
  const shared = flattenOptions(thought?.options).map(({ value: id, ...item }) => ({ id, ...item }))
  const vocabulary = [...new Set([...EFFORT_ORDER, ...shared.map(item => item.id)])]
  const groups = new Map<string, Map<string, KernelModelOption>>()
  for (const model of catalog.values()) {
    if (bases.has(model.id))
      continue
    const suffix = vocabulary.find(level => model.id.endsWith(`-${level}`))
    if (!suffix)
      continue
    const base = model.id.slice(0, -suffix.length - 1)
    const levels = groups.get(base) ?? new Map<string, KernelModelOption>()
    levels.set(suffix, model)
    groups.set(base, levels)
  }
  const tiered = [...bases.keys()].some(id => groups.has(id))
  const consumed = new Set<string>()
  if (tiered) {
    for (const [id, levels] of groups) {
      if (!bases.has(id)) {
        if (levels.size < 2)
          continue
        const first = levels.values().next().value
        bases.set(id, { id, name: first?.name.replace(/\s*\([^()]*\)\s*$/, '').trim() || id })
      }
      for (const model of levels.values())
        consumed.add(model.id)
    }
  }
  for (const model of catalog.values()) {
    if (!consumed.has(model.id) && !bases.has(model.id))
      bases.set(model.id, model)
  }
  let resolvedDefaultId: string | undefined
  if (defaultModelId) {
    const requested = defaultModelId.trim()
    if (bases.has(requested)) {
      resolvedDefaultId = requested
    }
    else {
      const suffix = vocabulary.find(level => requested.endsWith(`-${level}`))
      const base = suffix ? requested.slice(0, -suffix.length - 1) : undefined
      if (base && bases.has(base))
        resolvedDefaultId = base
    }
  }
  return [...bases.values()].map((model) => {
    const ownEntry = catalog.get(model.id)
    const own = ownEntry?.reasoningEfforts
    const levels = new Map((own ?? (tiered ? [] : observed?.get(model.id) ?? shared)).map(item => [item.id, item]))
    if (tiered) {
      for (const [id, entry] of groups.get(model.id) ?? []) {
        levels.set(id, shared.find(item => item.id === id) ?? { id, name: id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1) })
        for (const item of entry.reasoningEfforts ?? [])
          levels.set(item.id, item)
      }
    }
    const rank = (id: string): number => vocabulary.includes(id) ? vocabulary.indexOf(id) : vocabulary.length
    const efforts = [...levels.values()].sort((a, b) => rank(a.id) - rank(b.id))
    const currentModel = configOptionValue(config, 'model')
    const defaultEffort = !tiered && (!currentModel || currentModel === model.id) && thought?.currentValue && levels.has(thought.currentValue) ? thought.currentValue : undefined
    const groupWindows = [...(groups.get(model.id)?.values() ?? [])]
      .map(entry => validContextWindow(entry.contextWindow))
      .filter((value): value is number => value !== undefined)
    const reportedWindow = validContextWindow(model.contextWindow)
      ?? validContextWindow(ownEntry?.contextWindow)
      ?? (groupWindows.length > 0 ? Math.min(...groupWindows) : undefined)
    const contextWindow = effectiveAgyContextWindow(model.id, reportedWindow)
    return {
      ...model,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      inputModalities,
      ...(efforts.length ? { reasoningEfforts: efforts } : {}),
      ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
      ...(resolvedDefaultId === model.id ? { isDefault: true } : {}),
    }
  })
}

function parseAgyModelsCliOutput(stdout: string): KernelModelOption[] {
  const out: KernelModelOption[] = []
  const seen = new Set<string>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = stripVTControlCharacters(rawLine).trim()
    const match = /^(\w[\w./:-]*)(?:(?:\t| {2})(.+))?$/.exec(line)
    const id = match?.[1]
    if (!id || !/[\d._-]/.test(id) || seen.has(id))
      continue
    seen.add(id)
    const name = match?.[2]?.trim() || id
    const contextWindow = effectiveAgyContextWindow(id)
    out.push({ id, name, ...(contextWindow !== undefined ? { contextWindow } : {}) })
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
  running: boolean
  failure?: Error
  settled: Promise<void>
  rejectCancel: (error: Error) => void
  cancelTimer?: ReturnType<typeof setTimeout>
}

class AgyDriverSession implements KernelDriverSession {
  readonly id: string
  readonly kernelId = 'agy' as const
  readonly interruptOnSteer = true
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
  private modeNotices = 0
  private configEpoch = 0
  private expectedConfigEcho?: readonly AcpConfigOption[]
  private modelChanges = 0
  private readonly observedEfforts = new Map<string, readonly KernelReasoningEffort[]>()
  private compactAvailable = false
  private readonly catalog = new Map<string, KernelModelOption>()
  private readonly executable?: ResolvedExecutable
  private readonly initialModelId?: string
  private readonly defaultModelId?: string
  private readonly concreteOnly = new Set<string>()
  private appliedVariant?: string
  private readonly asyncSubagents = new Set<string>()
  private currentModel?: string
  private knownModel?: string
  private currentEffort?: string
  private defaultEffort?: string
  private readonly defaultEffortsByModel = new Map<string, string>()
  private lastSystemPrompt?: string
  private activeHandler?: (event: DriverEvent) => void
  private currentTurn?: AgyTurn
  private retired = false
  private readonly pendingPermissions = new Map<(optionId: string | null) => void, string | undefined>()
  private readonly toolCalls = new Map<string, AcpCall>()
  private readonly reportedToolCalls = new Set<string>()
  private readonly completedToolCalls = new Set<string>()
  private readonly toolStartedAt = new Map<string, number>()
  private readonly questions = new Map<string, DriverQuestionItem[]>()
  // agy can acknowledge a pending question in the next prompt, after the
  // per-turn tool cache has been cleared. Its terminal update isn't a new ask.
  private readonly presentedQuestions = new Set<string>()
  private readonly questionText: Extract<DriverEvent, { type: 'text' }>[] = []
  private anonymousToolSeq = 0
  private messageFallbackSeq = 0

  constructor(
    transport: JsonRpcTransport,
    sessionId: string,
    cwd: string,
    result: Record<string, unknown>,
    supportsImages: boolean,
    resumed = false,
    mcpServerName?: string,
    options: { cancelAckTimeoutMs?: number, permissionMode?: PermissionMode, executable?: ResolvedExecutable } = {},
  ) {
    this.transport = transport
    this.id = sessionId
    this.cwd = cwd
    const configOptions = validConfigOptions(result.configOptions)
    this.configOptions = configOptions
    rememberAvailableModels(this.catalog, result)
    this.executable = options.executable
    if (isRecord(result.models) && typeof result.models.currentModelId === 'string')
      this.initialModelId = result.models.currentModelId
    // currentModelId is the concrete routed id; the config option may be a
    // display slug (agy 1.6.x) and therefore cannot be the primary source.
    const currentModelId = isRecord(result.models) && typeof result.models.currentModelId === 'string' ? result.models.currentModelId.trim() : ''
    const configuredModel = currentModelId || configOptionValue(configOptions, 'model')?.trim()
    this.defaultModelId = configuredModel?.trim() || undefined
    this.rememberEfforts(configOptions)
    this.supportsImages = supportsImages
    this.resumed = resumed
    this.mcpServerName = mcpServerName
    this.cancelAckTimeoutMs = typeof options.cancelAckTimeoutMs === 'number' ? options.cancelAckTimeoutMs : DEFAULT_CANCEL_ACK_TIMEOUT_MS
    this.currentPermissionMode = options.permissionMode ?? 'workspace-write'
    this.currentMode = configOptionValue(configOptions, 'mode') ?? (isRecord(result.modes) && typeof result.modes.currentModeId === 'string' ? result.modes.currentModeId : undefined)
    this.defaultEffort = configOptionValue(configOptions, 'thought_level')
    this.knownModel = configOptionValue(configOptions, 'model')
    // A concrete current id and both selectors agree: there is no need to
    // re-submit the base id to a peer that may only accept concrete ids.
    if (this.knownModel && this.defaultEffort && this.initialModelId === `${this.knownModel}-${this.defaultEffort}`)
      this.currentModel = this.knownModel
    if (this.knownModel && this.defaultEffort)
      this.defaultEffortsByModel.set(this.knownModel, this.defaultEffort)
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
    if (!isRecord(params) || params.sessionId !== this.id || !isRecord(params.update) || this.dead)
      return
    const update = params.update

    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    const emit = this.currentTurn?.cancelled ? undefined : this.activeHandler
    if (kind === 'available_commands_update') {
      this.compactAvailable = Array.isArray(update.availableCommands) && update.availableCommands.some(item => isRecord(item) && item.name === 'compact')
      if (this.currentTurn?.running)
        emit?.({ type: 'idle' })
      return
    }
    if (kind !== 'agent_message_chunk' && kind !== 'agent_thought_chunk')
      this.messageFallbackSeq += 1

    if (kind === 'config_option_update') {
      const raw = update.configOptions
      if (Array.isArray(raw)) {
        const incoming = validConfigOptions(raw)
        if (raw.length > 0 && incoming.length === 0)
          return
        // agy can echo the preceding setter's full snapshot *after* the
        // next setter has started. An exact echo is not a newer selection.
        const echo = this.expectedConfigEcho
        this.expectedConfigEcho = undefined
        const duplicate = echo && isDeepStrictEqual(echo, incoming) && isDeepStrictEqual(incoming, this.configOptions)
        const mode = configOptionsOf(incoming, 'mode')
        if (mode && !duplicate)
          this.noteMode(mode.currentValue)
        if (this.currentTurn?.cancelled)
          return
        if (!duplicate) {
          if (configOptionsOf(incoming, 'model') && mode)
            this.configEpoch++
          const nextModel = configOptionValue(incoming, 'model')
          if (nextModel && nextModel !== configOptionValue(this.configOptions, 'model'))
            this.modelChanges++
          this.configOptions = incoming.length === 0
            ? []
            : mergeConfigOptions(this.configOptions, incoming)
          this.noteConfigNotification(incoming)
        }
        rememberAvailableModels(this.catalog, update)
        this.rememberEfforts(incoming)
        if (this.currentTurn?.running)
          emit?.({ type: 'idle' })
        const selector = configOptionsOf(incoming, 'model')
        if (emit && (selector || configOptionsOf(incoming, 'thought_level'))) {
          const models = modelsFromCatalog(this.configOptions, this.catalog, this.supportsImages, this.observedEfforts, this.defaultModelId)
          if (models.length > 0) {
            const complete = mode && flattenOptions(selector?.options).length > 0
            const modelId = configOptionValue(this.configOptions, 'model')
            emit({ type: 'models', models, ...(!complete ? { partial: true, ...(modelId ? { modelId } : {}) } : {}) })
          }
        }
      }
      return
    }

    if (kind === 'current_mode_update') {
      const modeId = typeof update.currentModeId === 'string'
        ? update.currentModeId
        : typeof update.modeId === 'string' ? update.modeId : undefined
      this.noteMode(modeId)
      if (this.currentTurn?.running && !this.currentTurn.cancelled)
        emit?.({ type: 'idle' })
      return
    }

    // A cancelled prompt keeps the stale updates it still emits out of the
    // next turn: only mode/config state above is allowed to advance.
    if (!this.currentTurn?.running || this.currentTurn.cancelled)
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
        const status = update.status === 'completed' ? 'completed' : update.status === 'started' || update.status === 'in_progress' ? 'started' : 'failed'
        emit({ type: 'compaction', status })
      }
      return
    }

    if (!emit)
      return

    if (kind === 'agent_message_chunk') {
      const text = acpChunkText(update.content)
      if (text) {
        const event: Extract<DriverEvent, { type: 'text' }> = {
          type: 'text',
          text,
          blockId: typeof update.messageId === 'string' && update.messageId !== ''
            ? update.messageId
            : `message:${this.messageFallbackSeq}`,
        }
        if (this.questions.size)
          this.questionText.push(event)
        else
          emit(event)
      }
      return
    }

    if (kind === 'agent_thought_chunk') {
      const text = acpChunkText(update.content)
      if (text) {
        emit({
          type: 'thought',
          text,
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

  private noteMode(mode: string | undefined): void {
    this.modeNotices++
    this.currentMode = mode
    const turn = this.currentTurn
    const required = agyModeValue(this.currentPermissionMode)
    // A switch to a stricter mode can wait until the next prompt. Never let
    // the CLI continue after it gained permissions beyond the active preset.
    if (!turn?.running || turn.cancelled || mode === required || mode === 'default' || (required === 'auto' && mode === 'accept-edits'))
      return
    turn.failure = Object.assign(new Error(`Antigravity left the required "${required}" mode during the turn.`), { code: 'LOCAL_AGENT_MODE' })
    this.cancel()
  }

  private noteConfigNotification(incoming: readonly AcpConfigOption[]): void {
    const model = configOptionValue(incoming, 'model')
    if (model !== undefined && model !== this.knownModel) {
      // A model only this notice changed is the agent's own switch, not an
      // echo of the model we applied; the cached effort belongs to the old model.
      this.knownModel = model
      this.currentModel = model
      this.appliedVariant = undefined
      this.currentEffort = undefined
      this.defaultEffort = this.defaultEffortsByModel.get(model)
    }
    const thought = configOptionValue(incoming, 'thought_level')
    if (thought !== undefined && this.currentEffort !== undefined && this.currentEffort !== thought)
      this.currentEffort = undefined
    if (thought !== undefined && this.currentEffort === undefined && !this.defaultEffort)
      this.defaultEffort = thought
  }

  // A model-only delta is not evidence of an empty list. Only a complete
  // snapshot can clear prior levels, and native variant lists take precedence.
  private rememberEfforts(incoming: readonly AcpConfigOption[]): void {
    const model = configOptionValue(this.configOptions, 'model')
    if (!model)
      return
    const thought = configOptionsOf(incoming, 'thought_level')
    const levels = flattenOptions(thought?.options).map(({ value: id, ...rest }) => ({ id, ...rest }))
    if (levels.length) {
      this.observedEfforts.set(model, levels)
    }
    else if (!thought && configOptionsOf(incoming, 'model') && configOptionsOf(incoming, 'mode')) {
      this.observedEfforts.set(model, [])
      this.defaultEffortsByModel.delete(model)
      this.defaultEffort = undefined
      this.currentEffort = undefined
    }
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

    if (this.completedToolCalls.has(id))
      return
    if (this.presentedQuestions.has(id) && update.sessionUpdate === 'tool_call_update')
      return
    if (terminal) {
      this.toolCalls.delete(id)
      this.completedToolCalls.add(id)
      // Close only the matching pending decision. An eventual UI response
      // must not authorize already cancelled work or affect concurrent calls.
      for (const [finish, toolId] of this.pendingPermissions) {
        if (toolId === id)
          finish(null)
      }
      if (this.completedToolCalls.size > 1_000)
        this.completedToolCalls.delete(this.completedToolCalls.values().next().value as string)
    }
    else {
      this.toolCalls.delete(id)
      this.toolCalls.set(id, call)
      if (this.toolCalls.size > 200)
        this.toolCalls.delete(this.toolCalls.keys().next().value as string)
    }

    const meta = isMetaAcpCall(call)
    const own = this.mcpServerName !== undefined && isOwnAcpToolCall(update, call, this.mcpServerName)
    if (own || (status !== 'failed' && (meta || isAnonymousMcpPlaceholder(call)))) {
      emit({ type: 'idle' })
      return
    }

    const steps = acpStepsDescription({ ...call, ...update })
    const described = steps ?? acpDescribeCall(call)
    const kind = acpToolKind(call.kind)
    const name = acpToolNameOf(call) || String(call.kind ?? 'tool') || 'tool'
    // agy 1.6.1 reports in_progress -> pending -> a text copy -> end_turn.
    // This is not session/request_permission and there is no RPC to answer.
    if (name === 'ask_question' && (call.kind === undefined || call.kind === 'other') && !call.mcpServer && !call.serverName
      && !(isRecord(call._meta) && (call._meta.mcpServer || call._meta.serverName))) {
      if (this.presentedQuestions.has(id))
        return
      if (status === 'cancelled' || status === 'failed') {
        this.questions.delete(id)
        if (status === 'cancelled')
          return
      }
      else {
        const questions = nativeQuestions(call)
        if (questions)
          this.questions.set(id, questions)
        if (this.questions.has(id) || !terminal)
          return
      }
    }
    if (name === 'invoke_subagent') {
      if (status === 'failed' || status === 'cancelled')
        this.asyncSubagents.delete(id)
      else
        this.asyncSubagents.add(id)
    }
    else if (name === 'manage_subagents' && status === 'completed') {
      const input = acpCallInputOf(call)
      if (/^kill_?all$/i.test(String(input.Action ?? input.action)))
        this.asyncSubagents.clear()
    }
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
    else if (!terminal) {
      // A long tool can stream output without a new title or status. Refresh
      // the watchdog without opening another activity card or exposing output.
      emit({ type: 'idle' })
    }

    if (terminal) {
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
      throw Object.assign(new Error(`Unhandled ACP request: ${method}`), { code: -32601 })

    const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    const emit = this.activeHandler
    if (!emit || this.dead || data.sessionId !== this.id || !this.currentTurn?.running || this.currentTurn.cancelled || !isRecord(data.toolCall))
      return { outcome: { outcome: 'cancelled' } }

    const requested = data.toolCall
    const id = typeof requested.toolCallId === 'string' ? requested.toolCallId : undefined
    if (id && this.completedToolCalls.has(id))
      return { outcome: { outcome: 'cancelled' } }
    const call = mergeAcpCall(id !== undefined ? this.toolCalls.get(id) : undefined, requested)
    if (call.status === 'completed' || call.status === 'cancelled' || call.status === 'failed')
      return { outcome: { outcome: 'cancelled' } }
    const title = acpDescribeCall(call)
    const detail = acpDetailText(call, title)
    const rawOptions = Array.isArray(data.options) ? data.options : []
    const options: PermissionOption[] = []
    const ids = new Set<string>()
    for (const option of rawOptions) {
      if (!isRecord(option) || typeof option.optionId !== 'string' || !option.optionId.trim() || ids.has(option.optionId))
        return { outcome: { outcome: 'cancelled' } }
      ids.add(option.optionId)
      const { optionId, kind } = option
      if (kind !== 'allow_once' && kind !== 'allow_always' && kind !== 'reject_once' && kind !== 'reject_always')
        continue
      options.push({ optionId, kind, name: String(option.name ?? optionId) })
    }
    if (!options.length)
      return { outcome: { outcome: 'cancelled' } }

    if (this.mcpServerName && isOwnAcpToolCall(data, call, this.mcpServerName)) {
      const allow = options.find(option => option.kind === 'allow_once')
      if (allow)
        return { outcome: { outcome: 'selected', optionId: allow.optionId } }
    }

    return await new Promise<unknown>((resolve) => {
      const finish = (optionId: string | null): void => {
        this.pendingPermissions.delete(finish)
        if (optionId && options.some(option => option.optionId === optionId))
          resolve({ outcome: { outcome: 'selected', optionId } })
        else
          resolve({ outcome: { outcome: 'cancelled' } })
      }
      this.pendingPermissions.set(finish, id)
      emit({
        type: 'permission',
        id: randomUUID(),
        title,
        ...(detail !== '' ? { detail } : {}),
        changes: CHANGE_KINDS.has(String(call.kind ?? '')) || acpToolCommand(call) !== undefined || acpToolNameOf(call) === 'run_command',
        options,
        reply: finish,
      })
    })
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    // ACP has no turn id. Wait for a cancelled prompt's reply before admitting
    // its replacement, and never overwrite a live turn's event handler.
    while (this.currentTurn?.cancelled && !request.signal.aborted) {
      const previous = this.currentTurn
      await new Promise<void>((resolve) => {
        const done = (): void => {
          request.signal.removeEventListener('abort', done)
          resolve()
        }
        request.signal.addEventListener('abort', done, { once: true })
        void previous.settled.then(done)
      })
    }
    if (this.dead)
      throw new Error('Antigravity ACP process is closed.')
    if (request.signal.aborted)
      return
    if (this.currentTurn)
      throw new Error('Antigravity ACP already has a running prompt.')

    this.asyncSubagents.clear()
    this.toolCalls.clear()
    this.reportedToolCalls.clear()
    this.completedToolCalls.clear()
    this.toolStartedAt.clear()
    this.questions.clear()
    this.questionText.length = 0
    let settle!: () => void
    const settled = new Promise<void>((resolve) => {
      settle = resolve
    })
    const turn: AgyTurn = { cancelled: false, running: false, settled, rejectCancel: () => {} }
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
      const mode = agyModeValue(request.permissionMode)
      await this.applyMode(mode, request.signal)
      if (turn.cancelled)
        return
      this.currentPermissionMode = request.permissionMode
      const requested = request.model && request.model !== DEFAULT_MODEL_ID ? request.model : undefined
      const { model: nextModel, effort: desiredEffort } = this.resolveSelection(requested, request.reasoningEffort || undefined)
      const reportedModel = configOptionValue(this.configOptions, 'model')
      const modelChanged = reportedModel && reportedModel !== nextModel && reportedModel !== this.appliedVariant
      let modelSwitched = false
      if (nextModel && (nextModel !== this.currentModel || modelChanged || (this.appliedVariant && desiredEffort !== this.currentEffort))) {
        await this.applyModel(nextModel, desiredEffort, request.signal)
        modelSwitched = true
      }
      if (turn.cancelled)
        return
      if (!(nextModel && this.appliedVariant) && (modelSwitched || desiredEffort !== this.currentEffort))
        await this.applyEffort(desiredEffort, request.signal)
      // Both model and thought_level setters can reset the agent's mode.
      if (!turn.cancelled && this.currentMode !== mode)
        await this.applyMode(mode, request.signal)
      if (turn.cancelled)
        return

      const prompt: Record<string, unknown>[] = []
      const blocks = request.systemPrompt && request.systemPrompt !== this.lastSystemPrompt
        ? withSystemPromptBlocks(request.blocks, request.systemPrompt)
        : request.blocks
      for (const block of blocks) {
        if (block.type === 'image')
          prompt.push({ type: 'image', mimeType: block.mediaType, data: block.base64 })
        else if (block.text !== '')
          prompt.push({ type: 'text', text: block.text })
      }
      if (prompt.length === 0)
        prompt.push({ type: 'text', text: '' })

      const promptPromise = acpRequest(this.transport, 'session/prompt', {
        sessionId: this.id,
        prompt,
      }, {
        timeoutMs: 0,
        onBeforeSend: () => {
          if (this.currentMode !== mode)
            throw modeRefused(mode)
          // Effort and mode setters can also change the model after its ACK.
          const reported = configOptionValue(this.configOptions, 'model')
          if (nextModel && reported && nextModel !== reported && reported !== this.appliedVariant) {
            this.currentModel = undefined
            throw Object.assign(new Error(`Antigravity did not switch to model "${nextModel}".`), { code: 'LOCAL_AGENT_MODEL' })
          }
          const actualLevel = configOptionValue(this.configOptions, 'thought_level')
          const expectedLevel = nextModel && this.appliedVariant ? variantLevel(this.appliedVariant, nextModel) : desiredEffort
          if (nextModel && actualLevel && reported === nextModel && expectedLevel && expectedLevel !== actualLevel
            && (this.appliedVariant || this.catalog.has(`${nextModel}-${expectedLevel}`))) {
            this.currentModel = undefined
            throw modelUnavailable(`${nextModel}-${expectedLevel}`)
          }
          turn.running = true
        },
        onSent: () => {
          if (!turn.cancelled && this.currentTurn === turn)
            onEvent({ type: 'accepted' })
        },
        onReply: () => { turn.running = false },
      })

      let res: Record<string, unknown> | undefined
      try {
        res = await Promise.race([promptPromise, cancelWait])
      }
      catch (error) {
        if (turn.failure)
          throw turn.failure
        if (turn.cancelled) {
          if (error instanceof Error && error.message.includes('acknowledge cancel'))
            throw error
          // The agent answered a cancelled prompt with an error: the adapter
          // already finished the turn as aborted; do not report it.
          return
        }
        throw error
      }
      if (turn.failure)
        throw turn.failure
      if (turn.cancelled)
        return

      if (res?.stopReason !== 'cancelled')
        this.lastSystemPrompt = request.systemPrompt
      const usage = extractAcpUsage(res?.usage)
      if (usage)
        onEvent({ type: 'usage', usage })

      const stopReason = res?.stopReason === 'max_tokens'
        ? 'max-tokens'
        : res?.stopReason === 'cancelled'
          ? 'cancelled'
          : 'stop'
      const questions = [...this.questions.values()].flat()
      const showCard = stopReason === 'stop' && questions.length > 0
      const text = this.questionText.map(event => event.text).join('')
      // agy may stream the list in several chunks, with an unrelated summary
      // before it. Remove only lines rendering the questions and options.
      if (showCard && questions.some(item => text.includes(item.question))) {
        const labels = new Set(questions.flatMap(item => item.options?.map(option => option.label) ?? []))
        const remainder = text.split('\n').filter((line) => {
          const value = line.replace(/^\s*(?:[-*•]\s*)?(?:\[\d+\]|\d+[.)])?\s*/, '').replaceAll('**', '').trim()
          return !labels.has(value) && !questions.some(item => value.startsWith(item.question))
        }).join('\n').trim()
        if (remainder && !questions.some(item => item.isSecret))
          onEvent({ type: 'text', text: remainder })
      }
      else if (!questions.some(item => item.isSecret)) {
        for (const event of this.questionText)
          onEvent(event)
      }
      if (showCard) {
        for (const id of this.questions.keys()) {
          this.presentedQuestions.add(id)
          if (this.presentedQuestions.size > 256)
            this.presentedQuestions.delete(this.presentedQuestions.values().next().value as string)
        }
        onEvent({
          type: 'question',
          continuation: 'prompt',
          id: randomUUID(),
          questions: questions.map((item, index) => ({ ...item, id: `q${index + 1}` })),
          reply: () => {},
        })
      }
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
      settle()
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
    if (turn?.running && !this.transport.dead) {
      try {
        this.transport.notify('session/cancel', { sessionId: this.id })
      }
      catch {}
    }
  }

  async compact(signal: AbortSignal): Promise<boolean> {
    if (!this.compactAvailable || this.currentTurn || this.dead || signal.aborted)
      return false
    let completed = false
    let failed = false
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
        if (event.type === 'done')
          completed = event.stopReason === 'stop'
        else if (event.type === 'compaction' && event.status === 'failed')
          failed = true
        else if (event.type === 'permission')
          event.reply(null)
      })
      if (completed && !failed && !signal.aborted) {
        // Compaction may reset the agent's thought level: re-apply the
        // requested effort on the next turn instead of trusting the cache.
        this.currentEffort = undefined
        return true
      }
      return false
    }
    catch {
      return false
    }
  }

  async close(): Promise<void> {
    this.retired = true
    this.cancelPendingPermissions()
    await this.transport.close()
  }

  private cancelPendingPermissions(): void {
    for (const finish of this.pendingPermissions.keys())
      finish(null)
    this.pendingPermissions.clear()
  }

  private patchConfigValue(category: string, value: string): void {
    this.configOptions = this.configOptions.map(option => (configOptionKey(option) === category ? { ...option, currentValue: value } : option))
  }

  private configReply(category: string, value: string): (result: Record<string, unknown> | undefined, error: unknown) => void {
    const notices = this.modeNotices
    const before = this.configOptions
    const epoch = this.configEpoch
    const modelChanges = this.modelChanges
    // Run synchronously in wire order: a notification in the same stdout
    // chunk *after* the reply must still win. A bare ACK cannot erase a mode
    // notice received while waiting for the switch.
    return (result, error) => {
      if (error != null)
        return
      const incoming = validConfigOptions(result?.configOptions)
      const mode = configOptionValue(incoming, 'mode') ?? (typeof result?.currentModeId === 'string' ? result.currentModeId : undefined)
      if (mode || (category === 'mode' && notices === this.modeNotices))
        this.currentMode = mode ?? value
      // The dispatch guard above uses wire order, but the catalog is ordered
      // by request time. A full notice supersedes even a previously absent
      // selector: comparing option identities alone would resurrect it.
      if (epoch !== this.configEpoch)
        return
      if (result)
        rememberAvailableModels(this.catalog, result)
      const currentModel = configOptionValue(this.configOptions, 'model')
      const replyModel = configOptionValue(incoming, 'model')
      const modelFresh = configOptionsOf(before, 'model') === configOptionsOf(this.configOptions, 'model')
      const changesModel = modelFresh && replyModel !== undefined && replyModel !== currentModel
      const fresh = incoming.filter((option) => {
        const key = configOptionKey(option)
        if (key === 'thought_level') {
          // An intervening level for A cannot supersede a switch to B. If
          // B was already confirmed, accept only B's still missing selector.
          if (changesModel)
            return true
          if (modelChanges !== this.modelChanges)
            return replyModel !== undefined && replyModel === currentModel && !configOptionsOf(this.configOptions, key)
          if (!modelFresh && replyModel !== undefined && replyModel !== currentModel)
            return false
        }
        return configOptionsOf(this.configOptions, key) === configOptionsOf(before, key)
      })
      // A newer mode-only notice must not turn a complete reply into a
      // partial one: a missing thought_level still clears that model's tiers.
      const latestMode = configOptionsOf(this.configOptions, 'mode')
      if (latestMode && configOptionsOf(incoming, 'mode') && !configOptionsOf(fresh, 'mode'))
        fresh.push(latestMode)
      const latestThought = configOptionsOf(this.configOptions, 'thought_level')
      if (latestThought && latestThought !== configOptionsOf(before, 'thought_level') && !changesModel
        && configOptionsOf(fresh, 'model') && configOptionsOf(fresh, 'mode') && !configOptionsOf(fresh, 'thought_level')) {
        fresh.push(latestThought)
      }
      if (fresh.length) {
        this.configOptions = mergeConfigOptions(this.configOptions, fresh)
        if (configOptionsOf(incoming, 'model') && configOptionsOf(incoming, 'mode'))
          this.expectedConfigEcho = incoming
        this.rememberEfforts(fresh)
      }
      if (!configOptionsOf(incoming, category) && configOptionsOf(this.configOptions, category) === configOptionsOf(before, category))
        this.patchConfigValue(category, category === 'mode' ? this.currentMode ?? '' : value)
    }
  }

  private async requestSetConfig(category: string, value: string, signal: AbortSignal): Promise<boolean> {
    const opt = configOptionsOf(this.configOptions, category)
    if (!opt)
      return false
    await acpRequest(this.transport, 'session/set_config_option', {
      sessionId: this.id,
      configId: opt.id || category,
      value,
    }, { timeoutMs: 10_000, signal, onReply: this.configReply(category, value) })
    return true
  }

  private async applyMode(mode: string, signal: AbortSignal): Promise<void> {
    if (mode === this.currentMode)
      return
    if (configOptionsOf(this.configOptions, 'mode') !== undefined) {
      let applied = false
      try {
        applied = await this.requestSetConfig('mode', mode, signal)
      }
      catch (error) {
        if (signal.aborted || this.dead || fatalSessionError(error))
          throw error
      }
      if (applied) {
        if (this.currentMode !== mode)
          throw modeRefused(mode)
        return
      }
    }
    try {
      await acpRequest(this.transport, 'session/set_mode', { sessionId: this.id, modeId: mode }, { timeoutMs: 10_000, signal, onReply: this.configReply('mode', mode) })
    }
    catch (error) {
      if (signal.aborted || fatalSessionError(error))
        throw error
      throw modeRefused(mode, error)
    }
    if (this.currentMode !== mode)
      throw modeRefused(mode)
  }

  // `agy models` and legacy ACP use concrete ids; the modern selector
  // normalizes them to a base and a separate thought_level in its reply.
  private resolveSelection(model?: string, effort?: string): { model?: string, effort?: string } {
    if (model && this.catalog.has(model)) {
      const choices = flattenOptions(configOptionsOf(this.configOptions, 'model')?.options)
      const base = choices.find(item => variantLevel(model, item.value))?.value
      if (base && !choices.some(item => item.value === model))
        return { model: base, effort: effort ?? variantLevel(model, base) }
    }
    return { model, effort }
  }

  private concreteId(model: string, effort?: string): string | undefined {
    if (this.catalog.has(model))
      return undefined
    const variants = [...this.catalog.keys()].filter(id => variantLevel(id, model))
    const initial = this.initialModelId && variantLevel(this.initialModelId, model)
    const target = effort ?? this.defaultEffortsByModel.get(model) ?? initial
    if (!target)
      return variants.length === 1 ? variants[0] : undefined
    const selected = variants.find(id => variantLevel(id, model) === target)
    if (!selected && variants.length && effort)
      throw modelUnavailable(`${model}-${effort}`)
    return selected
  }

  private async applyModel(model: string, effort: string | undefined, signal: AbortSignal): Promise<void> {
    const priorEffort = this.currentEffort
    const priorThought = configOptionsOf(this.configOptions, 'thought_level')
    const set = async (id: string): Promise<void> => {
      signal.throwIfAborted()
      if (!await this.requestSetConfig('model', id, signal))
        await acpRequest(this.transport, 'session/set_model', { sessionId: this.id, modelId: id }, { timeoutMs: 10_000, signal, onReply: this.configReply('model', id) })
    }
    const selector = configOptionsOf(this.configOptions, 'model')
    let variant = !selector || this.concreteOnly.has(model) ? this.concreteId(model, effort) : undefined
    this.appliedVariant = undefined
    this.currentModel = undefined
    try {
      await set(variant ?? model)
    }
    catch (error) {
      // Only an explicit pre-dispatch rejection allows a second setter. No
      // prompt retry, cross-model fallback, or guessed `<name>-high` ids.
      if (signal.aborted || this.dead || this.currentTurn?.cancelled || variant || !isRecord(error)
        || error.code !== 'LOCAL_AGENT_MODEL' || error.rpcCode !== -32602 || (error.status !== undefined && error.status !== 400)) {
        throw error
      }
      variant = this.concreteId(model, effort)
      if (!variant && this.executable && !this.catalog.size) {
        const exe = this.executable
        const res = await runBoundedCommand(exe.file, [...exe.prefixArgs, 'models'], {
          cwd: this.cwd,
          env: exe.probeEnv ?? exe.env,
          signal,
          timeoutMs: 5000,
          maxBytes: 64 * 1024,
        })
        signal.throwIfAborted()
        if (res.code === 0 && !res.overflowed && !res.timedOut && !res.aborted) {
          for (const item of parseAgyModelsCliOutput(res.stdout))
            this.catalog.set(item.id, item)
        }
        variant = this.concreteId(model, effort)
      }
      if (!variant || this.currentTurn?.cancelled || this.dead)
        throw error
      await set(variant)
      this.concreteOnly.add(model)
    }
    const reported = configOptionValue(this.configOptions, 'model')
    if (reported && reported !== model && reported !== variant)
      throw Object.assign(new Error(`Antigravity did not switch to model "${model}".`), { code: 'LOCAL_AGENT_MODEL' })
    this.currentModel = model
    this.knownModel = model
    if (variant) {
      this.appliedVariant = variant
      this.currentEffort = effort
      return
    }
    const switchedEffort = priorThought !== configOptionsOf(this.configOptions, 'thought_level') ? configOptionValue(this.configOptions, 'thought_level') : undefined
    // DS Bot treats a switched thought level as the new model's default only
    // when it differs from the level explicitly selected before the switch.
    if (switchedEffort !== undefined && (priorEffort === undefined || switchedEffort !== priorEffort)) {
      this.defaultEffort = switchedEffort
      this.defaultEffortsByModel.set(model, switchedEffort)
    }
    else {
      this.defaultEffort = this.defaultEffortsByModel.get(model)
    }
    // A model switch may reset or keep the thinking level: always re-apply the
    // requested effort afterwards.
    this.currentEffort = undefined
  }

  private async applyEffort(effort: string | undefined, signal: AbortSignal): Promise<void> {
    const target = effort ?? this.defaultEffort
    if (target === undefined) {
      if (effort === undefined)
        this.currentEffort = undefined
      return
    }
    try {
      if (!await this.requestSetConfig('thought_level', target, signal) || configOptionValue(this.configOptions, 'thought_level') !== target)
        return
    }
    catch (error) {
      if (signal.aborted || this.dead || fatalSessionError(error))
        throw error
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
    if (!turn?.running || turn.cancelled || this.dead)
      return false
    return this.toolCalls.size > 0 || this.asyncSubagents.size > 0
  }
}

async function initializeAcp(transport: JsonRpcTransport, signal: AbortSignal): Promise<Record<string, unknown>> {
  const res = await acpRequest(transport, 'initialize', {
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

// The shared transport retains numeric JSON-RPC codes only. Observe the
// original error synchronously for ACP provider codes and structured messages;
// never attach the raw packet (which may contain credentials) to an Error.
async function acpRequest(
  transport: JsonRpcTransport,
  method: string,
  params: Record<string, unknown>,
  options: NonNullable<Parameters<typeof transport.request<Record<string, unknown>>>[2]>,
): Promise<Record<string, unknown>> {
  let wire: unknown
  try {
    return await transport.request<Record<string, unknown>>(method, params, {
      ...options,
      onReply(result, error) {
        wire = error
        options.onReply?.(result, error)
      },
    })
  }
  catch (error) {
    if (options.signal?.aborted || !(error instanceof Error))
      throw error
    const outer = isRecord(wire) ? wire : {}
    const data = isRecord(outer.data) ? outer.data : {}
    const nested = isRecord(data.error) ? data.error : {}
    const exit = /^CLI process exited \(code=([^,]+), signal=[^)]+\)/.exec(error.message)
    const exited = wire == null && (transport.dead || exit !== null)
    if (wire == null && !exited)
      throw error
    const reason = isRecord(outer.message) && typeof outer.message.reason === 'string'
      ? JSON.stringify({ reason: outer.message.reason })
      : error.message
    const main = exit && exited
      ? `Antigravity exited (${exit[1]}): ${transport.stderrTail().slice(-3).map(line => line.split('\r').at(-1)).join(' | ')}`
      : reason
    const rawDetails = [main, nested.message, nested.detail, data.message, data.detail]
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    const details = rawDetails.map(activityDiagnostic)
    const text = [...new Set(details)].join(': ')
    const statuses = [nested, data, outer].flatMap(item => [item.status, item.statusCode, item.status_code])
    const status = [...statuses, /\bHTTP\s+([1-5]\d\d)\b/i.exec(text)?.[1]]
      .map(value => typeof value === 'string' && /^[1-5]\d\d$/.test(value) ? Number(value) : value)
      .find((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599)
    const provider = [nested.code, data.code, outer.code].find((item): item is string => typeof item === 'string' && /^[\w.-]{1,96}$/.test(item.trim()) && activityDiagnostic(item) === item.trim())?.trim()
    const key = provider?.toLowerCase().replaceAll('-', '_') ?? ''
    const rpcCode = typeof outer.code === 'number' ? outer.code : undefined
    let code = provider ?? 'LOCAL_AGENT_ERROR'
    const network = status === undefined && isNetworkError(rawDetails.join('\n'))
    if (status === 429) {
      code = 'LOCAL_AGENT_QUOTA'
    }
    else if (status === 503 || status === 529 || (!exited && /\bdatabase (?:is )?(?:locked|busy)\b|\bsqlite_busy\b/i.test(text))) {
      code = 'LOCAL_AGENT_BUSY'
    }
    else if (network) {
      code = 'TRANSPORT'
    }
    else if (status === 401 || /^(?:auth_failed|unauthorized|unauthenticated|authentication_failed|not_logged_in|invalid_token)$/.test(key)) {
      code = 'LOCAL_AGENT_SIGNIN'
    }
    else if (/^(?:rate_limit(?:_exceeded)?|too_many_requests|quota_exceeded|insufficient_quota|usage_limit_exceeded|resource_exhausted)$/.test(key)) {
      code = 'LOCAL_AGENT_QUOTA'
    }
    else if (/^(?:overloaded(?:_error)?|service_unavailable)$/.test(key)) {
      code = 'LOCAL_AGENT_BUSY'
    }
    else if (/^context_(?:length|window)_exceeded$/.test(key)) {
      code = 'CONTEXT_WINDOW_EXCEEDED'
    }
    else if (key === 'no_adapter') {
      code = 'LOCAL_AGENT_MISSING'
    }
    else if (key === '' || /^(?:invalid_request(?:_error)?|bad_request|http_400|content_filter|usage_policy_violation)$/.test(key)) {
      if (/rate[ _-]?limit|too many requests|tokens per minute|quota|usage limit|resource[ _-]?exhausted|exhausted your capacity/i.test(text))
        code = 'LOCAL_AGENT_QUOTA'
      else if (/temporarily overloaded|service unavailable/i.test(text))
        code = 'LOCAL_AGENT_BUSY'
      else if (rpcCode === -32000 || /not signed in|not logged in|login required|unauthorized|unauthenticated|token (?:has )?expired|authentication (?:required|failed)|auth failed/i.test(text))
        code = 'LOCAL_AGENT_SIGNIN'
      else if (/prompt is too long|context[ _-]?(?:window|length)[ _-]?(?:exceeded|is full)|exceeds the (?:model's )?(?:maximum )?context/i.test(text))
        code = 'CONTEXT_WINDOW_EXCEEDED'
      else if ((status === undefined || status === 400) && (key === 'content_filter' || key === 'usage_policy_violation' || nested.type === 'usage_policy_violation' || data.type === 'usage_policy_violation' || /prompt (?:was )?rejected due to (?:our )?content policy/i.test(text)))
        code = 'INPUT_CONTENT_BLOCKED'
      else if (exited)
        code = 'LOCAL_AGENT_EXIT'
    }
    if ((status === undefined || status === 400) && rpcCode === -32602 && /\bunknown model id\s*:/i.test(text)
      && (code === 'LOCAL_AGENT_ERROR' || key === 'invalid_params' || key === 'invalid_request' || key === 'unknown_model')) {
      throw Object.assign(new Error(`${text} (JSON-RPC ${rpcCode})。请刷新 Antigravity 模型列表并重新选择模型和思考档位。`), { code: 'LOCAL_AGENT_MODEL', rpcCode, status })
    }
    const suffix = code === 'LOCAL_AGENT_SIGNIN' ? ' Sign in with: agy acp --login.' : code === 'LOCAL_AGENT_ERROR' && rpcCode !== undefined ? ` (JSON-RPC ${rpcCode})` : ''
    throw Object.assign(new Error(`${text || 'Antigravity ACP request failed.'}${suffix}`), { code, rpcCode, ...(status !== undefined ? { status } : {}) })
  }
}

// A fresh peer can occasionally return only the mode selector, then reject
// *every* model id. Reopen the exact id before any prompt. Keep the original
// new/load distinction because the adapter uses it to decide history replay.
const coldRecovery = Symbol('coldRecovery')
type AgyOpenOptions = DriverOpenOptions & { cancelAckTimeoutMs?: number, [coldRecovery]?: { loaded: boolean, attempts: number } }

export const agyDriver: KernelDriver = {
  kernelId: 'agy',

  effectiveContextWindow(query: DriverContextWindowQuery): number | undefined {
    return resolveAgyContextWindow(query)
  },

  async listModels(executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }): Promise<KernelModelOption[]> {
    opts.signal.throwIfAborted()
    let supportsImages = false
    const [cliRes, result] = await Promise.all([
      runBoundedCommand(executable.file, [...executable.prefixArgs, 'models'], {
        cwd: opts.cwd,
        ...(executable.probeEnv ? { env: executable.probeEnv } : {}),
        timeoutMs: 10_000,
        maxBytes: 64 * 1024,
        signal: opts.signal,
      }).catch(() => ({ code: 1, stdout: '' })),
      (async (): Promise<Record<string, unknown>> => {
        const transport = new JsonRpcTransport({
          file: executable.file,
          args: [...executable.prefixArgs, 'acp'],
          cwd: opts.cwd,
          ...(executable.probeEnv ? { env: executable.probeEnv } : {}),
        })
        try {
          const init = await initializeAcp(transport, opts.signal)
          supportsImages = acpSupportsImages(init)
          const res = await acpRequest(transport, 'session/new', {
            cwd: opts.cwd,
            mcpServers: [],
          }, { timeoutMs: 15_000, signal: opts.signal })
          return res ?? {}
        }
        catch {
          return {}
        }
        finally {
          await transport.close()
        }
      })(),
    ])

    opts.signal.throwIfAborted()
    const catalog = new Map<string, KernelModelOption>()
    rememberAvailableModels(catalog, result)
    if (cliRes.code === 0 && cliRes.stdout) {
      for (const extra of parseAgyModelsCliOutput(cliRes.stdout)) {
        if (!catalog.has(extra.id))
          catalog.set(extra.id, extra)
      }
    }
    const configOptions = validConfigOptions(result.configOptions)
    const currentModelId = isRecord(result.models) && typeof result.models.currentModelId === 'string' ? result.models.currentModelId.trim() : ''
    const configuredModel = currentModelId || configOptionValue(configOptions, 'model')?.trim()
    return modelsFromCatalog(configOptions, catalog, supportsImages, undefined, configuredModel || undefined)
  },

  async openSession(
    executable: ResolvedExecutable,
    opts: DriverOpenOptions,
  ): Promise<KernelDriverSession> {
    opts.signal.throwIfAborted()
    if (opts.resumeOnly && !opts.resumeId?.trim())
      throw new Error('Antigravity ACP requires a saved session id for resume-only requests.')
    const timing = opts as AgyOpenOptions
    const recovery = timing[coldRecovery]
    let sessionRef: AgyDriverSession | undefined
    const bufferedNotifications: Array<{ method: string, params: unknown }> = []
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, 'acp'],
      cwd: opts.cwd,
      ...(executable.env ? { env: executable.env } : {}),
      onNotification: (method, params) => {
        if (sessionRef) {
          sessionRef.handleNotification(method, params)
        }
        else if (method === 'session/update' && isRecord(params) && isRecord(params.update)
          && ['available_commands_update', 'current_mode_update', 'config_option_update'].includes(String(params.update.sessionUpdate))) {
          if (bufferedNotifications.length >= 128)
            bufferedNotifications.shift()
          bufferedNotifications.push({ method, params })
        }
      },
      onRequest: (_id, method, params) => sessionRef
        ? sessionRef.handleRequest(method, params)
        : Promise.resolve({ outcome: { outcome: 'cancelled' } }),
    })

    try {
      const init = await initializeAcp(transport, opts.signal)
      const supportsImages = acpSupportsImages(init)
      const modes = acpMcpModes(init, opts.mcp)
      let lastError: unknown
      const missingSession = /session (?:not found|does not exist|unknown)|unknown session/i
      const methods = opts.resumeId ? ['session/load', 'session/resume'] : []
      if (!opts.resumeOnly)
        methods.push('session/new')
      for (const method of methods) {
        const loaded = method !== 'session/new'
        for (const mode of modes) {
          bufferedNotifications.length = 0
          let result: Record<string, unknown>
          try {
            result = await acpRequest(transport, method, {
              ...(loaded ? { sessionId: opts.resumeId } : {}),
              cwd: opts.cwd,
              mcpServers: acpMcpServers(opts.mcp, mode),
            }, { timeoutMs: 20_000, signal: opts.signal })
          }
          catch (error) {
            if (opts.signal.aborted || transport.dead || fatalSessionError(error))
              throw error
            const unsupported = isRecord(error) && error.rpcCode === -32601
            if (!unsupported || !isRecord(lastError) || (lastError.rpcCode === -32601 && !missingSession.test(String(lastError.message))))
              lastError = error
            if (unsupported)
              break
            continue
          }
          opts.signal.throwIfAborted()
          const sessionId = result?.sessionId ?? (loaded ? opts.resumeId : undefined)
          if (loaded && sessionId !== opts.resumeId)
            throw Object.assign(new Error(`Invalid Antigravity ACP session id returned by ${method}.`), { code: 'LOCAL_AGENT_SESSION_LOST' })
          if (!isRecord(result) || typeof sessionId !== 'string' || !sessionId.trim())
            throw new Error(`Invalid Antigravity ACP session id returned by ${method}.`)
          const options = validConfigOptions(result.configOptions)
          const cold = isRecord(init.agentInfo) && init.agentInfo.name === 'Antigravity ACP Server'
            && isRecord(init.agentCapabilities) && init.agentCapabilities.loadSession === true
            && configOptionsOf(options, 'mode') && !configOptionsOf(options, 'model')
            && !(isRecord(result.models) && Array.isArray(result.models.availableModels) && result.models.availableModels.length)
          if (cold) {
            const attempts = recovery?.attempts ?? 0
            if (attempts >= 2) {
              throw Object.assign(new Error('Antigravity 未能加载模型列表，已停止发送。请检查网络并刷新模型列表，无需重新登录。'), { code: 'LOCAL_AGENT_BUSY' })
            }
            await transport.close()
            await delay(250 * (attempts + 1), undefined, { signal: opts.signal })
            const reopen: AgyOpenOptions = {
              ...opts,
              resumeOnly: true,
              resumeId: sessionId,
              [coldRecovery]: { loaded: recovery?.loaded ?? loaded, attempts: attempts + 1 },
            }
            return await agyDriver.openSession(executable, reopen)
          }
          sessionRef = new AgyDriverSession(transport, sessionId, opts.cwd, result, supportsImages, recovery?.loaded ?? loaded, mode !== 'none' ? opts.mcp?.name : undefined, {
            executable,
            ...(typeof timing.cancelAckTimeoutMs === 'number' ? { cancelAckTimeoutMs: timing.cancelAckTimeoutMs } : {}),
            permissionMode: opts.permissionMode,
          })
          for (const buffered of bufferedNotifications)
            sessionRef.handleNotification(buffered.method, buffered.params)
          bufferedNotifications.length = 0
          return sessionRef
        }
      }
      if (opts.resumeOnly && lastError instanceof Error && missingSession.test(lastError.message))
        throw Object.assign(lastError, { code: 'LOCAL_AGENT_SESSION_LOST' })
      throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'ACP session could not be opened.'))
    }
    catch (error) {
      await transport.close()
      throw error
    }
  },
}
