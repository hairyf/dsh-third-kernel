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
} from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { KernelId, KernelModelOption } from '../../shared/types'
import type { KernelDiscovery } from '../discovery'
import type { ApprovalPolicy, DriverContentBlock, DriverEvent, KernelDriverSession, PermissionMode } from '../drivers'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { LlmAdapter, LlmError, resolveRetryPolicy, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import { DEFAULT_MODEL_ID, KERNEL_META, kernelIdFromProvider } from '../../shared/constants'
import { driverFor, mergeDriverTextBlocks } from '../drivers'

const DEFAULT_CONTEXT_WINDOW = 200_000
const IDLE_CLOSE_MS = 10 * 60_000
const AGY_IDLE_GRACE_MS = 2 * 60_000
const REPLAY_MAX_MESSAGES = 12
const REPLAY_MAX_TEXT_BYTES = 24 * 1024
const REPLAY_MAX_LINE_BYTES = 2_000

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

const LOCAL_RETRY_POLICY: ResolvedRetryPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'third-kernel')

interface LiveSessionEntry {
  sessionKey: string
  kernelId: KernelId
  driverSession: KernelDriverSession
  idleTimer?: ReturnType<typeof setTimeout>
  busy: boolean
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

function offloadedImageMeta(attachment: ImageBlock['attachment']): { detail: string, mediaType?: string } {
  const width = attachment.width
  const height = attachment.height
  const sized = typeof width === 'number' && Number.isFinite(width) && width > 0
    && typeof height === 'number' && Number.isFinite(height) && height > 0
  const mediaType = typeof attachment.mediaType === 'string' ? attachment.mediaType : undefined
  if (!sized || mediaType === undefined)
    return { detail: '', ...(mediaType ? { mediaType } : {}) }
  return { detail: ` (${width}x${height}px, ${mediaType})`, mediaType }
}

function formatOffloadedImageBlock(block: ImageBlock, deliveredEarlier: boolean, readonlyPath: string | undefined): string {
  const attachment = block.attachment
  const id = String(attachment.attachmentId ?? 'unknown')
  const identity = typeof attachment.name === 'string' && attachment.name !== ''
    ? `${JSON.stringify(attachment.name)} (${id})`
    : id
  const { detail, mediaType } = offloadedImageMeta(attachment)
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

function imageTextWithPath(text: string, readonlyPath: string | undefined): string {
  return readonlyPath ? `${text} (file: ${readonlyPath})` : text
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
    return { type: 'text', text: imageTextWithPath(textOnlyImageText(ref), readonlyPath) }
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
    return { type: 'text', text: imageTextWithPath(textOnlyImageText(ref), readonlyPath) }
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
    const prefix = message.role === 'assistant' ? 'Assistant:' : 'User:'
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
      .filter(message => isHumanUserMessage(message) || message.role === 'assistant')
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

    const existing = this.liveSessions.get(sessionKey)
    let entry: LiveSessionEntry
    let isFreshSession = false

    if (existing && !existing.driverSession.dead && existing.driverSession.cwd === cwd) {
      if (existing.busy)
        throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, 'INVALID_REQUEST')
      entry = existing
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer)
        entry.idleTimer = undefined
      }
    }
    else {
      if (existing) {
        this.liveSessions.delete(sessionKey)
        await existing.driverSession.close().catch(() => {})
      }
      const driver = driverFor(kernelId)
      const driverSession = await driver.openSession(detected.executable, {
        cwd,
        permissionMode,
        approvalPolicy,
        signal: options.signal ?? new AbortController().signal,
      })
      entry = { sessionKey, kernelId, driverSession, busy: false }
      this.liveSessions.set(sessionKey, entry)
      isFreshSession = true
    }

    if (typeof entry.driverSession.supportsImages === 'boolean')
      this.imageCapabilities.set(kernelId, entry.driverSession.supportsImages)

    let turnBlocks: DriverContentBlock[]
    try {
      turnBlocks = await buildTurnBlocks(
        options.messages,
        selectLatestUserTurn(options.messages),
        isFreshSession,
        {
          supportsImages: entry.driverSession.supportsImages !== false,
          readImage: this.deps.readImage,
          resolveImagePath: this.deps.resolveImagePath,
          signal: options.signal,
        },
      )
    }
    catch (error) {
      if (isFreshSession) {
        this.liveSessions.delete(sessionKey)
        await entry.driverSession.close().catch(() => {})
      }
      throw error
    }

    const queue: DriverEvent[] = []
    let wake: (() => void) | undefined
    let finished = false
    let turnError: Error | undefined
    const controller = new AbortController()

    const push = (event: DriverEvent): void => {
      if (event.type === 'models') {
        this.deps.onModelsDiscovered?.(kernelId, event.models)
        return
      }
      if (event.type === 'permission') {
        if (permissionMode === 'full-access') {
          event.reply(autoPickPermissionOption('full-access', event))
          return
        }
        if (permissionMode === 'read-only' && event.changes) {
          queue.push({ type: 'activity', text: `▸ Blocked in read-only mode: ${event.title}`, failed: true })
          event.reply(autoPickPermissionOption('read-only', event))
          wake?.()
          return
        }
        // The turn's cached policy can be stale: the user may switch approval
        // from ask to never while the CLI turn is still running.
        const currentApprovalPolicy = this.deps.resolveApprovalPolicy(parentSessionId)
        if (currentApprovalPolicy === 'never') {
          const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
          queue.push({ type: 'activity', text: `▸ Blocked by approval policy (never): ${event.title}`, failed: true })
          event.reply(reject?.optionId ?? null)
          wake?.()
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
              queue.push({ type: 'activity', text, failed: true })
              event.reply(reject?.optionId ?? null)
              wake?.()
            }
            else if (outcome === 'cancelled') {
              const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
              queue.push({ type: 'activity', text: `▸ Approval cancelled: ${event.title}`, failed: true })
              event.reply(reject?.optionId ?? null)
              wake?.()
            }
            else if (outcome === 'unavailable') {
              const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
              queue.push({ type: 'activity', text: `▸ Approval service unavailable: ${event.title}`, failed: true })
              event.reply(reject?.optionId ?? null)
              wake?.()
            }
            else {
              event.reply(autoPickPermissionOption(permissionMode, event))
              wake?.()
            }
          }).catch((error: unknown) => {
            const reject = event.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
            const message = error instanceof Error ? error.message : String(error)
            queue.push({ type: 'activity', text: `▸ Approval request failed: ${event.title}: ${message}`, failed: true })
            event.reply(reject?.optionId ?? null)
            wake?.()
          })
          return
        }
        event.reply(autoPickPermissionOption(permissionMode, event))
        wake?.()
        return
      }
      queue.push(event)
      wake?.()
    }

    const onParentAbort = (): void => {
      controller.abort(options.signal?.reason)
      entry.driverSession.cancel()
      wake?.()
    }
    if (options.signal?.aborted) {
      controller.abort(options.signal.reason)
    }
    else {
      options.signal?.addEventListener('abort', onParentAbort, { once: true })
    }

    entry.busy = true
    const runPromise = entry.driverSession.runTurn({
      blocks: turnBlocks,
      systemPrompt: options.system,
      model: options.model,
      reasoningEffort: options.reasoningEffort ? String(options.reasoningEffort) : undefined,
      cwd,
      permissionMode,
      approvalPolicy,
      signal: controller.signal,
    }, push).catch((error) => {
      turnError = error instanceof Error ? error : new Error(String(error))
    }).finally(() => {
      finished = true
      wake?.()
    })

    let blockIndex = 0
    let textIdx = -1
    let textBuf = ''
    let thinkIdx = -1
    let thinkBuf = ''
    let emittedFinish = false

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
        if (controller.signal.aborted) {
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

        if (queue.length === 0) {
          if (finished)
            break
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = undefined
          continue
        }

        const event = queue.shift()!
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
        if (turnError) {
          yield {
            type: 'finish',
            reason: { kind: 'error', failure: { code: 'LOCAL_AGENT_ERROR', message: turnError.message } },
          }
        }
        else {
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
    finally {
      options.signal?.removeEventListener('abort', onParentAbort)
      if (!emittedFinish && !finished) {
        if (!controller.signal.aborted)
          controller.abort(new Error('Stream closed early.'))
        entry.driverSession.cancel()
      }
      const settled = await Promise.race([
        runPromise.then(() => true, () => true),
        new Promise<boolean>(resolve => setTimeout(resolve, 3000, false)),
      ])
      if (!settled)
        await entry.driverSession.close().catch(() => {})
      entry.busy = false
      if (entry.driverSession.dead) {
        if (this.liveSessions.get(sessionKey) === entry)
          this.liveSessions.delete(sessionKey)
      }
      else {
        this.scheduleIdleClose(entry)
      }
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const prefix = `${sessionId}\0`
    const toClose: LiveSessionEntry[] = []
    for (const [key, entry] of this.liveSessions) {
      if (key.startsWith(prefix)) {
        this.liveSessions.delete(key)
        if (entry.idleTimer)
          clearTimeout(entry.idleTimer)
        toClose.push(entry)
      }
    }
    await Promise.all(toClose.map(entry => entry.driverSession.close().catch(() => {})))
  }

  async closeKernel(kernelId: KernelId): Promise<void> {
    this.imageCapabilities.delete(kernelId)
    const toClose: LiveSessionEntry[] = []
    for (const [key, entry] of this.liveSessions) {
      if (entry.kernelId === kernelId) {
        this.liveSessions.delete(key)
        if (entry.idleTimer)
          clearTimeout(entry.idleTimer)
        toClose.push(entry)
      }
    }
    await Promise.all(toClose.map(entry => entry.driverSession.close().catch(() => {})))
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.imageCapabilities.clear()
    const all = [...this.liveSessions.values()]
    this.liveSessions.clear()
    for (const entry of all) {
      if (entry.idleTimer)
        clearTimeout(entry.idleTimer)
    }
    await Promise.all(all.map(entry => entry.driverSession.close().catch(() => {})))
  }

  private scheduleIdleClose(entry: LiveSessionEntry): void {
    if (entry.idleTimer)
      clearTimeout(entry.idleTimer)
    const timeout = entry.kernelId === 'agy' ? IDLE_CLOSE_MS + AGY_IDLE_GRACE_MS : IDLE_CLOSE_MS
    entry.idleTimer = setTimeout(() => {
      if (this.liveSessions.get(entry.sessionKey) === entry && !entry.busy) {
        this.liveSessions.delete(entry.sessionKey)
        void entry.driverSession.close().catch(() => {})
      }
    }, timeout)
    entry.idleTimer.unref?.()
  }
}

export function defaultCwd(): string {
  return process.cwd()
}
