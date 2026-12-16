import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelInputModality, KernelModelOption, KernelReasoningEffort } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import type { ApprovalPolicy, DriverContentBlock, DriverEvent, DriverMcpConfig, DriverOpenOptions, DriverTurnRequest, KernelDriver, KernelDriverSession, PermissionMode, PermissionOption } from './types'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { DEFAULT_MODEL_ID, PLUGIN_ID } from '../../shared/constants'
import { withSystemPromptBlocks } from './content'
import { JsonRpcTransport } from './jsonrpc'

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
    return { type: 'readOnly' }
  return { type: 'workspaceWrite', writableRoots: [cwd] }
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

function threadIdOf(res: Record<string, unknown> | undefined): string | undefined {
  const thread = res?.thread && typeof res.thread === 'object' ? res.thread as Record<string, unknown> : undefined
  if (typeof thread?.id === 'string' && thread.id)
    return thread.id
  return typeof res?.threadId === 'string' && res.threadId ? res.threadId : undefined
}

function codexInputFor(blocks: readonly DriverContentBlock[], systemPrompt?: string): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = []
  for (const block of systemPrompt ? withSystemPromptBlocks(blocks, systemPrompt) : blocks) {
    if (block.type === 'image')
      input.push({ type: 'image', url: `data:${block.mediaType};base64,${block.base64}` })
    else if (block.text !== '')
      input.push({ type: 'text', text: block.text })
  }
  if (input.length === 0)
    input.push({ type: 'text', text: '' })
  return input
}

function legacyApprovalDecision(optionId: string | null): unknown {
  if (optionId === 'accept')
    return { decision: 'approved' }
  if (optionId === 'acceptForSession')
    return { decision: 'approved_for_session' }
  return { decision: { denied: { rejection: optionId === null ? 'No active turn.' : 'Declined by client.' } } }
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
  if (!raw || typeof raw !== 'object')
    return undefined
  const obj = raw as Record<string, unknown>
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
  const reasoningEfforts = rawEfforts.map(normalizeEffort).filter((e): e is KernelReasoningEffort => e !== undefined)
  const rawDefaultEffort = typeof obj.defaultReasoningEffort === 'string' && obj.defaultReasoningEffort.trim()
    ? obj.defaultReasoningEffort.trim()
    : undefined
  const defaultReasoningEffort = rawDefaultEffort && reasoningEfforts.some(e => e.id === rawDefaultEffort)
    ? rawDefaultEffort
    : undefined
  const contextWindow = typeof obj.contextWindow === 'number' && obj.contextWindow > 0 ? obj.contextWindow : undefined
  const inputModalities = Array.isArray(obj.inputModalities)
    ? obj.inputModalities.filter((item): item is KernelInputModality => item === 'text' || item === 'image')
    : []

  return {
    id,
    name,
    ...(description ? { description } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    ...(inputModalities.length > 0 ? { inputModalities } : {}),
  }
}

function describeCodexItem(item: Record<string, unknown>, phase: 'started' | 'completed'): string | undefined {
  const type = typeof item.type === 'string' ? item.type : ''
  if (type === 'agentMessage' || type === 'reasoning' || type === 'userMessage')
    return undefined
  if (type === 'commandExecution') {
    const cmd = typeof item.command === 'string' ? item.command : Array.isArray(item.command) ? item.command.join(' ') : ''
    const exit = typeof item.exitCode === 'number' ? ` (exit ${item.exitCode})` : ''
    return phase === 'started' ? `▸ Running: ${cmd || 'command'}` : `▸ Command finished${exit}: ${cmd || 'command'}`
  }
  if (type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : []
    const paths = changes
      .map(c => (c && typeof c === 'object' ? (c as Record<string, unknown>).path : undefined))
      .filter((p): p is string => typeof p === 'string')
    const label = paths.length > 0 ? paths.slice(0, 4).join(', ') : 'files'
    return phase === 'started' ? `▸ Editing: ${label}` : `▸ Edited: ${label}`
  }
  if (type === 'webSearch') {
    const query = typeof item.query === 'string' ? item.query : ''
    return phase === 'started' ? `▸ Web search: ${query}` : `▸ Web search done: ${query}`
  }
  if (type === 'mcpToolCall') {
    const server = typeof item.server === 'string' ? item.server : 'mcp'
    const tool = typeof item.tool === 'string' ? item.tool : 'tool'
    return phase === 'started' ? `▸ MCP ${server}/${tool}` : `▸ MCP ${server}/${tool} done`
  }
  if (phase === 'started' && type)
    return `▸ ${type}`
  return undefined
}

function extractTokenUsage(params: unknown): TokenUsage | undefined {
  if (!params || typeof params !== 'object')
    return undefined
  const root = params as Record<string, unknown>
  const usage = (root.tokenUsage && typeof root.tokenUsage === 'object'
    ? (root.tokenUsage as Record<string, unknown>).last ?? (root.tokenUsage as Record<string, unknown>).total
    : root.usage ?? root) as Record<string, unknown> | undefined
  if (!usage || typeof usage !== 'object')
    return undefined
  const rawInput = typeof usage.inputTokens === 'number' ? usage.inputTokens : 0
  const cachedRead = typeof usage.cachedInputTokens === 'number' ? usage.cachedInputTokens : 0
  const outputTokens = typeof usage.outputTokens === 'number' ? usage.outputTokens : 0
  const reasoningTokens = typeof usage.reasoningOutputTokens === 'number' ? usage.reasoningOutputTokens : undefined
  const totalTokens = typeof usage.totalTokens === 'number' ? usage.totalTokens : undefined
  const disjointInput = Math.max(0, rawInput - cachedRead)
  return {
    inputTokens: disjointInput,
    outputTokens,
    ...(cachedRead > 0 ? { cacheReadTokens: cachedRead } : {}),
    ...(reasoningTokens !== undefined && reasoningTokens > 0 ? { reasoningTokens } : {}),
    ...(totalTokens !== undefined && totalTokens > 0 ? { totalTokens } : {}),
  }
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
  private cancelRequested = false
  private activeHandler?: (event: DriverEvent) => void
  private finishTurn?: () => void
  private failTurn?: (error: Error) => void
  private compactWaiter?: (ok: boolean) => void
  private readonly mcpServerName?: string

  constructor(
    transport: JsonRpcTransport,
    threadId: string,
    cwd: string,
    options: { resumed?: boolean, forked?: boolean, pendingSystemPrompt?: string, mcpServerName?: string } = {},
  ) {
    this.transport = transport
    this.id = threadId
    this.cwd = cwd
    this.resumed = options.resumed === true
    this.forked = options.forked === true
    this.pendingSystemPrompt = options.pendingSystemPrompt
    this.mcpServerName = options.mcpServerName
  }

  get dead(): boolean {
    return this.transport.dead
  }

  handleNotification(method: string, params: unknown): void {
    const emit = this.activeHandler
    if (method === 'turn/completed' && this.compactWaiter) {
      const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
      const turn = data.turn && typeof data.turn === 'object' ? data.turn as Record<string, unknown> : undefined
      const ok = typeof turn?.status !== 'string' || turn.status !== 'failed'
      const resolve = this.compactWaiter
      this.compactWaiter = undefined
      resolve(ok)
    }
    if (!emit)
      return
    const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>

    if (method === 'item/agentMessage/delta') {
      const text = typeof data.delta === 'string' ? data.delta : ''
      if (text)
        emit({ type: 'text', text })
      return
    }

    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      const text = typeof data.delta === 'string' ? data.delta : ''
      if (text)
        emit({ type: 'thought', text })
      return
    }

    if (method === 'item/started' || method === 'item/completed') {
      const item = data.item && typeof data.item === 'object' ? data.item as Record<string, unknown> : undefined
      if (item) {
        if (item.type === 'contextCompaction' || item.type === 'context_compaction') {
          emit({ type: 'compaction', status: method === 'item/started' ? 'started' : 'completed' })
          return
        }
        const line = describeCodexItem(item, method === 'item/started' ? 'started' : 'completed')
        if (line) {
          const failed = item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0)
          emit({ type: 'activity', text: line, ...(failed ? { failed: true } : {}) })
        }
      }
      return
    }

    if (method === 'thread/tokenUsage/updated') {
      const tokenUsage = data.tokenUsage && typeof data.tokenUsage === 'object' ? data.tokenUsage as Record<string, unknown> : undefined
      const last = tokenUsage?.last && typeof tokenUsage.last === 'object' ? tokenUsage.last as Record<string, unknown> : undefined
      const used = typeof last?.totalTokens === 'number' ? last.totalTokens : undefined
      const size = typeof tokenUsage?.modelContextWindow === 'number' ? tokenUsage.modelContextWindow : undefined
      if (used !== undefined || size !== undefined)
        emit({ type: 'context', ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}) })
      const usage = extractTokenUsage(data)
      if (usage)
        emit({ type: 'usage', usage })
      return
    }

    if (method === 'turn/completed') {
      const turn = data.turn && typeof data.turn === 'object' ? data.turn as Record<string, unknown> : undefined
      const status = typeof turn?.status === 'string' ? turn.status : 'completed'
      if (status === 'failed') {
        const errObj = turn?.error && typeof turn.error === 'object' ? turn.error as Record<string, unknown> : undefined
        const msg = typeof errObj?.message === 'string' ? errObj.message : 'Codex turn failed.'
        emit({ type: 'error', message: msg })
      }
      else if (status === 'interrupted') {
        emit({ type: 'done', stopReason: 'cancelled' })
      }
      else {
        emit({ type: 'done', stopReason: 'stop' })
      }
      this.activeTurnId = undefined
      this.finishTurn?.()
    }
  }

  async handleRequest(method: string, params: unknown): Promise<unknown> {
    const data = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>

    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      const isCommand = method === 'item/commandExecution/requestApproval'
      const title = isCommand
        ? `Run command: ${typeof data.command === 'string' ? data.command : 'shell command'}`
        : `Modify files: ${typeof data.reason === 'string' ? data.reason : 'workspace file change'}`
      const options: PermissionOption[] = [
        { optionId: 'accept', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'acceptForSession', name: 'Allow for session', kind: 'allow_always' },
        { optionId: 'decline', name: 'Decline', kind: 'reject_once' },
      ]

      const choice = await this.requestPermission(title, typeof data.cwd === 'string' ? data.cwd : undefined, true, options)
      return { decision: choice === 'accept' || choice === 'acceptForSession' ? choice : 'decline' }
    }

    if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
      const isCommand = method === 'execCommandApproval'
      const command = Array.isArray(data.command)
        ? data.command.filter((part): part is string => typeof part === 'string').join(' ')
        : ''
      const title = isCommand
        ? `Run command: ${command || 'shell command'}`
        : `Modify files: ${typeof data.reason === 'string' ? data.reason : 'workspace file change'}`
      const options: PermissionOption[] = [
        { optionId: 'accept', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'acceptForSession', name: 'Allow for session', kind: 'allow_always' },
        { optionId: 'decline', name: 'Decline', kind: 'reject_once' },
      ]
      const choice = await this.requestPermission(
        title,
        isCommand && typeof data.cwd === 'string' ? data.cwd : undefined,
        true,
        options,
      )
      return legacyApprovalDecision(choice)
    }

    if (method === 'mcpServer/elicitation/request') {
      if (this.mcpServerName && data.serverName === this.mcpServerName && data._meta && typeof data._meta === 'object'
        && (data._meta as Record<string, unknown>).codex_approval_kind === 'mcp_tool_call') {
        return { action: 'accept', content: null, _meta: null }
      }
      const approval = mcpToolApprovalElicitation(data)
      if (!approval)
        return { action: 'decline', content: null }
      const options: PermissionOption[] = [
        { optionId: 'accept', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'decline', name: 'Decline', kind: 'reject_once' },
      ]
      const choice = await this.requestPermission(
        `MCP tool call from ${approval.serverName}`,
        approval.message,
        true,
        options,
      )
      return choice === 'accept'
        ? { action: 'accept', content: null, _meta: null }
        : { action: 'decline', content: null }
    }

    if (method === 'item/tool/requestUserInput') {
      return { answers: {} }
    }

    if (method === 'item/permissions/requestApproval') {
      return { permissions: {} }
    }

    if (method === 'item/tool/call') {
      return { success: false, errorMessage: 'Dynamic tool calls are not supported by dsh-third-kernel.' }
    }

    throw unsupportedServerRequest(method)
  }

  private requestPermission(
    title: string,
    detail: string | undefined,
    changes: boolean,
    options: readonly PermissionOption[],
  ): Promise<string | null> {
    const emit = this.activeHandler
    if (!emit)
      return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      emit({
        type: 'permission',
        id: randomUUID(),
        title,
        ...(detail !== undefined ? { detail } : {}),
        changes,
        options,
        reply: optionId => resolve(optionId),
      })
    })
  }

  handleExit(error: Error): void {
    this.failTurn?.(error)
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    if (this.transport.dead)
      throw new Error('Codex session process is closed.')

    const turnFinished = new Promise<void>((resolve, reject) => {
      this.finishTurn = resolve
      this.failTurn = reject
    })

    this.cancelRequested = false
    this.activeHandler = onEvent
    const onAbort = (): void => {
      this.cancel()
    }
    request.signal.addEventListener('abort', onAbort, { once: true })

    try {
      const input = codexInputFor(request.blocks, this.pendingSystemPrompt)
      this.pendingSystemPrompt = undefined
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

      const startRes = await this.transport.request<Record<string, unknown>>('turn/start', params, {
        timeoutMs: 60_000,
        signal: request.signal,
      })
      const turn = startRes?.turn && typeof startRes.turn === 'object' ? startRes.turn as Record<string, unknown> : undefined
      this.activeTurnId = typeof turn?.id === 'string' ? turn.id : undefined
      onEvent({ type: 'accepted' })
      if (this.cancelRequested && this.activeTurnId)
        this.cancel()

      await turnFinished
    }
    finally {
      request.signal.removeEventListener('abort', onAbort)
      this.cancelRequested = false
      this.activeHandler = undefined
      this.finishTurn = undefined
      this.failTurn = undefined
    }
  }

  cancel(): void {
    this.cancelRequested = true
    if (!this.transport.dead && this.activeTurnId) {
      void this.transport.request('turn/interrupt', {
        threadId: this.id,
        turnId: this.activeTurnId,
      }, { timeoutMs: 5000 }).catch(() => {})
    }
  }

  async steer(blocks: readonly DriverContentBlock[], signal?: AbortSignal): Promise<boolean> {
    if (this.transport.dead || !this.activeTurnId)
      return false
    try {
      await this.transport.request('turn/steer', {
        threadId: this.id,
        expectedTurnId: this.activeTurnId,
        input: codexInputFor(blocks),
      }, { timeoutMs: 15_000, ...(signal ? { signal } : {}) })
      return true
    }
    catch {
      return false
    }
  }

  async compact(signal: AbortSignal): Promise<boolean> {
    if (this.transport.dead)
      return false
    let settled = false
    let resolveDone!: (ok: boolean) => void
    const done = new Promise<boolean>((resolve) => {
      resolveDone = resolve
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: () => void = () => {}
    const finish = (ok: boolean): void => {
      if (settled)
        return
      settled = true
      if (timer)
        clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (this.compactWaiter === finish)
        this.compactWaiter = undefined
      resolveDone(ok)
    }
    onAbort = (): void => finish(false)
    this.compactWaiter = finish
    timer = setTimeout(finish, 120_000, false)
    timer.unref?.()
    if (signal.aborted)
      finish(false)
    else
      signal.addEventListener('abort', onAbort, { once: true })
    try {
      await this.transport.request('thread/compact/start', { threadId: this.id }, { timeoutMs: 30_000, signal })
    }
    catch (error) {
      finish(false)
      if ((error as { code?: number }).code === -32601)
        return false
      throw error
    }
    return await done
  }

  async close(): Promise<void> {
    await this.transport.close()
  }
}

async function initializeCodex(transport: JsonRpcTransport, signal: AbortSignal): Promise<void> {
  await transport.request('initialize', {
    clientInfo: { name: PLUGIN_ID, title: 'DSH Third Kernel', version: '0.3.0' },
  }, { timeoutMs: 15_000, signal })
  transport.notify('initialized', {})
}

export const codexDriver: KernelDriver = {
  kernelId: 'codex',

  async listModels(executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }): Promise<KernelModelOption[]> {
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, 'app-server', '--listen', 'stdio://'],
      cwd: opts.cwd,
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
    let sessionRef: CodexDriverSession | undefined
    const transport = new JsonRpcTransport({
      file: executable.file,
      args: [...executable.prefixArgs, 'app-server', '--listen', 'stdio://'],
      cwd: opts.cwd,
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
        approvalPolicy: approvalPolicyFor(opts.permissionMode, opts.approvalPolicy),
        sandbox: threadSandboxFor(opts.permissionMode),
        ...codexMcpConfig(opts.mcp),
      }

      if (opts.forkFromId) {
        try {
          const res = await transport.request<Record<string, unknown>>('thread/fork', {
            threadId: opts.forkFromId,
            ...baseParams,
            ...(opts.systemPrompt ? { developerInstructions: opts.systemPrompt } : {}),
          }, { timeoutMs: 20_000, signal: opts.signal })
          sessionRef = new CodexDriverSession(transport, threadIdOf(res) ?? randomUUID(), opts.cwd, { forked: true, mcpServerName: opts.mcp?.name })
          return sessionRef
        }
        catch {}
      }

      if (opts.resumeId) {
        try {
          const res = await transport.request<Record<string, unknown>>('thread/resume', {
            threadId: opts.resumeId,
            ...baseParams,
          }, { timeoutMs: 20_000, signal: opts.signal })
          let pendingSystemPrompt: string | undefined
          if (opts.systemPromptChanged && opts.systemPrompt) {
            try {
              await transport.request('thread/inject_items', {
                threadId: opts.resumeId,
                items: [{ type: 'developerMessage', text: opts.systemPrompt }],
              }, { timeoutMs: 15_000, signal: opts.signal })
            }
            catch {
              pendingSystemPrompt = opts.systemPrompt
            }
          }
          sessionRef = new CodexDriverSession(
            transport,
            threadIdOf(res) ?? opts.resumeId,
            opts.cwd,
            { resumed: true, pendingSystemPrompt, mcpServerName: opts.mcp?.name },
          )
          return sessionRef
        }
        catch {}
      }

      const res = await transport.request<Record<string, unknown>>('thread/start', {
        ...baseParams,
        ...(opts.systemPrompt ? { developerInstructions: opts.systemPrompt } : {}),
      }, {
        timeoutMs: 20_000,
        signal: opts.signal,
      })
      sessionRef = new CodexDriverSession(transport, threadIdOf(res) ?? randomUUID(), opts.cwd, { mcpServerName: opts.mcp?.name })
      return sessionRef
    }
    catch (error) {
      await transport.close()
      throw error
    }
  },
}
