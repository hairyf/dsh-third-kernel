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
} from '../shared/types'
import type { DetectedKernel, DiscoveryOptions } from './discovery'
import process from 'node:process'
import { DEFAULT_MODEL_ID, KERNEL_IDS, KERNEL_META, kernelIdFromProvider, PLUGIN_ID, providerFromKernelId } from '../shared/constants'
import { defaultCwd, LocalKernelAdapter } from './adapter'
import { KernelAuthManager } from './auth'
import { installSpecFor, KernelDiscovery } from './discovery'
import { driverFor } from './drivers'
import { globalNpmPrefix, KernelInstaller } from './installer'
import { resolveSessionApprovalPolicy, resolveSessionPermissionMode } from './permissions'
import { canEnableTerminal, disableTerminal, enableTerminal, terminalAvailable } from './utils/terminal'

export interface HostConfig {
  /** Skip background startup detection (useful in deterministic tests). */
  disableStartupProbe?: boolean
  /** Override discovery options (primarily for tests). */
  discovery?: DiscoveryOptions
  /** Override opening the sign-in URL in the system browser (primarily for tests). */
  openBrowser?: (url: string) => void | Promise<void>
}

export class KernelHostService {
  readonly ctx: Context
  readonly discovery: KernelDiscovery
  readonly installer: KernelInstaller
  readonly auth: KernelAuthManager
  readonly adapter: LocalKernelAdapter

  private readonly previousModels = new WeakMap<Agent, ModelSelection>()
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
    })
  }

  async startup(): Promise<void> {
    await this.detectAll({ refresh: true })
    for (const id of KERNEL_IDS)
      await this.syncTerminal(id)
  }

  // All launchers share one user PATH entry. Serialize publication with removal.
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

    // Trigger background model probes for installed & signed-in kernels without blocking the HTTP response.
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
      // Poll the in-flight challenge without spawning more CLI processes.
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
      // The native selector may have changed the global default to another CLI.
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
        // Restore global default if selectModel mutated it.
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
      // DSH LlmRuntime.registerAdapter rejects an empty initial provider array.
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
