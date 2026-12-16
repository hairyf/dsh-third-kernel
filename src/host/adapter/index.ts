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
import type { ApprovalPolicy, DriverEvent, DriverImage, KernelDriverSession, PermissionMode } from '../drivers'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { LlmAdapter, LlmError, offloadedImageText, resolveRetryPolicy, textOnlyImageText } from '@deepseek-ai/dsh-llm'
import { DEFAULT_MODEL_ID, KERNEL_META, kernelIdFromProvider } from '../../shared/constants'
import { driverFor } from '../drivers'

const DEFAULT_CONTEXT_WINDOW = 200_000
const IDLE_CLOSE_MS = 10 * 60_000
const AGY_IDLE_GRACE_MS = 2 * 60_000
const REPLAY_MAX_TURNS = 12
const REPLAY_MAX_CHARS = 24_000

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

function buildReplayPrefix(messages: readonly RequestMessage[]): string | undefined {
  // Exclude the latest human user message (which will be sent as the prompt itself).
  let lastHumanIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isHumanUserMessage(messages[i])) {
      lastHumanIdx = i
      break
    }
  }
  if (lastHumanIdx <= 0)
    return undefined
  const history = messages
    .slice(0, lastHumanIdx)
    .filter(m => isHumanUserMessage(m) || m.role === 'assistant')
  if (history.length === 0)
    return undefined

  const recent = history.slice(-REPLAY_MAX_TURNS)
  const lines: string[] = []
  let totalChars = 0
  for (const msg of recent) {
    const text = extractTextFromContent(msg.content).trim()
    if (!text)
      continue
    const clipped = text.slice(0, 2000)
    const entry = `${msg.role === 'user' ? 'User' : 'Assistant'}: ${clipped}`
    if (totalChars + entry.length > REPLAY_MAX_CHARS)
      break
    lines.push(entry)
    totalChars += entry.length
  }
  if (lines.length === 0)
    return undefined
  return `[Previous conversation context]\n${lines.join('\n\n')}\n[End previous context]`
}

interface ExtractedUserTurn {
  text: string
  images: ImageBlock[]
}

function extractContentParts(content: unknown): ExtractedUserTurn {
  if (typeof content === 'string')
    return { text: content, images: [] }
  if (!Array.isArray(content))
    return { text: '', images: [] }
  const parts: string[] = []
  const images: ImageBlock[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object')
      continue
    const obj = block as Record<string, unknown>
    if (obj.type === 'text' && typeof obj.text === 'string')
      parts.push(obj.text)
    else if (obj.type === 'image' && obj.attachment && typeof obj.attachment === 'object')
      images.push(block as ImageBlock)
  }
  return { text: parts.join('\n'), images }
}

function extractLatestUserTurn(messages: readonly RequestMessage[]): ExtractedUserTurn {
  const pick = (matches: (msg: RequestMessage) => boolean): ExtractedUserTurn | undefined => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]
      if (!msg || !matches(msg))
        continue
      const extracted = extractContentParts(msg.content)
      if (extracted.text.trim() || extracted.images.length > 0)
        return { text: extracted.text.trim(), images: extracted.images }
    }
    return undefined
  }
  return pick(isHumanUserMessage) ?? pick(msg => msg.role === 'user') ?? { text: '', images: [] }
}

function inputModalitiesFor(
  model: KernelModelOption | undefined,
  models: readonly KernelModelOption[],
): readonly ModelModality[] {
  if (model?.inputModalities?.length)
    return [...model.inputModalities]
  if (!model) {
    const declared = models.find(entry => entry.inputModalities?.length)?.inputModalities
    if (declared)
      return [...declared]
  }
  return ['text', 'image']
}

async function resolveTurnImages(
  blocks: readonly ImageBlock[],
  supportsImages: boolean,
  readImage: LocalKernelAdapterDeps['readImage'],
  signal: AbortSignal | undefined,
): Promise<{ placeholders: string[], images: DriverImage[] }> {
  const placeholders: string[] = []
  const images: DriverImage[] = []
  for (const block of blocks) {
    if (block.offloaded === true) {
      placeholders.push(offloadedImageText(block.attachment))
      continue
    }
    if (!supportsImages || !readImage) {
      placeholders.push(textOnlyImageText(block.attachment))
      continue
    }
    try {
      const stored = await readImage(block.attachment, signal)
      images.push({
        mediaType: stored.mediaType,
        base64: Buffer.from(stored.data).toString('base64'),
      })
    }
    catch (error) {
      if (signal?.aborted)
        throw error
      placeholders.push(textOnlyImageText(block.attachment))
    }
  }
  return { placeholders, images }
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
    const entries: LlmModelInfo[] = [
      {
        provider,
        id: DEFAULT_MODEL_ID,
        name: `${KERNEL_META[kernelId].shortName} Default`,
        description: `Use ${KERNEL_META[kernelId].name}'s default configured model`,
        inputModalities: inputModalitiesFor(undefined, discovered),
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
        inputModalities: inputModalitiesFor(model, discovered),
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
      inputModalities: inputModalitiesFor(matched, models),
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

    const latestTurn = extractLatestUserTurn(options.messages)
    const supportsImages = entry.driverSession.supportsImages !== false
    const { placeholders, images } = await resolveTurnImages(
      latestTurn.images,
      supportsImages,
      this.deps.readImage,
      options.signal,
    )
    const prompt = [latestTurn.text, ...placeholders].filter(part => part.length > 0).join('\n').trim()
    const replay = isFreshSession ? buildReplayPrefix(options.messages) : undefined
    const fullPrompt = replay ? (prompt ? `${replay}\n\n${prompt}` : replay) : prompt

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
      prompt: fullPrompt,
      ...(images.length > 0 ? { images } : {}),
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
