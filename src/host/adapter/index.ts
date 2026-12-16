import type {
  GenerateOptions,
  ImageBlock,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  ModelModality,
  ReasoningEffortId,
  RequestMessage,
  ResolvedRetryPolicy,
  StreamChunk,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { KernelId, KernelModelOption } from '../../shared/types'
import type { KernelDiscovery } from '../discovery'
import type { ApprovalPolicy, DriverContentBlock, DriverEvent, DriverMcpConfig, KernelDriverSession, PermissionMode } from '../drivers'
import type { McpToolResult, McpToolSchema } from '../mcp/server'
import type { KernelSessionRecord, KernelSessionStore, StoredPendingContext } from '../session-store'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import process from 'node:process'
import { LlmAdapter, LlmError, resolveRetryPolicy, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import { DEFAULT_MODEL_ID, KERNEL_META, kernelIdFromProvider } from '../../shared/constants'
import { driverFor, mergeDriverTextBlocks } from '../drivers'
import { LoopbackMcp } from '../mcp/server'

const DEFAULT_CONTEXT_WINDOW = 200_000
const IDLE_CLOSE_MS = 10 * 60_000
const AGY_IDLE_GRACE_MS = 2 * 60_000
const REPLAY_MAX_MESSAGES = 12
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
  readonly resolve: (result: McpToolResult) => void
  settled: boolean
}

type AdapterEvent
  = | DriverEvent
    | {
      readonly type: 'tool-call'
      readonly id: string
      readonly name: string
      readonly arguments: string
    }

interface ActiveTurn {
  readonly queue: AdapterEvent[]
  wake?: () => void
  finished: boolean
  error?: Error
  promise: Promise<void>
  readonly controller: AbortController
  readonly abortCleanups: Array<() => void>
  readonly pendingBlocks: DriverContentBlock[][]
  lastSentMessageId?: string
  promptHash?: string
  model?: string
  effort?: string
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
  pendingContext: StoredPendingContext[]
  idleTimer?: ReturnType<typeof setTimeout>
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

async function buildReplayBlocks(
  history: readonly RequestMessage[],
  context: ResolveImageContext,
  repliedMessages: WeakMap<object, boolean>,
): Promise<DriverContentBlock[] | undefined> {
  const picked: DriverContentBlock[][] = []
  let usedBytes = 0
  let conversationCount = 0
  for (let i = history.length - 1; i >= 0; i--) {
    if (conversationCount >= REPLAY_MAX_MESSAGES)
      break
    const message = history[i]
    if (!message)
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
      .filter(message => isHumanUserMessage(message) || message.role === 'assistant' || message.role === 'tool')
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

function autoPickPermissionOption(
  mode: PermissionMode,
  event: Extract<DriverEvent, { type: 'permission' }>,
): string | null {
  if (mode === 'read-only' && event.changes) {
    const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
    return reject?.optionId ?? null
  }
  const allow = event.options.find(o => o.kind === 'allow_once' || o.kind === 'allow_always')
  return allow?.optionId ?? null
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
    const turn = entry.turn
    if (!turn || turn.finished || entry.state === 'idle')
      return Promise.resolve({ content: [{ type: 'text', text: 'The local kernel is not waiting for a tool call.' }], isError: true })
    const dshCallId = `tk-${randomUUID()}`
    return new Promise<McpToolResult>((resolve) => {
      const pending: PendingToolCall = { dshCallId, name: request.name, arguments: JSON.stringify(request.arguments ?? {}), resolve, settled: false }
      entry.pendingToolCalls.set(dshCallId, pending)
      const cancel = (): void => {
        if (!entry.pendingToolCalls.delete(dshCallId))
          return
        pending.settled = true
        resolve({ content: [{ type: 'text', text: 'Tool call was cancelled.' }], isError: true })
      }
      if (request.signal.aborted) {
        cancel()
        return
      }
      request.signal.addEventListener('abort', cancel, { once: true })
      turn.queue.push({ type: 'tool-call', id: dshCallId, name: request.name, arguments: pending.arguments })
      turn.wake?.()
    })
  }

  private async settleToolResults(entry: LiveSessionEntry, messages: readonly RequestMessage[], context: ResolveImageContext): Promise<{ handled: boolean, lastMessageId?: string }> {
    if (entry.pendingToolCalls.size === 0)
      return { handled: false }
    let handled = false
    let lastMessageId: string | undefined
    for (const message of messages) {
      if (message.role !== 'tool')
        continue
      const callId = (message as { toolCallId?: unknown }).toolCallId
      if (typeof callId !== 'string')
        continue
      const pending = entry.pendingToolCalls.get(callId)
      if (!pending)
        continue
      entry.pendingToolCalls.delete(callId)
      pending.settled = true
      const content: McpToolResult['content'][number][] = []
      for (const block of message.content) {
        if (block.type === 'text' && block.text !== '') {
          content.push({ type: 'text', text: block.text })
        }
        else if (block.type === 'image') {
          const resolved = await resolveImageBlock(block, context, false)
          if (resolved.type === 'image')
            content.push({ type: 'image', data: resolved.base64, mimeType: resolved.mediaType })
          else if (resolved.text !== '')
            content.push({ type: 'text', text: resolved.text })
        }
      }
      if (content.length === 0)
        content.push({ type: 'text', text: message.isError === true ? 'the call failed' : '' })
      pending.resolve({ content, isError: message.isError === true })
      handled = true
      lastMessageId = messageIdOf(message) ?? lastMessageId
    }
    return { handled, ...(lastMessageId ? { lastMessageId } : {}) }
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
      pending.resolve({ content: [{ type: 'text', text: error.message }], isError: true })
    }
    entry.pendingToolCalls.clear()
  }

  private async disposeEntry(entry: LiveSessionEntry, error = new Error('Local kernel session closed.')): Promise<void> {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    this.failPendingToolCalls(entry, error)
    this.cleanupTurnAborts(entry.turn)
    try {
      entry.mcp?.failAll(error)
    }
    catch {}
    await entry.mcp?.close().catch(() => {})
    if (entry.turn) {
      entry.turn.finished = true
      entry.turn.wake?.()
    }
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
      if (!turn.controller.signal.aborted)
        turn.controller.abort(signal?.reason)
      entry.driverSession.cancel()
      this.failPendingToolCalls(entry, new Error('Turn cancelled.'))
      turn.wake?.()
      if (entry.state === 'suspended')
        void this.disposeEntry(entry, new Error('Turn cancelled.'))
    }
    if (signal?.aborted) {
      onAbort()
    }
    else if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
      turn.abortCleanups.push(() => signal.removeEventListener('abort', onAbort))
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
    const permissionMode = this.deps.resolvePermissionMode(parentSessionId)
    const approvalPolicy = this.deps.resolveApprovalPolicy(parentSessionId)
    const sessionKey = `${sessionId}\0${kernelId}`
    const systemPrompt = systemPromptOf(options.messages, options.system)
    const promptHash = promptHashOf(systemPrompt)

    const existing = this.liveSessions.get(sessionKey)
    let entry: LiveSessionEntry | undefined
    let turn: ActiveTurn | undefined
    let startNewTurn = true
    const continuationUserMessages: RequestMessage[] = []

    if (existing && !existing.driverSession.dead && existing.cwd === cwd) {
      if (existing.state === 'suspended') {
        const imageContext: ResolveImageContext = {
          supportsImages: existing.driverSession.supportsImages !== false,
          readImage: this.deps.readImage,
          resolveImagePath: this.deps.resolveImagePath,
          signal: options.signal,
        }
        const baseId = existing.turn?.lastSentMessageId ?? existing.record?.handedId
        const baseIndex = baseId ? options.messages.findIndex(message => messageIdOf(message) === baseId) : -1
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
        if (!existing.turn)
          throw new LlmError(`${KERNEL_META[kernelId].name} lost its suspended turn state.`, 'INVALID_REQUEST')
        if (continuationUserMessages.length > 0) {
          const repliedMessages = assistantAnsweredMessages(options.messages)
          const steerBlocks: DriverContentBlock[] = this.consumePendingContext(existing)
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
            if (!steered)
              existing.turn.pendingBlocks.push(merged)
          }
        }
        const settled = await this.settleToolResults(existing, options.messages, imageContext)
        if (!settled.handled && continuationUserMessages.length === 0)
          throw new LlmError(`${KERNEL_META[kernelId].name} is waiting for a tool result.`, 'INVALID_REQUEST')
        existing.state = 'running'
        entry = existing
        turn = existing.turn
        startNewTurn = false
        const lastContinuationId = continuationUserMessages.at(-1)
          ? messageIdOf(continuationUserMessages.at(-1)!)
          : settled.lastMessageId
        if (lastContinuationId) {
          existing.turn.lastSentMessageId = lastContinuationId
          this.updateRecord(entry, { handedId: lastContinuationId })
        }
      }
      else if (existing.state === 'running') {
        throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, 'INVALID_REQUEST')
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
    let lastSentMessageId: string | undefined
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
          permissionMode,
          approvalPolicy,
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
          pendingContext: stored?.pendingContext ? [...stored.pendingContext] : [],
        }
        this.liveSessions.set(sessionKey, createdEntry)
        entry = createdEntry
        needsReplay = driverSession.resumed !== true && driverSession.forked !== true
        const idConfirmed = driverSession.idConfirmed !== false
        this.updateRecord(entry, {
          route: kernelId,
          cwd,
          ...(idConfirmed ? { cliSessionId: driverSession.id } : {}),
          ...(needsReplay ? { handedId: undefined } : stored?.handedId ? { handedId: stored.handedId } : {}),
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

    if (startNewTurn) {
      const repliedMessages = assistantAnsweredMessages(options.messages)
      let blocks: DriverContentBlock[] = []
      if (needsReplay) {
        const current = selectLatestUserTurn(options.messages)
        blocks = await buildTurnBlocks(options.messages, current, true, replyContext)
        if (current) {
          const currentMessage = options.messages[current.index]
          lastSentMessageId = currentMessage ? messageIdOf(currentMessage) : undefined
        }
      }
      else {
        const handedId = entry.record?.handedId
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
          const current = selectLatestUserTurn(options.messages)
          if (current) {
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

      const controller = new AbortController()
      const activeTurn: ActiveTurn = {
        queue: [],
        finished: false,
        promise: Promise.resolve(),
        controller,
        abortCleanups: [],
        pendingBlocks: [],
        ...(lastSentMessageId ? { lastSentMessageId } : {}),
        ...(promptHash ? { promptHash } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.reasoningEffort ? { effort: String(options.reasoningEffort) } : {}),
      }
      const push = (event: DriverEvent): void => {
        if (event.type === 'models') {
          this.deps.onModelsDiscovered?.(kernelId, event.models)
          return
        }
        if (event.type === 'accepted') {
          this.updateRecord(entry, {
            ...(activeTurn.lastSentMessageId ? { handedId: activeTurn.lastSentMessageId } : {}),
            ...(activeTurn.promptHash ? { promptHash: activeTurn.promptHash } : {}),
            ...(activeTurn.model ? { model: activeTurn.model } : {}),
            ...(activeTurn.effort ? { effort: activeTurn.effort } : {}),
          })
          return
        }
        if (event.type === 'session-id') {
          this.updateRecord(entry, { cliSessionId: event.id })
          return
        }
        if (event.type === 'context') {
          const previous = entry.record?.context
          this.updateRecord(entry, {
            context: {
              ...(previous ?? {}),
              ...(event.used !== undefined ? { used: event.used } : {}),
              ...(event.size !== undefined ? { size: event.size } : {}),
              ...(event.stale !== undefined ? { stale: event.stale } : {}),
            },
          })
          return
        }
        if (event.type === 'compaction') {
          this.updateRecord(entry, event.status === 'completed'
            ? { compactions: (entry.record?.compactions ?? 0) + 1 }
            : { context: { ...(entry.record?.context ?? {}), stale: true } })
          return
        }
        if (event.type === 'permission') {
          if (permissionMode === 'full-access') {
            event.reply(autoPickPermissionOption('full-access', event))
            return
          }
          if (permissionMode === 'read-only' && event.changes) {
            activeTurn.queue.push({ type: 'activity', text: `▸ Blocked in read-only mode: ${event.title}`, failed: true })
            event.reply(autoPickPermissionOption('read-only', event))
            activeTurn.wake?.()
            return
          }
          const currentApprovalPolicy = this.deps.resolveApprovalPolicy(parentSessionId)
          if (currentApprovalPolicy === 'never') {
            const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
            activeTurn.queue.push({ type: 'activity', text: `▸ Blocked by approval policy (never): ${event.title}`, failed: true })
            event.reply(reject?.optionId ?? null)
            activeTurn.wake?.()
            return
          }
          if (this.deps.requestApproval) {
            void this.deps.requestApproval({
              sessionId,
              title: event.title,
              detail: event.detail,
              signal: controller.signal,
            }).then((outcome) => {
              if (outcome === 'allowed-once') {
                const allow = event.options.find(o => o.kind === 'allow_once' || o.kind === 'allow_always')
                event.reply(allow?.optionId ?? null)
              }
              else if (outcome === 'rejected') {
                const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
                const policyNow = this.deps.resolveApprovalPolicy(parentSessionId)
                const text = policyNow === 'never'
                  ? `▸ Blocked by approval policy (never): ${event.title}`
                  : `▸ Declined by user: ${event.title}`
                activeTurn.queue.push({ type: 'activity', text, failed: true })
                event.reply(reject?.optionId ?? null)
                activeTurn.wake?.()
              }
              else if (outcome === 'cancelled') {
                const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
                activeTurn.queue.push({ type: 'activity', text: `▸ Approval cancelled: ${event.title}`, failed: true })
                event.reply(reject?.optionId ?? null)
                activeTurn.wake?.()
              }
              else if (outcome === 'unavailable') {
                const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
                activeTurn.queue.push({ type: 'activity', text: `▸ Approval service unavailable: ${event.title}`, failed: true })
                event.reply(reject?.optionId ?? null)
                activeTurn.wake?.()
              }
              else {
                event.reply(autoPickPermissionOption(permissionMode, event))
                activeTurn.wake?.()
              }
            }).catch((error: unknown) => {
              const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
              const message = error instanceof Error ? error.message : String(error)
              activeTurn.queue.push({ type: 'activity', text: `▸ Approval request failed: ${event.title}: ${message}`, failed: true })
              event.reply(reject?.optionId ?? null)
              activeTurn.wake?.()
            })
            return
          }
          event.reply(autoPickPermissionOption(permissionMode, event))
          activeTurn.wake?.()
          return
        }
        activeTurn.queue.push(event)
        activeTurn.wake?.()
      }

      this.attachTurnAbort(entry, activeTurn, options.signal)

      entry.turn = activeTurn
      entry.state = 'running'
      turn = activeTurn
      const runBlocksLoop = async (initialBlocks: DriverContentBlock[]): Promise<void> => {
        let nextBlocks: DriverContentBlock[] | undefined = initialBlocks
        while (nextBlocks) {
          await entry.driverSession.runTurn({
            blocks: nextBlocks,
            systemPrompt,
            model: options.model,
            reasoningEffort: options.reasoningEffort ? String(options.reasoningEffort) : undefined,
            cwd,
            permissionMode,
            approvalPolicy,
            signal: controller.signal,
          }, push)
          nextBlocks = activeTurn.pendingBlocks.shift()
        }
      }
      activeTurn.promise = runBlocksLoop(blocks).catch((error) => {
        activeTurn.error = error instanceof Error ? error : new Error(String(error))
        this.failPendingToolCalls(entry, activeTurn.error)
      }).finally(() => {
        activeTurn.finished = true
        activeTurn.wake?.()
      })
    }
    else {
      if (!entry.turn)
        throw new LlmError(`${KERNEL_META[kernelId].name} has no active suspended turn.`, 'INVALID_REQUEST')
      const activeTurn = entry.turn
      this.attachTurnAbort(entry, activeTurn, options.signal)
    }

    if (!turn)
      throw new LlmError(`${KERNEL_META[kernelId].name} has no active turn.`, 'INVALID_REQUEST')
    const activeTurn = turn

    let blockIndex = 0
    let textIdx = -1
    let textBuf = ''
    let thinkIdx = -1
    let thinkBuf = ''
    let emittedFinish = false
    let suspended = false

    const closeText = (): StreamChunk | undefined => {
      if (textIdx === -1)
        return undefined
      const chunk: StreamChunk = { type: 'block-end', index: textIdx, block: { type: 'text', text: textBuf } }
      textIdx = -1
      textBuf = ''
      return chunk
    }

    const closeThink = (): StreamChunk | undefined => {
      if (thinkIdx === -1)
        return undefined
      const chunk: StreamChunk = { type: 'block-end', index: thinkIdx, block: { type: 'reasoning', text: thinkBuf } }
      thinkIdx = -1
      thinkBuf = ''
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
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          if (textIdx === -1) {
            textIdx = blockIndex++
            yield { type: 'block-start', index: textIdx, blockType: 'text' }
          }
          textBuf += event.text
          yield { type: 'text-delta', index: textIdx, text: event.text }
        }
        else if (event.type === 'thought' || event.type === 'activity') {
          const closedText = closeText()
          if (closedText)
            yield closedText
          const line = event.type === 'activity'
            ? `${thinkBuf === '' || thinkBuf.endsWith('\n') ? '' : '\n'}${event.text}\n`
            : event.text
          if (thinkIdx === -1) {
            thinkIdx = blockIndex++
            yield { type: 'block-start', index: thinkIdx, blockType: 'reasoning' }
          }
          thinkBuf += line
          yield { type: 'reasoning-delta', index: thinkIdx, text: line }
        }
        else if (event.type === 'usage') {
          yield { type: 'usage', usage: event.usage }
        }
        else if (event.type === 'tool-call') {
          const toolEvents = [event]
          await new Promise(resolve => setTimeout(resolve, 10))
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
            yield { type: 'block-start', index, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index, id, name: toolEvent.name, argumentsDelta: toolEvent.arguments }
            yield { type: 'block-end', index, block: { type: 'tool-call', id, name: toolEvent.name, arguments: toolEvent.arguments } }
          }
          entry.state = 'suspended'
          suspended = true
          emittedFinish = true
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        else if (event.type === 'error') {
          const closedThink = closeThink()
          if (closedThink)
            yield closedThink
          const closedText = closeText()
          if (closedText)
            yield closedText
          emittedFinish = true
          yield {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: { code: event.code ?? 'LOCAL_AGENT_ERROR', message: event.message },
            },
          }
          return
        }
        else if (event.type === 'done') {
          if (activeTurn.pendingBlocks.length > 0)
            continue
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
          yield {
            type: 'finish',
            reason: { kind: 'error', failure: { code: 'LOCAL_AGENT_ERROR', message: activeTurn.error.message } },
          }
        }
        else {
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
    finally {
      if (!suspended) {
        this.cleanupTurnAborts(activeTurn)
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
          entry.state = 'idle'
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

  private scheduleIdleClose(entry: LiveSessionEntry): void {
    if (entry.idleTimer)
      clearTimeout(entry.idleTimer)
    const timeout = entry.kernelId === 'agy' ? IDLE_CLOSE_MS + AGY_IDLE_GRACE_MS : IDLE_CLOSE_MS
    entry.idleTimer = setTimeout(() => {
      if (this.liveSessions.get(entry.sessionKey) === entry && entry.state === 'idle' && !entry.turn)
        void this.disposeEntry(entry)
    }, timeout)
    entry.idleTimer.unref?.()
  }
}

export function defaultCwd(): string {
  return process.cwd()
}
