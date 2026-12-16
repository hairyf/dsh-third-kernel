import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { DriverContentBlock, DriverEvent, DriverMcpConfig, DriverOpenOptions, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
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
  '--include-partial-messages',
  '--permission-prompt-tool',
  'stdio',
]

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
  if (systemPrompt.length <= threshold)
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
    '--disallowedTools',
    'AskUserQuestion',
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

function normalizeClaudeModels(raw: unknown): KernelModelOption[] {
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

interface PendingControl {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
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
  private readonly pendingControls = new Map<string, PendingControl>()
  private sessionId: string
  private currentModel?: string
  private currentEffort?: string
  private currentPermissionMode: PermissionMode
  private activeHandler?: (event: DriverEvent) => void
  private finishTurn?: () => void
  private failTurn?: (error: Error) => void
  private runningTurn = false
  private pendingPrompts = 0

  constructor(
    transport: JsonRpcTransport,
    sessionId: string,
    cwd: string,
    tempFiles: string[],
    permissionMode: PermissionMode,
    options: { resumed?: boolean, forked?: boolean, idConfirmed?: boolean } = {},
  ) {
    this.transport = transport
    this.sessionId = sessionId
    this.cwd = cwd
    this.tempFiles = tempFiles
    this.currentPermissionMode = permissionMode
    this.resumed = options.resumed === true
    this.forked = options.forked === true
    this.idConfirmed = options.idConfirmed === true
  }

  get id(): string {
    return this.sessionId
  }

  get dead(): boolean {
    return this.transport.dead
  }

  sendControlRequest(request: Record<string, unknown>, timeoutMs = 15_000): Promise<Record<string, unknown>> {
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
      const subtype = typeof msg.subtype === 'string' ? msg.subtype : ''
      if (subtype === 'init') {
        const sessionId = typeof msg.session_id === 'string' && msg.session_id ? msg.session_id : undefined
        if (sessionId && sessionId !== this.sessionId) {
          this.sessionId = sessionId
          this.idConfirmed = true
          this.activeHandler?.({ type: 'session-id', id: sessionId })
        }
        else if (sessionId) {
          this.idConfirmed = true
        }
      }
      else if (subtype === 'compact_boundary') {
        this.activeHandler?.({ type: 'compaction', status: 'completed' })
      }
      else if (subtype === 'status' && msg.status === 'compacting') {
        this.activeHandler?.({ type: 'compaction', status: 'started' })
      }
      return
    }

    const emit = this.activeHandler
    if (!emit)
      return

    if (type === 'stream_event') {
      const ev = msg.event && typeof msg.event === 'object' ? msg.event as Record<string, unknown> : undefined
      if (!ev)
        return
      if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
        const delta = ev.delta as Record<string, unknown>
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text)
          emit({ type: 'text', text: delta.text })
        else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking)
          emit({ type: 'thought', text: delta.thinking })
      }
      else if (ev.type === 'content_block_start' && ev.content_block && typeof ev.content_block === 'object') {
        const block = ev.content_block as Record<string, unknown>
        if (block.type === 'tool_use' && typeof block.name === 'string')
          emit({ type: 'activity', text: `▸ ${block.name}` })
      }
      return
    }

    if (type === 'result') {
      const modelUsage = msg.modelUsage && typeof msg.modelUsage === 'object'
        ? Object.values(msg.modelUsage as Record<string, unknown>)
        : []
      const contextWindow = modelUsage
        .map(entry => entry && typeof entry === 'object' ? (entry as Record<string, unknown>).contextWindow : undefined)
        .find((value): value is number => typeof value === 'number' && value > 0)
      if (contextWindow !== undefined)
        emit({ type: 'context', size: contextWindow })
      const usage = extractClaudeUsage(msg.usage)
      if (usage)
        emit({ type: 'usage', usage })
      if (this.pendingPrompts > 0)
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
      this.finishTurn?.()
    }
  }

  handleExit(error: Error): void {
    for (const [, entry] of this.pendingControls) {
      if (entry.timer)
        clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pendingControls.clear()
    this.failTurn?.(error)
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (this.transport.dead)
      throw new Error('Claude session process is closed.')

    if (request.permissionMode !== this.currentPermissionMode) {
      try {
        await this.sendControlRequest({
          subtype: 'set_permission_mode',
          mode: permissionModeArg(request.permissionMode),
        }, 10_000)
        this.currentPermissionMode = request.permissionMode
      }
      catch (error) {
        onEvent({ type: 'activity', text: `▸ Permission mode switch notice: ${error instanceof Error ? error.message : String(error)}` })
      }
    }

    const nextModel = request.model && request.model !== DEFAULT_MODEL_ID ? request.model : undefined
    if (nextModel !== this.currentModel) {
      try {
        await this.sendControlRequest({ subtype: 'set_model', model: nextModel ?? null }, 10_000)
        this.currentModel = nextModel
      }
      catch (error) {
        onEvent({ type: 'activity', text: `▸ Model switch notice: ${error instanceof Error ? error.message : String(error)}` })
      }
    }

    if (request.reasoningEffort !== this.currentEffort) {
      try {
        await this.sendControlRequest({
          subtype: 'apply_flag_settings',
          settings: request.reasoningEffort ? { effortLevel: request.reasoningEffort } : {},
        }, 10_000)
        this.currentEffort = request.reasoningEffort
      }
      catch {
      }
    }

    const turnFinished = new Promise<void>((resolve, reject) => {
      this.finishTurn = resolve
      this.failTurn = reject
    })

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
      this.activeHandler = undefined
      this.finishTurn = undefined
      this.failTurn = undefined
      this.runningTurn = false
      this.pendingPrompts = 0
    }
  }

  cancel(): void {
    if (!this.transport.dead) {
      void this.sendControlRequest({ subtype: 'interrupt' }, 5000).catch(() => {})
    }
  }

  async steer(blocks: readonly DriverContentBlock[], signal?: AbortSignal): Promise<boolean> {
    if (this.transport.dead || !this.runningTurn || !this.activeHandler || signal?.aborted)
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
    if (this.transport.dead)
      return false
    let errorMessage: string | undefined
    try {
      await this.runTurn({
        blocks: [{ type: 'text', text: '/compact' }],
        cwd: this.cwd,
        permissionMode: this.currentPermissionMode,
        approvalPolicy: 'never',
        signal,
      }, (event) => {
        if (event.type === 'error')
          errorMessage = event.message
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

  private async handleIncomingControlRequest(msg: Record<string, unknown>): Promise<void> {
    const requestId = typeof msg.request_id === 'string' ? msg.request_id : ''
    const req = msg.request && typeof msg.request === 'object' ? msg.request as Record<string, unknown> : undefined
    if (!requestId || !req)
      return

    if (req.subtype === 'can_use_tool') {
      const toolName = typeof req.tool_name === 'string' ? req.tool_name : 'tool'
      const input = req.input && typeof req.input === 'object' ? req.input as Record<string, unknown> : {}
      const emit = this.activeHandler
      if (!emit) {
        this.replyControl(requestId, { behavior: 'deny', message: 'No active turn.' })
        return
      }
      const options: PermissionOption[] = [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ]
      const decision = await new Promise<string | null>((resolve) => {
        emit({
          type: 'permission',
          id: requestId,
          title: `Claude tool: ${toolName}`,
          detail: JSON.stringify(input).slice(0, 240),
          changes: !['Read', 'Glob', 'Grep', 'LS', 'WebSearch'].includes(toolName),
          options,
          reply: resolve,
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

export const claudeDriver: KernelDriver = {
  kernelId: 'claude',

  async listModels(executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }): Promise<KernelModelOption[]> {
    let sessionRef: ClaudeDriverSession | undefined
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, ...CLAUDE_BASE_ARGS],
      cwd: opts.cwd,
      onMessage: msg => sessionRef?.handleMessage(msg),
      onExit: err => sessionRef?.handleExit(err),
    })
    sessionRef = new ClaudeDriverSession(transport, randomUUID(), opts.cwd, [], 'workspace-write')
    try {
      const init = await sessionRef.sendControlRequest({ subtype: 'initialize' }, 15_000)
      return normalizeClaudeModels(init.models)
    }
    finally {
      await sessionRef.close()
    }
  },

  async openSession(
    executable: ResolvedExecutable,
    opts: DriverOpenOptions,
  ): Promise<KernelDriverSession> {
    const spawnAttempt = async (
      extraArgs: readonly string[],
      flags: { resumed: boolean, forked: boolean, idConfirmed: boolean },
    ): Promise<KernelDriverSession> => {
      const tempFiles: string[] = []
      const args = [
        ...executable.prefixArgs,
        ...CLAUDE_BASE_ARGS,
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
        onMessage: msg => sessionRef?.handleMessage(msg),
        onExit: err => sessionRef?.handleExit(err),
      })
      const sessionId = opts.resumeId ?? opts.forkFromId ?? randomUUID()
      sessionRef = new ClaudeDriverSession(transport, sessionId, opts.cwd, tempFiles, opts.permissionMode, flags)
      try {
        await sessionRef.sendControlRequest({ subtype: 'initialize' }, 15_000)
        return sessionRef
      }
      catch (error) {
        await sessionRef.close()
        throw error
      }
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
