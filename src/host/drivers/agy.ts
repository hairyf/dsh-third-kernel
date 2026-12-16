import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelInputModality, KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { ApprovalPolicy, DriverEvent, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
import { randomUUID } from 'node:crypto'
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

function flattenOptions(items: readonly AcpSelectItem[] | undefined): Array<{ value: string, name: string, description?: string }> {
  if (!Array.isArray(items))
    return []
  const out: Array<{ value: string, name: string, description?: string }> = []
  for (const item of items) {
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

function parseModelsFromSessionResult(result: Record<string, unknown>, supportsImages = true): {
  models: KernelModelOption[]
  configOptions: AcpConfigOption[]
} {
  const inputModalities: readonly KernelInputModality[] = supportsImages ? ['text', 'image'] : ['text']
  const configOptions = Array.isArray(result.configOptions) ? result.configOptions as AcpConfigOption[] : []
  const thoughtOpt = configOptions.find(opt => opt.category === 'thought_level')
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

  const modelOpt = configOptions.find(opt => opt.category === 'model')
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

  // Fallback to legacy `models.availableModels` if `configOptions` didn't list models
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

class AgyDriverSession implements KernelDriverSession {
  readonly id: string
  readonly kernelId = 'agy' as const
  readonly cwd: string
  readonly supportsImages: boolean
  private readonly transport: JsonRpcTransport
  private configOptions: AcpConfigOption[]
  private currentMode?: string
  private currentModel?: string
  private currentEffort?: string
  private activeHandler?: (event: DriverEvent) => void
  private readonly pendingPermissions = new Set<(optionId: string | null) => void>()

  constructor(transport: JsonRpcTransport, sessionId: string, cwd: string, configOptions: AcpConfigOption[], supportsImages: boolean) {
    this.transport = transport
    this.id = sessionId
    this.cwd = cwd
    this.configOptions = configOptions
    this.supportsImages = supportsImages
  }

  get dead(): boolean {
    return this.transport.dead
  }

  handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update')
      return
    const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    const update = data.update && typeof data.update === 'object' ? data.update as Record<string, unknown> : undefined
    if (!update)
      return

    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    const emit = this.activeHandler

    if (kind === 'config_option_update') {
      const parsed = parseModelsFromSessionResult(update, this.supportsImages)
      if (parsed.configOptions.length > 0)
        this.configOptions = parsed.configOptions
      if (parsed.models.length > 0 && emit)
        emit({ type: 'models', models: parsed.models })
      return
    }

    if (!emit)
      return

    if (kind === 'agent_message_chunk') {
      const content = update.content && typeof update.content === 'object' ? update.content as Record<string, unknown> : undefined
      if (content?.type === 'text' && typeof content.text === 'string' && content.text)
        emit({ type: 'text', text: content.text })
      return
    }

    if (kind === 'agent_thought_chunk') {
      const content = update.content && typeof update.content === 'object' ? update.content as Record<string, unknown> : undefined
      if (content?.type === 'text' && typeof content.text === 'string' && content.text)
        emit({ type: 'thought', text: content.text })
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const name = typeof update.name === 'string' ? update.name : ''
      const title = typeof update.title === 'string' ? update.title : name || 'tool'
      const status = typeof update.status === 'string' ? update.status : ''
      // Special case: agy reports todos via `update_steps`
      if (name === 'update_steps' && update.rawInput && typeof update.rawInput === 'object') {
        const steps = (update.rawInput as Record<string, unknown>).steps
        if (Array.isArray(steps) && steps.length > 0) {
          const summary = steps
            .map((s) => {
              if (!s || typeof s !== 'object')
                return ''
              const st = s as Record<string, unknown>
              const mark = st.status === 'completed' || st.status === 'done' ? '[x]' : st.status === 'in_progress' ? '[~]' : '[ ]'
              return `${mark} ${String(st.title ?? '')}`
            })
            .filter(Boolean)
            .join(' | ')
          if (summary)
            emit({ type: 'activity', text: `▸ Steps: ${summary}` })
          return
        }
      }
      if (kind === 'tool_call' || status === 'completed' || status === 'failed') {
        const suffix = status ? ` (${status})` : ''
        emit({
          type: 'activity',
          text: `▸ ${title}${suffix}`,
          ...(status === 'failed' ? { failed: true } : {}),
        })
      }
      return
    }

    if (kind === 'plan') {
      const entries = Array.isArray(update.entries) ? update.entries : []
      if (entries.length > 0) {
        const summary = entries
          .map(e => (e && typeof e === 'object' ? String((e as Record<string, unknown>).content ?? '') : ''))
          .filter(Boolean)
          .slice(0, 5)
          .join(' | ')
        if (summary)
          emit({ type: 'activity', text: `▸ Plan: ${summary}` })
      }
    }
  }

  async handleRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission')
      throw new Error(`Unhandled ACP request: ${method}`)

    const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    const emit = this.activeHandler
    if (!emit)
      return { outcome: { outcome: 'cancelled' } }

    const toolCall = data.toolCall && typeof data.toolCall === 'object' ? data.toolCall as Record<string, unknown> : undefined
    const title = typeof toolCall?.title === 'string'
      ? toolCall.title
      : typeof toolCall?.name === 'string'
        ? toolCall.name
        : 'Antigravity action'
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
        changes: true,
        options,
        reply: finish,
      })
    })
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (this.transport.dead)
      throw new Error('Antigravity ACP process is closed.')

    this.activeHandler = onEvent
    const onAbort = (): void => {
      this.cancel()
    }
    request.signal.addEventListener('abort', onAbort, { once: true })

    try {
      // Apply selectors in strict ACP order: mode -> model -> thought_level.
      await this.applyMode(agyModeValue(request.permissionMode), request.signal)
      const nextModel = request.model && request.model !== DEFAULT_MODEL_ID ? request.model : undefined
      if (nextModel && nextModel !== this.currentModel)
        await this.applyModel(nextModel, request.signal)
      if (request.reasoningEffort && request.reasoningEffort !== this.currentEffort)
        await this.applyEffort(request.reasoningEffort, request.signal)

      const prompt: Record<string, unknown>[] = []
      for (const block of withSystemPromptBlocks(request.blocks, request.systemPrompt)) {
        if (block.type === 'image')
          prompt.push({ type: 'image', mimeType: block.mediaType, data: block.base64 })
        else if (block.text !== '')
          prompt.push({ type: 'text', text: block.text })
      }
      if (prompt.length === 0)
        prompt.push({ type: 'text', text: '' })

      const res = await this.transport.request<Record<string, unknown>>('session/prompt', {
        sessionId: this.id,
        prompt,
      }, { timeoutMs: 0, signal: request.signal })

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
      this.activeHandler = undefined
      this.cancelPendingPermissions()
    }
  }

  cancel(): void {
    this.cancelPendingPermissions()
    if (!this.transport.dead) {
      try {
        this.transport.notify('session/cancel', { sessionId: this.id })
      }
      catch {}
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

  private async setConfigOption(category: string, value: string, signal: AbortSignal): Promise<boolean> {
    const opt = this.configOptions.find(item => item.category === category)
    if (!opt)
      return false
    const res = await this.transport.request<Record<string, unknown>>('session/set_config_option', {
      sessionId: this.id,
      configId: opt.id,
      value,
    }, { timeoutMs: 10_000, signal })
    if (Array.isArray(res?.configOptions))
      this.configOptions = res.configOptions as AcpConfigOption[]
    return true
  }

  private async applyMode(mode: string, signal: AbortSignal): Promise<void> {
    if (mode === this.currentMode)
      return
    try {
      const applied = await this.setConfigOption('mode', mode, signal)
      if (!applied)
        await this.transport.request('session/set_mode', { sessionId: this.id, modeId: mode }, { timeoutMs: 10_000, signal })
      this.currentMode = mode
    }
    catch {}
  }

  private async applyModel(model: string, signal: AbortSignal): Promise<void> {
    const applied = await this.setConfigOption('model', model, signal)
    if (!applied)
      await this.transport.request('session/set_model', { sessionId: this.id, modelId: model }, { timeoutMs: 10_000, signal })
    this.currentModel = model
  }

  private async applyEffort(effort: string, signal: AbortSignal): Promise<void> {
    try {
      const applied = await this.setConfigOption('thought_level', effort, signal)
      if (applied)
        this.currentEffort = effort
    }
    catch {}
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
    // Union ACP session/new models with `agy models` CLI snapshot so partial ACP snapshots don't miss models.
    let supportsImages = true
    const [cliRes, acpModels] = await Promise.all([
      runBoundedCommand(executable.file, [...executable.prefixArgs, 'models'], {
        cwd: opts.cwd,
        timeoutMs: 10_000,
        maxBytes: 64 * 1024,
        signal: opts.signal,
      }).catch(() => ({ code: 1, stdout: '' })),
      (async () => {
        const transport = new JsonRpcTransport({
          file: executable.file,
          args: [...executable.prefixArgs, 'acp'],
          cwd: opts.cwd,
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
    opts: { cwd: string, resumeId?: string, permissionMode: PermissionMode, approvalPolicy: ApprovalPolicy, signal: AbortSignal },
  ): Promise<KernelDriverSession> {
    let sessionRef: AgyDriverSession | undefined
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, 'acp'],
      cwd: opts.cwd,
      onNotification: (method, params) => sessionRef?.handleNotification(method, params),
      onRequest: (_id, method, params) => sessionRef
        ? sessionRef.handleRequest(method, params)
        : Promise.resolve({ outcome: { outcome: 'cancelled' } }),
    })

    try {
      const init = await initializeAcp(transport, opts.signal)
      const supportsImages = acpSupportsImages(init)
      const caps = init.agentCapabilities && typeof init.agentCapabilities === 'object'
        ? init.agentCapabilities as Record<string, unknown>
        : {}
      const sessionCaps = caps.sessionCapabilities && typeof caps.sessionCapabilities === 'object'
        ? caps.sessionCapabilities as Record<string, unknown>
        : {}

      let res: Record<string, unknown>
      if (opts.resumeId && sessionCaps.resume && typeof sessionCaps.resume === 'object') {
        res = await transport.request<Record<string, unknown>>('session/resume', {
          sessionId: opts.resumeId,
          cwd: opts.cwd,
          mcpServers: [],
        }, { timeoutMs: 20_000, signal: opts.signal })
      }
      else {
        res = await transport.request<Record<string, unknown>>('session/new', {
          cwd: opts.cwd,
          mcpServers: [],
        }, { timeoutMs: 20_000, signal: opts.signal })
      }

      const sessionId = typeof res?.sessionId === 'string' ? res.sessionId : (opts.resumeId ?? randomUUID())
      const parsed = parseModelsFromSessionResult(res ?? {}, supportsImages)
      sessionRef = new AgyDriverSession(transport, sessionId, opts.cwd, parsed.configOptions, supportsImages)
      return sessionRef
    }
    catch (error) {
      await transport.close()
      throw error
    }
  },
}
