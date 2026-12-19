import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AdapterRegistrationHandle, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {
  AuthRequest,
  AuthResponse,
  DetectRequest,
  InstallRequest,
  InstallResponse,
  KernelId,
  KernelModelOption,
  KernelStatus,
  SelectKernelRequest,
  SelectKernelResponse,
} from '../../shared/types'
import type { DetectedKernel, ResolvedExecutable } from '../discovery'
import type { ApprovalPolicy, PermissionMode } from '../drivers'
import type { McpToolSchema } from '../mcp/server'
import type { HostConfig, ThirdKernelAskRequest, ThirdKernelCompactRequest, ThirdKernelHostApi, ThirdKernelNoteRequest } from './kernel.types'
import process from 'node:process'
import { DEFAULT_MODEL_ID, KERNEL_IDS, KERNEL_META, kernelIdFromProvider, PLUGIN_ID, providerFromKernelId } from '../../shared/constants'
import { KernelActivityCalls } from '../activity-calls'
import { kernelActivityTool } from '../activity-tool'
import { defaultCwd, LocalKernelAdapter } from '../adapter'
import { KernelAuthManager } from '../auth'
import { installSpecFor, KernelDiscovery } from '../discovery'
import { driverFor } from '../drivers'
import { globalNpmPrefix, KernelInstaller } from '../installer'
import { resolveStdioBridgePath } from '../mcp/bridge'
import { flattenToolSchema } from '../mcp/tool-schema'
import { resolveSessionApprovalPolicy, resolveSessionPermissionMode } from '../permissions'
import { KernelSessionStore } from '../session-store'
import { defineService } from '../utils/service'
import { canEnableTerminal, disableTerminal, enableTerminal, terminalAvailable } from '../utils/terminal'

class KernelRuntime {
  readonly ctx: Context
  readonly discovery: KernelDiscovery
  readonly installer: KernelInstaller
  readonly auth: KernelAuthManager
  readonly adapter: LocalKernelAdapter
  readonly sessionStore: KernelSessionStore
  readonly activityCalls = new KernelActivityCalls()
  private readonly activityToolDisposers = new Map<Agent, () => void>()

  private readonly previousModels = new WeakMap<Agent, ModelSelection>()
  private readonly mcpToolAllowlist: readonly string[]
  private readonly detected = new Map<KernelId, DetectedKernel>()
  private readonly modelCache = new Map<KernelId, readonly KernelModelOption[]>()
  private readonly modelsLoaded = new Set<KernelId>()
  private readonly inflightProbes = new Map<KernelId, Promise<readonly KernelModelOption[]>>()
  private adapterHandle?: AdapterRegistrationHandle
  private registeredRoutes: string[] = []
  private readonly lifetime = new AbortController()
  private terminalWork = Promise.resolve()
  private disposed = false

  constructor(ctx: Context, config: HostConfig = {}) {
    this.ctx = ctx
    this.mcpToolAllowlist = [...(config.mcpToolAllowlist ?? ['ask_user_question'])]
    this.sessionStore = new KernelSessionStore({
      ...(config.sessionStorePath ? { filePath: config.sessionStorePath } : {}),
      disabled: config.disableSessionPersistence === true,
      onError: error => this.ctx.logger?.warn?.(`[${PLUGIN_ID}] CLI session state could not be saved`, error),
    })
    this.discovery = new KernelDiscovery({ npmPrefix: () => globalNpmPrefix(this.lifetime.signal), ...config.discovery })

    this.installer = new KernelInstaller({
      discovery: this.discovery,
      onBeforeChange: async (kernelId) => {
        await this.adapter.closeKernel(kernelId)
        await this.inflightProbes.get(kernelId)?.catch(() => {})
      },
      onInstalled: async (kernelId) => {
        this.modelCache.delete(kernelId)
        this.modelsLoaded.delete(kernelId)
        await this.detectAll({ kernelIds: [kernelId] })
        await this.syncTerminal(kernelId, this.installer.status(kernelId).operation === 'uninstall')
      },
    })

    this.auth = new KernelAuthManager({
      discovery: this.discovery,
      ...(config.openBrowser ? { openBrowser: config.openBrowser } : {}),
      onAuthChanged: async (kernelId) => {
        await this.adapter.closeKernel(kernelId)
        this.modelCache.delete(kernelId)
        this.modelsLoaded.delete(kernelId)
        await this.detectAll({ kernelIds: [kernelId], refresh: true })
      },
    })

    this.adapter = new LocalKernelAdapter({
      discovery: this.discovery,
      getModels: kernelId => this.modelCache.get(kernelId) ?? [],
      probeModels: (kernelId, signal) => this.probeModels(kernelId, signal),
      onModelsDiscovered: (kernelId, models) => {
        this.setModels(kernelId, models)
      },
      resolveCwd: (sessionId) => {
        if (sessionId) {
          const agents = this.ctx.get('agents')
          const agent = agents?.get(sessionId as SessionId)
          if (agent?.session.header.cwd)
            return agent.session.header.cwd
        }
        return defaultCwd()
      },
      resolvePermissionMode: sessionId => resolveSessionPermissionMode(this.ctx, sessionId),
      resolveApprovalPolicy: sessionId => resolveSessionApprovalPolicy(this.ctx, sessionId),
      readImage: async (ref, signal) => {
        const attachments = this.ctx.get('attachments') as {
          readImage?: (image: typeof ref, signal?: AbortSignal) => Promise<{ ref?: { mediaType?: string }, data: Uint8Array }>
        } | undefined
        if (typeof attachments?.readImage !== 'function')
          throw new Error('DSH attachment service is unavailable.')
        const stored = await attachments.readImage(ref, signal)
        return { mediaType: stored.ref?.mediaType ?? ref.mediaType, data: stored.data }
      },
      resolveImagePath: (ref) => {
        try {
          const attachments = this.ctx.get('attachments') as {
            imageHostPath?: (image: typeof ref) => string | undefined
          } | undefined
          const hostPath = attachments?.imageHostPath?.(ref)
          if (hostPath === undefined)
            return undefined
          const fs = this.ctx.get('fs') as {
            processPathFromHostPath?: (path: string) => string | undefined
          } | undefined
          return typeof fs?.processPathFromHostPath === 'function'
            ? fs.processPathFromHostPath(hostPath)
            : hostPath
        }
        catch {
          return undefined
        }
      },
      requestApproval: async ({ sessionId, title, detail, signal }): Promise<ApprovalOutcome | undefined> => {
        const approval = this.ctx.get('approval')
        const agent = this.ctx.get('agents')?.get(sessionId as SessionId)
        if (!approval || typeof approval.request !== 'function' || !agent)
          return undefined
        try {
          const outcome = await approval.request({
            agent,
            toolName: title,
            reason: detail,
            signal,
          })
          return outcome
        }
        catch (error) {
          this.ctx.logger?.warn?.(`[${PLUGIN_ID}] DSH approval request failed for "${title}"`, error)
          return 'unavailable'
        }
      },
      ...(config.disableSessionPersistence === true ? {} : { sessionStore: this.sessionStore }),
      resolveMcpTools: (sessionId, options) => this.resolveMcpTools(sessionId, options),
      mcpToolAllowlist: this.mcpToolAllowlist,
      resolveMcpBridgePath: () => resolveStdioBridgePath(),
      disableMcpBridge: config.disableMcpBridge === true,
      resolveParentSessionId: (sessionId) => {
        const agent = this.ctx.get('agents')?.get(sessionId as SessionId)
        const parent = (agent?.session.header as { parentSession?: unknown } | undefined)?.parentSession
        return typeof parent === 'string' && parent ? parent : undefined
      },
      beginActivityCall: (sessionId, dshCallId, onAbort) => this.activityCalls.open(sessionId, dshCallId, onAbort),
      forgetActivityCall: callId => this.activityCalls.forget(callId),
      activityToolAvailable: (sessionId) => {
        const agent = this.ctx.get('agents')?.get(sessionId as SessionId)
        if (agent === undefined || !this.activityToolDisposers.has(agent))
          return false
        // The Auto preset runs a reviewer on every non-run_code tool call.
        // Synthetic observer cards would multiply that cost and could show a
        // review denial for a kernel operation that already succeeded.
        const presets = (this.ctx as unknown as { get: (name: string) => unknown }).get('permissionPresets') as {
          current?: (session: unknown) => unknown
        } | undefined
        try {
          if (presets?.current?.(agent.session) === 'auto')
            return false
        }
        catch {}
        return true
      },
    })
  }

  syncActivityTools(agent?: Agent): void {
    if (this.disposed)
      return
    if (agent) {
      this.syncActivityTool(agent)
      return
    }
    for (const current of this.ctx.get('agents')?.list() ?? []) {
      // A step that is already running captured its tool declarations before
      // this plugin loaded. Registering now could pass the availability gate
      // for a PTC program whose SDK bindings were already rendered without it.
      if (current.status === 'running')
        continue
      this.syncActivityTool(current)
    }
  }

  private syncActivityTool(agent: Agent): void {
    const provider = agent.model?.current?.()?.provider
    const wanted = typeof provider === 'string' && kernelIdFromProvider(provider) !== undefined
    const existing = this.activityToolDisposers.get(agent)
    if (wanted && existing === undefined) {
      try {
        const dispose = agent.ctx.tools.register(kernelActivityTool(this.activityCalls))
        this.activityToolDisposers.set(agent, dispose)
      }
      catch (error) {
        this.ctx.logger?.warn?.(`[${PLUGIN_ID}] kernel activity tool could not be registered for this agent`, error)
      }
    }
    else if (!wanted && existing !== undefined) {
      try {
        existing()
      }
      catch {}
      this.activityToolDisposers.delete(agent)
    }
  }

  releaseAgent(agent: Agent): void {
    const dispose = this.activityToolDisposers.get(agent)
    if (dispose === undefined)
      return
    try {
      dispose()
    }
    catch {}
    this.activityToolDisposers.delete(agent)
  }

  private resolveMcpTools(sessionId: string | undefined, options: { tools?: readonly { name: string, description: string, parameters: Record<string, unknown> }[] }): readonly McpToolSchema[] {
    const allow = new Set(this.mcpToolAllowlist)
    if (allow.size === 0)
      return []
    const agent = sessionId ? this.ctx.get('agents')?.get(sessionId as SessionId) : undefined
    const tools = this.ctx.get('tools') as {
      getAll?: (scope?: unknown) => readonly unknown[]
      get?: (name: string, scope?: unknown) => unknown
      registered?: (name: string, scope?: unknown) => unknown
    } | undefined
    let listed: readonly unknown[] = []
    try {
      listed = tools?.getAll?.(agent) ?? []
    }
    catch {}
    if (listed.length === 1 && (listed[0] as { name?: string } | undefined)?.name === 'run_code' && !allow.has('run_code'))
      listed = []
    const entries = new Map<string, unknown>()
    for (const entry of listed) {
      const name = (entry as { name?: unknown } | null)?.name
      if (typeof name === 'string')
        entries.set(name, entry)
    }
    for (const name of allow) {
      if (entries.has(name))
        continue
      try {
        entries.set(name, typeof tools?.registered === 'function' ? tools.registered(name, agent) : tools?.get?.(name, agent))
      }
      catch {}
    }
    for (const tool of options.tools ?? []) {
      if (!entries.has(tool.name))
        entries.set(tool.name, tool)
    }
    return [...entries.values()].flatMap((raw) => {
      if (!raw || typeof raw !== 'object')
        return []
      const entry = raw as Record<string, unknown>
      if (typeof entry.name !== 'string' || !allow.has(entry.name))
        return []
      return [{
        name: entry.name,
        description: typeof entry.description === 'string' ? entry.description : '',
        inputSchema: flattenToolSchema((entry.parameters as Record<string, unknown> | undefined) ?? { type: 'object', properties: {} }),
      }]
    })
  }

  hostApi(): ThirdKernelHostApi {
    return defineService({
      context: sessionId => this.sessionStore.entriesForSession(sessionId).map(({ kernelId, record }) => ({ ...record, kernelId })),
      ask: request => this.askKernel(request),
      note: request => this.noteKernel(request),
      compact: request => this.compactKernel(request),
    })
  }

  private resolveKernelId(sessionId: string | undefined, explicit?: KernelId): KernelId {
    if (explicit)
      return explicit
    if (sessionId) {
      const agent = this.ctx.get('agents')?.get(sessionId as SessionId)
      const current = agent?.model.current?.()
      const fromModel = kernelIdFromProvider(current?.provider)
      if (fromModel)
        return fromModel
      const stored = this.sessionStore.entriesForSession(sessionId)
      if (stored[0])
        return stored[0].kernelId
    }
    throw new Error('A kernelId is required when no local kernel is selected for this session.')
  }

  private sessionCwd(sessionId: string | undefined): string | undefined {
    if (!sessionId)
      return undefined
    const agent = this.ctx.get('agents')?.get(sessionId as SessionId)
    return agent?.session.header.cwd ?? undefined
  }

  private async resolveExecutable(kernelId: KernelId, signal?: AbortSignal): Promise<ResolvedExecutable> {
    const detected = await this.discovery.recheckAuth(kernelId, signal)
    if (!detected.installed || !detected.executable)
      throw new Error(`${KERNEL_META[kernelId].name} CLI is not installed.`)
    if (detected.auth === 'missing')
      throw new Error(`${KERNEL_META[kernelId].name} is not signed in.`)
    if (detected.auth !== 'ok')
      throw new Error(`Could not verify the ${KERNEL_META[kernelId].name} sign-in state.`)
    return detected.executable
  }

  private async runOneShot(kernelId: KernelId, request: { readonly prompt: string, readonly cwd: string, readonly resumeId?: string, readonly systemPrompt?: string, readonly permissionMode?: PermissionMode, readonly approvalPolicy?: ApprovalPolicy, readonly signal?: AbortSignal }): Promise<string> {
    const signal = request.signal ?? new AbortController().signal
    const executable = await this.resolveExecutable(kernelId, signal)
    const permissionMode = request.permissionMode ?? 'read-only'
    const approvalPolicy = request.approvalPolicy ?? 'never'
    const session = await driverFor(kernelId).openSession(executable, {
      cwd: request.cwd,
      ...(request.resumeId ? { resumeId: request.resumeId } : {}),
      permissionMode,
      approvalPolicy,
      signal,
      ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
    })
    let text = ''
    let errorMessage: string | undefined
    try {
      await session.runTurn({
        blocks: [{ type: 'text', text: request.prompt }],
        ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
        cwd: request.cwd,
        permissionMode,
        approvalPolicy,
        signal,
      }, (event) => {
        if (event.type === 'text') {
          text += event.text
        }
        else if (event.type === 'error') {
          errorMessage = event.message
        }
        else if (event.type === 'permission') {
          const reject = event.options.find(option => option.kind === 'reject_once' || option.kind === 'reject_always')
          event.reply(reject?.optionId ?? null)
        }
      })
    }
    finally {
      await session.close().catch(() => {})
    }
    if (errorMessage)
      throw new Error(errorMessage)
    return text
  }

  async askKernel(request: ThirdKernelAskRequest): Promise<string> {
    const signal = request.signal ?? new AbortController().signal
    const kernelId = this.resolveKernelId(request.sessionId, request.kernelId)
    const cwd = request.cwd ?? this.sessionCwd(request.sessionId) ?? process.cwd()
    return await this.runOneShot(kernelId, {
      prompt: request.prompt,
      cwd,
      ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
      signal,
    })
  }

  async noteKernel(request: ThirdKernelNoteRequest): Promise<string> {
    const signal = request.signal ?? new AbortController().signal
    const kernelId = this.resolveKernelId(request.sessionId, request.kernelId)
    const record = this.sessionStore.get(request.sessionId, kernelId)
    const cwd = record?.cwd ?? this.sessionCwd(request.sessionId) ?? process.cwd()
    const permissionMode = resolveSessionPermissionMode(this.ctx, request.sessionId)
    const approvalPolicy = resolveSessionApprovalPolicy(this.ctx, request.sessionId)
    await this.adapter.closeSession(request.sessionId)
    return await this.runOneShot(kernelId, {
      prompt: request.prompt,
      cwd,
      ...(record?.cliSessionId ? { resumeId: record.cliSessionId } : {}),
      ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
      permissionMode,
      approvalPolicy,
      signal,
    })
  }

  async compactKernel(request: ThirdKernelCompactRequest): Promise<boolean> {
    const signal = request.signal ?? new AbortController().signal
    const kernelId = this.resolveKernelId(request.sessionId, request.kernelId)
    const record = this.sessionStore.get(request.sessionId, kernelId)
    const cwd = record?.cwd ?? this.sessionCwd(request.sessionId) ?? process.cwd()
    await this.adapter.closeSession(request.sessionId)
    const executable = await this.resolveExecutable(kernelId, signal)
    const session = await driverFor(kernelId).openSession(executable, {
      cwd,
      ...(record?.cliSessionId ? { resumeId: record.cliSessionId } : {}),
      permissionMode: 'read-only',
      approvalPolicy: 'never',
      signal,
    })
    try {
      if (typeof session.compact !== 'function')
        return false
      const compacted = await session.compact(signal)
      if (compacted)
        recordCompaction(this.sessionStore, request.sessionId, kernelId)
      return compacted
    }
    finally {
      await session.close().catch(() => {})
    }
  }

  async startup(): Promise<void> {
    await this.detectAll({ refresh: true })
    for (const id of KERNEL_IDS)
      await this.syncTerminal(id)
  }

  private syncTerminal(id: KernelId, removed = false): Promise<void> {
    const signal = this.lifetime.signal
    this.terminalWork = this.terminalWork.then(async () => {
      if (signal.aborted)
        return
      if (removed)
        disableTerminal(id)
      const executable = this.detected.get(id)?.executable
      if (executable && canEnableTerminal(id, executable) && !terminalAvailable(id, executable))
        await enableTerminal(id, executable, signal)
    }).catch((error) => {
      if (!signal.aborted)
        this.ctx.logger?.warn?.(`[${PLUGIN_ID}] Could not configure the ${id} terminal command`, error)
    })
    return this.terminalWork
  }

  async detectAll(opts: DetectRequest = {}): Promise<KernelStatus[]> {
    const ids = opts.kernelIds && opts.kernelIds.length > 0 ? opts.kernelIds : KERNEL_IDS
    const signal = this.lifetime.signal
    const results = opts.authOnly
      ? await Promise.all(ids.map(id => this.discovery.recheckAuth(id, signal)))
      : await this.discovery.detect(ids, { refresh: opts.refresh, signal })
    signal.throwIfAborted()
    for (const item of results) {
      const previous = this.detected.get(item.id)
      this.detected.set(item.id, item)
      if (previous?.installed && (!item.installed || (previous.auth !== 'missing' && item.auth === 'missing'))) {
        this.modelCache.delete(item.id)
        this.modelsLoaded.delete(item.id)
        await this.adapter.closeKernel(item.id)
        if (this.registeredRoutes.includes(providerFromKernelId(item.id)))
          this.ctx.emit('llm/models-updated', providerFromKernelId(item.id))
      }
    }

    this.syncAdapterRoutes()

    for (const item of results) {
      if (item.installed && item.auth !== 'missing' && !this.modelsLoaded.has(item.id))
        void this.probeModels(item.id).catch(() => {})
    }

    return this.snapshotAll()
  }

  async refreshKernel(kernelId: KernelId, opts: { probeModels?: boolean } = {}): Promise<KernelStatus> {
    const item = await this.discovery.detectOne(kernelId, {
      refresh: true,
      signal: this.lifetime.signal,
    })
    this.detected.set(kernelId, item)
    this.syncAdapterRoutes()
    if (opts.probeModels && item.installed && item.auth !== 'missing')
      await this.probeModels(kernelId).catch(() => {})
    return this.snapshotOne(kernelId)
  }

  async probeModels(kernelId: KernelId, signal?: AbortSignal): Promise<readonly KernelModelOption[]> {
    const existing = this.inflightProbes.get(kernelId)
    if (existing)
      return await existing

    const run = (async () => {
      const item = this.detected.get(kernelId) ?? await this.discovery.detectOne(kernelId, { signal })
      this.detected.set(kernelId, item)
      if (!item.installed || !item.executable) {
        this.setModels(kernelId, [])
        return []
      }
      const scoped = signal
        ? AbortSignal.any([signal, this.lifetime.signal])
        : this.lifetime.signal
      const driver = driverFor(kernelId)
      const models = await driver.listModels(item.executable, {
        cwd: process.cwd(),
        signal: scoped,
      })
      if (this.detected.get(kernelId)?.auth === 'missing')
        return []
      this.setModels(kernelId, models)
      return models
    })().finally(() => {
      this.inflightProbes.delete(kernelId)
    })

    this.inflightProbes.set(kernelId, run)
    return await run
  }

  snapshotOne(kernelId: KernelId): KernelStatus {
    const meta = KERNEL_META[kernelId]
    const info = this.detected.get(kernelId)
    const installJob = this.installer.status(kernelId)
    const loginJob = this.auth.status(kernelId)
    return {
      id: kernelId,
      name: meta.name,
      provider: meta.provider,
      command: meta.command,
      installed: info?.installed ?? false,
      ...(info?.executable?.displayPath ? { executablePath: info.executable.displayPath } : {}),
      ...(info?.version ? { version: info.version } : {}),
      auth: info?.auth ?? 'unknown',
      ...(info?.authDetail ? { authDetail: info.authDetail } : {}),
      models: this.modelCache.get(kernelId) ?? [],
      modelsLoaded: this.modelsLoaded.has(kernelId),
      install: installSpecFor(kernelId),
      ...(installJob.stage !== 'idle' ? { installJob } : {}),
      ...(info?.installed && loginJob.state !== 'idle' && !(loginJob.state === 'completed' && info.auth !== 'ok') ? { loginJob } : {}),
      ...(info?.hint ? { hint: info.hint } : {}),
    }
  }

  snapshotAll(): KernelStatus[] {
    return KERNEL_IDS.map(id => this.snapshotOne(id))
  }

  async handleInstall(req: InstallRequest): Promise<InstallResponse> {
    const { action, kernelId } = req
    const signal = this.lifetime.signal
    if (action === 'check') {
      const update = await this.installer.checkUpdate(kernelId, signal)
      return { job: this.installer.status(kernelId), kernel: this.snapshotOne(kernelId), update }
    }
    let job
    if (action === 'start' || action === 'upgrade' || action === 'uninstall') {
      const login = this.auth.status(kernelId)
      if (login.state === 'starting' || login.state === 'waiting' || login.state === 'submitting')
        throw new Error('Finish or cancel sign-in first.')
      job = this.installer.start(kernelId, action === 'start' ? 'install' : action, req.expectedPath)
    }
    else if (req.action === 'cancel') {
      job = await this.installer.cancel(req.kernelId)
    }
    else {
      job = this.installer.status(req.kernelId)
    }
    return { job, kernel: this.snapshotOne(req.kernelId) }
  }

  async handleAuth(req: AuthRequest): Promise<AuthResponse> {
    let job
    if (req.action === 'login') {
      job = await this.auth.start(req.kernelId, { force: req.force, method: req.method })
    }
    else if (req.action === 'allow-chatgpt-login') {
      if (req.kernelId !== 'codex')
        throw new Error('Only Codex supports enabling ChatGPT login.')
      job = await this.auth.allowChatGptLogin(req.kernelId)
    }
    else if (req.action === 'submit') {
      if (!req.loginId || !req.code)
        throw new Error('loginId and code are required to submit an authorization code.')
      job = await this.auth.submit(req.kernelId, req.loginId, req.code)
    }
    else if (req.action === 'cancel') {
      job = await this.auth.cancel(req.kernelId, req.loginId)
    }
    else if (req.action === 'logout') {
      await this.auth.logout(req.kernelId)
      job = this.auth.status(req.kernelId)
    }
    else {
      job = this.auth.status(req.kernelId)
      if (job.state === 'idle')
        await this.refreshKernel(req.kernelId)
    }
    return { job, kernel: this.snapshotOne(req.kernelId) }
  }

  async selectKernelOnSession(req: SelectKernelRequest): Promise<SelectKernelResponse> {
    const agents = this.ctx.get('agents')
    const sessions = this.ctx.get('sessions')
    const controller = this.ctx.get('sessionController')
    const defaultModel = this.ctx.get('agentDefaultModel')

    let agent: Agent | undefined = agents?.get(req.sessionId as SessionId)
    if (!agent && controller && typeof controller.resolveAgent === 'function') {
      const resolved = await controller.resolveAgent(req.sessionId as SessionId).catch(() => undefined) as unknown
      if (resolved && typeof resolved === 'object' && 'agent' in resolved)
        agent = (resolved as { agent?: Agent }).agent
      else if (resolved && typeof resolved === 'object' && 'model' in resolved)
        agent = resolved as Agent
    }

    const current = agent?.model.current?.()
    const native = current && !kernelIdFromProvider(current.provider) ? current : undefined
    let selection: ModelSelection
    if (req.kernelId === null) {
      const previous = native ?? (agent && this.previousModels.get(agent))
      const header = agent?.session.requestHeader?.()?.config
      const fallback: ModelSelection | undefined = previous ?? (header && !kernelIdFromProvider(header.provider) ? header : defaultModel?.currentSelection())
      if (!fallback || kernelIdFromProvider(fallback.provider))
        throw new Error('没有可恢复的 DSH 模型，请在输入框下方选择原生模型。')
      selection = { provider: fallback.provider, model: fallback.model, ...(fallback.reasoningEffort ? { reasoningEffort: fallback.reasoningEffort } : {}) }
    }
    else {
      const provider = providerFromKernelId(req.kernelId)
      await this.detectAll({ kernelIds: [req.kernelId], authOnly: true })
      const detected = this.snapshotOne(req.kernelId)
      if (!detected.installed)
        throw new Error(`${KERNEL_META[req.kernelId].name} CLI is not installed yet.`)
      if (detected.auth === 'missing')
        throw new Error(`${KERNEL_META[req.kernelId].name} 未登录，请先在插件设置中登录。`)
      const reasoningEffort = req.reasoningEffort?.trim() as ReasoningEffortId | undefined
      selection = { provider, model: req.model?.trim() || DEFAULT_MODEL_ID, ...(reasoningEffort ? { reasoningEffort } : {}) }
    }

    if (agent && typeof agent.model?.select === 'function') {
      agent.model.select(selection)
      if (req.kernelId === null)
        this.previousModels.delete(agent)
      else if (native)
        this.previousModels.set(agent, native)
      if (sessions && typeof sessions.flush === 'function')
        await sessions.flush(agent.session)
      return { ok: true, ...selection }
    }

    if (controller && typeof controller.selectModel === 'function') {
      const savedDefault = defaultModel?.currentSelection()
      try {
        await controller.selectModel({ sessionId: req.sessionId as SessionId, ...selection })
      }
      finally {
        if (savedDefault && defaultModel && typeof defaultModel.saveSelection === 'function')
          await Promise.resolve(defaultModel.saveSelection(savedDefault)).catch(() => {})
      }
      return { ok: true, ...selection }
    }

    throw new Error(`Session "${req.sessionId}" is not available for model selection.`)
  }

  syncAdapterRoutes(): void {
    if (this.disposed)
      return
    const nextRoutes = KERNEL_IDS
      .filter(id => this.detected.get(id)?.installed === true)
      .map(id => providerFromKernelId(id))

    const same = nextRoutes.length === this.registeredRoutes.length
      && nextRoutes.every((route, idx) => route === this.registeredRoutes[idx])
    if (same)
      return

    if (!this.adapterHandle) {
      if (nextRoutes.length === 0)
        return
      this.adapterHandle = this.ctx.llm.registerAdapter(nextRoutes, this.adapter)
      this.registeredRoutes = nextRoutes
      return
    }

    this.adapterHandle.replace(nextRoutes)
    this.registeredRoutes = nextRoutes
  }

  async dispose(): Promise<void> {
    if (this.disposed)
      return
    this.disposed = true
    this.lifetime.abort()
    if (this.adapterHandle) {
      try {
        this.adapterHandle()
      }
      catch {}
      this.adapterHandle = undefined
      this.registeredRoutes = []
    }
    await Promise.all([
      this.terminalWork,
      this.installer.dispose(),
      this.auth.dispose(),
      this.adapter.dispose(),
    ])
    for (const dispose of this.activityToolDisposers.values()) {
      try {
        dispose()
      }
      catch {}
    }
    this.activityToolDisposers.clear()
    this.activityCalls.failAll(new Error('Local kernel plugin disposed.'))
  }

  isDisposed(): boolean {
    return this.disposed
  }

  private setModels(kernelId: KernelId, models: readonly KernelModelOption[]): void {
    this.modelCache.set(kernelId, models)
    this.modelsLoaded.add(kernelId)
    const provider = providerFromKernelId(kernelId)
    if (this.registeredRoutes.includes(provider)) {
      try {
        this.ctx.emit('llm/models-updated', provider)
      }
      catch {}
    }
  }
}

/**
 * The CLI condensed its own thread: the usage sample is stale until it reports
 * again, and the Session's compaction count moves with it.
 */
export function recordCompaction(store: KernelSessionStore, sessionId: string, kernelId: KernelId): void {
  const current = store.get(sessionId, kernelId)
  store.patch(sessionId, kernelId, {
    context: { ...(current?.context ?? {}), stale: true },
    compactions: (current?.compactions ?? 0) + 1,
  })
}

export interface KernelHostHandle {
  readonly ctx: Context
  hostApi: () => ThirdKernelHostApi
  startup: () => Promise<void>
  detectAll: (opts?: DetectRequest) => Promise<KernelStatus[]>
  refreshKernel: (kernelId: KernelId, opts?: { probeModels?: boolean }) => Promise<KernelStatus>
  handleInstall: (req: InstallRequest) => Promise<InstallResponse>
  handleAuth: (req: AuthRequest) => Promise<AuthResponse>
  selectKernelOnSession: (req: SelectKernelRequest) => Promise<SelectKernelResponse>
  closeSession: (sessionId: string) => Promise<void>
  syncActivityTools: (agent?: Agent) => void
  releaseAgent: (agent: Agent) => void
  isDisposed: () => boolean
  dispose: () => Promise<void>
}

// One entry per live plugin effect. The module no longer holds a single
// replaceable runtime: each effect owns its handle, and HTTP route handlers
// (which cannot carry a Context) resolve the most recently started live one.
const instances: KernelRuntime[] = []

function currentRuntime(): KernelRuntime {
  for (let i = instances.length - 1; i >= 0; i--) {
    const instance = instances[i]
    if (!instance.isDisposed())
      return instance
  }
  throw new Error('The third-kernel service is not active.')
}

function removeInstance(runtime: KernelRuntime): void {
  const index = instances.indexOf(runtime)
  if (index >= 0)
    instances.splice(index, 1)
}

function handleFor(runtime: KernelRuntime): KernelHostHandle {
  return {
    ctx: runtime.ctx,
    hostApi: () => runtime.hostApi(),
    startup: () => runtime.startup(),
    detectAll: (opts = {}) => runtime.detectAll(opts),
    refreshKernel: (kernelId, opts = {}) => runtime.refreshKernel(kernelId, opts),
    handleInstall: req => runtime.handleInstall(req),
    handleAuth: req => runtime.handleAuth(req),
    selectKernelOnSession: req => runtime.selectKernelOnSession(req),
    closeSession: async (sessionId) => {
      await runtime.adapter.closeSession(sessionId)
      runtime.activityCalls.failSession(sessionId, new Error('Local kernel session closed.'))
    },
    syncActivityTools: agent => runtime.syncActivityTools(agent),
    releaseAgent: agent => runtime.releaseAgent(agent),
    isDisposed: () => runtime.isDisposed(),
    dispose: async () => {
      removeInstance(runtime)
      await runtime.dispose()
    },
  }
}

export const kernel = defineService({
  /** Create the host service owned by one plugin effect. */
  create(ctx: Context, config: HostConfig = {}): KernelHostHandle {
    for (let i = instances.length - 1; i >= 0; i--) {
      const previous = instances[i]
      if (previous.ctx !== ctx)
        continue
      // Config reload: stop the old owner before the new one starts.
      instances.splice(i, 1)
      void previous.dispose()
    }
    const runtime = new KernelRuntime(ctx, config)
    instances.push(runtime)
    return handleFor(runtime)
  },
  hostApi(): ThirdKernelHostApi { return currentRuntime().hostApi() },
  startup(): Promise<void> { return currentRuntime().startup() },
  detectAll(opts: DetectRequest = {}): Promise<KernelStatus[]> { return currentRuntime().detectAll(opts) },
  refreshKernel(kernelId: KernelId, opts: { probeModels?: boolean } = {}): Promise<KernelStatus> { return currentRuntime().refreshKernel(kernelId, opts) },
  handleInstall(req: InstallRequest): Promise<InstallResponse> { return currentRuntime().handleInstall(req) },
  handleAuth(req: AuthRequest): Promise<AuthResponse> { return currentRuntime().handleAuth(req) },
  selectKernelOnSession(req: SelectKernelRequest): Promise<SelectKernelResponse> { return currentRuntime().selectKernelOnSession(req) },
  closeSession(sessionId: string): Promise<void> { return currentRuntime().adapter.closeSession(sessionId) },
})
