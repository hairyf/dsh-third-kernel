import type {
  GenerateOptions,
  ImageBlock,
  LlmFailure,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  ModelModality,
  ReasoningEffortId,
  RequestMessage,
  ResolvedRetryPolicy,
  StreamChunk,
  TokenUsage,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { KernelId, KernelModelOption } from '../../shared/types'
import type { KernelActivityHandle } from '../activity-calls'
import type { KernelDiscovery } from '../discovery'
import type { ApprovalPolicy, DriverContentBlock, DriverEvent, DriverMcpConfig, DriverToolKind, KernelDriverSession, PermissionMode } from '../drivers'
import type { McpToolResult, McpToolSchema } from '../mcp/server'
import type { KernelSessionRecord, KernelSessionStore, StoredContextUsage, StoredPendingContext } from '../session-store'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import process from 'node:process'
import { LlmAdapter, LlmError, resolveRetryPolicy, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import { DEFAULT_MODEL_ID, KERNEL_META, kernelIdFromProvider } from '../../shared/constants'
import { KERNEL_ACTIVITY_TOOL_NAME } from '../activity-calls'
import { driverFor, mergeDriverTextBlocks } from '../drivers'
import { LoopbackMcp } from '../mcp/server'

const DEFAULT_CONTEXT_WINDOW = 200_000
const IDLE_CLOSE_MS = 10 * 60_000
const ACTIVE_TOOL_CLOSE_MS = 60 * 60_000
const AGY_IDLE_GRACE_MS = 2 * 60_000
const TOOL_CALL_BATCH_WINDOW_MS = 10
const REPLAY_MAX_MESSAGES = 12
const REPLAY_TOTAL_MAX = 36
const REPLAY_MAX_TEXT_BYTES = 24 * 1024
const REPLAY_MAX_LINE_BYTES = 2_000
const MCP_SERVER_NAME = 'dsh_third_kernel'
const DEFAULT_MCP_TOOLS = ['ask_user_question']

const TITLE_ARRAY_PREFIX = 'Generate the session title from this JSON array of human messages:'
const TITLE_OBJECT_PREFIX = 'Update the session title from this JSON object:'

const NON_HUMAN_USER_SOURCES = new Set([
  'runtime-context',
  'time-context',
  'user-approval',
  'working-directory',
  'cordis-host-runner',
  'ptc-mode',
  'skill-catalog',
  'model-selection',
  'context-snapshot',
  'session-context',
])

function isHumanUserMessage(msg: RequestMessage): boolean {
  if (msg.role !== 'user')
    return false
  const source = (msg as { source?: { kind?: unknown } }).source
  if (source && typeof source === 'object' && typeof source.kind === 'string')
    return !NON_HUMAN_USER_SOURCES.has(source.kind)
  return true
}

const CONTEXT_ONLY_SOURCE_KINDS = new Set([
  'working-directory',
  'runtime-context',
  'time-context',
  'agent-instructions',
  'skill-catalog',
  'compact-checkpoint',
  'snapshot',
  'context-snapshot',
  'session-context',
  'bot-memory',
  'memory-update',
  'memory-recall',
  'model-selection',
  'user-approval',
  'ptc-mode',
  'cordis-host-runner',
])

const CONTEXT_ONLY_SOURCE_FORMS = new Set(['snapshot', 'instructions', 'catalog'])

function sourceOf(message: RequestMessage): { kind?: string, form?: string } | undefined {
  const source = (message as { source?: unknown }).source
  if (!source || typeof source !== 'object')
    return undefined
  const record = source as Record<string, unknown>
  return {
    ...(typeof record.kind === 'string' ? { kind: record.kind } : {}),
    ...(typeof record.form === 'string' ? { form: record.form } : {}),
  }
}

function isContextOnlyMessage(message: RequestMessage): boolean {
  if (message.role !== 'user')
    return false
  const source = sourceOf(message)
  if (!source)
    return false
  return (source.form !== undefined && CONTEXT_ONLY_SOURCE_FORMS.has(source.form))
    || (source.kind !== undefined && CONTEXT_ONLY_SOURCE_KINDS.has(source.kind))
}

function isDshOnlyContext(message: RequestMessage): boolean {
  const kind = sourceOf(message)?.kind
  return kind === 'skill-catalog' || kind === 'runtime-context'
}

function systemPromptOf(messages: readonly RequestMessage[], fallback: string | undefined): string | undefined {
  const parts: string[] = []
  if (fallback?.trim())
    parts.push(fallback.trim())
  for (const message of messages) {
    if (message.role !== 'system')
      continue
    const text = extractTextFromContent(message.content).trim()
    if (text)
      parts.push(text)
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

function promptHashOf(prompt: string | undefined): string | undefined {
  return prompt === undefined ? undefined : createHash('sha256').update(prompt).digest('hex')
}

function messageIdOf(message: RequestMessage): string | undefined {
  return typeof message.id === 'string' ? message.id : undefined
}

const LOCAL_RETRY_POLICY: ResolvedRetryPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'third-kernel')

type LiveSessionState = 'idle' | 'running' | 'suspended'

interface PendingToolCall {
  readonly dshCallId: string
  readonly name: string
  readonly arguments: string
  readonly argsKey: string
  readonly waiters: Set<(result: McpToolResult) => void>
  readonly kind: 'mcp' | 'question'
  readonly deliver?: (result: McpToolResult) => void
  settled: boolean
}

type AdapterEvent
  = | DriverEvent
    | {
      readonly type: 'tool-call'
      readonly id: string
      readonly name: string
      readonly arguments: string
      readonly origin?: 'mcp' | 'question' | 'activity'
    }
    | { readonly type: 'notice', readonly text: string }

interface ActiveTurn {
  readonly queue: AdapterEvent[]
  wake?: () => void
  finished: boolean
  error?: Error
  promise: Promise<void>
  readonly controller: AbortController
  readonly abortCleanups: Array<() => void>
  readonly pendingBlocks: DriverContentBlock[][]
  readonly activityCalls: Map<string, PendingActivityCall>
  readonly completedActivityIds: Set<string>
  lastSentMessageId?: string
  promptHash?: string
  model?: string
  effort?: string
  turnTag?: string
  continuation?: string
  continuationHadOutput?: boolean
  replacementBlocks?: DriverContentBlock[]
  replacementHandedId?: string
}

interface LiveSessionEntry {
  readonly sessionKey: string
  readonly sessionId: string
  readonly kernelId: KernelId
  readonly cwd: string
  readonly driverSession: KernelDriverSession
  record?: KernelSessionRecord
  mcp?: LoopbackMcp
  mcpToolsSig?: string
  systemPrompt?: string
  state: LiveSessionState
  turn?: ActiveTurn
  pendingToolCalls: Map<string, PendingToolCall>
  readonly observerAcks: Set<string>
  pendingContext: StoredPendingContext[]
  handedId?: string
  context?: StoredContextUsage
  compactions?: number
  compaction?: { readonly before?: StoredContextUsage, reportedDuring: boolean }
  suspension?: { readonly host: boolean, readonly activity: boolean }
  lastActivityAt?: number
  watchdogToolWasRunning?: boolean
  idleTimer?: ReturnType<typeof setTimeout>
}

interface PendingActivityCall {
  readonly driverId: string
  readonly dshCallId: string
  readonly handle: KernelActivityHandle
  readonly view: CommonActivityView
}

interface CommonActivityView {
  readonly kernel: KernelId
  readonly kind: DriverToolKind
  readonly name: string
  readonly title: string
  detail?: string
  command?: string
  cwd?: string
  output?: string
  exitCode?: number
  durationMs?: number
  failed?: boolean
}

export interface LocalKernelAdapterDeps {
  discovery: KernelDiscovery
  getModels: (kernelId: KernelId) => readonly KernelModelOption[]
  probeModels: (kernelId: KernelId, signal?: AbortSignal) => Promise<readonly KernelModelOption[]>
  onModelsDiscovered?: (kernelId: KernelId, models: readonly KernelModelOption[]) => void
  resolveCwd: (sessionId: string | undefined) => string
  resolvePermissionMode: (sessionId: string | undefined) => PermissionMode
  resolveApprovalPolicy: (sessionId: string | undefined) => ApprovalPolicy
  readImage?: (ref: ImageBlock['attachment'], signal?: AbortSignal) => Promise<{ mediaType: string, data: Uint8Array }>
  resolveImagePath?: (ref: ImageBlock['attachment']) => string | undefined
  requestApproval?: (req: { sessionId: string, title: string, detail?: string, signal: AbortSignal }) => Promise<ApprovalOutcome | undefined>
  sessionStore?: KernelSessionStore
  resolveMcpTools?: (sessionId: string | undefined, options: GenerateOptions) => readonly McpToolSchema[]
  mcpToolAllowlist?: readonly string[]
  resolveMcpBridgePath?: () => string
  disableMcpBridge?: boolean
  resolveParentSessionId?: (sessionId: string) => string | undefined
  /** Opens the DSH-side waiter for an inert observer tool call. */
  beginActivityCall?: (sessionId: string, dshCallId: string, onAbort?: () => void) => KernelActivityHandle
  forgetActivityCall?: (dshCallId: string) => void
  /** Whether the activity observer tool was registered before this step's declarations were captured. */
  activityToolAvailable?: (sessionId: string) => boolean
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string')
    return content
  if (!Array.isArray(content))
    return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object')
      continue
    const obj = block as Record<string, unknown>
    if (obj.type === 'text' && typeof obj.text === 'string')
      parts.push(obj.text)
  }
  return parts.join('\n')
}

function firstNonEmptyLine(text: string): string {
  return (text.split(/\r?\n/).find(line => line.trim().length > 0) ?? '').trim()
}

function extractSessionTitle(messages: readonly RequestMessage[]): string {
  const lastUser = [...messages].reverse().find(m => m.role === 'user')
  const raw = extractTextFromContent(lastUser?.content).trim()
  let jsonText: string | undefined
  if (raw.startsWith(TITLE_ARRAY_PREFIX))
    jsonText = raw.slice(TITLE_ARRAY_PREFIX.length).trim()
  else if (raw.startsWith(TITLE_OBJECT_PREFIX))
    jsonText = raw.slice(TITLE_OBJECT_PREFIX.length).trim()

  if (jsonText !== undefined) {
    try {
      const parsed = JSON.parse(jsonText) as unknown
      const items = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).messages))
            ? (parsed as Record<string, unknown>).messages as unknown[]
            : undefined
      if (items) {
        for (const item of items) {
          const text = typeof item === 'string'
            ? item
            : (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string')
                ? String((item as Record<string, unknown>).text)
                : ''
          const line = firstNonEmptyLine(text)
          if (line)
            return line.slice(0, 60)
        }
      }
      if (parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).currentTitle === 'string') {
        const line = firstNonEmptyLine(String((parsed as Record<string, unknown>).currentTitle))
        if (line)
          return line.slice(0, 60)
      }
    }
    catch {}
    return 'Chat'
  }
  return (firstNonEmptyLine(raw) || 'Chat').slice(0, 60)
}

function buildCompactDigest(messages: readonly RequestMessage[]): string {
  const lines: string[] = []
  for (const msg of messages.slice(-16)) {
    if (msg.role !== 'user' && msg.role !== 'assistant')
      continue
    const text = extractTextFromContent(msg.content).trim()
    if (!text)
      continue
    const prefix = msg.role === 'user' ? 'User' : 'Assistant'
    lines.push(`${prefix}: ${text.slice(0, 600)}`)
  }
  return lines.length > 0 ? `Conversation summary:\n${lines.join('\n')}` : 'Conversation summary: (empty)'
}

type RawTurnBlock
  = | { readonly type: 'text', readonly text: string }
    | { readonly type: 'image', readonly block: ImageBlock | undefined }

interface SelectedUserTurn {
  readonly index: number
  readonly raw: RawTurnBlock[]
}

function rawTurnBlocks(content: unknown): RawTurnBlock[] {
  if (typeof content === 'string')
    return content === '' ? [] : [{ type: 'text', text: content }]
  if (!Array.isArray(content))
    return []
  const out: RawTurnBlock[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object')
      continue
    const obj = block as Record<string, unknown>
    if (obj.type === 'text' && typeof obj.text === 'string' && obj.text !== '') {
      out.push({ type: 'text', text: obj.text })
    }
    else if (obj.type === 'tool-call') {
      const name = typeof obj.name === 'string' && obj.name !== '' ? obj.name : 'tool'
      let note = `[tool: ${name}]`
      if (typeof obj.arguments === 'string') {
        try {
          const args = JSON.parse(obj.arguments) as unknown
          if (args && typeof args === 'object') {
            const value = Object.values(args as Record<string, unknown>).find(entry => typeof entry === 'string' && entry.trim() !== '')
            if (typeof value === 'string')
              note = `[tool: ${name}(${value.replace(/\s+/g, ' ').trim().slice(0, 100)})]`
          }
        }
        catch {}
      }
      out.push({ type: 'text', text: note })
    }
    else if (obj.type === 'image') {
      const attachment = obj.attachment
      out.push({ type: 'image', block: attachment && typeof attachment === 'object' ? block as ImageBlock : undefined })
    }
  }
  return out
}

function selectLatestUserTurn(messages: readonly RequestMessage[]): SelectedUserTurn | undefined {
  const pick = (matches: (msg: RequestMessage) => boolean): SelectedUserTurn | undefined => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (!message || !matches(message))
        continue
      const raw = rawTurnBlocks(message.content)
      if (raw.some(part => part.type === 'image' || part.text.trim() !== ''))
        return { index: i, raw }
    }
    return undefined
  }
  return pick(isHumanUserMessage) ?? pick(message => message.role === 'user')
}

function latestUnansweredUserTurn(messages: readonly RequestMessage[]): SelectedUserTurn | undefined {
  const selected = selectLatestUserTurn(messages)
  if (!selected)
    return undefined
  const message = messages[selected.index]
  if (!message || !isHumanUserMessage(message))
    return undefined
  for (let i = selected.index + 1; i < messages.length; i++) {
    if (messages[i]?.role === 'assistant')
      return undefined
  }
  return selected
}

function assistantAnsweredMessages(messages: readonly RequestMessage[]): WeakMap<object, boolean> {
  const lookup = new WeakMap<object, boolean>()
  let seen = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message && typeof message === 'object')
      lookup.set(message, seen)
    if (message?.role === 'assistant')
      seen = true
  }
  return lookup
}

const OFFLOADED_IMAGE_EXTENSIONS = new Map<string, string>([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
])

function formatOffloadedImageBlock(block: ImageBlock, deliveredEarlier: boolean, readonlyPath: string | undefined): string {
  const attachment = block.attachment
  const id = String(attachment.attachmentId ?? 'unknown')
  const identity = typeof attachment.name === 'string' && attachment.name !== ''
    ? `${JSON.stringify(attachment.name)} (${id})`
    : id
  const { width, height, mediaType } = attachment
  const detail = typeof width === 'number' && Number.isFinite(width) && width > 0
    && typeof height === 'number' && Number.isFinite(height) && height > 0
    && typeof mediaType === 'string'
    ? ` (${width}x${height}px, ${mediaType})`
    : ''
  const path = typeof readonlyPath === 'string' && readonlyPath !== '' ? readonlyPath : undefined
  let access = ' No readable copy of it is available here, so ask the user to attach the image again if it is needed.'
  if (path !== undefined) {
    const extension = mediaType === undefined ? undefined : OFFLOADED_IMAGE_EXTENSIONS.get(mediaType)
    const copy = extension !== undefined
      ? ` Copy it to a writable path ending in ${extension} before editing.`
      : ' Copy it to a writable path before editing.'
    access = ` A normalized copy (read-only; it may have been resized or re-encoded, so its dimensions, format, and byte size may differ from the source) is saved at ${JSON.stringify(path)}${detail}.${copy} To inspect it again, read that copy with your file or image reading tools.`
  }
  return deliveredEarlier
    ? `[Image ${identity} was delivered to you as an image on its original turn of this conversation — anything you already observed or answered from it was really seen and stays valid. It was later removed from the replayed history to save context, so it is not visible in this request.${access}]`
    : `[Image ${identity} is not included in this request: it was removed to fit request image limits.${access}]`
}

interface ResolveImageContext {
  readonly supportsImages: boolean
  readonly readImage: LocalKernelAdapterDeps['readImage']
  readonly resolveImagePath: LocalKernelAdapterDeps['resolveImagePath']
  readonly signal: AbortSignal | undefined
}

async function resolveImageBlock(
  block: ImageBlock | undefined,
  context: ResolveImageContext,
  deliveredEarlier: boolean,
): Promise<DriverContentBlock> {
  if (!block || !block.attachment)
    return { type: 'text', text: '[image unavailable]' }
  const ref = block.attachment
  let readonlyPath: string | undefined
  try {
    readonlyPath = context.resolveImagePath?.(ref)
  }
  catch {}
  if (block.offloaded === true)
    return { type: 'text', text: formatOffloadedImageBlock(block, deliveredEarlier, readonlyPath) }
  if (!context.supportsImages || !context.readImage)
    return { type: 'text', text: `${textOnlyImageText(ref)}${readonlyPath ? ` (file: ${readonlyPath})` : ''}` }
  try {
    const stored = await context.readImage(ref, context.signal)
    return {
      type: 'image',
      mediaType: stored.mediaType || ref.mediaType || 'image/png',
      base64: Buffer.from(stored.data).toString('base64'),
    }
  }
  catch (error) {
    if (context.signal?.aborted)
      throw error
    return { type: 'text', text: `${textOnlyImageText(ref)}${readonlyPath ? ` (file: ${readonlyPath})` : ''}` }
  }
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0)
    return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes)
    return text
  let out = ''
  let used = 0
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8')
    if (used + size > maxBytes)
      break
    out += char
    used += size
  }
  return out
}

async function resolveRawBlocks(
  raw: readonly RawTurnBlock[],
  context: ResolveImageContext,
  deliveredEarlier: boolean,
  textByteLimit = Number.POSITIVE_INFINITY,
): Promise<DriverContentBlock[]> {
  let remaining = textByteLimit
  const blocks: DriverContentBlock[] = []
  for (const part of raw) {
    if (part.type === 'text') {
      const text = remaining === Number.POSITIVE_INFINITY ? part.text : truncateUtf8Bytes(part.text, remaining)
      if (remaining !== Number.POSITIVE_INFINITY)
        remaining = Math.max(0, remaining - Buffer.byteLength(text, 'utf8'))
      if (text !== '')
        blocks.push({ type: 'text', text })
    }
    else {
      blocks.push(await resolveImageBlock(part.block, context, deliveredEarlier))
    }
  }
  return mergeDriverTextBlocks(blocks)
}

function withMessagePrefix(blocks: readonly DriverContentBlock[], prefix: string): DriverContentBlock[] {
  if (blocks.length === 0)
    return []
  const first = blocks[0]
  if (first.type === 'text')
    return [{ type: 'text', text: `${prefix} ${first.text}` }, ...blocks.slice(1)]
  return [{ type: 'text', text: prefix }, ...blocks]
}

function entryTextBytes(blocks: readonly DriverContentBlock[]): number {
  return blocks.reduce((sum, block) => sum + (block.type === 'text' ? Buffer.byteLength(block.text, 'utf8') : 0), 0)
}

function observerToolCallIds(messages: readonly RequestMessage[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'assistant')
      continue
    for (const block of message.content) {
      const record = block as unknown as Record<string, unknown>
      if (record?.type === 'tool-call' && record.name === KERNEL_ACTIVITY_TOOL_NAME && typeof record.id === 'string')
        ids.add(record.id)
    }
  }
  return ids
}

async function buildReplayBlocks(
  history: readonly RequestMessage[],
  context: ResolveImageContext,
  repliedMessages: WeakMap<object, boolean>,
): Promise<DriverContentBlock[] | undefined> {
  const picked: DriverContentBlock[][] = []
  let usedBytes = 0
  let conversationCount = 0
  let pickedCount = 0
  const activityCallIds = observerToolCallIds(history)
  for (let i = history.length - 1; i >= 0; i--) {
    if (conversationCount >= REPLAY_MAX_MESSAGES)
      break
    if (pickedCount >= REPLAY_TOTAL_MAX)
      break
    const message = history[i]
    if (!message)
      continue
    if (message.role === 'tool' && activityCallIds.has(String((message as { toolCallId?: unknown }).toolCallId ?? '')))
      continue
    const raw = rawTurnBlocks(message.content)
    if (raw.length === 0)
      continue
    const prefix = message.role === 'assistant' ? 'Assistant:' : message.role === 'tool' ? 'Tool result:' : 'User:'
    const blocks = withMessagePrefix(
      await resolveRawBlocks(raw, context, repliedMessages.get(message) === true, REPLAY_MAX_LINE_BYTES),
      prefix,
    )
    if (blocks.length === 0)
      continue
    const entry = mergeDriverTextBlocks(blocks)
    const entryBytes = entryTextBytes(entry)
    if (usedBytes + entryBytes > REPLAY_MAX_TEXT_BYTES)
      break
    picked.unshift(entry)
    usedBytes += entryBytes
    pickedCount += 1
    if (message.role === 'assistant' || isHumanUserMessage(message))
      conversationCount += 1
  }
  if (picked.length === 0)
    return undefined
  return [
    { type: 'text', text: '[Previous conversation context]\nThe conversation so far (oldest first):' },
    ...picked.flat(),
    { type: 'text', text: '[End previous context]' },
  ]
}

async function buildTurnBlocks(
  messages: readonly RequestMessage[],
  current: SelectedUserTurn | undefined,
  fresh: boolean,
  context: ResolveImageContext,
): Promise<DriverContentBlock[]> {
  if (!current)
    return []
  const repliedMessages = assistantAnsweredMessages(messages)
  const blocks: DriverContentBlock[] = []
  if (fresh && current.index > 0) {
    const history = messages
      .slice(0, current.index)
      .filter(message => message.role !== 'system' && message.role !== 'developer' && !isDshOnlyContext(message))
    const replay = await buildReplayBlocks(history, context, repliedMessages)
    if (replay)
      blocks.push(...replay)
  }
  const currentMessage = messages[current.index]
  blocks.push(...await resolveRawBlocks(
    current.raw,
    context,
    currentMessage !== undefined && repliedMessages.get(currentMessage) === true,
  ))
  return mergeDriverTextBlocks(blocks)
}

function stagePendingContext(entry: LiveSessionEntry, message: RequestMessage): void {
  const text = extractTextFromContent(message.content).trim()
  if (!text)
    return
  const source = sourceOf(message)
  const kind = source?.kind
  const id = messageIdOf(message)
  const snapshot = source?.form === 'snapshot'
    || kind === 'time-context'
    || kind === 'runtime-context'
    || kind === 'context-snapshot'
  if (snapshot) {
    const key = kind ?? 'snapshot'
    entry.pendingContext = entry.pendingContext.filter(item => item.key !== key)
    entry.pendingContext.push({ ...(id ? { id } : {}), key, ...(kind ? { kind } : {}), text })
    return
  }
  if (id && entry.pendingContext.some(item => item.id === id))
    return
  entry.pendingContext.push({ ...(id ? { id } : {}), ...(kind ? { kind } : {}), text })
}

async function resolveMessageBlocks(
  message: RequestMessage,
  context: ResolveImageContext,
  repliedMessages: WeakMap<object, boolean>,
): Promise<DriverContentBlock[]> {
  const raw = rawTurnBlocks(message.content)
  if (raw.length === 0)
    return []
  return await resolveRawBlocks(raw, context, repliedMessages.get(message) === true)
}

function inputModalitiesFor(
  model: KernelModelOption | undefined,
  models: readonly KernelModelOption[],
  supportsImages: boolean | undefined,
): readonly ModelModality[] {
  if (supportsImages === false)
    return ['text']
  if (model?.inputModalities?.length)
    return [...model.inputModalities]
  if (!model) {
    const declared = models.filter(entry => entry.inputModalities?.length)
    if (declared.length > 0 && declared.every(entry => !entry.inputModalities?.includes('image')))
      return ['text']
  }
  return ['text', 'image']
}

function textChunks(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function permissionOptionOf(
  options: Extract<DriverEvent, { type: 'permission' }>['options'],
  kind: 'allow' | 'reject',
): string | undefined {
  return options.find(option => option.kind === `${kind}_once`)?.optionId
    ?? options.find(option => option.kind.startsWith(kind))?.optionId
}

// DS Bot's presetAnswer: only a full-access preset or a read-only refusal is
// decided without asking. A missing allow/reject option stays a refusal rather
// than silently granting (or throwing away) an action.
function presetPermissionAnswer(
  mode: PermissionMode,
  event: Extract<DriverEvent, { type: 'permission' }>,
): string | null | undefined {
  if (mode === 'full-access')
    return permissionOptionOf(event.options, 'allow') ?? null
  if (mode === 'read-only' && event.changes === true)
    return permissionOptionOf(event.options, 'reject') ?? null
  return undefined
}

function grantAllowOption(
  options: Extract<DriverEvent, { type: 'permission' }>['options'],
): string | null {
  // A one-shot confirmation must never leave a persistent CLI grant behind.
  return options.find(option => option.kind === 'allow_once')?.optionId ?? null
}

function mergeTokenUsage(previous: TokenUsage | undefined, more: TokenUsage): TokenUsage {
  const total = (key: keyof TokenUsage): number | undefined => {
    const before = previous?.[key]
    const after = more[key]
    return before === undefined && after === undefined ? undefined : (before ?? 0) + (after ?? 0)
  }
  return {
    inputTokens: total('inputTokens') ?? 0,
    outputTokens: total('outputTokens') ?? 0,
    ...(total('cacheReadTokens') !== undefined ? { cacheReadTokens: total('cacheReadTokens') } : {}),
    ...(total('cacheWriteTokens') !== undefined ? { cacheWriteTokens: total('cacheWriteTokens') } : {}),
    ...(total('reasoningTokens') !== undefined ? { reasoningTokens: total('reasoningTokens') } : {}),
    ...(total('totalTokens') !== undefined ? { totalTokens: total('totalTokens') } : {}),
  }
}

function failureOfError(error: unknown): LlmFailure {
  if (error instanceof LlmError)
    return error.failure
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown, message?: unknown, status?: unknown }
    const message = typeof record.message === 'string' && record.message !== '' ? record.message : String(error)
    const code = typeof record.code === 'string' && record.code !== '' ? record.code : 'LOCAL_AGENT_ERROR'
    return { code, message, ...(typeof record.status === 'number' ? { status: record.status } : {}) }
  }
  return { code: 'LOCAL_AGENT_ERROR', message: String(error) || 'Local kernel request failed.' }
}

function stableArgsKey(value: unknown): string {
  const seen = new Set<object>()
  const canonical = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object')
      return node
    if (seen.has(node))
      return node
    seen.add(node)
    if (Array.isArray(node))
      return node.map(canonical)
    const output: Record<string, unknown> = {}
    for (const key of Object.keys(node).sort()) {
      const entry = (node as Record<string, unknown>)[key]
      if (entry !== undefined)
        output[key] = canonical(entry)
    }
    return output
  }
  try {
    return JSON.stringify(canonical(value ?? {}))
  }
  catch {
    return JSON.stringify(value ?? {})
  }
}

function eventTurnId(event: AdapterEvent): string | undefined {
  return 'turnId' in event ? event.turnId : undefined
}

function clipActivityText(text: string | undefined, max: number): string | undefined {
  if (text === undefined)
    return undefined
  if (text.length <= max)
    return text
  const head = Math.ceil(max * 0.65)
  const tail = Math.max(0, max - head - 28)
  return `${text.slice(0, head)}\n… [truncated] …\n${tail > 0 ? text.slice(-tail) : ''}`
}

function schemaHasProperty(schema: unknown, name: string): boolean {
  if (!schema || typeof schema !== 'object')
    return false
  const properties = (schema as Record<string, unknown>).properties
  return Boolean(properties && typeof properties === 'object' && Object.hasOwn(properties, name))
}

function askUserQuestionAnswers(result: McpToolResult): readonly { id: string, selected: readonly string[], custom?: string }[] | null {
  if (result.isError)
    return null
  const text = result.content
    .filter((block): block is { type: 'text', text: string } => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return null
  const value = parsed as { pending?: unknown, answers?: unknown }
  if (value.pending === true || !Array.isArray(value.answers))
    return null
  const answers: Array<{ id: string, selected: readonly string[], custom?: string }> = []
  for (const raw of value.answers) {
    if (!raw || typeof raw !== 'object')
      continue
    const answer = raw as Record<string, unknown>
    if (typeof answer.id !== 'string')
      continue
    const selected = Array.isArray(answer.selected)
      ? answer.selected.filter((label): label is string => typeof label === 'string')
      : []
    answers.push({
      id: answer.id,
      selected,
      ...(typeof answer.custom === 'string' && answer.custom !== '' ? { custom: answer.custom } : {}),
    })
  }
  return answers
}

function wrapToolCallForPtc(
  toolEvent: Extract<AdapterEvent, { readonly type: 'tool-call' }>,
  declaredTools: ReadonlySet<string>,
  timeoutMs?: number,
): { readonly name: string, readonly argsJson: string } {
  if (!declaredTools.has('run_code') || declaredTools.has(toolEvent.name))
    return { name: toolEvent.name, argsJson: toolEvent.arguments }
  // DSH PTC roots expose only run_code. Wrap the bridged call the way DS Bot
  // does for the default TypeScript function-body program format. Python PTC
  // runtimes are not detected here; their type/format metadata is not carried
  // by GenerateOptions, so they keep getting this valid TS wrapper.
  let encodedArgs = toolEvent.arguments || '{}'
  try {
    encodedArgs = JSON.stringify(JSON.parse(encodedArgs)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  }
  catch {}
  const name = JSON.stringify(toolEvent.name)
  const code = `const __dshThirdKernelResult = await tools[${name}](${encodedArgs});\n`
    + 'if (typeof inspect === \'function\') inspect(__dshThirdKernelResult);\n'
    + 'return __dshThirdKernelResult;'
  return {
    name: 'run_code',
    argsJson: JSON.stringify({
      description: `Run bridged tool ${toolEvent.name}`,
      code,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    }),
  }
}

export class LocalKernelAdapter extends LlmAdapter {
  private readonly deps: LocalKernelAdapterDeps
  private readonly liveSessions = new Map<string, LiveSessionEntry>()
  private readonly imageCapabilities = new Map<KernelId, boolean>()
  private disposed = false

  constructor(deps: LocalKernelAdapterDeps) {
    super()
    this.deps = deps
  }

  providerInfo(provider: string): LlmProviderInfo {
    const id = kernelIdFromProvider(provider)
    return {
      id: provider,
      name: id ? KERNEL_META[id].name : provider,
    }
  }

  providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return LOCAL_RETRY_POLICY
  }

  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const kernelId = kernelIdFromProvider(provider)
    if (!kernelId)
      return []
    const discovered = this.deps.getModels(kernelId)
    const supportsImages = this.imageCapabilities.get(kernelId)
    const entries: LlmModelInfo[] = [
      {
        provider,
        id: DEFAULT_MODEL_ID,
        name: `${KERNEL_META[kernelId].shortName} Default`,
        description: `Use ${KERNEL_META[kernelId].name}'s default configured model`,
        inputModalities: inputModalitiesFor(undefined, discovered, supportsImages),
      },
    ]
    for (const model of discovered) {
      if (model.id === DEFAULT_MODEL_ID)
        continue
      entries.push({
        provider,
        id: model.id,
        name: model.name,
        ...(model.description ? { description: model.description } : {}),
        inputModalities: inputModalitiesFor(model, discovered, supportsImages),
      })
    }
    return entries
  }

  async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    signal?.throwIfAborted()
    const kernelId = kernelIdFromProvider(provider)
    if (!kernelId)
      throw new LlmError(`Unknown local kernel provider: ${provider}`, 'NO_ADAPTER')

    let models = this.deps.getModels(kernelId)
    let matched = models.find(entry => entry.id === model)
    if (model !== DEFAULT_MODEL_ID && !matched && models.length === 0) {
      models = await this.deps.probeModels(kernelId, signal).catch(() => [])
      matched = models.find(entry => entry.id === model)
    }

    const efforts = matched?.reasoningEfforts?.map(e => ({
      id: e.id as ReasoningEffortId,
      name: e.name,
      ...(e.description ? { description: e.description } : {}),
    }))

    const validDefaultEffort = matched?.defaultReasoningEffort && efforts?.some(e => e.id === matched.defaultReasoningEffort)
      ? matched.defaultReasoningEffort as ReasoningEffortId
      : undefined

    return {
      provider,
      id: model,
      name: model === DEFAULT_MODEL_ID
        ? `${KERNEL_META[kernelId].shortName} Default`
        : (matched?.name ?? model),
      ...(matched?.description ? { description: matched.description } : {}),
      inputModalities: inputModalitiesFor(matched, models, this.imageCapabilities.get(kernelId)),
      context: { contextWindow: matched?.contextWindow ?? DEFAULT_CONTEXT_WINDOW },
      ...(efforts && efforts.length > 0
        ? {
            reasoning: {
              efforts,
              ...(validDefaultEffort ? { defaultEffort: validDefaultEffort } : {}),
            },
          }
        : {}),
    }
  }

  private updateRecord(entry: LiveSessionEntry, patch: Partial<KernelSessionRecord>): void {
    if (Object.hasOwn(patch, 'handedId'))
      entry.handedId = patch.handedId
    if (Object.hasOwn(patch, 'context'))
      entry.context = patch.context
    if (Object.hasOwn(patch, 'compactions'))
      entry.compactions = patch.compactions
    if (!this.deps.sessionStore || entry.sessionId.startsWith('ephemeral-'))
      return
    try {
      entry.record = this.deps.sessionStore.patch(entry.sessionId, entry.kernelId, patch)
    }
    catch {}
  }

  private consumePendingContext(entry: LiveSessionEntry): DriverContentBlock[] {
    if (entry.pendingContext.length === 0)
      return []
    const text = entry.pendingContext.map(item => item.text).join('\n')
    entry.pendingContext = []
    this.updateRecord(entry, { pendingContext: [] })
    return [{ type: 'text', text }]
  }

  private mcpToolsFor(sessionId: string | undefined, options: GenerateOptions): readonly McpToolSchema[] | undefined {
    if (this.deps.disableMcpBridge || !this.deps.resolveMcpTools)
      return undefined
    const allow = new Set(this.deps.mcpToolAllowlist ?? DEFAULT_MCP_TOOLS)
    if (allow.size === 0)
      return []
    return (this.deps.resolveMcpTools(sessionId, options) ?? []).filter(tool => allow.has(tool.name))
  }

  private currentMcpToolSignature(sessionId: string | undefined, options: GenerateOptions): string | undefined {
    const tools = this.mcpToolsFor(sessionId, options)
    return tools?.map(tool => tool.name).sort().join('\0')
  }

  private async prepareMcp(sessionId: string | undefined, options: GenerateOptions, getEntry: () => LiveSessionEntry): Promise<{ server?: LoopbackMcp, config?: DriverMcpConfig, signature?: string }> {
    const initial = this.mcpToolsFor(sessionId, options)
    if (!initial?.length || !this.deps.resolveMcpBridgePath)
      return {}
    const server = new LoopbackMcp({
      tools: () => this.mcpToolsFor(sessionId, options) ?? [],
      onCall: request => this.handleMcpCall(getEntry(), request),
    })
    await server.listen()
    return {
      server,
      config: {
        name: MCP_SERVER_NAME,
        url: server.url,
        token: server.token,
        bridgePath: this.deps.resolveMcpBridgePath(),
      },
      signature: initial.map(tool => tool.name).sort().join('\0'),
    }
  }

  private handleMcpCall(entry: LiveSessionEntry, request: { name: string, arguments: Record<string, unknown>, callId: string, signal: AbortSignal }): Promise<McpToolResult> {
    const argsJson = JSON.stringify(request.arguments ?? {})
    const argsKey = stableArgsKey(request.arguments ?? {})
    // A loopback HTTP response can close (or be retried by the CLI) while the
    // DSH tool card is still open. The pending call owns the answer, not the
    // transport: attach a retry to the same card instead of cancelling it or
    // emitting a duplicate tool-call step.
    for (const pending of entry.pendingToolCalls.values()) {
      if (pending.kind === 'mcp' && !pending.settled && pending.name === request.name && pending.argsKey === argsKey)
        return new Promise<McpToolResult>(resolve => pending.waiters.add(resolve))
    }
    const turn = entry.turn
    if (!turn || turn.finished || entry.state === 'idle')
      return Promise.resolve({ content: [{ type: 'text', text: 'The local kernel is not waiting for a tool call.' }], isError: true })
    const dshCallId = `tk-${randomUUID()}`
    let resolveFirst!: (result: McpToolResult) => void
    const first = new Promise<McpToolResult>((resolve) => {
      resolveFirst = resolve
    })
    const pending: PendingToolCall = {
      dshCallId,
      name: request.name,
      arguments: argsJson,
      argsKey,
      waiters: new Set([resolveFirst]),
      kind: 'mcp',
      settled: false,
    }
    entry.pendingToolCalls.set(dshCallId, pending)
    turn.queue.push({ type: 'tool-call', id: dshCallId, name: request.name, arguments: argsJson, origin: 'mcp' })
    turn.wake?.()
    return first
  }

  private async settleToolResults(entry: LiveSessionEntry, messages: readonly RequestMessage[], context: ResolveImageContext): Promise<{
    handled: boolean
    lastMessageId?: string
    settled: Array<{ name: string, text: string, isError: boolean }>
    acknowledgedActivities: number
  }> {
    if (entry.pendingToolCalls.size === 0 && entry.observerAcks.size === 0)
      return { handled: false, settled: [], acknowledgedActivities: 0 }
    let handled = false
    let lastMessageId: string | undefined
    const settled: Array<{ name: string, text: string, isError: boolean }> = []
    let acknowledgedActivities = 0
    for (const message of messages) {
      if (message.role !== 'tool')
        continue
      const callId = (message as { toolCallId?: unknown }).toolCallId
      if (typeof callId !== 'string')
        continue
      if (entry.observerAcks.delete(callId)) {
        acknowledgedActivities += 1
        this.deps.forgetActivityCall?.(callId)
        continue
      }
      const pending = entry.pendingToolCalls.get(callId)
      if (!pending)
        continue
      entry.pendingToolCalls.delete(callId)
      pending.settled = true
      const content: McpToolResult['content'][number][] = []
      const textParts: string[] = []
      for (const block of message.content) {
        if (block.type === 'text' && block.text !== '') {
          content.push({ type: 'text', text: block.text })
          textParts.push(block.text)
        }
        else if (block.type === 'image') {
          const resolved = await resolveImageBlock(block, context, false)
          if (resolved.type === 'image') {
            content.push({ type: 'image', data: resolved.base64, mimeType: resolved.mediaType })
          }
          else if (resolved.text !== '') {
            content.push({ type: 'text', text: resolved.text })
            textParts.push(resolved.text)
          }
        }
      }
      if (content.length === 0)
        content.push({ type: 'text', text: message.isError === true ? 'the call failed' : '' })
      const result: McpToolResult = { content, isError: message.isError === true }
      for (const resolve of pending.waiters)
        resolve(result)
      pending.waiters.clear()
      pending.deliver?.(result)
      if (pending.kind === 'mcp') {
        settled.push({
          name: pending.name,
          text: textParts.join('\n') || (message.isError === true ? 'the call failed' : ''),
          isError: message.isError === true,
        })
      }
      handled = true
      lastMessageId = messageIdOf(message) ?? lastMessageId
    }
    return { handled, ...(lastMessageId ? { lastMessageId } : {}), settled, acknowledgedActivities }
  }

  private findForkSource(sessionId: string | undefined, kernelId: KernelId, cwd: string, messages: readonly RequestMessage[]): string | undefined {
    if (!this.deps.sessionStore)
      return undefined
    const explicitParent = sessionId ? this.deps.resolveParentSessionId?.(sessionId) : undefined
    if (explicitParent) {
      const parent = this.deps.sessionStore.get(explicitParent, kernelId)
      if (parent?.cliSessionId)
        return parent.cliSessionId
    }
    const ids = new Set(messages.map(messageIdOf).filter((id): id is string => Boolean(id)))
    if (ids.size === 0)
      return undefined
    for (const record of this.deps.sessionStore.all()) {
      if (record.route !== kernelId || !record.cliSessionId || !record.handedId)
        continue
      if (record.cwd && record.cwd !== cwd)
        continue
      if (ids.has(record.handedId))
        return record.cliSessionId
    }
    return undefined
  }

  private failPendingToolCalls(entry: LiveSessionEntry, error: Error): void {
    for (const pending of entry.pendingToolCalls.values()) {
      if (pending.settled)
        continue
      pending.settled = true
      const result: McpToolResult = { content: [{ type: 'text', text: error.message }], isError: true }
      for (const resolve of pending.waiters)
        resolve(result)
      pending.waiters.clear()
      pending.deliver?.(result)
    }
    entry.pendingToolCalls.clear()
  }

  private failActivityCalls(turn: ActiveTurn | undefined, error: Error): void {
    if (!turn)
      return
    for (const pending of turn.activityCalls.values())
      pending.handle.fail(error)
    turn.activityCalls.clear()
  }

  private settleTurnActivities(turn: ActiveTurn | undefined, failed: boolean): void {
    if (!turn)
      return
    for (const pending of turn.activityCalls.values()) {
      pending.handle.complete({
        status: failed ? 'failed' : 'completed',
        kernel: pending.view.kernel,
        kind: pending.view.kind,
        name: pending.view.name,
        title: pending.view.title,
        ...(pending.view.detail !== undefined ? { detail: pending.view.detail } : {}),
        ...(pending.view.command !== undefined ? { command: pending.view.command } : {}),
        ...(pending.view.cwd !== undefined ? { cwd: pending.view.cwd } : {}),
      })
      turn.completedActivityIds.add(pending.driverId)
    }
    turn.activityCalls.clear()
  }

  private async disposeEntry(entry: LiveSessionEntry, error = new Error('Local kernel session closed.')): Promise<void> {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    entry.compaction = undefined
    this.failPendingToolCalls(entry, error)
    this.failActivityCalls(entry.turn, error)
    entry.observerAcks.clear()
    entry.suspension = undefined
    this.cleanupTurnAborts(entry.turn)
    if (entry.turn) {
      if (error && !entry.turn.error)
        entry.turn.error = error
      entry.turn.finished = true
      entry.turn.wake?.()
    }
    try {
      entry.mcp?.failAll(error)
    }
    catch {}
    await entry.mcp?.close().catch(() => {})
    await entry.driverSession.close().catch(() => {})
    if (this.liveSessions.get(entry.sessionKey) === entry)
      this.liveSessions.delete(entry.sessionKey)
  }

  private cleanupTurnAborts(turn: ActiveTurn | undefined): void {
    if (!turn)
      return
    for (const cleanup of turn.abortCleanups.splice(0)) {
      try {
        cleanup()
      }
      catch {}
    }
  }

  private attachTurnAbort(entry: LiveSessionEntry, turn: ActiveTurn, signal: AbortSignal | undefined): void {
    const onAbort = (): void => {
      this.cancelActiveTurn(entry, turn, new Error('Turn cancelled.'))
    }
    if (signal?.aborted) {
      onAbort()
    }
    else if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
      turn.abortCleanups.push(() => signal.removeEventListener('abort', onAbort))
    }
  }

  private cancelActiveTurn(entry: LiveSessionEntry, turn: ActiveTurn, error: Error): void {
    if (!turn.controller.signal.aborted)
      turn.controller.abort(error)
    entry.driverSession.cancel()
    this.failPendingToolCalls(entry, error)
    this.failActivityCalls(turn, error)
    turn.wake?.()
    if (entry.state === 'suspended')
      void this.disposeEntry(entry, error)
  }

  async* stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (this.disposed)
      throw new LlmError('Local kernel adapter is disposed.', 'ABORTED')

    const purpose = options.purpose as string | undefined
    if (purpose === 'session-title') {
      for (const chunk of textChunks(extractSessionTitle(options.messages)))
        yield chunk
      return
    }
    if (purpose === 'compaction' || purpose === 'handoff') {
      for (const chunk of textChunks(buildCompactDigest(options.messages)))
        yield chunk
      return
    }
    if (purpose !== undefined) {
      throw new LlmError(`Local CLI kernels do not support auxiliary request purpose "${purpose}".`, 'INVALID_REQUEST')
    }

    const kernelId = kernelIdFromProvider(options.provider)
    if (!kernelId)
      throw new LlmError(`Unknown local kernel provider: ${options.provider}`, 'NO_ADAPTER')

    const detected = await this.deps.discovery.recheckAuth(kernelId, options.signal)
    options.signal?.throwIfAborted()
    if (!detected.installed || !detected.executable) {
      await this.closeKernel(kernelId)
      throw new LlmError(
        `${KERNEL_META[kernelId].name} CLI is not installed. Choose it from Select kernel in a new conversation to install it automatically.`,
        'NO_ADAPTER',
      )
    }
    if (detected.auth === 'missing') {
      await this.closeKernel(kernelId)
      throw new LlmError(
        `${KERNEL_META[kernelId].name} 未登录，请在插件设置中重新登录后重试。`,
        'MISSING_CREDENTIAL',
      )
    }
    if (detected.auth !== 'ok')
      throw new LlmError(`无法确认 ${KERNEL_META[kernelId].name} 的登录状态，请在插件设置中重新检测后重试。`, 'DISCOVERY_FAILED')

    const parentSessionId = options.sessionId ? String(options.sessionId) : undefined
    const sessionId = parentSessionId ?? `ephemeral-${Date.now()}`
    const cwd = this.deps.resolveCwd(parentSessionId)
    const openingPermissionMode = this.deps.resolvePermissionMode(parentSessionId)
    const openingApprovalPolicy = this.deps.resolveApprovalPolicy(parentSessionId)
    const sessionKey = `${sessionId}\0${kernelId}`
    const systemPrompt = systemPromptOf(options.messages, options.system)
    const promptHash = promptHashOf(systemPrompt)

    const existing = this.liveSessions.get(sessionKey)
    let entry: LiveSessionEntry | undefined
    let turn: ActiveTurn | undefined
    let startNewTurn = true
    let initialBlocks: DriverContentBlock[] | undefined
    let lastSentMessageId: string | undefined

    if (existing && !existing.driverSession.dead && existing.cwd === cwd) {
      if (existing.state === 'running')
        throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, 'INVALID_REQUEST')

      if (existing.state === 'suspended' || (existing.state === 'idle' && existing.pendingToolCalls.size > 0)) {
        const active = existing.turn
        // An observer tool card is executed by DSH while the kernel keeps
        // running. The kernel can finish its turn before DSH sends the tool
        // result back, so a finished driver run is still the same DSH turn
        // and its queued text/done events must be drained, not discarded.
        const suspendedByActivity = existing.state === 'suspended' && existing.suspension?.activity === true
        let oldAlive = active !== undefined && !active.finished
        const imageContext: ResolveImageContext = {
          supportsImages: existing.driverSession.supportsImages !== false,
          readImage: this.deps.readImage,
          resolveImagePath: this.deps.resolveImagePath,
          signal: options.signal,
        }
        const baseId = existing.handedId ?? active?.lastSentMessageId ?? existing.record?.handedId
        const baseIndex = baseId ? options.messages.findIndex(message => messageIdOf(message) === baseId) : -1
        const continuationUserMessages: RequestMessage[] = []
        if (baseIndex >= 0) {
          for (const message of options.messages.slice(baseIndex + 1)) {
            if (message.role !== 'user' || isDshOnlyContext(message))
              continue
            if (isContextOnlyMessage(message))
              stagePendingContext(existing, message)
            else
              continuationUserMessages.push(message)
          }
        }

        // Resolve the DSH tool result against the CLI's pending loopback call
        // before deciding whether the old CLI turn is still alive.
        const settled = await this.settleToolResults(existing, options.messages, imageContext)
        const settledLines = settled.settled.map(item =>
          `${item.name} → ${item.text === '' ? (item.isError ? 'failed' : 'no result') : item.text}`)
        const settledText = settledLines.length > 0
          ? `The calls that were waiting on the user are settled:\n\n${settledLines.join('\n')}\n\nContinue from where the turn stopped.`
          : undefined
        // A pure observer acknowledgement may reattach the same turn after its
        // driver run already finished. When that acknowledgement arrives with
        // a real host settlement or a new user message, first drain the same
        // turn's queued output and terminal event, then start its replacement
        // in the same stream instead of clearing the queue.
        let needsReplacementAfterDrain = false
        if (!oldAlive && suspendedByActivity && active !== undefined && settled.acknowledgedActivities > 0) {
          if (!settled.handled && settledText === undefined && continuationUserMessages.length === 0)
            oldAlive = true
          else
            needsReplacementAfterDrain = true
        }
        const lastContinuationId = continuationUserMessages.length > 0
          ? messageIdOf(continuationUserMessages.at(-1)!)
          : settled.lastMessageId

        if (oldAlive && active !== undefined) {
          this.attachTurnAbort(existing, active, options.signal)
          existing.state = 'running'
          existing.suspension = undefined
          this.scheduleIdleClose(existing)
          entry = existing
          turn = active
          startNewTurn = false
          const markHanded = (id: string | undefined): void => {
            if (!id)
              return
            active.lastSentMessageId = id
            this.updateRecord(existing, { handedId: id })
          }
          if (continuationUserMessages.length > 0) {
            const repliedMessages = assistantAnsweredMessages(options.messages)
            const steerBlocks: DriverContentBlock[] = []
            if (settledText !== undefined)
              steerBlocks.push({ type: 'text', text: settledText })
            steerBlocks.push(...this.consumePendingContext(existing))
            for (const message of continuationUserMessages) {
              const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages)
              if (resolved.length > 0)
                steerBlocks.push(...resolved)
            }
            const merged = mergeDriverTextBlocks(steerBlocks)
            if (merged.length > 0) {
              let steered = false
              if (typeof existing.driverSession.steer === 'function') {
                try {
                  steered = await existing.driverSession.steer(merged, options.signal)
                }
                catch {}
              }
              if (steered) {
                markHanded(lastContinuationId)
                if (settledText !== undefined) {
                  active.continuation = settledText
                  active.continuationHadOutput = false
                }
              }
              else {
                // The old turn may still be ending. Its runBlocksLoop sends this
                // as the next prompt; done() also sees pendingBlocks and does not
                // emit a premature terminal stop.
                active.pendingBlocks.push(merged)
                if (lastContinuationId)
                  active.lastSentMessageId = lastContinuationId
                active.continuation = undefined
              }
            }
            else if (settledText !== undefined) {
              markHanded(lastContinuationId)
              active.continuation = settledText
              active.continuationHadOutput = false
            }
          }
          else {
            if (settledText !== undefined) {
              markHanded(lastContinuationId)
              active.continuation = settledText
              active.continuationHadOutput = false
            }
            else if (!settled.handled && settled.acknowledgedActivities === 0) {
              throw new LlmError(`${KERNEL_META[kernelId].name} is waiting for a tool result.`, 'INVALID_REQUEST')
            }
          }
        }
        else if (needsReplacementAfterDrain && active !== undefined) {
          this.attachTurnAbort(existing, active, options.signal)
          existing.state = 'running'
          existing.suspension = undefined
          this.scheduleIdleClose(existing)
          entry = existing
          turn = active
          startNewTurn = false
          const replacementBlocks: DriverContentBlock[] = []
          if (settledText !== undefined)
            replacementBlocks.push({ type: 'text', text: settledText })
          replacementBlocks.push(...this.consumePendingContext(existing))
          const repliedMessages = assistantAnsweredMessages(options.messages)
          for (const message of continuationUserMessages) {
            const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages)
            if (resolved.length > 0)
              replacementBlocks.push(...resolved)
          }
          const merged = mergeDriverTextBlocks(replacementBlocks)
          if (merged.length > 0) {
            active.replacementBlocks = merged
            if (lastContinuationId)
              active.replacementHandedId = lastContinuationId
          }
        }
        else {
          // The CLI turn finished while its bridged call or permission card
          // was still open. Its leftovers must not answer the DSH turn: discard
          // them and start a genuine new turn that carries the settled result.
          const detachedBlocks: DriverContentBlock[] = []
          if (active !== undefined) {
            this.cleanupTurnAborts(active)
            active.queue.length = 0
            active.continuation = undefined
            detachedBlocks.push(...active.pendingBlocks.splice(0).flat())
            existing.turn = undefined
          }
          const blocks: DriverContentBlock[] = []
          if (settledText !== undefined)
            blocks.push({ type: 'text', text: settledText })
          blocks.push(...detachedBlocks)
          const shouldPrompt = settled.handled || continuationUserMessages.length > 0 || detachedBlocks.length > 0
          if (shouldPrompt) {
            blocks.push(...this.consumePendingContext(existing))
            const repliedMessages = assistantAnsweredMessages(options.messages)
            for (const message of continuationUserMessages) {
              const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages)
              if (resolved.length > 0)
                blocks.push(...resolved)
            }
          }
          const merged = mergeDriverTextBlocks(blocks)
          if (merged.length === 0) {
            const lastMessage = options.messages.at(-1)
            const lastId = lastMessage ? messageIdOf(lastMessage) : undefined
            this.updateRecord(existing, {
              pendingContext: existing.pendingContext,
              ...(lastId ? { handedId: lastId } : {}),
            })
            existing.state = 'idle'
            this.scheduleIdleClose(existing)
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          if (lastContinuationId)
            lastSentMessageId = lastContinuationId
          entry = existing
          initialBlocks = merged
        }
      }
      else {
        if (existing.idleTimer)
          clearTimeout(existing.idleTimer)
        existing.idleTimer = undefined
        const nextToolsSig = this.currentMcpToolSignature(sessionId, options)
        const promptChanged = existing.systemPrompt !== systemPrompt
        const toolsChanged = nextToolsSig !== undefined
          && nextToolsSig !== (existing.mcpToolsSig ?? '')
          && (nextToolsSig !== '' || existing.mcp !== undefined)
        if (promptChanged || toolsChanged) {
          await this.disposeEntry(existing)
        }
        else {
          entry = existing
        }
      }
    }
    else if (existing) {
      await this.disposeEntry(existing)
    }

    let needsReplay = false
    if (!entry) {
      const stored = !sessionId.startsWith('ephemeral-') ? this.deps.sessionStore?.get(sessionId, kernelId) : undefined
      const resumeId = stored?.cliSessionId
      const forkFromId = resumeId ? undefined : this.findForkSource(parentSessionId, kernelId, cwd, options.messages)
      let createdEntry: LiveSessionEntry | undefined
      const mcpPrep = await this.prepareMcp(sessionId, options, () => {
        if (!createdEntry)
          throw new Error('MCP tool call arrived before the local kernel session was ready.')
        return createdEntry
      })
      const driver = driverFor(kernelId)
      try {
        const driverSession = await driver.openSession(detected.executable, {
          cwd,
          ...(resumeId ? { resumeId } : {}),
          ...(forkFromId ? { forkFromId } : {}),
          permissionMode: openingPermissionMode,
          approvalPolicy: openingApprovalPolicy,
          signal: options.signal ?? new AbortController().signal,
          ...(systemPrompt ? { systemPrompt } : {}),
          systemPromptChanged: Boolean(resumeId && systemPrompt && stored?.promptHash !== promptHash),
          ...(mcpPrep.config ? { mcp: mcpPrep.config } : {}),
        })
        createdEntry = {
          sessionKey,
          sessionId,
          kernelId,
          cwd,
          driverSession,
          record: stored,
          ...(mcpPrep.server ? { mcp: mcpPrep.server } : {}),
          ...(mcpPrep.signature ? { mcpToolsSig: mcpPrep.signature } : {}),
          systemPrompt,
          state: 'idle',
          pendingToolCalls: new Map(),
          observerAcks: new Set(),
          pendingContext: stored?.pendingContext ? [...stored.pendingContext] : [],
          ...(stored?.handedId ? { handedId: stored.handedId } : {}),
          ...(stored?.context !== undefined ? { context: stored.context } : {}),
          ...(stored?.compactions !== undefined ? { compactions: stored.compactions } : {}),
        }
        this.liveSessions.set(sessionKey, createdEntry)
        entry = createdEntry
        const resumeMismatch = Boolean(resumeId && driverSession.id !== resumeId)
        const resumeDropped = Boolean(resumeId) && (driverSession.resumed !== true || resumeMismatch)
        needsReplay = resumeDropped || (driverSession.resumed !== true && driverSession.forked !== true)
        const idConfirmed = driverSession.idConfirmed !== false
        const priorSize = stored?.context?.size
        this.updateRecord(entry, {
          route: kernelId,
          cwd,
          ...(idConfirmed ? { cliSessionId: driverSession.id } : {}),
          ...(resumeDropped
            ? {
                handedId: undefined,
                compactions: 0,
                context: priorSize !== undefined ? { size: priorSize } : undefined,
                promptHash: systemPrompt !== undefined ? promptHash : undefined,
              }
            : needsReplay
              ? { handedId: undefined }
              : stored?.handedId ? { handedId: stored.handedId } : {}),
          ...(resumeDropped ? { effort: undefined } : {}),
          ...(systemPrompt !== undefined ? { promptHash } : {}),
          ...(options.model ? { model: options.model } : {}),
        })
      }
      catch (error) {
        await mcpPrep.server?.close().catch(() => {})
        throw error
      }
    }

    if (!entry)
      throw new LlmError(`${KERNEL_META[kernelId].name} session could not be opened.`, 'NO_ADAPTER')

    if (typeof entry.driverSession.supportsImages === 'boolean')
      this.imageCapabilities.set(kernelId, entry.driverSession.supportsImages)

    const replyContext: ResolveImageContext = {
      supportsImages: entry.driverSession.supportsImages !== false,
      readImage: this.deps.readImage,
      resolveImagePath: this.deps.resolveImagePath,
      signal: options.signal,
    }
    const declaredTools = new Set((options.tools ?? []).map(tool => tool.name))
    const activityDeclared = this.deps.activityToolAvailable?.(sessionId) === true
      && (declaredTools.has(KERNEL_ACTIVITY_TOOL_NAME) || declaredTools.has('run_code'))
    const declaredAskTool = options.tools?.find(tool => tool.name === 'ask_user_question')
    const bridgedAskTool = declaredAskTool === undefined
      ? this.deps.resolveMcpTools?.(sessionId, options).find(tool => tool.name === 'ask_user_question')
      : undefined
    const askToolSchema = declaredAskTool?.parameters ?? bridgedAskTool?.inputSchema
    const questionTimeoutSupported = schemaHasProperty(askToolSchema, 'timeout')

    const startActiveTurn = (target: LiveSessionEntry, blocks: DriverContentBlock[], handed?: string): ActiveTurn => {
      const controller = new AbortController()
      const activeTurn: ActiveTurn = {
        queue: [],
        finished: false,
        promise: Promise.resolve(),
        controller,
        abortCleanups: [],
        pendingBlocks: [],
        activityCalls: new Map(),
        completedActivityIds: new Set(),
        ...(handed ? { lastSentMessageId: handed } : {}),
        ...(promptHash ? { promptHash } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.reasoningEffort ? { effort: String(options.reasoningEffort) } : {}),
      }
      const notice = (text: string): void => {
        if (target.turn === activeTurn && !activeTurn.finished) {
          activeTurn.queue.push({ type: 'notice', text })
          activeTurn.wake?.()
        }
      }
      const rejectPermission = (event: Extract<DriverEvent, { type: 'permission' }>): string | null =>
        permissionOptionOf(event.options, 'reject') ?? null

      type ToolEvent = Extract<DriverEvent, { type: 'tool' }>
      const activityView = (event: ToolEvent): CommonActivityView => ({
        kernel: kernelId,
        kind: event.kind,
        name: event.name,
        title: clipActivityText(event.title, 300) ?? event.name,
        ...(event.detail !== undefined ? { detail: clipActivityText(event.detail, 4_000) } : {}),
        ...(event.command !== undefined ? { command: clipActivityText(event.command, 4_000) } : {}),
        ...(event.cwd !== undefined ? { cwd: event.cwd } : {}),
      })
      const startActivity = (event: ToolEvent): PendingActivityCall | undefined => {
        const existing = activeTurn.activityCalls.get(event.id)
        if (existing)
          return existing
        if (activeTurn.completedActivityIds.has(event.id))
          return undefined
        const begin = this.deps.beginActivityCall
        if (!begin || !activityDeclared)
          return undefined
        const dshCallId = `tk-${randomUUID()}`
        let handle: KernelActivityHandle
        try {
          handle = begin(sessionId, dshCallId, () => {
            this.cancelActiveTurn(target, activeTurn, new Error('DSH cancelled the kernel activity card.'))
          })
        }
        catch {
          return undefined
        }
        const view = activityView(event)
        const pending: PendingActivityCall = { driverId: event.id, dshCallId, handle, view }
        activeTurn.activityCalls.set(event.id, pending)
        target.observerAcks.add(dshCallId)
        activeTurn.queue.push({
          type: 'tool-call',
          id: dshCallId,
          name: KERNEL_ACTIVITY_TOOL_NAME,
          arguments: JSON.stringify({
            activityId: dshCallId,
            kernel: kernelId,
            kind: view.kind,
            name: view.name,
            title: view.title,
            ...(view.detail !== undefined ? { detail: view.detail } : {}),
            ...(view.command !== undefined ? { command: view.command } : {}),
            ...(view.cwd !== undefined ? { cwd: view.cwd } : {}),
          }),
          origin: 'activity',
        })
        activeTurn.wake?.()
        return pending
      }
      const pushActivity = (event: ToolEvent): void => {
        if (event.team)
          return
        if (event.phase === 'started') {
          startActivity(event)
          return
        }
        if (activeTurn.completedActivityIds.has(event.id))
          return
        const pending = activeTurn.activityCalls.get(event.id) ?? startActivity(event)
        if (!pending)
          return
        const view = activityView(event)
        pending.handle.complete({
          status: event.failed === true ? 'failed' : 'completed',
          kernel: kernelId,
          kind: pending.view.kind,
          name: pending.view.name,
          title: view.title,
          ...(view.detail !== undefined ? { detail: view.detail } : {}),
          ...(view.command !== undefined ? { command: view.command } : {}),
          ...(view.cwd !== undefined ? { cwd: view.cwd } : {}),
          ...(event.output !== undefined ? { output: clipActivityText(event.output, 6_000) } : {}),
          ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
          ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        })
        activeTurn.completedActivityIds.add(event.id)
        activeTurn.activityCalls.delete(event.id)
      }
      const queueQuestion = (event: Extract<DriverEvent, { type: 'question' }>): void => {
        if (event.questions.length === 0 || activeTurn.controller.signal.aborted || target.turn !== activeTurn) {
          event.reply(null)
          return
        }
        const questions = event.questions.map(question => ({
          id: question.id,
          question: question.question,
          ...(question.header !== undefined ? { header: question.header } : {}),
          ...(question.options !== undefined
            ? {
                options: question.options.map(option => ({
                  label: option.label,
                  ...(option.description !== undefined ? { description: option.description } : {}),
                })),
              }
            : {}),
          ...(question.multiSelect !== undefined ? { multi_select: question.multiSelect } : {}),
        }))
        const args = { questions, ...(questionTimeoutSupported ? { timeout: -1 } : {}) }
        const argsJson = JSON.stringify(args)
        const dshCallId = `tk-${randomUUID()}`
        const pending: PendingToolCall = {
          dshCallId,
          name: 'ask_user_question',
          arguments: argsJson,
          argsKey: stableArgsKey(args),
          waiters: new Set(),
          kind: 'question',
          deliver: result => event.reply(askUserQuestionAnswers(result)),
          settled: false,
        }
        target.pendingToolCalls.set(dshCallId, pending)
        activeTurn.queue.push({ type: 'tool-call', id: dshCallId, name: 'ask_user_question', arguments: argsJson, origin: 'question' })
        activeTurn.wake?.()
      }

      const push = (event: AdapterEvent): void => {
        if (event.type === 'models') {
          this.deps.onModelsDiscovered?.(kernelId, event.models)
          return
        }
        if (event.type === 'accepted') {
          // A pendingBlocks continuation emits a new accepted with the next
          // engine turn id. Clear an older tag when the driver has none.
          if (event.turnId !== undefined && activeTurn.turnTag !== undefined && event.turnId !== activeTurn.turnTag) {
            for (let i = activeTurn.queue.length - 1; i >= 0; i--) {
              const queuedTag = activeTurn.queue[i] ? eventTurnId(activeTurn.queue[i]!) : undefined
              if (queuedTag !== undefined && queuedTag !== event.turnId)
                activeTurn.queue.splice(i, 1)
            }
          }
          activeTurn.turnTag = event.turnId
          this.updateRecord(target, {
            ...(activeTurn.lastSentMessageId ? { handedId: activeTurn.lastSentMessageId } : {}),
            ...(activeTurn.promptHash ? { promptHash: activeTurn.promptHash } : {}),
            ...(activeTurn.model ? { model: activeTurn.model } : {}),
            ...(activeTurn.effort ? { effort: activeTurn.effort } : {}),
          })
          this.scheduleIdleClose(target)
          return
        }
        if (event.type === 'session-id') {
          this.updateRecord(target, { cliSessionId: event.id })
          this.scheduleIdleClose(target)
          return
        }

        const eventTag = eventTurnId(event)
        if (event.type !== 'permission' && event.type !== 'tool-call' && event.type !== 'notice'
          && eventTag !== undefined && activeTurn.turnTag !== undefined && eventTag !== activeTurn.turnTag) {
          return
        }

        if (event.type === 'context') {
          const previous = target.context ?? target.record?.context
          const size = event.size ?? previous?.size
          const next: StoredContextUsage = {
            ...(event.used !== undefined ? { used: event.used } : previous?.used !== undefined ? { used: previous.used } : {}),
            ...(size !== undefined ? { size } : {}),
            ...(event.stale !== undefined ? { stale: event.stale } : {}),
          }
          if (target.compaction && (event.used !== undefined || event.size !== undefined))
            target.compaction.reportedDuring = true
          this.updateRecord(target, { context: next })
          this.scheduleIdleClose(target)
          return
        }
        if (event.type === 'compaction') {
          if (event.status === 'started') {
            const prior = target.context ?? target.record?.context
            target.compaction = {
              ...(prior !== undefined ? { before: { ...prior } } : {}),
              reportedDuring: false,
            }
            this.updateRecord(target, { context: { ...(prior ?? {}), stale: true } })
          }
          else {
            const during = target.compaction
            target.compaction = undefined
            const reportedDuring = during?.reportedDuring === true
            const currentContext = target.context ?? target.record?.context
            this.updateRecord(target, {
              compactions: (target.compactions ?? target.record?.compactions ?? 0) + 1,
              ...(reportedDuring ? {} : { context: { ...(currentContext ?? {}), stale: true } }),
            })
            // Pre-compaction memory/snapshot context belongs to the old epoch;
            // memory producers inject a fresh snapshot on the next step. Clock
            // notices stay queued because they are still useful to the next prompt.
            if (target.pendingContext.length > 0) {
              target.pendingContext = target.pendingContext.filter(entry =>
                !['context-snapshot', 'snapshot', 'bot-memory', 'memory-update', 'memory-recall'].includes(entry.kind ?? entry.key ?? ''))
              this.updateRecord(target, { pendingContext: target.pendingContext })
            }
          }
          this.scheduleIdleClose(target)
          return
        }
        if (event.type === 'permission') {
          const presetDecision = (): { reply: string | null, notice?: string } | undefined => {
            const modeNow = this.deps.resolvePermissionMode(parentSessionId)
            const preset = presetPermissionAnswer(modeNow, event)
            if (preset === undefined)
              return undefined
            return {
              reply: preset,
              ...(modeNow === 'read-only' && event.changes === true
                ? { notice: `▸ Blocked in read-only mode: ${event.title}` }
                : {}),
            }
          }
          let decision = presetDecision()
          if (decision !== undefined) {
            if (decision.notice !== undefined)
              notice(decision.notice)
            event.reply(decision.reply)
            this.scheduleIdleClose(target)
            return
          }
          if (this.deps.resolveApprovalPolicy(parentSessionId) === 'never') {
            notice(`▸ Blocked by approval policy (never): ${event.title}`)
            event.reply(rejectPermission(event))
            this.scheduleIdleClose(target)
            return
          }
          if (!event.options.some(option => option.kind === 'allow_once')) {
            // Fail closed: a one-time card request must never install an
            // allow_always grant when no allow_once option exists.
            event.reply(rejectPermission(event))
            this.scheduleIdleClose(target)
            return
          }
          if (!this.deps.requestApproval) {
            notice(`▸ Approval service unavailable: ${event.title}`)
            event.reply(rejectPermission(event))
            this.scheduleIdleClose(target)
            return
          }
          void this.deps.requestApproval({
            sessionId,
            title: event.title,
            detail: event.detail,
            signal: controller.signal,
          }).then((outcome) => {
            decision = presetDecision()
            if (decision !== undefined) {
              if (decision.notice !== undefined)
                notice(decision.notice)
              event.reply(decision.reply)
              return
            }
            if (this.deps.resolveApprovalPolicy(parentSessionId) === 'never') {
              notice(`▸ Blocked by approval policy (never): ${event.title}`)
              event.reply(rejectPermission(event))
              return
            }
            if (outcome === 'allowed-once') {
              const allow = grantAllowOption(event.options)
              if (allow === null) {
                notice(`▸ Approval service unavailable: ${event.title}`)
                event.reply(rejectPermission(event))
              }
              else {
                event.reply(allow)
              }
              return
            }
            if (outcome === 'rejected')
              notice(`▸ Declined by user: ${event.title}`)
            else if (outcome === 'cancelled')
              notice(`▸ Approval cancelled: ${event.title}`)
            else if (outcome === 'unavailable')
              notice(`▸ Approval service unavailable: ${event.title}`)
            else
              notice(`▸ Approval service unavailable: ${event.title}`)
            event.reply(rejectPermission(event))
          }).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error)
            notice(`▸ Approval request failed: ${event.title}: ${message}`)
            event.reply(rejectPermission(event))
          })
          this.scheduleIdleClose(target)
          return
        }
        if (event.type === 'tool') {
          pushActivity(event)
          this.scheduleIdleClose(target)
          return
        }
        if (event.type === 'question') {
          queueQuestion(event)
          this.scheduleIdleClose(target)
          return
        }
        if (event.type === 'done') {
          // The stream is suspended while DSH executes observer tool cards.
          // Settle their waiters from the event path too, so a kernel that
          // ends without a matching tool completion cannot wedge DSH.
          this.settleTurnActivities(activeTurn, event.stopReason === 'cancelled')
        }
        else if (event.type === 'error') {
          this.settleTurnActivities(activeTurn, true)
        }
        activeTurn.queue.push(event)
        this.scheduleIdleClose(target)
        activeTurn.wake?.()
      }

      target.turn = activeTurn
      target.state = 'running'
      this.scheduleIdleClose(target)
      this.attachTurnAbort(target, activeTurn, options.signal)
      const runBlocksLoop = async (firstBlocks: DriverContentBlock[]): Promise<void> => {
        let nextBlocks: DriverContentBlock[] | undefined = firstBlocks
        while (nextBlocks) {
          // Each driver turn announces its own tag through `accepted`. Clearing
          // the previous one first mirrors DS Bot's startTurn: events that arrive
          // between the RPC response and its queued accepted callback belong to
          // the new turn and must not be dropped against the old tag.
          activeTurn.turnTag = undefined
          await target.driverSession.runTurn({
            blocks: nextBlocks,
            systemPrompt,
            model: options.model,
            reasoningEffort: options.reasoningEffort ? String(options.reasoningEffort) : undefined,
            cwd,
            permissionMode: this.deps.resolvePermissionMode(parentSessionId),
            approvalPolicy: this.deps.resolveApprovalPolicy(parentSessionId),
            signal: controller.signal,
          }, push)
          nextBlocks = activeTurn.pendingBlocks.shift()
        }
      }
      activeTurn.promise = runBlocksLoop(blocks).catch((error) => {
        // Keep the first failure: a watchdog LOCAL_AGENT_EXIT error must not
        // be replaced by the generic transport-close error it causes.
        if (!activeTurn.error)
          activeTurn.error = error instanceof Error ? error : new Error(String(error))
        this.settleTurnActivities(activeTurn, true)
      }).finally(() => {
        activeTurn.finished = true
        this.settleTurnActivities(activeTurn, false)
        activeTurn.wake?.()
      })
      return activeTurn
    }

    if (startNewTurn) {
      let blocks: DriverContentBlock[] = initialBlocks ?? []
      if (initialBlocks === undefined) {
        const repliedMessages = assistantAnsweredMessages(options.messages)
        if (needsReplay) {
          const current = latestUnansweredUserTurn(options.messages)
          if (!current) {
            for (const message of options.messages) {
              if (message.role === 'user' && isContextOnlyMessage(message))
                stagePendingContext(entry, message)
            }
            const lastMessage = options.messages.at(-1)
            const lastId = lastMessage ? messageIdOf(lastMessage) : undefined
            this.updateRecord(entry, { pendingContext: entry.pendingContext, ...(lastId ? { handedId: lastId } : {}) })
            this.scheduleIdleClose(entry)
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          for (const message of options.messages.slice(current.index + 1)) {
            if (message.role === 'user' && isContextOnlyMessage(message))
              stagePendingContext(entry, message)
          }
          blocks = await buildTurnBlocks(options.messages, current, true, replyContext)
          blocks = mergeDriverTextBlocks([...this.consumePendingContext(entry), ...blocks])
          const currentMessage = options.messages[current.index]
          lastSentMessageId = currentMessage ? messageIdOf(currentMessage) : undefined
        }
        else {
          const handedId = entry.handedId ?? entry.record?.handedId
          const handedIndex = handedId ? options.messages.findIndex(message => messageIdOf(message) === handedId) : -1
          if (handedIndex >= 0) {
            let sawUser = false
            const userBlocks: DriverContentBlock[] = []
            for (const message of options.messages.slice(handedIndex + 1)) {
              if (message.role !== 'user' || isDshOnlyContext(message))
                continue
              if (isContextOnlyMessage(message)) {
                stagePendingContext(entry, message)
                continue
              }
              const resolved = await resolveMessageBlocks(message, replyContext, repliedMessages)
              if (resolved.length > 0) {
                userBlocks.push(...resolved)
                sawUser = true
                lastSentMessageId = messageIdOf(message) ?? lastSentMessageId
              }
            }
            if (!sawUser) {
              this.updateRecord(entry, {
                pendingContext: entry.pendingContext,
                ...(options.messages.at(-1) && messageIdOf(options.messages.at(-1)!) ? { handedId: messageIdOf(options.messages.at(-1)!) } : {}),
              })
              this.scheduleIdleClose(entry)
              yield { type: 'finish', reason: { kind: 'stop' } }
              return
            }
            blocks.push(...this.consumePendingContext(entry))
            blocks.push(...userBlocks)
            blocks = mergeDriverTextBlocks(blocks)
          }
          else {
            const current = latestUnansweredUserTurn(options.messages)
            if (!current) {
              for (const message of options.messages) {
                if (message.role === 'user' && isContextOnlyMessage(message))
                  stagePendingContext(entry, message)
              }
              const lastMessage = options.messages.at(-1)
              const lastId = lastMessage ? messageIdOf(lastMessage) : undefined
              this.updateRecord(entry, { pendingContext: entry.pendingContext, ...(lastId ? { handedId: lastId } : {}) })
              this.scheduleIdleClose(entry)
              yield { type: 'finish', reason: { kind: 'stop' } }
              return
            }
            for (const message of options.messages.slice(current.index + 1)) {
              if (message.role === 'user' && isContextOnlyMessage(message))
                stagePendingContext(entry, message)
            }
            blocks.push(...this.consumePendingContext(entry))
            blocks.push(...await resolveRawBlocks(
              current.raw,
              replyContext,
              options.messages[current.index] !== undefined && repliedMessages.get(options.messages[current.index]) === true,
            ))
            blocks = mergeDriverTextBlocks(blocks)
            const currentMessage = options.messages[current.index]
            lastSentMessageId = currentMessage ? messageIdOf(currentMessage) : undefined
          }
        }
      }
      if (blocks.length === 0) {
        this.updateRecord(entry, { pendingContext: entry.pendingContext })
        this.scheduleIdleClose(entry)
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      turn = startActiveTurn(entry, blocks, lastSentMessageId)
    }

    if (!turn)
      throw new LlmError(`${KERNEL_META[kernelId].name} has no active turn.`, 'INVALID_REQUEST')
    let activeTurn = turn

    let blockIndex = 0
    let textIdx = -1
    let textBuf = ''
    let textBlockId: string | undefined
    let thinkIdx = -1
    let thinkBuf = ''
    let thinkBlockId: string | undefined
    let emittedFinish = false
    let suspended = false
    let mergedUsage: TokenUsage | undefined
    const runCodeTool = options.tools?.find(tool => tool.name === 'run_code')
    const runCodeParameters = runCodeTool?.parameters
    const runCodeProperties = runCodeParameters && typeof runCodeParameters === 'object'
      ? (runCodeParameters as Record<string, unknown>).properties as Record<string, unknown> | undefined
      : undefined
    const runCodeTimeoutMs = runCodeProperties?.timeoutMs !== undefined ? 600_000 : undefined

    const closeText = (): StreamChunk | undefined => {
      if (textIdx === -1)
        return undefined
      const chunk: StreamChunk = { type: 'block-end', index: textIdx, block: { type: 'text', text: textBuf } }
      textIdx = -1
      textBuf = ''
      textBlockId = undefined
      return chunk
    }

    const closeThink = (): StreamChunk | undefined => {
      if (thinkIdx === -1)
        return undefined
      const chunk: StreamChunk = { type: 'block-end', index: thinkIdx, block: { type: 'reasoning', text: thinkBuf } }
      thinkIdx = -1
      thinkBuf = ''
      thinkBlockId = undefined
      return chunk
    }

    try {
      while (true) {
        if (activeTurn.controller.signal.aborted) {
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          const closedText = closeText()
          if (closedText)
            yield closedText
          emittedFinish = true
          yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Turn cancelled.' } } }
          return
        }

        if (activeTurn.queue.length === 0) {
          if (activeTurn.finished)
            break
          await new Promise<void>((resolve) => {
            activeTurn.wake = resolve
          })
          activeTurn.wake = undefined
          continue
        }

        const event = activeTurn.queue.shift()!
        if (event.type === 'text') {
          if (activeTurn.continuation !== undefined)
            activeTurn.continuationHadOutput = true
          if (textIdx !== -1 && event.blockId !== textBlockId) {
            const closedText = closeText()
            if (closedText)
              yield closedText
          }
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          if (textIdx === -1) {
            textIdx = blockIndex++
            textBlockId = event.blockId
            yield { type: 'block-start', index: textIdx, blockType: 'text' }
          }
          textBuf += event.text
          yield { type: 'text-delta', index: textIdx, text: event.text }
        }
        else if (event.type === 'notice') {
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          const closedText = closeText()
          if (closedText)
            yield closedText
          const index = blockIndex++
          const text = event.text.endsWith('\n') ? event.text : `${event.text}\n`
          yield { type: 'block-start', index, blockType: 'text' }
          yield { type: 'text-delta', index, text }
          yield { type: 'block-end', index, block: { type: 'text', text } }
        }
        else if (event.type === 'thought') {
          if (activeTurn.continuation !== undefined)
            activeTurn.continuationHadOutput = true
          if (thinkIdx !== -1 && event.blockId !== thinkBlockId) {
            const closedThought = closeThink()
            if (closedThought)
              yield closedThought
          }
          const closedText = closeText()
          if (closedText)
            yield closedText
          if (thinkIdx === -1) {
            thinkIdx = blockIndex++
            thinkBlockId = event.blockId
            yield { type: 'block-start', index: thinkIdx, blockType: 'reasoning' }
          }
          thinkBuf += event.text
          yield { type: 'reasoning-delta', index: thinkIdx, text: event.text }
        }
        else if (event.type === 'usage') {
          mergedUsage = mergeTokenUsage(mergedUsage, event.usage)
          yield { type: 'usage', usage: mergedUsage }
        }
        else if (event.type === 'tool-call') {
          if (activeTurn.continuation !== undefined)
            activeTurn.continuationHadOutput = true
          const toolEvents = [event]
          await new Promise<void>((resolve) => {
            let done = false
            let timer: ReturnType<typeof setTimeout> | undefined
            const finish = (): void => {
              if (done)
                return
              done = true
              clearTimeout(timer)
              activeTurn.controller.signal.removeEventListener('abort', finish)
              resolve()
            }
            timer = setTimeout(finish, TOOL_CALL_BATCH_WINDOW_MS)
            if (activeTurn.controller.signal.aborted)
              finish()
            else
              activeTurn.controller.signal.addEventListener('abort', finish, { once: true })
          })
          if (activeTurn.controller.signal.aborted) {
            for (let i = activeTurn.queue.length - 1; i >= 0; i--) {
              if (activeTurn.queue[i]?.type === 'tool-call')
                activeTurn.queue.splice(i, 1)
            }
            const closedThink = closeThink()
            if (closedThink)
              yield closedThink
            const closedText = closeText()
            if (closedText)
              yield closedText
            emittedFinish = true
            yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Turn cancelled.' } } }
            return
          }
          for (let i = 0; i < activeTurn.queue.length;) {
            const next = activeTurn.queue[i]
            if (next?.type === 'tool-call') {
              toolEvents.push(next)
              activeTurn.queue.splice(i, 1)
            }
            else {
              i += 1
            }
          }
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          const closedText = closeText()
          if (closedText)
            yield closedText
          for (const toolEvent of toolEvents) {
            const index = blockIndex++
            const id = toolEvent.id as ToolCallId
            const wrapped = wrapToolCallForPtc(toolEvent, declaredTools, runCodeTimeoutMs)
            yield { type: 'block-start', index, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index, id, name: wrapped.name, argumentsDelta: wrapped.argsJson }
            yield { type: 'block-end', index, block: { type: 'tool-call', id, name: wrapped.name, arguments: wrapped.argsJson } }
          }
          entry.state = 'suspended'
          entry.suspension = {
            host: toolEvents.some(tool => tool.origin !== 'activity'),
            activity: toolEvents.some(tool => tool.origin === 'activity'),
          }
          suspended = true
          emittedFinish = true
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        else if (event.type === 'error') {
          this.settleTurnActivities(activeTurn, true)
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          const closedText = closeText()
          if (closedText)
            yield closedText
          emittedFinish = true
          yield {
            type: 'finish',
            reason: event.code === 'ABORTED'
              ? { kind: 'aborted', failure: { code: 'ABORTED', message: event.message } }
              : { kind: 'error', failure: { code: event.code ?? 'LOCAL_AGENT_ERROR', message: event.message } },
          }
          return
        }
        else if (event.type === 'done') {
          this.settleTurnActivities(activeTurn, event.stopReason === 'cancelled')
          if (activeTurn.replacementBlocks !== undefined) {
            const nextBlocks = activeTurn.replacementBlocks
            const handed = activeTurn.replacementHandedId ?? activeTurn.lastSentMessageId
            activeTurn.replacementBlocks = undefined
            activeTurn.replacementHandedId = undefined
            await activeTurn.promise.catch(() => undefined)
            this.cleanupTurnAborts(activeTurn)
            const closedThink = closeThink()
            if (closedThink)
              yield closedThink
            const closedText = closeText()
            if (closedText)
              yield closedText
            const replacement = startActiveTurn(entry, nextBlocks, handed)
            activeTurn = replacement
            turn = replacement
            continue
          }
          if (activeTurn.pendingBlocks.length > 0) {
            activeTurn.continuation = undefined
            continue
          }
          if (activeTurn.continuation !== undefined && activeTurn.continuationHadOutput !== true) {
            const continuation = activeTurn.continuation
            activeTurn.continuation = undefined
            // Let the finished runTurn unwind before starting its replacement;
            // the new turn must never overlap the old driver request.
            await activeTurn.promise.catch(() => undefined)
            this.cleanupTurnAborts(activeTurn)
            const nextBlocks = mergeDriverTextBlocks([
              { type: 'text', text: continuation },
              ...this.consumePendingContext(entry),
            ])
            const replacement = startActiveTurn(entry, nextBlocks, activeTurn.lastSentMessageId)
            activeTurn = replacement
            turn = replacement
            continue
          }
          activeTurn.continuation = undefined
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          const closedText = closeText()
          if (closedText)
            yield closedText
          emittedFinish = true
          if (event.stopReason === 'max-tokens')
            yield { type: 'finish', reason: { kind: 'max-tokens' } }
          else if (event.stopReason === 'cancelled')
            yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Turn cancelled.' } } }
          else
            yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
      }

      if (!emittedFinish) {
        const closedThink = closeThink()
        if (closedThink)
          yield closedThink
        const closedText = closeText()
        if (closedText)
          yield closedText
        if (activeTurn.error) {
          const failure = failureOfError(activeTurn.error)
          yield {
            type: 'finish',
            reason: failure.code === 'ABORTED'
              ? { kind: 'aborted', failure: { code: 'ABORTED', message: failure.message } }
              : { kind: 'error', failure },
          }
        }
        else {
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
    finally {
      // A tool-call suspension ends this stream attempt; its request signal no
      // longer owns the CLI turn. The next stream attempt attaches its own
      // abort listener, while closeSession/dispose still cancels the turn.
      this.cleanupTurnAborts(activeTurn)
      if (!suspended) {
        if (!emittedFinish && !activeTurn.finished) {
          if (!activeTurn.controller.signal.aborted)
            activeTurn.controller.abort(new Error('Stream closed early.'))
          entry.driverSession.cancel()
        }
        const settled = await Promise.race([
          activeTurn.promise.then(() => true, () => true),
          new Promise<boolean>(resolve => setTimeout(resolve, 3000, false)),
        ])
        if (!settled) {
          await this.disposeEntry(entry)
        }
        else if (entry.turn === activeTurn) {
          entry.turn = undefined
          entry.state = entry.pendingToolCalls.size > 0 ? 'suspended' : 'idle'
          if (entry.driverSession.dead) {
            await this.disposeEntry(entry)
          }
          else {
            this.scheduleIdleClose(entry)
          }
        }
      }
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const prefix = `${sessionId}\0`
    const toClose: LiveSessionEntry[] = []
    for (const [key, entry] of this.liveSessions) {
      if (key.startsWith(prefix))
        toClose.push(entry)
    }
    await Promise.all(toClose.map(entry => this.disposeEntry(entry)))
  }

  async closeKernel(kernelId: KernelId): Promise<void> {
    this.imageCapabilities.delete(kernelId)
    const toClose: LiveSessionEntry[] = []
    for (const [, entry] of this.liveSessions) {
      if (entry.kernelId === kernelId)
        toClose.push(entry)
    }
    await Promise.all(toClose.map(entry => this.disposeEntry(entry)))
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.imageCapabilities.clear()
    const all = [...this.liveSessions.values()]
    await Promise.all(all.map(entry => this.disposeEntry(entry)))
  }

  private armIdleTimer(entry: LiveSessionEntry, delay: number): void {
    if (entry.idleTimer)
      clearTimeout(entry.idleTimer)
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined
      this.handleIdleTimeout(entry)
    }, delay)
    entry.idleTimer.unref?.()
  }

  private scheduleIdleClose(entry: LiveSessionEntry): void {
    entry.lastActivityAt = Date.now()
    entry.watchdogToolWasRunning = false
    const timeout = entry.kernelId === 'agy' ? IDLE_CLOSE_MS + AGY_IDLE_GRACE_MS : IDLE_CLOSE_MS
    this.armIdleTimer(entry, timeout)
  }

  private handleIdleTimeout(entry: LiveSessionEntry): void {
    if (this.liveSessions.get(entry.sessionKey) !== entry)
      return
    if (entry.state === 'suspended' || entry.pendingToolCalls.size > 0
      || (entry.turn !== undefined && !entry.turn.finished)) {
      if (entry.state === 'suspended' || entry.pendingToolCalls.size > 0) {
        // A suspended card waits for the user; the DSH approval/tool lifecycle
        // owns its own cancellation. Keep the process warm while it is open.
        this.scheduleIdleClose(entry)
        return
      }
    }
    if (entry.state === 'running') {
      const elapsed = Math.max(0, Date.now() - (entry.lastActivityAt ?? Date.now()))
      const toolRunning = entry.driverSession.toolRunning?.() === true
      if (toolRunning && elapsed < ACTIVE_TOOL_CLOSE_MS) {
        entry.watchdogToolWasRunning = true
        this.armIdleTimer(entry, Math.min(IDLE_CLOSE_MS, ACTIVE_TOOL_CLOSE_MS - elapsed))
        return
      }
      if (!toolRunning && entry.watchdogToolWasRunning === true) {
        // The long-running tool just finished: restore the normal idle window
        // before treating the turn as stalled.
        entry.watchdogToolWasRunning = false
        this.scheduleIdleClose(entry)
        return
      }
      const error = LlmError.fromFailure({
        code: 'LOCAL_AGENT_EXIT',
        message: `${KERNEL_META[entry.kernelId].name} stalled: no activity before the local-agent idle timeout.`,
      })
      void this.disposeEntry(entry, error)
      return
    }
    if (entry.state === 'idle' && !entry.turn)
      void this.disposeEntry(entry)
  }
}

export function defaultCwd(): string {
  return process.cwd()
}
