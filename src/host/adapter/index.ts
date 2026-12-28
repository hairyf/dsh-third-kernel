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
import type { DetectedKernel, KernelDiscovery } from '../discovery'
import type { ApprovalPolicy, DriverContentBlock, DriverEvent, DriverMcpConfig, DriverToolKind, KernelDriverSession, PermissionMode } from '../drivers'
import type { LoopbackMcpCallRequest, McpToolResult, McpToolSchema } from '../mcp/server'
import type { KernelSessionRecord, KernelSessionStore, StoredContextUsage, StoredPendingContext } from '../session-store'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import process from 'node:process'
import { LlmAdapter, LlmError, resolveRetryPolicy, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import { canUseKernel, DEFAULT_MODEL_ID, KERNEL_META, kernelIdFromProvider } from '../../shared/constants'
import { KERNEL_ACTIVITY_TOOL_NAME } from '../activity-calls'
import { contextWindowOverrideKey } from '../context-window'
import { driverFor, mergeDriverTextBlocks } from '../drivers'
import { LoopbackMcp } from '../mcp/server'

const DEFAULT_CONTEXT_WINDOW = 200_000
const IDLE_CLOSE_MS = 10 * 60_000
const WARM_SESSION_MS = 45 * 60_000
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

function isHumanUserMessage(message: RequestMessage): boolean {
  return message.role === 'user' && !isContextOnlyMessage(message)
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
  readonly promptQuestions?: QuestionEvent['questions']
  readonly owner?: ActiveTurn
  readonly admissionEpoch?: number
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
  requestBoundary?: () => void
  boundaryPending?: boolean
  finished: boolean
  error?: Error
  promise: Promise<void>
  readonly controller: AbortController
  readonly abortCleanups: Array<() => void>
  readonly pendingBlocks: DriverContentBlock[][]
  retrySteerOnIdle?: boolean
  readonly activityCalls: Map<string, PendingActivityCall>
  readonly completedActivityIds: Set<string>
  lastSentMessageId?: string
  confirmDelivery?: () => void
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
  readonly openedWith: DetectedKernel
  record?: KernelSessionRecord
  mcp?: LoopbackMcp
  mcpToolsSig?: string
  refreshMcp?: (options: GenerateOptions) => void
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
  onModelsDiscovered?: (kernelId: KernelId, models: readonly KernelModelOption[], update: Extract<DriverEvent, { type: 'models' }>) => void
  onAuthChecked?: (detected: DetectedKernel) => void
  resolveRequestSession?: (options: GenerateOptions) => string | undefined
  resolveCwd: (sessionId: string | undefined) => string
  resolvePermissionMode: (sessionId: string | undefined) => PermissionMode
  resolveApprovalPolicy: (sessionId: string | undefined) => ApprovalPolicy
  /** Validated "<kernelId>/<modelId>" context budget overrides from HostConfig. */
  contextWindowOverrides?: ReadonlyMap<string, number>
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
  hasPendingSteer?: (sessionId: string) => boolean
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
  readonly start: number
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

function latestUnansweredUserTurn(messages: readonly RequestMessage[], after = -1): SelectedUserTurn | undefined {
  let current: SelectedUserTurn | undefined
  for (let index = messages.length - 1; index > after; index--) {
    const message = messages[index]
    // Hosts may omit the assistant tool declaration when switching providers.
    // An orphan receipt is still evidence the preceding action was dispatched.
    if (message.role === 'assistant' || message.role === 'tool')
      break
    if (!isHumanUserMessage(message))
      continue
    const raw = rawTurnBlocks(message.content)
    if (raw.some(part => part.type === 'image' || part.text.trim() !== '')) {
      // Every consecutive unread human message is live input. The bounded
      // history replay must never truncate or demote an earlier steer.
      current = { index: current?.index ?? index, start: index }
    }
  }
  return current
}

function assistantAnsweredMessages(messages: readonly RequestMessage[], includeOrphanReceipts = false): WeakMap<object, boolean> {
  const lookup = new WeakMap<object, boolean>()
  let seen = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message && typeof message === 'object')
      lookup.set(message, seen)
    if (message?.role === 'assistant' || (includeOrphanReceipts && message?.role === 'tool'))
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
    { type: 'text', text: '[Previous conversation context]\nReference only, oldest first. Do not repeat actions already performed:' },
    ...picked.flat(),
    { type: 'text', text: '[End previous context]' },
  ]
}

async function buildTurnBlocks(
  messages: readonly RequestMessage[],
  current: SelectedUserTurn,
  fresh: boolean,
  context: ResolveImageContext,
  staged: readonly StoredPendingContext[],
): Promise<DriverContentBlock[]> {
  const repliedMessages = assistantAnsweredMessages(messages)
  const blocks: DriverContentBlock[] = []
  if (fresh && current.start > 0) {
    const stagedIds = new Set(staged.map(item => item.id).filter(Boolean))
    const history = messages
      .slice(0, current.start)
      .filter(message => message.role !== 'system' && message.role !== 'developer' && !isDshOnlyContext(message) && !stagedIds.has(messageIdOf(message)))
    const replay = await buildReplayBlocks(history, context, repliedMessages)
    if (replay)
      blocks.push(...replay)
  }
  for (const message of messages.slice(current.start, current.index + 1)) {
    if (isHumanUserMessage(message))
      blocks.push(...await resolveMessageBlocks(message, context, repliedMessages))
  }
  return mergeDriverTextBlocks(blocks)
}

function stagePendingContext(entry: LiveSessionEntry, message: RequestMessage): void {
  if (isDshOnlyContext(message))
    return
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
    const output: Record<string, unknown> = Object.create(null)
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

type QuestionEvent = Extract<DriverEvent, { type: 'question' }>

function askUserQuestionAnswers(result: McpToolResult, ids: ReadonlySet<string>): Parameters<QuestionEvent['reply']>[0] {
  if (result.isError)
    return null
  const texts = result.content
    .filter((block): block is { type: 'text', text: string } => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
  let parsed: unknown
  try {
    // rc.4 PTC renders inspect(value) first and may append a separate
    // sandbox diagnostic. Never search prose or tool errors for answers.
    parsed = JSON.parse(texts[0] ?? '')
  }
  catch {
    try {
      parsed = JSON.parse(texts.join(''))
    }
    catch {
      return null
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return null
  const value = parsed as { pending?: unknown, cancelled?: unknown, answers?: unknown }
  if (value.pending === true || value.cancelled === true || !Array.isArray(value.answers) || value.answers.length !== ids.size)
    return null
  const answers: Array<{ id: string, selected: readonly string[], custom?: string }> = []
  const remaining = new Set(ids)
  for (const raw of value.answers) {
    if (!raw || typeof raw !== 'object')
      return null
    const answer = raw as Record<string, unknown>
    if (typeof answer.id !== 'string' || !remaining.delete(answer.id)
      || !Array.isArray(answer.selected) || !answer.selected.every(label => typeof label === 'string')
      || (answer.custom !== undefined && typeof answer.custom !== 'string')) {
      return null
    }
    // An empty selection is a submitted skip, not a cancellation or grant.
    answers.push({
      id: answer.id,
      selected: answer.selected,
      ...(typeof answer.custom === 'string' && answer.custom !== '' ? { custom: answer.custom } : {}),
    })
  }
  return answers
}

function wrapToolCallForPtc(
  toolEvent: Extract<AdapterEvent, { readonly type: 'tool-call' }>,
  declaredTools: ReadonlySet<string>,
  timeoutMs?: number,
  functionBody = false,
): { readonly name: string, readonly argsJson: string } {
  if (!declaredTools.has('run_code') || declaredTools.has(toolEvent.name))
    return { name: toolEvent.name, argsJson: toolEvent.arguments }
  // rc.4 accepts TypeScript and discards completion, so inspect the actual
  // tool result. REPL programs reject a top-level return and retain bindings.
  const encodedArgs = JSON.stringify(toolEvent.arguments || '{}').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  const name = JSON.stringify(toolEvent.name)
  const body = `const __dshThirdKernelResult = await tools[${name}](JSON.parse(${encodedArgs}));\n`
    + 'if (typeof inspect === \'function\') inspect(__dshThirdKernelResult);\n'
    + 'return __dshThirdKernelResult;'
  const code = functionBody ? body : `await (async () => {\n${body}\n})()`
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
  // Reserve before the first await, including discovery and driver startup.
  private readonly streams = new Map<string, { kernelId: KernelId, controller: AbortController }>()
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
    if (!matched && models.length === 0) {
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

    const overrideFor = (modelId: string): number | undefined => this.deps.contextWindowOverrides?.get(contextWindowOverrideKey(kernelId, modelId))
    const driverWindow = driverFor(kernelId).effectiveContextWindow?.({
      model,
      ...(matched ? { matched } : {}),
      models,
      overrideFor,
    })
    const contextWindow = driverWindow ?? overrideFor(model) ?? matched?.contextWindow ?? DEFAULT_CONTEXT_WINDOW

    return {
      provider,
      id: model,
      name: model === DEFAULT_MODEL_ID
        ? `${KERNEL_META[kernelId].shortName} Default`
        : (matched?.name ?? model),
      ...(matched?.description ? { description: matched.description } : {}),
      inputModalities: inputModalitiesFor(matched, models, this.imageCapabilities.get(kernelId)),
      context: { contextWindow },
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
    return tools && this.mcpSignature(tools)
  }

  private mcpSignature(tools: readonly McpToolSchema[]): string {
    if (!tools.length)
      return ''
    return promptHashOf(JSON.stringify(tools.map(tool => stableArgsKey(tool)).sort()))!
  }

  private async prepareMcp(sessionId: string | undefined, options: GenerateOptions, getEntry: () => LiveSessionEntry): Promise<{ server?: LoopbackMcp, config?: DriverMcpConfig, signature?: string, refresh?: (next: GenerateOptions) => void }> {
    const initial = this.mcpToolsFor(sessionId, options)
    if (!initial?.length || !this.deps.resolveMcpBridgePath)
      return {}
    const bridgePath = this.deps.resolveMcpBridgePath()
    let current = options
    const signature = this.mcpSignature(initial)
    let advertised = signature
    const server = new LoopbackMcp({
      tools: () => this.mcpToolsFor(sessionId, current) ?? [],
      onCall: request => this.handleMcpCall(getEntry(), request),
    })
    await server.listen()
    return {
      server,
      config: {
        name: MCP_SERVER_NAME,
        url: server.url,
        token: server.token,
        bridgePath,
      },
      signature,
      refresh: (next) => {
        current = next
        const updated = this.currentMcpToolSignature(sessionId, next) ?? ''
        if (advertised !== updated) {
          advertised = updated
          server.notifyToolsChanged()
        }
      },
    }
  }

  private handleMcpCall(entry: LiveSessionEntry, request: LoopbackMcpCallRequest): Promise<McpToolResult> {
    const turn = entry.turn
    if (!turn || turn.finished || turn.controller.signal.aborted || entry.state === 'idle' || request.signal.aborted
      || (entry.mcp && !entry.mcp.isAdmitted(request.admissionEpoch))) {
      return Promise.resolve({ content: [{ type: 'text', text: 'The local kernel is not waiting for a tool call.' }], isError: true })
    }
    const argsJson = JSON.stringify(request.arguments ?? {})
    const argsKey = stableArgsKey(request.arguments ?? {})
    // The HTTP server owns disconnected retries. Only an interactive question
    // can share an open card; two identical writes are independent operations.
    if (request.name === 'ask_user_question') {
      for (const pending of entry.pendingToolCalls.values()) {
        if (pending.kind === 'mcp' && pending.owner === turn && pending.admissionEpoch === request.admissionEpoch
          && !pending.settled && pending.name === request.name && pending.argsKey === argsKey) {
          return this.waitForMcpResult(entry, pending, request.signal)
        }
      }
    }
    turn.confirmDelivery?.()
    const dshCallId = `tk-${randomUUID()}`
    const pending: PendingToolCall = {
      dshCallId,
      name: request.name,
      arguments: argsJson,
      argsKey,
      waiters: new Set(),
      kind: 'mcp',
      owner: turn,
      admissionEpoch: request.admissionEpoch,
      settled: false,
    }
    entry.pendingToolCalls.set(dshCallId, pending)
    const first = this.waitForMcpResult(entry, pending, request.signal)
    turn.queue.push({ type: 'tool-call', id: dshCallId, name: request.name, arguments: argsJson, origin: 'mcp' })
    turn.wake?.()
    return first
  }

  private waitForMcpResult(entry: LiveSessionEntry, pending: PendingToolCall, signal: AbortSignal): Promise<McpToolResult> {
    return new Promise((resolve) => {
      function finish(result: McpToolResult): void {
        signal.removeEventListener('abort', abort)
        pending.waiters.delete(finish)
        resolve(result)
      }
      function abort(): void {
        finish({ content: [{ type: 'text', text: 'The tool call was cancelled.' }], isError: true })
        if (pending.waiters.size || pending.settled)
          return
        pending.settled = true
        entry.pendingToolCalls.delete(pending.dshCallId)
        const queue = pending.owner?.queue
        const index = queue?.findIndex(event => event.type === 'tool-call' && event.id === pending.dshCallId)
        if (queue && index !== undefined && index >= 0)
          queue.splice(index, 1)
      }
      pending.waiters.add(finish)
      // Only the session bridge owns a call-level signal. A bare HTTP
      // transport's disconnect signal does not cancel an open DSH card.
      if (entry.mcp)
        signal.addEventListener('abort', abort, { once: true })
    })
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
      // Keep the call reachable while reading images. Cancellation or disposal
      // during an await must settle it and win over any late result.
      const content: McpToolResult['content'][number][] = []
      const textParts: string[] = []
      for (const block of message.content) {
        if (block.type === 'text' && block.text !== '') {
          content.push({ type: 'text', text: block.text })
          textParts.push(block.text)
        }
        else if (block.type === 'image') {
          let resolved: DriverContentBlock
          try {
            resolved = await resolveImageBlock(block, context, false)
            context.signal?.throwIfAborted()
          }
          catch (error) {
            if (entry.pendingToolCalls.get(callId) === pending)
              this.failPendingToolCalls(entry, error instanceof Error ? error : new Error('Tool result interrupted.'))
            throw error
          }
          if (pending.settled)
            break
          if (resolved.type === 'image') {
            content.push({ type: 'image', data: resolved.base64, mimeType: resolved.mediaType })
          }
          else if (resolved.text !== '') {
            content.push({ type: 'text', text: resolved.text })
            textParts.push(resolved.text)
          }
        }
      }
      if (pending.settled || entry.pendingToolCalls.get(callId) !== pending)
        continue
      entry.pendingToolCalls.delete(callId)
      pending.settled = true
      if (content.length === 0)
        content.push({ type: 'text', text: message.isError === true ? 'the call failed' : '' })
      const result: McpToolResult = { content, isError: message.isError === true }
      // Snapshot before deliver: a live native reply can synchronously finish
      // the turn and must not be replayed in a replacement prompt as well.
      const needsContinuation = pending.kind === 'mcp' || !entry.turn || entry.turn.finished || entry.turn.queue.some(event => event.type === 'done')
      for (const resolve of pending.waiters)
        resolve(result)
      pending.waiters.clear()
      pending.deliver?.(result)
      if (pending.promptQuestions) {
        // Passive native questions end the CLI prompt. Only a real, matching
        // answer may start another one. Never forward an error or a dismissal.
        const questions = pending.promptQuestions
        const answers = askUserQuestionAnswers(result, new Set(questions.map(item => item.id)))
        const responses = questions.flatMap(({ id, question }) => {
          const answer = answers?.find(item => item.id === id)
          if (!answer || (!answer.selected.length && !answer.custom?.trim()))
            return []
          return [{ question, ...answer }]
        })
        if (responses.length)
          settled.push({ name: pending.name, text: JSON.stringify({ answers: responses }), isError: false })
      }
      else if (needsContinuation) {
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
    // A matching message alone does not identify a parent: siblings and old
    // cache-affinity records can share it. A rewind must not inherit work
    // past its branch point. Fall back to bounded replay in either case.
    const parentId = sessionId && this.deps.resolveParentSessionId?.(sessionId)
    const parent = parentId ? this.deps.sessionStore?.get(parentId, kernelId) : undefined
    if (!parent?.cliSessionId || parent.cwd !== cwd || !parent.handedId)
      return undefined
    return messages.some(message => messageIdOf(message) === parent.handedId) ? parent.cliSessionId : undefined
  }

  private failPendingToolCalls(entry: LiveSessionEntry, error: Error): void {
    const result: McpToolResult = { content: [{ type: 'text', text: error.message }], isError: true }
    for (const pending of [...entry.pendingToolCalls.values()]) {
      if (pending.settled)
        continue
      entry.pendingToolCalls.delete(pending.dshCallId)
      pending.settled = true
      for (const resolve of pending.waiters)
        resolve(result)
      pending.waiters.clear()
      try {
        pending.deliver?.(result)
      }
      catch {}
    }
  }

  private failActivityCalls(turn: ActiveTurn | undefined, error: Error): void {
    if (!turn)
      return
    for (const pending of turn.activityCalls.values())
      pending.handle.fail(error)
    turn.activityCalls.clear()
  }

  private forgetObservers(entry: LiveSessionEntry): void {
    for (const id of entry.observerAcks)
      this.deps.forgetActivityCall?.(id)
    entry.observerAcks.clear()
  }

  private releaseObservers(turn: ActiveTurn): void {
    // Only release the observation. A later terminal event can still create
    // a result card for the real tool, which may currently be running.
    for (const [id, pending] of turn.activityCalls) {
      pending.handle.complete({ ...pending.view, status: 'running', output: '工具仍在运行，正在处理插话。' })
      turn.activityCalls.delete(id)
    }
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
    if (this.liveSessions.get(entry.sessionKey) !== entry)
      return
    this.liveSessions.delete(entry.sessionKey)
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    entry.compaction = undefined
    entry.mcp?.closeAdmission(error.message)
    entry.suspension = undefined
    this.cleanupTurnAborts(entry.turn)
    if (entry.turn) {
      if (error && !entry.turn.error)
        entry.turn.error = error
      entry.turn.finished = true
      entry.turn.controller.abort(error)
      entry.turn.wake?.()
    }
    this.failPendingToolCalls(entry, error)
    this.failActivityCalls(entry.turn, error)
    this.forgetObservers(entry)
    try {
      entry.mcp?.failAll(error)
    }
    catch {}
    await entry.mcp?.close().catch(() => {})
    await entry.driverSession.close().catch(() => {})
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

  private cancelActiveTurn(entry: LiveSessionEntry, turn: ActiveTurn, error: Error, replacing = false): void {
    if (entry.turn !== turn || turn.controller.signal.aborted)
      return
    // The peer must see cancel before a loopback failure can unblock it.
    entry.mcp?.closeAdmission(error.message)
    turn.controller.abort(error)
    entry.driverSession.cancel()
    entry.mcp?.failAll(error)
    this.failPendingToolCalls(entry, error)
    this.failActivityCalls(turn, error)
    this.forgetObservers(entry)
    turn.wake?.()
    if (!replacing && entry.state === 'suspended')
      void this.disposeEntry(entry, error)
  }

  requestSteerBoundary(sessionId: string, kernelId: KernelId): void {
    const entry = this.liveSessions.get(`${sessionId}\0${kernelId}`)
    const turn = entry?.turn
    if (!turn || turn.finished || turn.controller.signal.aborted || turn.queue.some(event => event.type === 'done' || event.type === 'error'))
      return
    turn.requestBoundary?.()
  }

  private async trySteer(entry: LiveSessionEntry, turn: ActiveTurn, blocks: DriverContentBlock[], signal?: AbortSignal): Promise<boolean> {
    const driver = entry.driverSession
    if (!driver.steer || turn.finished || turn.controller.signal.aborted || turn.queue.some(event => event.type === 'done' || event.type === 'error'))
      return false
    signal?.throwIfAborted()
    const busy = driver.toolRunning?.() === true
    try {
      const delivered = await driver.steer(blocks, signal)
      // A busy CLI may explicitly decline stdin while waiting for tool_result.
      // Retry only a definite refusal, at the next tool-idle boundary.
      turn.retrySteerOnIdle = !delivered && busy
      return delivered
    }
    catch (error) {
      // A lost ACK doesn't prove rejection. Never issue a second execution.
      await this.disposeEntry(entry)
      signal?.throwIfAborted()
      throw LlmError.fromFailure(failureOfError(error))
    }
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

    options.signal?.throwIfAborted()
    const parentSessionId = this.deps.resolveRequestSession?.(options) ?? (options.sessionId || undefined)
    const sessionId = parentSessionId ?? `ephemeral-${randomUUID()}`
    const sessionKey = `${sessionId}\0${kernelId}`
    if (this.streams.has(sessionKey))
      throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, 'INVALID_REQUEST')
    const controller = new AbortController()
    this.streams.set(sessionKey, { kernelId, controller })
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    try {
      const request = { ...options, signal }
      const retryCwd = yield* this.streamKernel(request, kernelId, parentSessionId, sessionId, sessionKey)
      if (retryCwd !== undefined) {
        signal.throwIfAborted()
        yield* this.streamKernel(request, kernelId, parentSessionId, sessionId, sessionKey, retryCwd)
      }
    }
    finally {
      this.streams.delete(sessionKey)
      // A stop during attachment resolution can happen between cancelling the
      // previous turn and installing its replacement's abort listener.
      const remaining = this.liveSessions.get(sessionKey)
      const orphaned = remaining?.state === 'running'
        || (remaining?.state === 'suspended' && (!remaining.turn || remaining.turn.controller.signal.aborted))
      if (remaining && (!parentSessionId || (signal.aborted && orphaned)))
        await this.disposeEntry(remaining)
    }
  }

  private async* streamKernel(options: GenerateOptions, kernelId: KernelId, parentSessionId: string | undefined, sessionId: string, sessionKey: string, retryCwd?: string): AsyncGenerator<StreamChunk, void | string> {
    // An observer ACK / tool receipt belongs to the already-admitted CLI
    // turn. Don't launch another login process between each pair of tools.
    // New human input, dead workers, invalidation and logout require a probe.
    const owner = this.liveSessions.get(sessionKey)
    const latest = options.messages.at(-1)
    const current = this.deps.discovery.current?.(kernelId)
    const handedIndex = owner?.handedId ? options.messages.findLastIndex(m => messageIdOf(m) === owner.handedId) : -1
    const receipt = owner?.state === 'suspended' && !owner.driverSession.dead
      && owner.cwd === this.deps.resolveCwd(parentSessionId) && latest?.role === 'tool'
      && (owner.pendingToolCalls.has(latest.toolCallId) || owner.observerAcks.has(latest.toolCallId))
      && current?.installed && canUseKernel(current) && current.executable === owner.openedWith.executable
      && current.authViaProvider === owner.openedWith.authViaProvider
      && !options.messages.slice(handedIndex + 1).some(isHumanUserMessage)
    const detected = receipt ? current : await this.deps.discovery.recheckAuth(kernelId, options.signal)
    options.signal?.throwIfAborted()
    if (!receipt && this.deps.discovery.current?.(kernelId) === detected)
      this.deps.onAuthChecked?.(detected)
    if (!detected.installed || !detected.executable) {
      if (owner)
        await this.disposeEntry(owner)
      throw new LlmError(
        `${KERNEL_META[kernelId].name} CLI is not installed. Choose it from Select kernel in a new conversation to install it automatically.`,
        'NO_ADAPTER',
      )
    }
    if (detected.auth === 'missing') {
      if (owner)
        await this.disposeEntry(owner)
      throw new LlmError(
        `${KERNEL_META[kernelId].name} 未登录，请在插件设置中重新登录后重试。`,
        'MISSING_CREDENTIAL',
      )
    }
    if (!canUseKernel(detected)) {
      if (detected.authError === 'network') {
        throw new LlmError(
          `无法连接 ${KERNEL_META[kernelId].name} 服务，请检查网络或代理设置后重试，无需重新登录。`,
          'TRANSPORT',
        )
      }
      throw new LlmError(`无法确认 ${KERNEL_META[kernelId].name} 的登录状态，请在插件设置中重新检测后重试。`, 'DISCOVERY_FAILED')
    }

    const cwd = this.deps.resolveCwd(parentSessionId)
    if (retryCwd !== undefined && retryCwd !== cwd)
      throw LlmError.fromFailure({ code: 'LOCAL_AGENT_SESSION_LOST', message: 'Working directory changed while recovering the conversation.' })
    const systemPrompt = systemPromptOf(options.messages, options.system)
    const promptHash = promptHashOf(systemPrompt)

    const existing = this.liveSessions.get(sessionKey)
    let entry: LiveSessionEntry | undefined
    let turn: ActiveTurn | undefined
    let startNewTurn = true
    let initialBlocks: DriverContentBlock[] | undefined
    let lastSentMessageId: string | undefined

    let recoverSessionId: string | undefined
    const wasSuspended = existing && (existing.state === 'suspended' || (existing.state === 'idle' && existing.pendingToolCalls.size > 0))
    if (existing && wasSuspended && existing.cwd !== cwd) {
      const hasReceipt = options.messages.some(message => message.role === 'tool'
        && (existing.pendingToolCalls.has(message.toolCallId) || existing.observerAcks.has(message.toolCallId)))
      if (hasReceipt) {
        await this.disposeEntry(existing)
        throw LlmError.fromFailure({ code: 'LOCAL_AGENT_SESSION_LOST', message: 'The working directory changed while waiting for a tool result.' })
      }
    }
    if (existing && existing.cwd === cwd && (!existing.driverSession.dead || wasSuspended)) {
      if (existing.state === 'running')
        throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, 'INVALID_REQUEST')

      if (wasSuspended) {
        // The old call may trigger a second tool immediately upon settlement.
        // Rebind before replying, without restarting that pending CLI turn.
        existing.refreshMcp?.(options)
        const active = existing.turn
        // An observer tool card is executed by DSH while the kernel keeps
        // running. The kernel can finish its turn before DSH sends the tool
        // result back, so a finished driver run is still the same DSH turn
        // and its queued text/done events must be drained, not discarded.
        const suspendedByActivity = existing.state === 'suspended' && existing.suspension?.activity === true
        const hasQueuedDone = (): boolean => active?.queue.some(event => event.type === 'done') === true
        const imageContext: ResolveImageContext = {
          supportsImages: existing.driverSession.supportsImages !== false,
          readImage: this.deps.readImage,
          resolveImagePath: this.deps.resolveImagePath,
          signal: options.signal,
        }
        // A queued steer is already owned by this turn, but not yet delivered.
        // Never enqueue it again on the next observer receipt or persist it early.
        const baseId = active?.lastSentMessageId ?? existing.handedId ?? existing.record?.handedId
        const baseIndex = baseId ? options.messages.findLastIndex(message => messageIdOf(message) === baseId) : -1
        let inputIndex = baseIndex
        if (inputIndex < 0) {
          // History compaction can drop the cursor. Only trust input following
          // a known receipt or the last assistant boundary, never replay history.
          inputIndex = options.messages.findLastIndex(message => message.role === 'assistant' || (message.role === 'tool'
            && (existing.observerAcks.has(message.toolCallId) || existing.pendingToolCalls.has(message.toolCallId))))
        }
        const continuationUserMessages: RequestMessage[] = []
        const repliedMessages = assistantAnsweredMessages(options.messages)
        if (inputIndex >= 0) {
          for (const message of options.messages.slice(inputIndex + 1)) {
            if (message.role !== 'user' || isDshOnlyContext(message))
              continue
            if (isContextOnlyMessage(message))
              stagePendingContext(existing, message)
            else if (!repliedMessages.get(message))
              continuationUserMessages.push(message)
          }
        }

        // Resolve the DSH tool result against the CLI's pending loopback call
        // before deciding whether the old CLI turn is still alive.
        const dead = existing.driverSession.dead
        const receipts = dead ? options.messages.slice(baseIndex + 1).filter(message => !repliedMessages.get(message)) : options.messages
        if (dead && existing.pendingToolCalls.size > 0) {
          // A dead peer cannot wait for a second batch. Leave the suspension
          // intact until the host supplies every matching outstanding receipt.
          const ids = new Set<string>(receipts.flatMap(message => message.role === 'tool' ? [message.toolCallId] : []))
          if ([...existing.pendingToolCalls.keys()].some(id => !ids.has(id)))
            throw new LlmError(`${KERNEL_META[kernelId].name} is waiting for a tool result.`, 'INVALID_REQUEST')
        }
        // Never send the result to a dead native reply channel or an old HTTP
        // waiter. A detached snapshot also turns a live-style native question
        // into a validated prompt continuation, including skip/error handling.
        const interrupt = !dead && existing.driverSession.interruptOnSteer === true && active !== undefined
          && !active.finished && !active.error && !active.queue.some(event => event.type === 'done' || event.type === 'error') && !active.controller.signal.aborted
          && continuationUserMessages.some(message => sourceOf(message)?.kind === 'user'
            && rawTurnBlocks(message.content).some(block => block.type === 'image' || block.text.trim() !== ''))
        let recipient = existing
        if (dead || interrupt) {
          const pendingToolCalls = new Map<string, PendingToolCall>()
          for (const [id, call] of existing.pendingToolCalls) {
            const promptQuestions = call.kind === 'question'
              ? call.promptQuestions ?? (JSON.parse(call.arguments) as { questions: QuestionEvent['questions'] }).questions
              : undefined
            pendingToolCalls.set(id, { ...call, promptQuestions, deliver: undefined, waiters: new Set() })
          }
          recipient = { ...existing, turn: undefined, pendingToolCalls, observerAcks: new Set(existing.observerAcks) }
        }
        if (interrupt) {
          // Keep the host receipts in the detached snapshot, not on the old
          // MCP channel. ACP updates have no turn id: wait for the old RPC to
          // settle before opening admission or starting another prompt.
          this.cleanupTurnAborts(active)
          this.cancelActiveTurn(existing, active, new Error('Interrupted by user input.'), true)
          await active.promise
          if (active.error && !existing.driverSession.dead) {
            await this.disposeEntry(existing)
            throw LlmError.fromFailure(failureOfError(active.error))
          }
          if (options.signal?.aborted || this.liveSessions.get(sessionKey) !== existing) {
            await this.disposeEntry(existing)
            throw new LlmError('Interrupted session closed before dispatch.', 'ABORTED')
          }
        }
        const settled = await this.settleToolResults(recipient, receipts, imageContext)
        // A missing or unrelated ACK must not claim the suspended turn's abort
        // listener, change its state or discard output queued while DSH waited.
        if (!settled.handled && settled.acknowledgedActivities === 0 && continuationUserMessages.length === 0)
          throw new LlmError(`${KERNEL_META[kernelId].name} is waiting for a tool result.`, 'INVALID_REQUEST')
        const oldAlive = !existing.driverSession.dead && active !== undefined && !active.finished && !hasQueuedDone()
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
        const drainObserver = !interrupt && suspendedByActivity && settled.acknowledgedActivities > 0
        // A live native question can produce its complete reply synchronously
        // inside settleToolResults. Reattach it like a pure observer ACK.
        const drainOnly = (drainObserver || settled.handled) && settledText === undefined && continuationUserMessages.length === 0
        const lastContinuationId = continuationUserMessages.length > 0
          ? messageIdOf(continuationUserMessages.at(-1)!)
          : settled.lastMessageId

        if (dead && drainOnly && settled.handled) {
          await this.disposeEntry(existing)
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        if (existing.driverSession.dead && !drainOnly) {
          // Only new input and the matched receipt may continue a dead peer.
          // Never replay the triggering action or use a replacement thread.
          const id = existing.driverSession.id
          const binding = this.deps.sessionStore?.get(sessionId, kernelId)
          await this.disposeEntry(existing)
          if (!id || existing.driverSession.idConfirmed === false || binding?.cliSessionId !== id || binding.cwd !== cwd)
            throw LlmError.fromFailure({ code: 'LOCAL_AGENT_SESSION_LOST', message: 'Cannot recover the original local kernel session.' })
          recoverSessionId = id
          initialBlocks = active?.pendingBlocks.flat() ?? []
          if (settledText !== undefined)
            initialBlocks.push({ type: 'text', text: settledText })
          for (const message of continuationUserMessages)
            initialBlocks.push(...await resolveMessageBlocks(message, imageContext, repliedMessages))
          lastSentMessageId = lastContinuationId
        }
        else if (active !== undefined && (oldAlive || drainOnly)) {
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
            if (!active.pendingBlocks.length)
              this.updateRecord(existing, { handedId: id })
          }
          if (continuationUserMessages.length > 0) {
            const steerBlocks: DriverContentBlock[] = []
            // The running peer already receives the result on its MCP channel.
            // Keep it only as a fallback if that answer produces no output.
            if (settledText !== undefined) {
              active.continuation = settledText
              active.continuationHadOutput = false
            }
            steerBlocks.push(...this.consumePendingContext(existing))
            for (const message of continuationUserMessages) {
              const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages)
              if (resolved.length > 0)
                steerBlocks.push(...resolved)
            }
            const merged = mergeDriverTextBlocks(steerBlocks)
            if (merged.length > 0) {
              const steered = !active.pendingBlocks.length && await this.trySteer(existing, active, merged, options.signal)
              if (steered) {
                markHanded(lastContinuationId)
              }
              else {
                // Only the drain owns dispatch, even if done was queued while
                // steer was in flight. Do not race runTurn's promise callback.
                active.pendingBlocks.push(merged)
                if (lastContinuationId)
                  active.lastSentMessageId = lastContinuationId
              }
            }
            else if (settledText !== undefined) {
              markHanded(lastContinuationId)
              active.continuation = settledText
              active.continuationHadOutput = false
            }
          }
          else if (settledText !== undefined) {
            markHanded(lastContinuationId)
            active.continuation = settledText
            active.continuationHadOutput = false
          }
        }
        else if (active !== undefined && (drainObserver || !active.finished)) {
          // done may already be queued while runTurn is still unwinding. Keep
          // its barrier but don't replay a stale reply to a late host answer.
          if (!drainObserver)
            active.queue.splice(0, active.queue.findIndex(event => event.type === 'done'))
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
          for (const message of continuationUserMessages) {
            const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages)
            if (resolved.length > 0)
              replacementBlocks.push(...resolved)
          }
          const merged = mergeDriverTextBlocks(replacementBlocks)
          if (merged.length > 0) {
            active.replacementBlocks = mergeDriverTextBlocks([...(active.replacementBlocks ?? []), ...merged])
            if (lastContinuationId) {
              active.replacementHandedId = lastContinuationId
              active.lastSentMessageId = lastContinuationId
            }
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
            detachedBlocks.push(...active.replacementBlocks ?? [])
            existing.turn = undefined
          }
          const blocks: DriverContentBlock[] = []
          if (settledText !== undefined)
            blocks.push({ type: 'text', text: settledText })
          blocks.push(...detachedBlocks)
          const shouldPrompt = settled.handled || continuationUserMessages.length > 0 || detachedBlocks.length > 0
          if (shouldPrompt) {
            blocks.push(...this.consumePendingContext(existing))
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
          existing.refreshMcp?.(options)
          entry = existing
        }
      }
    }
    else if (existing) {
      await this.disposeEntry(existing)
    }

    let needsReplay = false
    let previousCursor: string | undefined
    let openedResume: string | undefined
    if (!entry) {
      const binding = parentSessionId ? this.deps.sessionStore?.get(sessionId, kernelId) : undefined
      const moved = Boolean(binding?.cwd && binding.cwd !== cwd)
      const stored = moved ? undefined : binding
      previousCursor = stored?.handedId
      const resumeId = stored?.cliSessionId
      if (retryCwd !== undefined && resumeId)
        throw LlmError.fromFailure({ code: 'LOCAL_AGENT_SESSION_LOST', message: 'Session binding changed during recovery.' })
      const forkFromId = resumeId || moved || retryCwd !== undefined ? undefined : this.findForkSource(parentSessionId, kernelId, cwd, options.messages)
      let createdEntry: LiveSessionEntry | undefined
      const mcpPrep = await this.prepareMcp(sessionId, options, () => {
        if (!createdEntry)
          throw new Error('MCP tool call arrived before the local kernel session was ready.')
        return createdEntry
      })
      const driver = driverFor(kernelId)
      try {
        options.signal?.throwIfAborted()
        mcpPrep.server?.closeAdmission()
        const driverSession = await driver.openSession(detected.executable, {
          cwd,
          ...(options.model && options.model !== DEFAULT_MODEL_ID ? { model: options.model } : {}),
          ...(!parentSessionId ? { ephemeral: true } : {}),
          ...(resumeId ? { resumeId } : {}),
          ...(recoverSessionId ? { resumeOnly: true } : {}),
          ...(forkFromId ? { forkFromId } : {}),
          permissionMode: this.deps.resolvePermissionMode(parentSessionId),
          approvalPolicy: this.deps.resolveApprovalPolicy(parentSessionId),
          signal: options.signal ?? new AbortController().signal,
          ...(systemPrompt ? { systemPrompt } : {}),
          systemPromptChanged: Boolean(resumeId && systemPrompt && stored?.promptHash !== promptHash),
          ...(mcpPrep.config ? { mcp: mcpPrep.config } : {}),
        })
        if (options.signal?.aborted) {
          await driverSession.close().catch(() => {})
          options.signal.throwIfAborted()
        }
        createdEntry = {
          sessionKey,
          sessionId,
          kernelId,
          cwd,
          driverSession,
          openedWith: detected,
          record: stored,
          ...(mcpPrep.server ? { mcp: mcpPrep.server } : {}),
          ...(mcpPrep.refresh ? { refreshMcp: mcpPrep.refresh } : {}),
          ...(mcpPrep.signature ? { mcpToolsSig: mcpPrep.signature } : {}),
          systemPrompt,
          state: 'idle',
          pendingToolCalls: new Map(),
          observerAcks: new Set(),
          pendingContext: stored?.pendingContext?.filter(item => item.kind !== 'runtime-context' && item.kind !== 'skill-catalog') ?? [],
          ...(stored?.handedId ? { handedId: stored.handedId } : {}),
          ...(stored?.context !== undefined ? { context: stored.context } : {}),
          ...(stored?.compactions !== undefined ? { compactions: stored.compactions } : {}),
        }
        if (moved)
          this.deps.sessionStore?.delete(sessionId, kernelId)
        this.liveSessions.set(sessionKey, createdEntry)
        entry = createdEntry
        const resumeMismatch = Boolean(resumeId && driverSession.id !== resumeId)
        const resumeDropped = Boolean(resumeId) && (driverSession.resumed !== true || resumeMismatch)
        if (!resumeDropped && driverSession.resumed && !driverSession.forked)
          openedResume = resumeId
        needsReplay = resumeDropped || (driverSession.resumed !== true && driverSession.forked !== true)
        const idConfirmed = driverSession.idConfirmed !== false
        const priorSize = stored?.context?.size
        this.updateRecord(entry, {
          route: kernelId,
          cwd,
          ...(idConfirmed ? { cliSessionId: driverSession.id } : resumeDropped ? { cliSessionId: undefined } : {}),
          ...(resumeDropped
            ? {
                handedId: undefined,
                compactions: 0,
                context: priorSize !== undefined ? { size: priorSize } : undefined,
                promptHash: undefined,
              }
            : needsReplay
              ? { handedId: undefined }
              : stored?.handedId ? { handedId: stored.handedId } : {}),
          ...(resumeDropped ? { effort: undefined } : {}),
        })
      }
      catch (error) {
        await mcpPrep.server?.close().catch(() => {})
        throw error
      }
    }

    if (!entry)
      throw new LlmError(`${KERNEL_META[kernelId].name} session could not be opened.`, 'NO_ADAPTER')

    if (recoverSessionId && existing && initialBlocks) {
      const resumed = entry.driverSession
      if (resumed.resumed !== true || resumed.idConfirmed === false || resumed.id !== recoverSessionId
        || resumed.kernelId !== kernelId || resumed.cwd !== cwd || this.deps.resolveCwd(parentSessionId) !== cwd) {
        await this.disposeEntry(entry)
        throw LlmError.fromFailure({ code: 'LOCAL_AGENT_SESSION_LOST', message: 'The original local kernel session could not be resumed.' })
      }
      entry.pendingContext = existing.pendingContext
      initialBlocks = mergeDriverTextBlocks([...this.consumePendingContext(entry), ...initialBlocks])
    }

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
    const bridgedAskTool = !declaredAskTool && declaredTools.has('run_code')
      ? this.mcpToolsFor(sessionId, options)?.find(tool => tool.name === 'ask_user_question')
      : undefined
    const askToolSchema = declaredAskTool?.parameters ?? bridgedAskTool?.inputSchema
    const questionTimeoutSupported = schemaHasProperty(askToolSchema, 'timeout')

    const startActiveTurn = (target: LiveSessionEntry, blocks: DriverContentBlock[], handed?: string, staged?: ReadonlySet<StoredPendingContext>): ActiveTurn => {
      options.signal?.throwIfAborted()
      if (this.liveSessions.get(sessionKey) !== target)
        throw new LlmError('Local kernel session closed before dispatch.', 'ABORTED')
      target.mcp?.openAdmission()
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
      let dispatched = false
      activeTurn.requestBoundary = () => {
        if (target.state === 'suspended') {
          this.releaseObservers(activeTurn)
          return
        }
        activeTurn.boundaryPending = true
        if (!dispatched || target.state !== 'running' || target.observerAcks.size || target.pendingToolCalls.size)
          return
        // During uninterrupted text/reasoning there is no natural tool
        // boundary. Use the same inert observer, never execute a CLI action.
        pushActivity({
          type: 'tool',
          id: randomUUID(),
          phase: 'completed',
          kind: 'other',
          name: 'steer_checkpoint',
          title: '收到插话，交由下一步处理',
        })
      }
      const queueQuestion = (event: QuestionEvent): void => {
        if (event.questions.length === 0 || activeTurn.controller.signal.aborted || target.turn !== activeTurn) {
          event.reply(null)
          return
        }
        if (event.questions.some(question => question.isSecret)) {
          notice('此问题需要保密输入，无法通过普通对话安全收集。请在对应 CLI 中完成。')
          event.reply(null)
          return
        }
        const ids = new Set(event.questions.map(question => question.id))
        if ((!declaredAskTool && !bridgedAskTool) || ids.size !== event.questions.length || ids.has('')
          || event.questions.some(question => !question.question.trim())) {
          const lines = event.questions.flatMap(question => [
            question.question || question.header || event.title || '请补充信息',
            ...(question.options ?? []).map(option => `- ${option.label}${option.description ? `：${option.description}` : ''}`),
          ])
          notice(`当前无法显示提问卡片，请在对话中直接回复：\n${lines.join('\n')}`)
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
          ...(event.continuation === 'prompt' ? { promptQuestions: event.questions } : {}),
          deliver: result => event.reply(askUserQuestionAnswers(result, ids)),
          settled: false,
        }
        target.pendingToolCalls.set(dshCallId, pending)
        activeTurn.queue.push({ type: 'tool-call', id: dshCallId, name: 'ask_user_question', arguments: argsJson, origin: 'question' })
        activeTurn.wake?.()
      }

      const push = (event: AdapterEvent): void => {
        if (target.turn !== activeTurn || activeTurn.finished || controller.signal.aborted) {
          if (event.type === 'permission' || event.type === 'question')
            event.reply(null)
          return
        }
        if (event.type === 'models') {
          this.deps.onModelsDiscovered?.(kernelId, event.models, event)
          return
        }
        if (event.type === 'accepted') {
          dispatched = true
          if (activeTurn.boundaryPending)
            activeTurn.requestBoundary?.()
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
          // A tagged turn/start reply is authoritative. An untagged `accepted`
          // can precede the prompt RPC (ACP) or system/init (Claude).
          if (event.turnId)
            activeTurn.confirmDelivery?.()
          this.scheduleIdleClose(target)
          return
        }
        if (event.type === 'session-id') {
          activeTurn.confirmDelivery?.()
          this.updateRecord(target, { cliSessionId: event.id })
          this.scheduleIdleClose(target)
          return
        }

        const eventTag = eventTurnId(event)
        if (eventTag !== undefined) {
          // A CLI may send an approval in the same stdout batch as its
          // turn/start reply, before the queued `accepted` event is consumed.
          // Bind that first tagged event to the turn so resolving the
          // approval after `accepted` does not mistake it for a stale turn.
          if (activeTurn.turnTag === undefined) {
            activeTurn.turnTag = eventTag
          }
          else if (eventTag !== activeTurn.turnTag) {
            if (event.type === 'permission' || event.type === 'question')
              event.reply(null)
            return
          }
        }

        if (event.type === 'idle' || event.type === 'status') {
          // Transient CLI progress is not an assistant reply or history.
          if (event.type === 'idle' && activeTurn.retrySteerOnIdle) {
            activeTurn.queue.push(event)
            activeTurn.wake?.()
          }
          if (event.type === 'status' && event.warning && event.text.trim())
            notice(event.text)
          this.scheduleIdleClose(target)
          return
        }
        // Housekeeping can arrive before dispatch. Real work, including a
        // permission request, must never be replayed because of a later exit.
        if (event.type === 'text' || event.type === 'thought' || event.type === 'tool'
          || event.type === 'question' || event.type === 'permission' || event.type === 'usage' || event.type === 'done') {
          if (!dispatched && activeTurn.boundaryPending && (event.type === 'text' || event.type === 'thought')) {
            dispatched = true
            activeTurn.requestBoundary?.()
          }
          dispatched = true
          activeTurn.confirmDelivery?.()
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
          if (event.status === 'failed') {
            const during = target.compaction
            target.compaction = undefined
            if (during && !during.reportedDuring)
              this.updateRecord(target, { context: during.before })
          }
          else if (event.status === 'started' && !target.compaction) {
            const prior = target.context ?? target.record?.context
            target.compaction = {
              ...(prior !== undefined ? { before: { ...prior } } : {}),
              reportedDuring: false,
            }
            this.updateRecord(target, { context: { ...(prior ?? {}), stale: true } })
          }
          else if (event.status === 'completed') {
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
          const decision = presetDecision()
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
          const requestedTurn = activeTurn.turnTag
          void this.deps.requestApproval({
            sessionId,
            title: event.title,
            detail: event.detail,
            signal: controller.signal,
          }).then((outcome) => {
            // A policy change may narrow a grant, never convert a rejection,
            // cancellation or unavailable answer into an allow.
            if (controller.signal.aborted || target.turn !== activeTurn || activeTurn.finished || requestedTurn !== activeTurn.turnTag) {
              event.reply(null)
              return
            }
            if (this.deps.resolvePermissionMode(parentSessionId) === 'read-only' && event.changes === true) {
              notice(`▸ Blocked in read-only mode: ${event.title}`)
              event.reply(rejectPermission(event))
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
      // One driver run per ActiveTurn. Only the consumer of its terminal event
      // may start a queued prompt, after all earlier output has been drained.
      const run = async (): Promise<void> => {
        const deliveryId = activeTurn.lastSentMessageId
        activeTurn.confirmDelivery = () => {
          if (target.turn !== activeTurn || activeTurn.finished)
            return
          activeTurn.confirmDelivery = undefined
          if (staged?.size)
            target.pendingContext = target.pendingContext.filter(item => !staged.has(item))
          this.updateRecord(target, {
            ...(deliveryId ? { handedId: deliveryId } : {}),
            ...(staged?.size ? { pendingContext: target.pendingContext } : {}),
            promptHash: activeTurn.promptHash,
            ...(activeTurn.model ? { model: activeTurn.model } : {}),
            ...(activeTurn.effort ? { effort: activeTurn.effort } : {}),
          })
        }
        await target.driverSession.runTurn({
          blocks,
          systemPrompt,
          model: options.model,
          reasoningEffort: options.reasoningEffort ? String(options.reasoningEffort) : undefined,
          cwd,
          permissionMode: this.deps.resolvePermissionMode(parentSessionId),
          approvalPolicy: this.deps.resolveApprovalPolicy(parentSessionId),
          signal: controller.signal,
        }, push)
      }
      activeTurn.promise = run().catch((error) => {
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
      let staged: Set<StoredPendingContext> | undefined
      if (initialBlocks === undefined) {
        const handedId = entry.handedId ?? entry.record?.handedId
        const handedIndex = handedId ? options.messages.findIndex(message => messageIdOf(message) === handedId) : -1
        // Compaction or a history edit may remove the cursor even if the CLI
        // resumed successfully. Never treat an answered message as fresh input.
        if (needsReplay || handedIndex < 0) {
          const previousIndex = previousCursor ? options.messages.findLastIndex(message => messageIdOf(message) === previousCursor) : -1
          const current = latestUnansweredUserTurn(options.messages, previousIndex)
          for (const message of options.messages.slice(current ? current.start + 1 : previousIndex + 1)) {
            if (isContextOnlyMessage(message))
              stagePendingContext(entry, message)
          }
          if (current) {
            const replay = needsReplay || entry.driverSession.forked !== true || handedId !== undefined
            blocks = await buildTurnBlocks(options.messages, current, replay, replyContext, entry.pendingContext)
            lastSentMessageId = messageIdOf(options.messages[current.index])
          }
        }
        else {
          const repliedMessages = assistantAnsweredMessages(options.messages, true)
          for (const message of options.messages.slice(handedIndex + 1)) {
            if (message.role !== 'user' || isDshOnlyContext(message))
              continue
            if (isContextOnlyMessage(message)) {
              stagePendingContext(entry, message)
              continue
            }
            // A lagging cursor may span turns already answered by a different
            // provider. Those are history, not additional actions to dispatch.
            if (repliedMessages.get(message))
              continue
            const resolved = await resolveMessageBlocks(message, replyContext, repliedMessages)
            if (resolved.length > 0) {
              blocks.push(...resolved)
              lastSentMessageId = messageIdOf(message) ?? lastSentMessageId
            }
          }
        }
        if (blocks.length > 0 && entry.pendingContext.length > 0) {
          staged = new Set(entry.pendingContext)
          this.updateRecord(entry, { pendingContext: [...staged] })
          blocks.unshift({ type: 'text', text: entry.pendingContext.map(item => item.text).join('\n') })
        }
        blocks = mergeDriverTextBlocks(blocks)
      }
      if (blocks.length === 0) {
        const lastMessage = options.messages.at(-1)
        const lastId = lastMessage && messageIdOf(lastMessage)
        this.updateRecord(entry, { pendingContext: entry.pendingContext, ...(lastId ? { handedId: lastId } : {}) })
        this.scheduleIdleClose(entry)
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      turn = startActiveTurn(entry, blocks, lastSentMessageId, staged)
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
    const codeDescription = (runCodeProperties?.code as { description?: string } | undefined)?.description
    const functionBody = /body of an async/i.test(codeDescription ?? runCodeTool?.description ?? '')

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
      // A steer may have arrived during auth, opening, or a previous ACK,
      // before an active stream could observe the inbox notification.
      if (this.deps.hasPendingSteer?.(sessionId))
        this.requestSteerBoundary(sessionId, kernelId)
      while (true) {
        if (activeTurn.controller.signal.aborted && !activeTurn.error) {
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
          if (activeTurn.finished) {
            if (activeTurn.error || !activeTurn.pendingBlocks.length || activeTurn.controller.signal.aborted)
              break
            // Some peers return successfully without emitting a done packet.
            activeTurn.queue.push({ type: 'done' })
            continue
          }
          await new Promise<void>((resolve) => {
            activeTurn.wake = resolve
          })
          activeTurn.wake = undefined
          continue
        }

        const event = activeTurn.queue.shift()!
        if (event.type === 'idle' && activeTurn.retrySteerOnIdle && activeTurn.pendingBlocks.length) {
          activeTurn.retrySteerOnIdle = false
          const queued = mergeDriverTextBlocks(activeTurn.pendingBlocks.flat())
          if (await this.trySteer(entry, activeTurn, queued, options.signal)) {
            activeTurn.pendingBlocks.length = 0
            if (activeTurn.lastSentMessageId)
              this.updateRecord(entry, { handedId: activeTurn.lastSentMessageId })
          }
        }
        else if (event.type === 'text') {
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
          let toolEvents = [event]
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
          toolEvents = toolEvents.filter(tool => tool.origin !== 'mcp' || entry.pendingToolCalls.has(tool.id))
          if (!toolEvents.length)
            continue
          for (const toolEvent of toolEvents) {
            const index = blockIndex++
            const id = toolEvent.id as ToolCallId
            const wrapped = wrapToolCallForPtc(toolEvent, declaredTools, runCodeTimeoutMs, functionBody)
            yield { type: 'block-start', index, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index, id, name: wrapped.name, argumentsDelta: wrapped.argsJson }
            yield { type: 'block-end', index, block: { type: 'tool-call', id, name: wrapped.name, arguments: wrapped.argsJson } }
          }
          entry.state = 'suspended'
          // More tools may have started during the batch window, after the
          // inbox notification. None may hold the pending steer hostage.
          if (activeTurn.boundaryPending) {
            activeTurn.boundaryPending = false
            this.releaseObservers(activeTurn)
          }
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
              : { kind: 'error', failure: failureOfError({ ...event, code: event.code ?? 'LOCAL_AGENT_ERROR' }) },
          }
          return
        }
        else if (event.type === 'done') {
          this.settleTurnActivities(activeTurn, event.stopReason === 'cancelled')
          if (event.stopReason !== 'cancelled' && activeTurn.pendingBlocks.length > 0) {
            const queued = activeTurn.pendingBlocks.splice(0).flat()
            if (activeTurn.continuation !== undefined && !activeTurn.continuationHadOutput)
              queued.unshift({ type: 'text', text: activeTurn.continuation })
            activeTurn.replacementBlocks = mergeDriverTextBlocks([...queued, ...(activeTurn.replacementBlocks ?? [])])
            activeTurn.continuation = undefined
          }
          if (event.stopReason !== 'cancelled' && activeTurn.replacementBlocks !== undefined) {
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
          if (event.stopReason !== 'cancelled' && activeTurn.continuation !== undefined && activeTurn.continuationHadOutput !== true) {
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
          // Claude --print may acknowledge process startup but only reject
          // --resume upon the first prompt. Never replay accepted work, a
          // suspended callback, or a request whose owner has changed.
          if (failure.code === 'LOCAL_AGENT_SESSION_LOST' && kernelId === 'claude' && openedResume
            && retryCwd === undefined && !recoverSessionId && initialBlocks === undefined
            && activeTurn.confirmDelivery && !activeTurn.controller.signal.aborted && !options.signal?.aborted
            && !entry.pendingToolCalls.size && !activeTurn.pendingBlocks.length && blockIndex === 0
            && this.liveSessions.get(sessionKey) === entry && this.deps.resolveCwd(parentSessionId) === cwd
            && this.deps.sessionStore?.get(sessionId, kernelId)?.cliSessionId === openedResume
            && latestUnansweredUserTurn(options.messages)) {
            this.updateRecord(entry, {
              cliSessionId: undefined,
              handedId: undefined,
              context: undefined,
              compactions: 0,
              promptHash: undefined,
              effort: undefined,
              pendingContext: entry.pendingContext,
            })
            await this.disposeEntry(entry)
            return cwd
          }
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
        if (!emittedFinish && !activeTurn.finished)
          this.cancelActiveTurn(entry, activeTurn, new Error('Stream closed early.'))
        let timer: ReturnType<typeof setTimeout> | undefined
        const settled = await Promise.race([
          activeTurn.promise.then(() => true, () => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(resolve, 3000, false)
          }),
        ])
        clearTimeout(timer)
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

  // Reserve the same key as stream() before any probe or driver open. A side
  // question has a private key; a note/compact must target an existing CLI.
  async withMaintenance<T>(
    sessionId: string | undefined,
    kernelId: KernelId,
    signal: AbortSignal | undefined,
    work: (signal: AbortSignal, resumeId?: string, cwd?: string) => Promise<T>,
  ): Promise<T> {
    if (this.disposed)
      throw new LlmError('Local kernel adapter is disposed.', 'ABORTED')
    signal?.throwIfAborted()
    const key = `${sessionId ?? `ephemeral-${randomUUID()}`}\0${kernelId}`
    const live = this.liveSessions.get(key)
    if (this.streams.has(key) || (live && (live.state !== 'idle' || live.turn || live.pendingToolCalls.size > 0)))
      throw LlmError.fromFailure({ code: 'LOCAL_AGENT_BUSY', message: 'The local kernel is in the middle of a turn.' })
    const record = sessionId === undefined ? undefined : this.deps.sessionStore?.get(sessionId, kernelId)
    const resumeId = live ? (live.driverSession.idConfirmed === false ? undefined : live.driverSession.id) : record?.cliSessionId
    if (sessionId !== undefined && !resumeId)
      throw LlmError.fromFailure({ code: 'LOCAL_AGENT_SESSION_LOST', message: 'This conversation has no confirmed local kernel session.' })

    const controller = new AbortController()
    const effective = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    this.streams.set(key, { kernelId, controller })
    try {
      if (live)
        await this.disposeEntry(live)
      effective.throwIfAborted()
      return await work(effective, resumeId, live?.cwd ?? record?.cwd)
    }
    finally {
      this.streams.delete(key)
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const prefix = `${sessionId}\0`
    for (const [key, stream] of this.streams) {
      if (key.startsWith(prefix))
        stream.controller.abort()
    }
    const toClose: LiveSessionEntry[] = []
    for (const [key, entry] of this.liveSessions) {
      if (key.startsWith(prefix))
        toClose.push(entry)
    }
    await Promise.all(toClose.map(entry => this.disposeEntry(entry)))
  }

  async closeKernel(kernelId: KernelId): Promise<void> {
    for (const stream of this.streams.values()) {
      if (stream.kernelId === kernelId)
        stream.controller.abort()
    }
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
    for (const stream of this.streams.values())
      stream.controller.abort()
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
    if (this.liveSessions.get(entry.sessionKey) !== entry)
      return
    entry.lastActivityAt = Date.now()
    entry.watchdogToolWasRunning = false
    const timeout = entry.state === 'idle' ? WARM_SESSION_MS : entry.kernelId === 'agy' ? IDLE_CLOSE_MS + AGY_IDLE_GRACE_MS : IDLE_CLOSE_MS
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
