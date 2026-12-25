import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelInputModality, KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { ApprovalPolicy, DriverContentBlock, DriverEvent, DriverMcpConfig, DriverOpenOptions, DriverQuestionAnswer, DriverQuestionItem, DriverToolKind, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { DEFAULT_MODEL_ID, PLUGIN_ID } from '../../shared/constants'
import { activityDiagnostic } from '../utils/activity-diagnostic'
import { isNetworkError } from '../utils/network'
import { withSystemPromptBlocks } from './content'
import { JsonRpcTransport } from './jsonrpc'

const CANCEL_ACK_TIMEOUT_MS = 3_000
const TURN_START_TIMEOUT_MS = 60_000
const COMPACTION_TIMEOUT_MS = 120_000
const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const NON_ACTIVITY_ITEMS = new Set([
  'userMessage',
  'user_message',
  'developerMessage',
  'developer_message',
  'contextCompaction',
  'context_compaction',
])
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

type EventSink = (event: DriverEvent) => void
type InterruptOutcome = 'completed' | 'failed' | 'timeout'

interface PendingStart {
  aborted: boolean
  promise: Promise<string | undefined>
  waitPromise: Promise<void>
  release: () => void
  steerReady?: ReturnType<typeof waitResult<void>>
  timer?: ReturnType<typeof setTimeout>
}

interface PendingInterrupt {
  turnId: string
  promise: Promise<InterruptOutcome>
  settle: (outcome?: InterruptOutcome) => void
}

interface RunTerminal {
  handler: EventSink
  resolve: () => void
  reject: (error: Error) => void
  turnId?: string
  retry?: { turnId: string, failure: ReturnType<typeof codexFailure> }
}

interface CompactionState {
  turnId?: string
  aborted: boolean
  resolved: boolean
  resolve: (ok: boolean) => void
  released: Promise<void>
  release: () => void
  timer?: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  onAbort?: () => void
}

interface AgentMessageState {
  known: string
  emitted: string
  phase?: string
  revision?: number
}

interface ReasoningState {
  deltaSummary: string[]
  deltaContent: string[]
  emittedSummary: string[]
  emittedContent: string[]
  lastSegment?: string
  emittedAny: boolean
  endsWithNewline: boolean
  pendingSeparator: boolean
  revision?: number
}

interface ItemState {
  message?: AgentMessageState
  reasoning?: ReasoningState
}

interface CodexTotals {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  reasoningOutputTokens: number
}

function codexQuestionItems(raw: unknown): DriverQuestionItem[] {
  if (!Array.isArray(raw))
    return []
  const out: DriverQuestionItem[] = []
  raw.forEach((value, index) => {
    const question = recordOf(value)
    if (!question)
      return
    const id = stringOf(question.id) ?? `q${index}`
    const options = Array.isArray(question.options)
      ? question.options.flatMap((option) => {
          const entry = recordOf(option)
          const label = stringOf(entry?.label)
          if (!label)
            return []
          const description = stringOf(entry?.description)
          return [{ label, ...(description ? { description } : {}) }]
        })
      : undefined
    out.push({
      id,
      question: stringOf(question.question) ?? '',
      ...(stringOf(question.header) ? { header: stringOf(question.header) } : {}),
      ...(options !== undefined ? { options } : {}),
      ...(typeof question.isOther === 'boolean' ? { isOther: question.isOther } : {}),
      ...(typeof question.isSecret === 'boolean' ? { isSecret: question.isSecret } : {}),
    })
  })
  return out
}

function codexAnswerMap(
  questions: readonly DriverQuestionItem[],
  answers: readonly DriverQuestionAnswer[] | null,
): Record<string, { answers: string[] }> {
  const byId = new Map((answers ?? []).map(answer => [answer.id, answer]))
  // Question ids come from the peer and may be JS prototype keys.
  const out: Record<string, { answers: string[] }> = Object.create(null)
  for (const question of questions) {
    const answer = byId.get(question.id)
    const values = answer === undefined
      ? []
      : [
          ...answer.selected,
          ...(typeof answer.custom === 'string' && answer.custom.trim() !== '' ? [answer.custom.trim()] : []),
        ]
    out[question.id] = { answers: values }
  }
  return out
}

function approvalPolicyFor(mode: PermissionMode, approvalPolicy: ApprovalPolicy): string {
  if (approvalPolicy === 'never')
    return 'never'
  if (mode === 'full-access')
    return 'never'
  return 'on-request'
}

function threadSandboxFor(mode: PermissionMode): string {
  if (mode === 'full-access')
    return 'danger-full-access'
  if (mode === 'read-only')
    return 'read-only'
  return 'workspace-write'
}

function turnSandboxPolicyFor(mode: PermissionMode, cwd: string): Record<string, unknown> {
  if (mode === 'full-access')
    return { type: 'dangerFullAccess' }
  if (mode === 'read-only')
    return { type: 'readOnly', networkAccess: false }
  return {
    type: 'workspaceWrite',
    writableRoots: [cwd],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  }
}

function mcpToolApprovalElicitation(data: Record<string, unknown>): { serverName: string, message?: string } | undefined {
  const meta = data._meta && typeof data._meta === 'object' ? data._meta as Record<string, unknown> : undefined
  if (meta?.codex_approval_kind !== 'mcp_tool_call')
    return undefined
  return {
    serverName: typeof data.serverName === 'string' && data.serverName ? data.serverName : 'MCP server',
    ...(typeof data.message === 'string' && data.message ? { message: data.message } : {}),
  }
}

function unsupportedServerRequest(method: string): Error & { code: number } {
  return Object.assign(new Error(`Codex server request "${method}" is not supported by dsh-third-kernel.`), { code: -32601 })
}

function codexMcpConfig(mcp: DriverMcpConfig | undefined): Record<string, unknown> {
  if (!mcp)
    return {}
  return {
    config: {
      mcp_servers: {
        [mcp.name]: {
          command: process.execPath,
          args: [mcp.bridgePath, '--no-notification-stream'],
          // Under 'never', Codex refuses unclassified tools before sending
          // elicitation. Scope the exception to this server's host question.
          tools: { ask_user_question: { approval_mode: 'approve' } },
          env: {
            ELECTRON_RUN_AS_NODE: '1',
            THIRD_KERNEL_MCP_URL: mcp.url,
            THIRD_KERNEL_MCP_TOKEN: mcp.token,
            NO_PROXY: '127.0.0.1,localhost,::1',
            no_proxy: '127.0.0.1,localhost,::1',
          },
        },
      },
    },
  }
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function threadIdOf(res: Record<string, unknown> | undefined): string | undefined {
  const thread = recordOf(res?.thread)
  if (typeof thread?.id === 'string' && thread.id)
    return thread.id
  return typeof res?.threadId === 'string' && res.threadId ? res.threadId : undefined
}

function turnIdOf(reply: Record<string, unknown> | undefined): string | undefined {
  return stringOf(recordOf(reply?.turn)?.id) ?? stringOf(reply?.id) ?? stringOf(reply?.turnId)
}

function codexInputFor(blocks: readonly DriverContentBlock[], systemPrompt?: string): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = []
  for (const block of systemPrompt ? withSystemPromptBlocks(blocks, systemPrompt) : blocks) {
    if (block.type === 'image')
      input.push({ type: 'image', url: `data:${block.mediaType};base64,${block.base64}` })
    else if (block.text !== '')
      input.push({ type: 'text', text: block.text, text_elements: [] })
  }
  if (input.length === 0)
    input.push({ type: 'text', text: '', text_elements: [] })
  return input
}

function effortRank(id: string): number {
  const rank = EFFORT_ORDER.indexOf(id.trim().toLowerCase())
  return rank === -1 ? EFFORT_ORDER.length : rank
}

function sortEfforts<T extends { readonly id: string }>(efforts: readonly T[]): T[] {
  return efforts
    .map((effort, index) => ({ effort, index, rank: effortRank(effort.id) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.effort)
}

function normalizeEffort(raw: unknown): KernelReasoningEffort | undefined {
  if (typeof raw === 'string' && raw.trim())
    return { id: raw.trim(), name: raw.trim() }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    const id = typeof obj.reasoningEffort === 'string'
      ? obj.reasoningEffort
      : typeof obj.effort === 'string'
        ? obj.effort
        : typeof obj.id === 'string'
          ? obj.id
          : undefined
    if (!id)
      return undefined
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : id
    const description = typeof obj.description === 'string' && obj.description.trim() ? obj.description.trim() : undefined
    return { id, name, ...(description ? { description } : {}) }
  }
  return undefined
}

function normalizeCodexModel(raw: unknown): KernelModelOption | undefined {
  const obj = recordOf(raw)
  if (!obj)
    return undefined
  const id = typeof obj.model === 'string' && obj.model.trim()
    ? obj.model.trim()
    : typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : undefined
  if (!id)
    return undefined
  const name = typeof obj.displayName === 'string' && obj.displayName.trim()
    ? obj.displayName.trim()
    : typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim()
      : id
  const description = typeof obj.description === 'string' && obj.description.trim()
    ? obj.description.trim()
    : undefined
  const rawEfforts = Array.isArray(obj.supportedReasoningEfforts) ? obj.supportedReasoningEfforts : []
  const reasoningEfforts = sortEfforts(rawEfforts.map(normalizeEffort).filter((e): e is KernelReasoningEffort => e !== undefined))
  const contextWindow = typeof obj.contextWindow === 'number' && obj.contextWindow > 0 ? obj.contextWindow : undefined
  const inputModalities = Array.isArray(obj.inputModalities)
    ? obj.inputModalities.filter((item): item is KernelInputModality => item === 'text' || item === 'image')
    : []

  // DS Bot deliberately leaves Codex's default effort out: sending it on every
  // turn would override the effort the user configured in their Codex config.
  return {
    id,
    name,
    ...(description ? { description } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(inputModalities.length > 0 ? { inputModalities } : {}),
  }
}

function bareToolName(name: unknown): string {
  const text = String(name ?? '').trim()
  if (text === '')
    return ''
  const withoutMcp = text.replace(/^mcp(?:__|_)/i, '')
  const parts = withoutMcp.split(/__|[:/]/).map(part => part.trim()).filter(part => part !== '')
  let base = parts.length > 0 ? parts.at(-1)! : ''
  if (base.toLowerCase().startsWith('dsbot_') && base.toLowerCase() !== 'dsbot')
    base = base.slice('dsbot_'.length)
  return base
}

function isMetaToolCall(name: unknown): boolean {
  return META_TOOL_NAMES.has(bareToolName(name).toLowerCase())
}

function unwrapShellCommand(raw: unknown): string {
  if (Array.isArray(raw)) {
    if (raw.length >= 3 && /(?:^|\/)(?:ba|z|da|k)?sh$/.test(String(raw[0])) && /^-[a-z]*c$/i.test(String(raw[1])))
      return String(raw[2])
    return raw.join(' ')
  }
  const text = String(raw ?? '').trim()
  const match = /^(?:\/\S+\/)?(?:ba|z|da|k)?sh\s+-[a-z]*c\s+(\S[\s\S]*)$/i.exec(text)
  if (!match)
    return text
  const body = match[1].trim()
  if ((body.startsWith('"') && body.endsWith('"')) || (body.startsWith('\'') && body.endsWith('\''))) {
    const quote = body[0]
    const inner = body.slice(1, -1)
    return quote === '"' ? inner.replace(/\\(["\\$`])/g, '$1') : inner.replace(/'\\''/g, '\'')
  }
  return body
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

interface CodexToolView {
  readonly kind: DriverToolKind
  readonly name: string
  readonly title: string
  readonly detail?: string
  readonly command?: string
  readonly cwd?: string
  readonly output?: string
  readonly exitCode?: number
  readonly durationMs?: number
  readonly failed?: boolean
}

function codexToolView(item: Record<string, unknown>): CodexToolView | undefined {
  const type = stringOf(item.type)
  if (!type)
    return undefined
  const status = stringOf(item.status)
  const statusFailed = status === 'failed' || status === 'declined'
  const durationMs = numberValue(item.durationMs)
  switch (type) {
    case 'commandExecution': {
      const command = unwrapShellCommand(item.command)
      const exitCode = numberValue(item.exitCode)
      const output = stringOf(item.aggregatedOutput)
      const cwd = stringOf(item.cwd)
      return {
        kind: 'command',
        name: type,
        title: command || 'Run command',
        ...(command ? { command } : {}),
        ...(cwd ? { cwd } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        failed: statusFailed || (exitCode !== undefined && exitCode !== 0),
      }
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes : []
      const paths: string[] = []
      const details: string[] = []
      for (const raw of changes) {
        const change = recordOf(raw)
        if (!change)
          continue
        const path = stringOf(change.path)
        if (path)
          paths.push(path)
        const diff = typeof change.diff === 'string' && change.diff ? `\n${change.diff}` : ''
        details.push(`${stringOf(change.kind) ?? 'update'} ${path ?? 'file'}${diff}`)
      }
      const title = paths.length > 0
        ? `Edit ${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` (+${paths.length - 3} more)` : ''}`
        : 'Edit files'
      return {
        kind: 'edit',
        name: type,
        title,
        ...(details.length > 0 ? { detail: details.join('\n\n') } : {}),
        failed: statusFailed,
      }
    }
    case 'mcpToolCall': {
      const tool = stringOf(item.tool) ?? 'tool'
      const server = stringOf(item.server)
      const args = recordOf(item.arguments)
      const result = recordOf(item.result)
      const rawContent = Array.isArray(result?.content) ? result.content : []
      const parts: string[] = []
      for (const raw of rawContent) {
        const block = recordOf(raw)
        if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '')
          parts.push(block.text)
      }
      const error = recordOf(item.error)
      const message = stringOf(error?.message)
      return {
        kind: 'mcp',
        name: tool,
        title: server ? `${server}/${tool}` : tool,
        ...(args ? { detail: JSON.stringify(args) } : {}),
        ...(parts.length > 0 ? { output: parts.join('\n') } : message ? { output: message } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        failed: statusFailed || message !== undefined,
      }
    }
    case 'dynamicToolCall': {
      const tool = stringOf(item.tool) ?? 'tool'
      const items = Array.isArray(item.contentItems) ? item.contentItems : []
      const output = items
        .map(raw => stringOf(recordOf(raw)?.text))
        .filter((text): text is string => text !== undefined)
        .join('\n')
      return {
        kind: 'other',
        name: tool,
        title: tool,
        ...(output ? { output } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        failed: statusFailed || item.success === false,
      }
    }
    case 'webSearch': {
      const action = recordOf(item.action)
      const queries = Array.isArray(action?.queries)
        ? action.queries.filter((query): query is string => typeof query === 'string' && query !== '')
        : []
      return {
        kind: 'web',
        name: type,
        title: stringOf(item.query) ?? (queries.length > 0 ? queries.join(', ') : 'Web search'),
        ...(action ? { detail: JSON.stringify(action) } : {}),
        failed: statusFailed,
      }
    }
    case 'imageView':
      return { kind: 'read', name: type, title: stringOf(item.path) ?? 'View image', failed: statusFailed }
    case 'imageGeneration': {
      const savedPath = stringOf(item.savedPath)
      const prompt = stringOf(item.revisedPrompt)
      return {
        kind: 'other',
        name: type,
        title: 'Generate image',
        ...(prompt ? { detail: prompt } : {}),
        ...(savedPath ? { output: savedPath } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        failed: statusFailed,
      }
    }
    case 'collabAgentToolCall':
      return { kind: 'other', name: type, title: `Agent ${stringOf(item.tool) ?? 'tool call'}`, failed: statusFailed }
    case 'sleep': {
      const delay = numberValue(item.durationMs)
      return {
        kind: 'other',
        name: type,
        title: delay !== undefined ? `Sleep ${delay}ms` : 'Sleep',
        ...(delay !== undefined ? { durationMs: delay } : {}),
      }
    }
    default:
      return undefined
  }
}

function toolItemId(item: Record<string, unknown>): string | undefined {
  const id = item.id
  if (typeof id === 'string' && id !== '')
    return id
  if (typeof id === 'number' && Number.isFinite(id))
    return String(id)
  return undefined
}

function codexTotals(total: unknown): CodexTotals | undefined {
  const obj = recordOf(total)
  if (!obj)
    return undefined
  if (typeof obj.inputTokens !== 'number' && typeof obj.outputTokens !== 'number')
    return undefined
  const number = (key: string): number => typeof obj[key] === 'number' ? Math.max(0, obj[key] as number) : 0
  return {
    inputTokens: number('inputTokens'),
    outputTokens: number('outputTokens'),
    cachedInputTokens: number('cachedInputTokens'),
    cacheWriteInputTokens: number('cacheWriteInputTokens'),
    reasoningOutputTokens: number('reasoningOutputTokens'),
  }
}

function codexFailure(raw: unknown, fallback: string): Pick<Extract<DriverEvent, { type: 'error' }>, 'message' | 'code' | 'status'> {
  const error = recordOf(raw)
  const data = recordOf(error?.data)
  const details = [error, data, recordOf(error?.error), recordOf(data?.error)].filter((entry): entry is Record<string, unknown> => !!entry)
  const codes: unknown[] = []
  const messages: unknown[] = []
  let status: number | undefined
  for (const detail of details) {
    const info = recordOf(detail.codexErrorInfo)
    const statuses = [detail.status, detail.statusCode, detail.httpStatusCode, detail.http_status_code, info?.httpStatusCode, ...Object.values(info ?? {}).map(value => recordOf(value)?.httpStatusCode)]
    status ??= statuses.map(value => typeof value === 'string' && /^[45]\d\d$/.test(value) ? Number(value) : value)
      .find((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 400 && n <= 599)
    codes.push(detail.code, detail.type, detail.providerCode, detail.errorCode, detail.codexErrorInfo, info?.code, info?.type, ...Object.keys(info ?? {}))
    messages.push(detail.message, detail.additionalDetails, detail.detail)
  }
  const text = [...messages, raw].filter((value): value is string => typeof value === 'string' && value.trim() !== '')
  const normalized = codes.filter((value): value is string => typeof value === 'string').map(value => value.trim().replace(/[_-]/g, '').toLowerCase())
  const diagnostic = text.join('\n')
  const http = diagnostic.match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?|(?:unexpected )?status(?: code)?)\s*(?:[:=]\s*)?([45]\d\d)\b/i)
  if (status === undefined && http)
    status = Number(http[1])
  // A transport failure (e.g. HTTP 403/500) takes precedence over refusal
  // wording in its body. Do not treat arbitrary *policy* enums as refusals.
  const blocked = (status === undefined || status === 400) && (
    codes.some(code => typeof code === 'string' && /^(?:usagepolicyviolation|misalignmentpolicyviolation|contentpolicyviolation|contentfilter|inputcontentblocked|moderationblocked|safetyviolation|cyberpolicy|datainspectionfailed|sensitivewordsdetected)$/i.test(code.trim().replace(/[_-]/g, '')))
    || messages.some(text => typeof text === 'string' && /^(?:(?:the|this|your) )?(?:prompt|input|message|request|content) (?:(?:was|is|has been) )?(?:blocked|rejected|refused) (?:by|due to) (?:(?:our|the) )?(?:content|safety|usage) polic(?:y|ies)\b/i.test(text.trim()))
  )
  const network = status === undefined && (isNetworkError(diagnostic) || normalized.includes('httpconnectionfailed'))
  let code = 'LOCAL_AGENT_ERROR'
  if (network) {
    code = 'TRANSPORT'
  }
  else if (status === 401 || normalized.some(c => /^(?:unauthorized|unauthenticated|authenticationerror|authfailed|invalidapikey|invalidtoken|tokenexpired|refreshtokenreused)$/.test(c))
    || /\b(?:not (?:signed|logged) in|login required|unauthorized|unauthenticated|authentication failed|auth failed|token (?:has )?expired|invalid api key)\b/i.test(diagnostic)) {
    code = 'LOCAL_AGENT_SIGNIN'
  }
  else if (status === 429 || normalized.some(c => /^(?:ratelimitexceeded|usagelimitexceeded|insufficientquota|quotaexceeded)$/.test(c))
    || /\b(?:rate limit exceeded|usage limit reached|you've hit your usage limit|quota exceeded|too many requests)\b/i.test(diagnostic)) {
    code = 'LOCAL_AGENT_QUOTA'
  }
  else if (status === 503 || status === 529 || normalized.some(c => /^(?:serveroverloaded|serviceunavailable|overloaded)$/.test(c))) {
    code = 'LOCAL_AGENT_BUSY'
  }
  else if (blocked) {
    code = 'INPUT_CONTENT_BLOCKED'
  }
  else if ((status === undefined || status === 404) && (normalized.includes('threadnotfound')
    || /^(?:missing|lost|(?:thread not found|unknown thread|no rollout found for thread id)(?:[: ]+[\w-]+)?)[.!]?$/i.test(text[0]?.trim() ?? ''))) {
    code = 'LOCAL_AGENT_SESSION_LOST'
  }
  return {
    message: activityDiagnostic(text[0] ?? fallback) || fallback,
    code,
    ...(status !== undefined ? { status } : {}),
  }
}

// RPC data can include credential-bearing diagnostics. Preserve the typed
// failure, never the original response object or unsanitized nested cause.
function codexRpcError(raw: unknown): Error & { code: string, status?: number } {
  const failure = codexFailure(raw, 'Codex request failed.')
  const code = recordOf(raw)?.code
  return Object.assign(new Error(failure.message), {
    code: typeof code === 'string' && code.startsWith('LOCAL_AGENT_') ? code : failure.code!,
    ...(failure.status !== undefined ? { status: failure.status } : {}),
  })
}

function waitResult<T>(): { promise: Promise<T>, resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

// Exec/network policy amendments can grant persistent access. They are neither
// one-shot approvals nor refusals, even if their payload contains "deny".
function approvalChoices(raw: unknown): PermissionOption[] {
  const decisions = raw == null ? ['accept', 'decline'] : Array.isArray(raw) ? raw : []
  const options: PermissionOption[] = []
  for (const optionId of new Set(decisions)) {
    if (typeof optionId !== 'string')
      continue
    let kind: PermissionOption['kind']
    if (optionId === 'accept' || optionId === 'approved')
      kind = 'allow_once'
    else if (optionId === 'acceptForSession' || optionId === 'approved_for_session')
      kind = 'allow_always'
    else if (['decline', 'declined', 'deny', 'denied', 'cancel', 'abort'].includes(optionId))
      kind = 'reject_once'
    else
      continue
    options.push({ optionId, name: optionId, kind })
  }
  return options
}

function approvalDecision(options: readonly PermissionOption[], chosen: string | null, legacy: boolean, cancelled: boolean): unknown {
  const selected = options.find(option => option.optionId === chosen)
  if (selected?.kind === 'allow_once')
    return { decision: legacy ? 'approved' : 'accept' }
  if (selected?.kind === 'allow_always')
    return { decision: legacy ? 'approved_for_session' : 'acceptForSession' }
  const isCancel = (option: PermissionOption): boolean => option.optionId === 'cancel' || option.optionId === 'abort'
  const canDecline = options.some(option => option.kind === 'reject_once' && !isCancel(option))
  if (selected ? isCancel(selected) : (cancelled || !canDecline) && options.some(isCancel))
    return { decision: legacy ? 'abort' : 'cancel' }
  return { decision: legacy ? { denied: { rejection: 'Declined by client.' } } : 'decline' }
}

class CodexDriverSession implements KernelDriverSession {
  readonly id: string
  readonly kernelId = 'codex' as const
  readonly cwd: string
  readonly resumed: boolean
  readonly forked: boolean
  private readonly transport: JsonRpcTransport
  private pendingSystemPrompt?: string
  private activeTurnId?: string
  private completedTurnId?: string
  private readonly terminalTurns = new Set<string>()
  private readonly cancelledTurns = new Set<string>()
  private pendingStart?: PendingStart
  private pendingInterrupt?: PendingInterrupt
  private interruptFailed = false
  private activeHandler?: EventSink
  private runTerminal?: RunTerminal
  private closedError?: Error
  private brokenError?: Error
  private awaitingFirstPrompt: boolean
  private lastTotal?: CodexTotals
  private readonly itemStates = new Map<string, ItemState>()
  private readonly anonymousSnapshots = new Map<string, number>()
  private readonly activeTools = new Map<string, { turnId?: string, item: Record<string, unknown> }>()
  private anonymousTools = 0
  private anonymousToolSeq = 0
  private readonly anonymousToolIds = new Map<string, string[]>()
  private compaction?: CompactionState
  private readonly pendingQuestions = new Set<(answers: readonly DriverQuestionAnswer[] | null) => void>()
  private readonly pendingPermissions = new Set<(optionId: string | null) => void>()
  private readonly mcpServerName?: string

  constructor(
    transport: JsonRpcTransport,
    threadId: string,
    cwd: string,
    options: { resumed?: boolean, forked?: boolean, mcpServerName?: string } = {},
  ) {
    this.transport = transport
    this.id = threadId
    this.cwd = cwd
    this.resumed = options.resumed === true
    this.forked = options.forked === true
    this.mcpServerName = options.mcpServerName
    this.awaitingFirstPrompt = options.resumed === true
  }

  get dead(): boolean {
    return this.transport.dead || this.closedError !== undefined || this.brokenError !== undefined
  }

  queueSystemPrompt(text: string): void {
    this.pendingSystemPrompt = text
  }

  toolRunning(): boolean {
    return !this.dead && (this.activeTools.size > 0 || this.anonymousTools > 0)
  }

  private emit(event: DriverEvent): void {
    this.activeHandler?.(event)
  }

  private answerPendingQuestions(answers: readonly DriverQuestionAnswer[] | null): void {
    const pending = [...this.pendingQuestions]
    this.pendingQuestions.clear()
    for (const answer of pending)
      answer(answers)
  }

  private denyPendingPermissions(): void {
    const pending = [...this.pendingPermissions]
    this.pendingPermissions.clear()
    for (const finish of pending)
      finish(null)
  }

  private threadMatches(data: Record<string, unknown>): boolean {
    if (typeof data.threadId === 'string' && data.threadId !== this.id)
      return false
    if (typeof data.conversationId === 'string' && data.conversationId !== this.id)
      return false
    return true
  }

  private isCurrentTurn(turnId: string | undefined): boolean {
    if (!this.runTerminal || this.pendingStart?.aborted || this.pendingInterrupt || this.interruptFailed)
      return false
    if (turnId !== undefined) {
      if (this.terminalTurns.has(turnId) || this.cancelledTurns.has(turnId))
        return false
      if (this.activeTurnId !== undefined)
        return turnId === this.activeTurnId
      return this.pendingStart !== undefined
    }
    return this.activeTurnId !== undefined || this.pendingStart !== undefined
  }

  private turnKey(turnId: string | undefined): string {
    return turnId ?? this.activeTurnId ?? '__pending__'
  }

  private itemKey(turnId: string | undefined, itemId: string): string {
    return `${this.turnKey(turnId)}\0${itemId}`
  }

  private migratePendingItemStates(turnId: string): void {
    for (const [key, value] of [...this.itemStates]) {
      if (!key.startsWith('__pending__\0'))
        continue
      this.itemStates.delete(key)
      this.itemStates.set(`${turnId}\0${key.slice('__pending__\0'.length)}`, value)
    }
  }

  private clearItemStates(turnId?: string): void {
    if (turnId === undefined) {
      this.itemStates.clear()
      return
    }
    const prefix = `${turnId}\0`
    for (const key of [...this.itemStates.keys()]) {
      if (key.startsWith(prefix))
        this.itemStates.delete(key)
    }
  }

  private clearTools(turnId?: string): void {
    if (turnId === undefined) {
      this.activeTools.clear()
      this.anonymousTools = 0
      this.anonymousToolIds.clear()
      return
    }
    for (const [id, owner] of [...this.activeTools]) {
      if (owner.turnId === undefined || owner.turnId === turnId)
        this.activeTools.delete(id)
    }
    if (this.activeTurnId === undefined || this.activeTurnId === turnId)
      this.anonymousTools = 0
    if (this.activeTurnId === undefined || this.activeTurnId === turnId)
      this.anonymousToolIds.clear()
  }

  private toolIdFor(item: Record<string, unknown>, phase: 'started' | 'completed'): string {
    const known = toolItemId(item)
    if (known !== undefined)
      return known
    const type = typeof item.type === 'string' ? item.type : 'tool'
    if (phase === 'started') {
      const id = `anon-${++this.anonymousToolSeq}`
      const ids = this.anonymousToolIds.get(type) ?? []
      ids.push(id)
      this.anonymousToolIds.set(type, ids)
      return id
    }
    const ids = this.anonymousToolIds.get(type)
    const id = ids?.shift()
    if (ids !== undefined && ids.length === 0)
      this.anonymousToolIds.delete(type)
    return id ?? `anon-${++this.anonymousToolSeq}`
  }

  private noteToolStarted(item: Record<string, unknown>, turnId: string | undefined): void {
    if (turnId !== undefined && turnId === this.completedTurnId)
      return
    const id = toolItemId(item)
    if (id !== undefined)
      this.activeTools.set(id, { turnId: turnId ?? this.activeTurnId, item })
    else
      this.anonymousTools += 1
  }

  private noteToolCompleted(item: Record<string, unknown>): void {
    if (this.activeTools.size === 0 && this.anonymousTools === 0)
      return
    const id = toolItemId(item)
    if (id !== undefined)
      this.activeTools.delete(id)
    else if (item.type !== undefined && this.anonymousTools > 0)
      this.anonymousTools -= 1
  }

  private settleRun(): void {
    const terminal = this.runTerminal
    if (!terminal)
      return
    this.runTerminal = undefined
    this.pendingStart?.steerReady?.resolve()
    terminal.resolve()
  }

  private rejectRun(error: Error): void {
    const terminal = this.runTerminal
    if (!terminal)
      return
    this.runTerminal = undefined
    terminal.reject(error)
  }

  private finishCompactionResult(state: CompactionState, ok: boolean): void {
    if (!state.resolved) {
      state.resolved = true
      if (state.onAbort && state.signal)
        state.signal.removeEventListener('abort', state.onAbort)
      state.resolve(ok)
    }
  }

  private finishCompaction(state: CompactionState, ok: boolean): void {
    this.finishCompactionResult(state, ok)
    if (state.timer)
      clearTimeout(state.timer)
    state.timer = undefined
    if (this.compaction === state)
      this.compaction = undefined
    state.release()
  }

  private claimCompactionTurn(turnId: string): boolean {
    const state = this.compaction
    if (!state || turnId === '' || this.terminalTurns.has(turnId))
      return false
    if (state.turnId === turnId)
      return true
    if (state.turnId !== undefined)
      return false
    if (this.activeTurnId !== undefined || this.pendingStart !== undefined || this.runTerminal !== undefined)
      return false
    state.turnId = turnId
    if (state.aborted && !this.cancelledTurns.has(turnId))
      void this.cancelTurnId(turnId)
    return true
  }

  private handleTurnStarted(data: Record<string, unknown>): void {
    const turn = recordOf(data.turn)
    const turnId = stringOf(turn?.id) ?? stringOf(data.turnId)
    if (!turnId)
      return
    if (this.claimCompactionTurn(turnId))
      return
    if (this.pendingStart?.aborted && !this.terminalTurns.has(turnId)) {
      if (this.runTerminal)
        this.runTerminal.turnId = turnId
      void this.cancelTurnId(turnId)
      return
    }
    if (!this.isCurrentTurn(turnId))
      return
    this.awaitingFirstPrompt = false
    if (this.activeTurnId === undefined) {
      this.activeTurnId = turnId
      this.migratePendingItemStates(turnId)
      if (this.runTerminal)
        this.runTerminal.turnId = turnId
      this.pendingStart?.steerReady?.resolve()
    }
  }

  private handleTurnCompleted(data: Record<string, unknown>): void {
    const turn = recordOf(data.turn)
    const turnId = stringOf(turn?.id) ?? stringOf(data.turnId) ?? this.activeTurnId ?? this.pendingInterrupt?.turnId ?? this.compaction?.turnId
    const status = stringOf(turn?.status) ?? 'completed'
    if (status === 'inProgress')
      return
    if (turnId !== undefined && this.compaction && this.compaction.turnId === turnId) {
      const state = this.compaction
      const ok = status === 'completed' && !state.aborted
      this.finishCompaction(state, ok)
      this.terminalTurns.add(turnId)
      if (this.cancelledTurns.has(turnId)) {
        if (this.pendingInterrupt?.turnId === turnId) {
          this.pendingInterrupt.settle('completed')
          this.pendingInterrupt = undefined
        }
        this.cancelledTurns.delete(turnId)
      }
      this.clearTools(turnId)
      this.clearItemStates(turnId)
      return
    }
    if (turnId !== undefined && this.cancelledTurns.has(turnId)) {
      this.answerPendingQuestions(null)
      this.denyPendingPermissions()
      const terminalMatches = this.runTerminal?.turnId === turnId
      this.terminalTurns.add(turnId)
      this.cancelledTurns.delete(turnId)
      if (this.pendingInterrupt?.turnId === turnId) {
        this.pendingInterrupt.settle('completed')
        this.pendingInterrupt = undefined
      }
      this.clearTools(turnId)
      this.clearItemStates(turnId)
      this.completedTurnId = turnId
      if (this.activeTurnId === turnId)
        this.activeTurnId = undefined
      if (terminalMatches)
        this.settleRun()
      return
    }
    if (!this.isCurrentTurn(turnId))
      return
    this.answerPendingQuestions(null)
    this.denyPendingPermissions()
    const effectiveTurnId = turnId ?? this.activeTurnId
    if (turnId !== undefined) {
      this.terminalTurns.add(turnId)
      this.completedTurnId = turnId
    }
    if (this.activeTurnId === effectiveTurnId)
      this.activeTurnId = undefined
    this.reconcileTurnItems(turn, effectiveTurnId)
    this.clearTools(effectiveTurnId)
    this.clearItemStates(effectiveTurnId)
    if (status === 'failed') {
      this.emit({ type: 'error', ...this.turnFailure(turn?.error, 'Codex turn failed.', turnId), ...(turnId ? { turnId } : {}) })
    }
    else if (status === 'interrupted') {
      this.emit({ type: 'done', stopReason: 'cancelled', ...(turnId ? { turnId } : {}) })
    }
    else {
      this.emit({ type: 'done', stopReason: 'stop', ...(turnId ? { turnId } : {}) })
    }
    this.settleRun()
  }

  private handleLegacyTerminal(method: 'turn/failed' | 'turn/cancelled', data: Record<string, unknown>): void {
    const turn = recordOf(data.turn)
    this.handleTurnCompleted({
      turnId: data.turnId,
      turn: { ...turn, status: method === 'turn/failed' ? 'failed' : 'interrupted', error: data.error ?? turn?.error },
    })
  }

  private turnFailure(raw: unknown, fallback: string, turnId?: string): ReturnType<typeof codexFailure> {
    const retry = this.runTerminal?.retry
    if (retry && retry.turnId === turnId && (raw == null || raw === '' || (recordOf(raw) && Object.keys(raw as object).length === 0)))
      return retry.failure
    return codexFailure(raw, fallback)
  }

  private handleErrorNotification(data: Record<string, unknown>): void {
    const turnId = stringOf(data.turnId) ?? this.activeTurnId
    if (data.willRetry === true) {
      // The server, not the adapter, owns the retry. Keep it nonterminal,
      // refresh the watchdog, and retain evidence only for this live turn.
      if (turnId && turnId === this.activeTurnId && this.runTerminal && this.isCurrentTurn(turnId)) {
        this.runTerminal.retry = { turnId, failure: codexFailure(data.error, 'Codex request failed.') }
        this.emit({ type: 'status', text: 'Codex is retrying…', turnId })
      }
      return
    }
    if (turnId && turnId === this.compaction?.turnId) {
      this.handleLegacyTerminal('turn/failed', data)
      return
    }
    if (!this.isCurrentTurn(turnId))
      return
    const effectiveTurnId = turnId ?? this.activeTurnId
    this.answerPendingQuestions(null)
    this.denyPendingPermissions()
    if (turnId !== undefined) {
      this.terminalTurns.add(turnId)
      this.completedTurnId = turnId
    }
    if (this.activeTurnId === effectiveTurnId)
      this.activeTurnId = undefined
    this.clearTools(effectiveTurnId)
    this.clearItemStates(effectiveTurnId)
    this.emit({ type: 'error', ...this.turnFailure(data.error, 'Codex reported an error.', turnId), ...(turnId ? { turnId } : {}) })
    this.settleRun()
  }

  private handleContextCompaction(method: string, turnId: string | undefined): boolean {
    const state = this.compaction
    if (turnId !== undefined && state) {
      const matches = this.claimCompactionTurn(turnId)
      if (matches) {
        this.emit({ type: 'compaction', status: method === 'item/started' ? 'started' : 'completed', turnId })
        if (state.aborted && !this.cancelledTurns.has(turnId))
          void this.cancelTurnId(turnId)
        return true
      }
    }
    if (!this.isCurrentTurn(turnId))
      return false
    this.emit({ type: 'compaction', status: method === 'item/started' ? 'started' : 'completed', ...(turnId ? { turnId } : {}) })
    return true
  }

  private getAgentState(turnId: string | undefined, itemId: string): AgentMessageState {
    const key = this.itemKey(turnId, itemId)
    let state = this.itemStates.get(key)
    if (!state) {
      state = {}
      this.itemStates.set(key, state)
    }
    if (!state.message)
      state.message = { known: '', emitted: '' }
    return state.message
  }

  private emitMessageReconciliation(state: AgentMessageState, target: string, turnId: string | undefined, blockId: string): void {
    if (target === '' || target === state.emitted)
      return
    let missing: string
    let emittedBlockId = blockId
    if (target.startsWith(state.emitted)) {
      missing = target.slice(state.emitted.length)
    }
    else {
      // An authoritative snapshot that rewrites earlier streamed text cannot
      // be reconciled by appending. Close the old DSH block and show the
      // replacement as its own block instead of dropping it.
      state.revision = (state.revision ?? 0) + 1
      emittedBlockId = `${blockId}#r${state.revision}`
      missing = target
    }
    if (missing === '')
      return
    state.emitted = target
    this.emit({
      type: 'text',
      text: missing,
      blockId: emittedBlockId,
      ...(state.phase ? { phase: state.phase } : {}),
      ...(turnId ? { turnId } : {}),
    })
  }

  // Older peers omit item ids. Pair their deltas with the corresponding
  // completed snapshot by position within each channel, never by text.
  private anonymousSnapshotId(type: string, completed = false): string {
    const channel = type === 'agent_message' ? 'agentMessage' : type
    const index = this.anonymousSnapshots.get(channel) ?? 0
    if (completed)
      this.anonymousSnapshots.set(channel, index + 1)
    return `anonymous:${channel}:${index}`
  }

  private handleAgentMessageDelta(data: Record<string, unknown>, turnId: string | undefined, type: string): void {
    const delta = typeof data.delta === 'string' ? data.delta : ''
    if (delta === '')
      return
    const itemId = stringOf(data.itemId) ?? this.anonymousSnapshotId(type)
    const state = this.getAgentState(turnId, itemId)
    state.known += delta
    this.emitMessageReconciliation(state, state.known, turnId, itemId)
  }

  private getReasoningState(turnId: string | undefined, itemId: string): ReasoningState {
    const key = this.itemKey(turnId, itemId)
    let state = this.itemStates.get(key)
    if (!state) {
      state = {}
      this.itemStates.set(key, state)
    }
    if (!state.reasoning) {
      state.reasoning = {
        deltaSummary: [],
        deltaContent: [],
        emittedSummary: [],
        emittedContent: [],
        emittedAny: false,
        endsWithNewline: false,
        pendingSeparator: false,
      }
    }
    return state.reasoning
  }

  private emitReasoningSegment(state: ReasoningState, channel: 'summary' | 'content', rawIndex: number, target: string, turnId: string | undefined, blockId: string): void {
    const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : 0
    const emitted = channel === 'summary' ? state.emittedSummary : state.emittedContent
    const previous = emitted[index] ?? ''
    if (target === '' || target === previous)
      return
    const segment = `${channel}:${index}`
    let prefix = ''
    let missing: string
    let emittedBlockId = blockId
    if (target.startsWith(previous)) {
      missing = target.slice(previous.length)
      if (missing === '')
        return
      if ((state.pendingSeparator || (state.lastSegment !== undefined && state.lastSegment !== segment))
        && state.emittedAny && !state.endsWithNewline) {
        prefix = '\n\n'
      }
    }
    else {
      state.revision = (state.revision ?? 0) + 1
      emittedBlockId = `${blockId}#r${state.revision}`
      missing = target
    }
    state.pendingSeparator = false
    emitted[index] = target
    state.lastSegment = segment
    state.emittedAny = true
    state.endsWithNewline = missing.endsWith('\n')
    this.emit({ type: 'thought', text: prefix + missing, blockId: emittedBlockId, ...(turnId ? { turnId } : {}) })
  }

  private appendReasoningDelta(channel: 'summary' | 'content', rawIndex: number, delta: string, turnId: string | undefined, data: Record<string, unknown>): void {
    const itemId = stringOf(data.itemId) ?? this.anonymousSnapshotId('reasoning')
    const state = this.getReasoningState(turnId, itemId)
    const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : 0
    const list = channel === 'summary' ? state.deltaSummary : state.deltaContent
    while (list.length <= index)
      list.push('')
    list[index] += delta
    this.emitReasoningSegment(state, channel, index, list[index], turnId, itemId)
  }

  private reconcileReasoningSnapshot(state: ReasoningState, summary: unknown, content: unknown, text: unknown, turnId: string | undefined, blockId: string): void {
    const summaryParts = Array.isArray(summary) ? summary.map(part => typeof part === 'string' ? part : '') : []
    const contentParts = Array.isArray(content) ? content.map(part => typeof part === 'string' ? part : '') : []
    if (summaryParts.length > 0) {
      for (const [index, part] of summaryParts.entries()) {
        while (state.deltaSummary.length <= index)
          state.deltaSummary.push('')
        state.deltaSummary[index] = part
        this.emitReasoningSegment(state, 'summary', index, part, turnId, blockId)
      }
    }
    if (contentParts.length > 0) {
      for (const [index, part] of contentParts.entries()) {
        while (state.deltaContent.length <= index)
          state.deltaContent.push('')
        state.deltaContent[index] = part
        this.emitReasoningSegment(state, 'content', index, part, turnId, blockId)
      }
    }
    if (summaryParts.length === 0 && contentParts.length === 0 && typeof text === 'string' && text !== '') {
      while (state.deltaContent.length < 1)
        state.deltaContent.push('')
      state.deltaContent[0] = text
      this.emitReasoningSegment(state, 'content', 0, text, turnId, blockId)
    }
  }

  private reconcileTurnItems(turn: Record<string, unknown> | undefined, turnId: string | undefined): void {
    if (!turnId || !Array.isArray(turn?.items))
      return
    this.anonymousSnapshots.clear()
    for (const raw of turn.items) {
      const item = recordOf(raw)
      if (item)
        this.reconcileSnapshots(item, turnId, true)
    }
  }

  private reconcileSnapshots(item: Record<string, unknown>, turnId: string | undefined, completed: boolean): void {
    const type = stringOf(item.type)
    if (!type)
      return
    const itemId = toolItemId(item) ?? this.anonymousSnapshotId(type, completed)
    if (item.type === 'agentMessage' || item.type === 'agent_message') {
      const state = this.getAgentState(turnId, itemId)
      if (typeof item.phase === 'string' && item.phase !== '')
        state.phase = item.phase
      const text = typeof item.text === 'string' ? item.text : ''
      if (text === '')
        return
      state.known = text
      this.emitMessageReconciliation(state, text, turnId, itemId)
      return
    }
    if (item.type === 'plan') {
      const text = typeof item.text === 'string' ? item.text : ''
      if (text === '')
        return
      const state = this.getAgentState(turnId, itemId)
      state.known = text
      this.emitMessageReconciliation(state, text, turnId, itemId)
      return
    }
    if (item.type === 'reasoning') {
      const state = this.getReasoningState(turnId, itemId)
      const summary = item.summary
      const content = item.content
      const text = item.text
      if ((Array.isArray(summary) && summary.length > 0) || (Array.isArray(content) && content.length > 0) || (typeof text === 'string' && text !== ''))
        this.reconcileReasoningSnapshot(state, summary, content, text, turnId, itemId)
    }
  }

  private isTeamToolItem(item: Record<string, unknown>): boolean {
    return item.type === 'mcpToolCall' && this.mcpServerName !== undefined
      && (item.server === this.mcpServerName || item.serverName === this.mcpServerName)
  }

  private emitToolItem(item: Record<string, unknown>, method: 'item/started' | 'item/completed', turnId: string | undefined): void {
    const team = this.isTeamToolItem(item)
    // The loopback MCP bridge turns the plugin's own ask_user_question call
    // into a real DSH tool call. Observing it here would duplicate that card.
    if (team)
      return
    const name = item.type === 'mcpToolCall' ? bareToolName(item.tool) : bareToolName(item.type)
    if (isMetaToolCall(name)) {
      if (method === 'item/started')
        this.emit({ type: 'status', text: 'Working…', ...(turnId ? { turnId } : {}) })
      return
    }
    const view = codexToolView(item)
    if (!view)
      return
    this.emit({
      type: 'tool',
      id: this.toolIdFor(item, method === 'item/started' ? 'started' : 'completed'),
      phase: method === 'item/started' ? 'started' : 'completed',
      ...view,
      ...(turnId ? { turnId } : {}),
    })
  }

  private handleItems(method: 'item/started' | 'item/completed', data: Record<string, unknown>, turnId: string | undefined): void {
    const raw = recordOf(data.item)
    if (!raw)
      return
    const itemId = toolItemId(raw) ?? stringOf(data.itemId)
    const started = method === 'item/completed' && itemId ? this.activeTools.get(itemId)?.item : undefined
    const item: Record<string, unknown> = { ...started, ...raw, id: itemId }
    const type = typeof item.type === 'string' ? item.type : undefined

    if (type === 'contextCompaction' || type === 'context_compaction') {
      this.handleContextCompaction(method, turnId)
      return
    }
    if (!this.isCurrentTurn(turnId))
      return
    if (type === 'agentMessage' || type === 'agent_message' || type === 'reasoning' || type === 'plan') {
      this.reconcileSnapshots(item, turnId, method === 'item/completed')
      return
    }
    if (type === undefined || NON_ACTIVITY_ITEMS.has(type))
      return
    if (method === 'item/started') {
      this.noteToolStarted(item, turnId)
      this.emitToolItem(item, method, turnId)
      return
    }
    const wasRunning = this.toolRunning()
    this.noteToolCompleted(item)
    this.emitToolItem(item, method, turnId)
    if (wasRunning && !this.toolRunning())
      this.emit({ type: 'idle', ...(turnId ? { turnId } : {}) })
  }

  private handleTokenUsage(data: Record<string, unknown>, turnId: string | undefined): void {
    if (!this.awaitingFirstPrompt && !this.isCurrentTurn(turnId))
      return
    const tokenUsage = recordOf(data.tokenUsage)
    const lastObj = recordOf(tokenUsage?.last)
    if (!tokenUsage || !lastObj)
      return
    const size = typeof tokenUsage.modelContextWindow === 'number' ? tokenUsage.modelContextWindow : undefined
    const used = typeof lastObj.totalTokens === 'number' ? lastObj.totalTokens : undefined
    if (used !== undefined || size !== undefined)
      this.emit({ type: 'context', ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}), ...(turnId ? { turnId } : {}) })

    const total = codexTotals(tokenUsage.total)
    if (this.awaitingFirstPrompt === true) {
      if (total !== undefined)
        this.lastTotal = total
      return
    }
    let step = lastObj
    if (total !== undefined) {
      const prev = this.lastTotal
      this.lastTotal = total
      if (prev !== undefined) {
        const regressed = total.inputTokens < prev.inputTokens || total.outputTokens < prev.outputTokens
        if (!regressed) {
          const delta = {
            inputTokens: total.inputTokens - prev.inputTokens,
            outputTokens: total.outputTokens - prev.outputTokens,
            cachedInputTokens: Math.max(0, total.cachedInputTokens - prev.cachedInputTokens),
            cacheWriteInputTokens: Math.max(0, total.cacheWriteInputTokens - prev.cacheWriteInputTokens),
            reasoningOutputTokens: Math.max(0, total.reasoningOutputTokens - prev.reasoningOutputTokens),
          }
          if (delta.inputTokens === 0 && delta.outputTokens === 0 && delta.cachedInputTokens === 0
            && delta.cacheWriteInputTokens === 0 && delta.reasoningOutputTokens === 0) {
            return
          }
          step = delta as unknown as Record<string, unknown>
        }
      }
    }
    const cached = typeof step.cachedInputTokens === 'number' ? step.cachedInputTokens : 0
    const cacheWrite = typeof step.cacheWriteInputTokens === 'number' ? step.cacheWriteInputTokens : 0
    const totalInput = typeof step.inputTokens === 'number' ? step.inputTokens : 0
    const uncached = Math.max(0, totalInput - cached - (cached + cacheWrite <= totalInput ? cacheWrite : 0))
    const outputTokens = typeof step.outputTokens === 'number' ? step.outputTokens : 0
    if (uncached <= 0 && cached <= 0 && cacheWrite <= 0 && outputTokens <= 0)
      return
    const usage: TokenUsage = {
      inputTokens: uncached,
      outputTokens,
      ...(cached > 0 ? { cacheReadTokens: cached } : {}),
      ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
      ...(typeof step.reasoningOutputTokens === 'number' && step.reasoningOutputTokens > 0 ? { reasoningTokens: step.reasoningOutputTokens } : {}),
    }
    this.emit({ type: 'usage', usage, ...(turnId ? { turnId } : {}) })
  }

  handleNotification(method: string, params: unknown): void {
    const data = recordOf(params) ?? {}
    if (!this.threadMatches(data))
      return
    const turn = recordOf(data.turn)
    const turnId = stringOf(data.turnId)
      ?? (method === 'turn/started' || method === 'turn/completed' || method.startsWith('turn/') ? stringOf(turn?.id) : undefined)

    switch (method) {
      case 'thread/closed': {
        if (typeof data.threadId === 'string' && data.threadId !== this.id)
          return
        const error = Object.assign(new Error('Codex thread closed.'), { code: 'LOCAL_AGENT_EXIT' })
        if (this.activeTurnId !== undefined && this.runTerminal !== undefined) {
          this.terminalTurns.add(this.activeTurnId)
          this.completedTurnId = this.activeTurnId
          this.emit({ type: 'error', message: error.message, code: 'LOCAL_AGENT_EXIT', turnId: this.activeTurnId })
          this.activeTurnId = undefined
          this.clearTools()
          this.clearItemStates()
        }
        this.handleExit(error)
        void this.transport.close().catch(() => {})
        return
      }
      case 'turn/started':
        this.handleTurnStarted(data)
        return
      case 'turn/completed':
        this.handleTurnCompleted(data)
        return
      case 'turn/failed':
      case 'turn/cancelled':
        this.handleLegacyTerminal(method, data)
        return
      case 'error':
        this.handleErrorNotification(data)
        return
      case 'item/agentMessage/delta':
      case 'item/plan/delta':
        if (!this.isCurrentTurn(turnId))
          return
        this.handleAgentMessageDelta(data, turnId, method === 'item/plan/delta' ? 'plan' : 'agentMessage')
        return
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        if (!this.isCurrentTurn(turnId))
          return
        const delta = typeof data.delta === 'string' ? data.delta : ''
        if (delta === '')
          return
        if (method === 'item/reasoning/summaryTextDelta')
          this.appendReasoningDelta('summary', typeof data.summaryIndex === 'number' ? data.summaryIndex : 0, delta, turnId, data)
        else
          this.appendReasoningDelta('content', typeof data.contentIndex === 'number' ? data.contentIndex : 0, delta, turnId, data)
        return
      }
      case 'item/reasoning/summaryPartAdded': {
        if (!this.isCurrentTurn(turnId))
          return
        const itemId = stringOf(data.itemId)
        if (!itemId)
          return
        const state = this.getReasoningState(turnId, itemId)
        state.pendingSeparator = state.emittedAny
        return
      }
      case 'item/started':
      case 'item/completed':
        this.handleItems(method, data, turnId)
        return
      case 'thread/tokenUsage/updated':
        this.handleTokenUsage(data, turnId)
        break
      default:
        break
    }
  }

  async handleRequest(method: string, params: unknown): Promise<unknown> {
    const data = recordOf(params) ?? {}
    if (!this.threadMatches(data))
      throw Object.assign(new Error('unknown thread'), { code: -32603 })
    const turnId = stringOf(data.turnId)
    // An old request must never borrow a new turn's handler or MCP grant.
    const inactive = !this.runTerminal || this.dead || this.pendingStart?.aborted === true
      || !this.activeTurnId || (turnId !== undefined && turnId !== this.activeTurnId)
    const owner = this.runTerminal
    const target = this.activeTurnId
    const stillActive = (): boolean => !this.dead && this.runTerminal === owner && this.activeTurnId === target && this.isCurrentTurn(target)
    const legacy = method === 'execCommandApproval' || method === 'applyPatchApproval' || method === 'patchApproval'
    if (legacy || method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      const isCommand = method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval'
      const options = approvalChoices(data.availableDecisions ?? data.decisions)
      if (inactive || !options.some(option => option.kind.startsWith('allow')))
        return approvalDecision(options, null, legacy, inactive)
      const command = Array.isArray(data.command)
        ? data.command.filter((part): part is string => typeof part === 'string').join(' ')
        : stringOf(data.command)
      const title = isCommand
        ? `Run command: ${command || stringOf(data.reason) || 'shell command'}`
        : `Modify files: ${stringOf(data.reason) ?? 'workspace file change'}`
      // Only the server knows the actual command cwd; file edits are rooted
      // at the host's thread cwd, not at a location claimed in tool input.
      const detail = JSON.stringify({
        cwd: isCommand ? stringOf(data.cwd) : this.cwd,
        command: isCommand ? data.command : undefined,
        reason: data.reason,
        grantRoot: data.grantRoot,
        fileChanges: data.fileChanges,
        additionalPermissions: data.additionalPermissions,
        networkApprovalContext: data.networkApprovalContext,
      })
      const choice = await this.requestPermission(title, detail, true, options, turnId)
      return approvalDecision(options, stillActive() ? choice : null, legacy, false)
    }

    if (method === 'mcpServer/elicitation/request') {
      const approval = mcpToolApprovalElicitation(data)
      if (!approval || inactive)
        return { action: 'decline', content: null }
      if (this.mcpServerName && data.serverName === this.mcpServerName)
        return { action: 'accept', content: null, _meta: null }
      const options: PermissionOption[] = [
        { optionId: 'accept', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'decline', name: 'Decline', kind: 'reject_once' },
      ]
      const choice = await this.requestPermission(
        `MCP tool call from ${approval.serverName}`,
        approval.message,
        true,
        options,
        stringOf(data.turnId),
      )
      return choice === 'accept' && stillActive()
        ? { action: 'accept', content: null, _meta: null }
        : { action: 'decline', content: null }
    }

    if (method === 'item/tool/requestUserInput') {
      const questions = codexQuestionItems(data.questions)
      if (questions.length === 0 || inactive)
        return { answers: codexAnswerMap(questions, null) }
      const emit = this.activeHandler
      if (!emit)
        return { answers: codexAnswerMap(questions, null) }
      const answers = await new Promise<readonly DriverQuestionAnswer[] | null>((resolve) => {
        let settled = false
        const finish = (value: readonly DriverQuestionAnswer[] | null): void => {
          if (settled)
            return
          settled = true
          this.pendingQuestions.delete(finish)
          resolve(value)
        }
        this.pendingQuestions.add(finish)
        emit({
          type: 'question',
          id: randomUUID(),
          questions,
          reply: finish,
          ...(stringOf(data.turnId) ? { turnId: stringOf(data.turnId) } : {}),
        })
      })
      return { answers: codexAnswerMap(questions, stillActive() ? answers : null) }
    }

    if (method === 'item/permissions/requestApproval') {
      const permissions = recordOf(data.permissions) ?? {}
      if (inactive)
        return { permissions: {} }
      const reason = stringOf(data.reason)
      const detail = [reason, JSON.stringify(permissions)].filter(Boolean).join('\n')
      const choice = await this.requestPermission(
        'Codex requests additional permissions',
        detail || undefined,
        true,
        [
          { optionId: 'accept', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'decline', name: 'Decline', kind: 'reject_once' },
        ],
        stringOf(data.turnId),
      )
      return choice === 'accept' && stillActive() ? { permissions } : { permissions: {} }
    }

    if (method === 'item/tool/call') {
      throw unsupportedServerRequest(method)
    }

    throw unsupportedServerRequest(method)
  }

  private requestPermission(
    title: string,
    detail: string | undefined,
    changes: boolean,
    options: readonly PermissionOption[],
    turnId?: string,
  ): Promise<string | null> {
    const emit = this.activeHandler
    if (!emit)
      return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      let settled = false
      const finish = (optionId: string | null): void => {
        if (settled)
          return
        settled = true
        this.pendingPermissions.delete(finish)
        resolve(optionId)
      }
      this.pendingPermissions.add(finish)
      emit({
        type: 'permission',
        id: randomUUID(),
        title,
        ...(detail !== undefined ? { detail } : {}),
        changes,
        options,
        reply: finish,
        ...(turnId ? { turnId } : {}),
      })
    })
  }

  private cancelTurnId(turnId: string | undefined): Promise<InterruptOutcome> | undefined {
    if (turnId === undefined)
      return this.pendingInterrupt?.promise
    if (this.cancelledTurns.has(turnId))
      return this.pendingInterrupt?.turnId === turnId ? this.pendingInterrupt.promise : this.pendingInterrupt?.promise
    this.cancelledTurns.add(turnId)
    this.answerPendingQuestions(null)
    this.denyPendingPermissions()
    this.clearTools(turnId)
    this.clearItemStates(turnId)
    if (this.activeTurnId === turnId)
      this.activeTurnId = undefined
    this.pendingInterrupt?.settle?.('completed')

    let resolveBarrier!: (outcome: InterruptOutcome) => void
    const barrier = new Promise<InterruptOutcome>((resolve) => {
      resolveBarrier = resolve
    })
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (outcome: InterruptOutcome = 'completed'): void => {
      if (settled)
        return
      settled = true
      if (timer)
        clearTimeout(timer)
      if (outcome !== 'completed')
        this.interruptFailed = true
      if (this.pendingInterrupt?.turnId === turnId)
        this.pendingInterrupt = undefined
      resolveBarrier(outcome)
    }
    const rpc = this.transport.request('turn/interrupt', {
      threadId: this.id,
      turnId,
    }, { timeoutMs: 15_000 })
    rpc.catch(() => settle('failed'))
    timer = setTimeout(settle, CANCEL_ACK_TIMEOUT_MS, 'timeout')
    timer.unref?.()
    this.pendingInterrupt = { turnId, promise: barrier, settle }
    return barrier
  }

  private async awaitBounded(promise: Promise<unknown>, signal?: AbortSignal): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
      return await new Promise<boolean>((resolve, reject) => {
        let done = false
        const finish = (timedOut: boolean): void => {
          if (done)
            return
          done = true
          resolve(timedOut)
        }
        promise.then(() => finish(false), () => finish(false))
        timer = setTimeout(finish, CANCEL_ACK_TIMEOUT_MS, true)
        timer.unref?.()
        if (signal) {
          onAbort = (): void => {
            if (done)
              return
            done = true
            reject(signal.reason instanceof Error ? signal.reason : new Error('Turn aborted.'))
          }
          if (signal.aborted)
            onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    }
    finally {
      if (timer)
        clearTimeout(timer)
      if (onAbort && signal)
        signal.removeEventListener('abort', onAbort)
    }
  }

  private async waitForInterrupt(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const compacting = this.compaction
    if (compacting?.aborted) {
      const timedOut = await this.awaitBounded(compacting.released, signal)
      if (timedOut && this.compaction === compacting) {
        this.finishCompaction(compacting, false)
        this.interruptFailed = true
      }
    }
    const starting = this.pendingStart
    if (starting !== undefined) {
      const timedOut = await this.awaitBounded(starting.waitPromise, signal)
      if (timedOut && this.pendingStart === starting) {
        starting.aborted = true
        this.pendingStart = undefined
        if (starting.timer)
          clearTimeout(starting.timer)
        starting.release()
        this.brokenError ??= Object.assign(new Error('Codex previous turn start timed out.'), { code: 'LOCAL_AGENT_EXIT' })
        void this.transport.close().catch(() => {})
        throw this.brokenError
      }
    }
    const pending = this.pendingInterrupt
    if (pending !== undefined) {
      const timedOut = await this.awaitBounded(pending.promise, signal)
      if (timedOut && this.pendingInterrupt === pending) {
        pending.settle('timeout')
        this.pendingInterrupt = undefined
      }
    }
    if (this.interruptFailed === true) {
      this.interruptFailed = false
      this.brokenError ??= Object.assign(new Error('Codex did not acknowledge interrupt in time.'), { code: 'LOCAL_AGENT_EXIT' })
      this.rejectRun(this.brokenError)
      void this.transport.close().catch(() => {})
      throw this.brokenError
    }
    if (this.closedError)
      throw this.closedError
  }

  handleExit(error: Error): void {
    this.closedError ??= error
    this.answerPendingQuestions(null)
    this.denyPendingPermissions()
    this.activeTurnId = undefined
    this.cancelledTurns.clear()
    this.clearTools()
    this.clearItemStates()
    const starting = this.pendingStart
    if (starting) {
      this.pendingStart = undefined
      starting.aborted = true
      if (starting.timer)
        clearTimeout(starting.timer)
      starting.release()
    }
    const pending = this.pendingInterrupt
    if (pending) {
      this.pendingInterrupt = undefined
      pending.settle('failed')
    }
    this.interruptFailed = false
    if (this.compaction)
      this.finishCompaction(this.compaction, false)
    this.rejectRun(error)
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (this.dead)
      throw this.closedError ?? this.brokenError ?? new Error('Codex session process is closed.')
    if (this.runTerminal && !this.pendingInterrupt && !this.interruptFailed && !this.pendingStart?.aborted)
      throw new Error('Codex is already running a turn.')
    await this.waitForInterrupt(request.signal)
    if (this.dead || this.runTerminal || this.compaction)
      throw this.closedError ?? this.brokenError ?? new Error('Codex is already running a turn.')
    if (request.signal.aborted)
      throw request.signal.reason instanceof Error ? request.signal.reason : new Error('Turn aborted.')

    this.awaitingFirstPrompt = false
    this.activeHandler = onEvent
    this.clearItemStates()
    this.anonymousSnapshots.clear()
    this.clearTools()
    let resolveTerminal!: () => void
    let rejectTerminal!: (error: Error) => void
    const terminalWait = new Promise<boolean>((resolve, reject) => {
      resolveTerminal = () => resolve(true)
      rejectTerminal = reject
    })
    terminalWait.catch(() => {})
    this.runTerminal = {
      handler: onEvent,
      resolve: resolveTerminal,
      reject: rejectTerminal,
    }

    let rejectAbort!: (error: Error) => void
    const abortWait = new Promise<never>((_, reject) => {
      rejectAbort = reject
    })
    abortWait.catch(() => {})
    const onAbort = (): void => {
      const start = this.pendingStart
      if (start)
        start.aborted = true
      void this.cancel()
      rejectAbort(request.signal.reason instanceof Error ? request.signal.reason : new Error('Turn aborted.'))
    }
    request.signal.addEventListener('abort', onAbort, { once: true })

    try {
      const input = codexInputFor(request.blocks, this.pendingSystemPrompt)
      const params: Record<string, unknown> = {
        threadId: this.id,
        input,
        approvalPolicy: approvalPolicyFor(request.permissionMode, request.approvalPolicy),
        sandboxPolicy: turnSandboxPolicyFor(request.permissionMode, request.cwd),
      }
      if (request.model && request.model !== DEFAULT_MODEL_ID)
        params.model = request.model
      if (request.reasoningEffort)
        params.effort = request.reasoningEffort

      let releaseStart!: () => void
      const released = new Promise<void>((resolve) => {
        releaseStart = resolve
      })
      const pending: PendingStart = {
        aborted: false,
        promise: Promise.resolve(undefined),
        waitPromise: released,
        release: releaseStart,
      }
      this.pendingStart = pending
      const req = this.transport.request<Record<string, unknown>>('turn/start', params, {
        timeoutMs: 0,
        onReply: (reply, error) => {
          // The rest of this stdout batch can already contain approvals and
          // terminal events. Bind them to the actual turn before dispatch.
          if (this.pendingStart !== pending || error != null)
            return
          const turnId = turnIdOf(reply)
          if (turnId) {
            this.handleTurnStarted({ turnId })
            const turn = recordOf(reply?.turn)
            // A terminal snapshot is authoritative even if the server skips
            // turn/completed. Revoke grants before reading another RPC line.
            if (turn?.status === 'failed' || turn?.status === 'interrupted' || turn?.status === 'completed')
              this.handleTurnCompleted({ turnId, turn })
          }
        },
      })
      pending.promise = req.then((reply) => {
        if (pending.timer) {
          clearTimeout(pending.timer)
          pending.timer = undefined
        }
        const isCurrent = this.pendingStart === pending
        if (isCurrent)
          this.pendingStart = undefined
        const turnId = turnIdOf(reply)
        const wasAborted = pending.aborted || request.signal.aborted
        if (wasAborted || !isCurrent) {
          if (wasAborted && isCurrent && turnId !== undefined && this.runTerminal)
            this.runTerminal.turnId = turnId
          if (turnId !== undefined && this.completedTurnId !== turnId && !this.terminalTurns.has(turnId) && !this.cancelledTurns.has(turnId))
            void this.cancelTurnId(turnId)
          return turnId
        }
        if (turnId === undefined)
          throw new Error('Codex turn/start returned no turn id.')
        this.pendingSystemPrompt = undefined
        this.emit({ type: 'accepted', turnId })
        return turnId
      }, (error: unknown) => {
        if (pending.timer) {
          clearTimeout(pending.timer)
          pending.timer = undefined
        }
        if (this.pendingStart === pending)
          this.pendingStart = undefined
        request.signal.throwIfAborted()
        throw codexRpcError(error)
      })
      pending.waitPromise = Promise.race([pending.promise.then(() => undefined, () => undefined), released])
      pending.promise.catch(() => {})
      pending.timer = setTimeout(() => {
        if (this.pendingStart !== pending)
          return
        this.pendingStart = undefined
        pending.aborted = true
        pending.release()
        const error = Object.assign(new Error(`Codex turn/start timed out after ${TURN_START_TIMEOUT_MS}ms.`), { code: 'LOCAL_AGENT_EXIT' })
        this.handleExit(error)
        void this.transport.close().catch(() => {})
      }, TURN_START_TIMEOUT_MS)
      pending.timer.unref?.()

      await new Promise<string | undefined>((resolve, reject) => {
        pending.promise.then(resolve, reject)
        abortWait.catch(reject)
      })
      if (this.activeHandler !== onEvent)
        throw new Error('Codex run was interrupted.')
      await Promise.race([terminalWait, abortWait])
    }
    finally {
      request.signal.removeEventListener('abort', onAbort)
      if (this.activeHandler === onEvent)
        this.activeHandler = undefined
      if (this.runTerminal?.handler === onEvent)
        this.runTerminal = undefined
      // A pending start/abort is deliberately not cleared here: its reply may
      // still carry the turnId that has to be interrupted. The next run waits
      // behind it in waitForInterrupt.
    }
  }

  cancel(): Promise<void> {
    const compacting = this.compaction
    if (compacting) {
      compacting.onAbort?.()
      return this.awaitBounded(compacting.released).then(() => {})
    }
    const start = this.pendingStart
    if (start) {
      start.aborted = true
      start.steerReady?.resolve()
    }
    this.answerPendingQuestions(null)
    this.denyPendingPermissions()
    this.clearTools()
    if (this.activeTurnId !== undefined) {
      const pending = this.cancelTurnId(this.activeTurnId)
      return pending ? pending.then(() => {}) : Promise.resolve()
    }
    if (this.pendingInterrupt)
      return this.pendingInterrupt.promise.then(() => {})
    return Promise.resolve()
  }

  async steer(blocks: readonly DriverContentBlock[], signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted()
    const run = this.runTerminal
    const start = this.pendingStart
    if (!run || this.dead || !this.isCurrentTurn(this.activeTurnId))
      return false
    // Tool events can precede both turn/started and the turn/start reply.
    // Wait for either, without releasing the next run's start/abort barrier.
    if (!this.activeTurnId && start) {
      start.steerReady ??= waitResult<void>()
      await this.awaitBounded(Promise.race([start.steerReady.promise, start.waitPromise]), signal)
      signal?.throwIfAborted()
    }
    const expectedTurnId = this.activeTurnId
    if (!expectedTurnId || this.runTerminal !== run || this.dead || !this.isCurrentTurn(expectedTurnId))
      return false
    try {
      const reply = await this.transport.request('turn/steer', {
        threadId: this.id,
        expectedTurnId,
        input: codexInputFor(blocks),
      }, { timeoutMs: 15_000, ...(signal ? { signal } : {}) })
      // A valid ACK can follow turn/completed. Check the original target, not
      // the current turn; older peers return an empty success object.
      const acknowledged = recordOf(reply)?.turnId
      if (acknowledged !== undefined && acknowledged !== expectedTurnId)
        throw new Error('Codex acknowledged steering a different turn.')
      return true
    }
    catch (error) {
      signal?.throwIfAborted()
      // False authorizes dispatch as another prompt. A failed delivery ACK
      // is not proof that the prompt wasn't already accepted.
      if (recordOf(error)?.code === -32601 || (error instanceof Error && /^(?:no active turn|expected turn id mismatch)\b/i.test(error.message)))
        return false
      throw codexRpcError(error)
    }
  }

  async compact(signal: AbortSignal): Promise<boolean> {
    if (this.dead || (this.runTerminal && !this.pendingInterrupt && !this.interruptFailed && !this.pendingStart?.aborted))
      return false
    try {
      await this.waitForInterrupt(signal)
    }
    catch (error) {
      if (signal.aborted)
        return false
      throw error instanceof Error ? error : new Error(String(error))
    }
    if (signal.aborted)
      return false
    if (this.compaction || this.dead || this.runTerminal)
      return false
    const result = waitResult<boolean>()
    const release = waitResult<void>()
    const state: CompactionState = {
      aborted: false,
      resolved: false,
      resolve: result.resolve,
      released: release.promise,
      release: release.resolve,
      signal,
    }
    this.compaction = state
    state.onAbort = (): void => {
      state.aborted = true
      if (state.turnId !== undefined)
        void this.cancelTurnId(state.turnId)
      this.finishCompactionResult(state, false)
    }
    signal.addEventListener('abort', state.onAbort, { once: true })
    if (signal.aborted) {
      state.onAbort()
      this.finishCompaction(state, false)
      return false
    }
    state.timer = setTimeout(() => {
      state.aborted = true
      if (state.turnId !== undefined)
        void this.cancelTurnId(state.turnId)
      this.finishCompaction(state, false)
    }, COMPACTION_TIMEOUT_MS)
    state.timer.unref?.()
    try {
      const started = this.transport.request('thread/compact/start', { threadId: this.id }, { timeoutMs: 30_000 })
      // An abort may settle the public call first. Even then, a late refusal
      // releases the barrier since there is no compaction turn to interrupt.
      void started.catch(() => {
        if (state.aborted)
          this.finishCompaction(state, false)
      })
      await Promise.race([started, result.promise])
    }
    catch (error) {
      this.finishCompaction(state, false)
      if (state.aborted || this.dead)
        return false
      if ((error as { code?: number }).code === -32601)
        return false
      throw error
    }
    return await result.promise
  }

  async close(): Promise<void> {
    this.handleExit(new Error('Codex session closed.'))
    await this.transport.close()
  }
}

async function initializeCodex(transport: JsonRpcTransport, signal: AbortSignal): Promise<void> {
  try {
    await transport.request('initialize', {
      clientInfo: { name: PLUGIN_ID, title: 'DSH Third Kernel', version: '0.3.0' },
      capabilities: {
        experimentalApi: false,
        requestAttestation: false,
      },
    }, { timeoutMs: 15_000, signal })
  }
  catch (error) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).syscall?.startsWith('spawn'))
      throw Object.assign(new Error(`Codex could not start: ${error.message}`, { cause: error }), { code: 'LOCAL_AGENT_EXIT' })
    throw error
  }
  transport.notify('initialized', {})
}

export const codexDriver: KernelDriver = {
  kernelId: 'codex',

  async listModels(executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }): Promise<KernelModelOption[]> {
    opts.signal.throwIfAborted()
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, 'app-server', '--listen', 'stdio://'],
      cwd: opts.cwd,
      ...(executable.probeEnv ? { env: executable.probeEnv } : {}),
    })
    try {
      await initializeCodex(transport, opts.signal)
      const models: KernelModelOption[] = []
      const seen = new Set<string>()
      let cursor: string | undefined

      for (let page = 0; page < 10; page++) {
        const res = await transport.request<Record<string, unknown>>('model/list', {
          ...(cursor ? { cursor } : {}),
          includeHidden: false,
        }, { timeoutMs: 15_000, signal: opts.signal })
        const items = Array.isArray(res?.data) ? res.data : Array.isArray(res?.models) ? res.models : []
        for (const item of items) {
          const normalized = normalizeCodexModel(item)
          if (normalized && !seen.has(normalized.id)) {
            seen.add(normalized.id)
            models.push(normalized)
          }
        }
        cursor = typeof res?.nextCursor === 'string' && res.nextCursor.trim() ? res.nextCursor : undefined
        if (!cursor)
          break
      }
      return models
    }
    finally {
      await transport.close()
    }
  },

  async openSession(
    executable: ResolvedExecutable,
    opts: DriverOpenOptions,
  ): Promise<KernelDriverSession> {
    opts.signal.throwIfAborted()
    let sessionRef: CodexDriverSession | undefined
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, 'app-server', '--listen', 'stdio://'],
      cwd: opts.cwd,
      ...(executable.env ? { env: executable.env } : {}),
      onNotification: (method, params) => sessionRef?.handleNotification(method, params),
      onRequest: (_id, method, params) => sessionRef
        ? sessionRef.handleRequest(method, params)
        : Promise.resolve({ decision: 'decline' }),
      onExit: error => sessionRef?.handleExit(error),
    })

    try {
      await initializeCodex(transport, opts.signal)
      const baseParams: Record<string, unknown> = {
        cwd: opts.cwd,
        ...(opts.model && opts.model !== DEFAULT_MODEL_ID ? { model: opts.model } : {}),
        approvalPolicy: approvalPolicyFor(opts.permissionMode, opts.approvalPolicy),
        sandbox: threadSandboxFor(opts.permissionMode),
        ...codexMcpConfig(opts.mcp),
      }

      const newThreadParams = {
        ...baseParams,
        ...(opts.systemPrompt ? { developerInstructions: opts.systemPrompt } : {}),
        ...(opts.ephemeral ? { ephemeral: true } : {}),
      }
      if (opts.forkFromId && !opts.resumeOnly) {
        try {
          const res = await transport.request<Record<string, unknown>>('thread/fork', {
            threadId: opts.forkFromId,
            ...newThreadParams,
          }, { timeoutMs: 60_000, signal: opts.signal })
          const forkedId = threadIdOf(res)
          if (forkedId && forkedId !== opts.forkFromId) {
            sessionRef = new CodexDriverSession(transport, forkedId, opts.cwd, { forked: true, mcpServerName: opts.mcp?.name })
            return sessionRef
          }
        }
        catch (error) {
          opts.signal.throwIfAborted()
          if (recordOf(error)?.code !== -32601 && codexRpcError(error).code !== 'LOCAL_AGENT_SESSION_LOST')
            throw error
        }
      }

      if (opts.resumeId) {
        // Resume catch-up notifications may precede the RPC response. Their
        // totals are the baseline, not usage billed to the next user turn.
        const resumed = new CodexDriverSession(transport, opts.resumeId, opts.cwd, { resumed: true, mcpServerName: opts.mcp?.name })
        sessionRef = resumed
        let recovered = false
        try {
          const res = await transport.request<Record<string, unknown>>('thread/resume', {
            threadId: opts.resumeId,
            ...baseParams,
          }, { timeoutMs: 30_000, signal: opts.signal })
          if (threadIdOf(res) !== opts.resumeId)
            throw Object.assign(new Error('Codex did not confirm the original thread.'), { code: 'LOCAL_AGENT_SESSION_LOST' })
          recovered = true
        }
        catch (error) {
          sessionRef = undefined
          opts.signal.throwIfAborted()
          // A malformed success, an auth error, a busy server or a timeout
          // must not silently turn the old conversation into a new one.
          if (opts.resumeOnly || codexFailure(error, '').code !== 'LOCAL_AGENT_SESSION_LOST')
            throw error
        }
        if (recovered) {
          if (opts.systemPromptChanged && opts.systemPrompt) {
            try {
              await transport.request('thread/inject_items', {
                threadId: opts.resumeId,
                items: [{ type: 'developerMessage', text: opts.systemPrompt }],
              }, { timeoutMs: 15_000, signal: opts.signal })
            }
            catch (error) {
              opts.signal.throwIfAborted()
              if (recordOf(error)?.code !== -32601)
                throw error
              resumed.queueSystemPrompt(opts.systemPrompt)
            }
          }
          return resumed
        }
      }

      if (opts.resumeOnly)
        throw Object.assign(new Error('The saved Codex thread could not be resumed.'), { code: 'LOCAL_AGENT_SESSION_LOST' })

      const res = await transport.request<Record<string, unknown>>('thread/start', newThreadParams, {
        timeoutMs: 120_000,
        signal: opts.signal,
      })
      const threadId = threadIdOf(res)
      if (!threadId)
        throw new Error('Codex thread/start returned no thread id.')
      sessionRef = new CodexDriverSession(transport, threadId, opts.cwd, { mcpServerName: opts.mcp?.name })
      return sessionRef
    }
    catch (error) {
      await transport.close()
      opts.signal.throwIfAborted()
      throw codexRpcError(error)
    }
  },
}
