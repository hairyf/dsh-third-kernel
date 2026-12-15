import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AdapterRegistrationHandle, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {
  AuthRequest,
  AuthResponse,
  InstallRequest,
  InstallResponse,
  KernelId,
  KernelModelOption,
  KernelStatus,
  SelectKernelRequest,
  SelectKernelResponse,
} from '../shared/types'
import type { DetectedKernel, DiscoveryOptions } from './discovery'
import type { PermissionMode } from './drivers'
import process from 'node:process'
import { DEFAULT_MODEL_ID, KERNEL_IDS, KERNEL_META, kernelIdFromProvider, providerFromKernelId } from '../shared/constants'
import { defaultCwd, LocalKernelAdapter } from './adapter'
import { KernelAuthManager } from './auth'
import { installSpecFor, KernelDiscovery } from './discovery'
import { driverFor } from './drivers'
import { globalNpmPrefix, KernelInstaller } from './installer'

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
  private disposed = false

  constructor(ctx: Context, config: HostConfig = {}) {
    this.ctx = ctx
    this.discovery = new KernelDiscovery({ npmPrefix: () => globalNpmPrefix(this.lifetime.signal), ...config.discovery })

    this.installer = new KernelInstaller({
      discovery: this.discovery,
      onInstalled: async (kernelId) => {
        await this.detectAll({ kernelIds: [kernelId] })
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
      resolvePermissionMode: (_sessionId): PermissionMode => 'workspace-write',
      requestApproval: async ({ sessionId, title, detail, signal }) => {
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
          return outcome === 'allowed-once'
        }
        catch {
          return false
        }
      },
    })
  }

  async detectAll(opts: { kernelIds?: readonly KernelId[], refresh?: boolean } = {}): Promise<KernelStatus[]> {
    const ids = opts.kernelIds && opts.kernelIds.length > 0 ? opts.kernelIds : KERNEL_IDS
    const results = await this.discovery.detect(ids, {
      refresh: opts.refresh,
      signal: this.lifetime.signal,
    })
    for (const item of results)
      this.detected.set(item.id, item)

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
      ...(loginJob.state !== 'idle' ? { loginJob } : {}),
      ...(info?.hint ? { hint: info.hint } : {}),
    }
  }

  snapshotAll(): KernelStatus[] {
    return KERNEL_IDS.map(id => this.snapshotOne(id))
  }

  async handleInstall(req: InstallRequest): Promise<InstallResponse> {
    let job
    if (req.action === 'start')
      job = this.installer.start(req.kernelId)
    else if (req.action === 'cancel')
      job = await this.installer.cancel(req.kernelId)
    else
      job = this.installer.status(req.kernelId)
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
      if (!this.registeredRoutes.includes(provider)) {
        await this.refreshKernel(req.kernelId)
        if (!this.registeredRoutes.includes(provider))
          throw new Error(`${KERNEL_META[req.kernelId].name} CLI is not installed yet.`)
      }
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
