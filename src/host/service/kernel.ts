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
import type { LocalKernelAdapterDeps } from '../adapter'
import type { DetectedKernel, ResolvedExecutable } from '../discovery'
import type { KernelDriverSession } from '../drivers'
import type { McpToolSchema } from '../mcp/server'
import type { HostConfig, ThirdKernelAskRequest, ThirdKernelCompactRequest, ThirdKernelHostApi, ThirdKernelNoteRequest } from './kernel.types'
import process from 'node:process'
import { canUseKernel, DEFAULT_MODEL_ID, KERNEL_IDS, KERNEL_META, kernelIdFromProvider, PLUGIN_ID, providerFromKernelId } from '../../shared/constants'
import { KernelActivityCalls } from '../activity-calls'
import { kernelActivityTool } from '../activity-tool'
import { defaultCwd, LocalKernelAdapter } from '../adapter'
import { KernelAuthManager } from '../auth'
import { parseContextWindowOverrides } from '../context-window'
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
  private readonly contextWindowOverrides: ReadonlyMap<string, number>
  private readonly detected = new Map<KernelId, DetectedKernel>()
  private readonly modelCache = new Map<KernelId, readonly KernelModelOption[]>()
  private readonly modelsLoaded = new Set<KernelId>()
  private readonly changingIdentity = new Set<KernelId>()
  private readonly pendingDetections = new Map<KernelId, Promise<boolean>>()
  private readonly inflightProbes = new Map<KernelId, { controller: AbortController, promise: Promise<readonly KernelModelOption[]> }>()
  private adapterHandle?: AdapterRegistrationHandle
  private registeredRoutes: string[] = []
  private readonly lifetime = new AbortController()
  private terminalWork = Promise.resolve()
  private disposed = false

  constructor(ctx: Context, config: HostConfig = {}, resolveRequestSession?: LocalKernelAdapterDeps['resolveRequestSession']) {
    this.ctx = ctx
    this.mcpToolAllowlist = [...(config.mcpToolAllowlist ?? ['ask_user_question'])]
    this.contextWindowOverrides = parseContextWindowOverrides(
      config.contextWindowOverrides,
      message => this.ctx.logger?.warn?.(`[${PLUGIN_ID}] ${message}`),
    )
    this.sessionStore = new KernelSessionStore({
      ...(config.sessionStorePath ? { filePath: config.sessionStorePath } : {}),
      disabled: config.disableSessionPersistence === true,
      onError: error => this.ctx.logger?.warn?.(`[${PLUGIN_ID}] CLI session state could not be saved`, error),
    })
    this.discovery = new KernelDiscovery({ npmPrefix: () => globalNpmPrefix(this.lifetime.signal), ...config.discovery })

    this.installer = new KernelInstaller({
      discovery: this.discovery,
      onBeforeChange: async (kernelId) => {
        const probe = this.invalidateKernel(kernelId)
        await this.adapter.closeKernel(kernelId)
        await probe?.catch(() => {})
      },
      onChangeFailed: async (kernelId) => {
        if (this.disposed)
          return
        this.invalidateKernel(kernelId)
        await this.detectKernel(kernelId, { refresh: true })
      },
      onInstalled: async (kernelId) => {
        this.invalidateKernel(kernelId)
        await this.detectAll({ kernelIds: [kernelId] })
        await this.syncTerminal(kernelId, this.installer.status(kernelId).operation === 'uninstall')
      },
    })

    this.auth = new KernelAuthManager({
      discovery: this.discovery,
      ...(config.openBrowser ? { openBrowser: config.openBrowser } : {}),
      onAuthChanged: async (kernelId) => {
        this.changingIdentity.add(kernelId)
        this.invalidateKernel(kernelId)
        try {
          await this.adapter.closeKernel(kernelId)
          await this.detectKernel(kernelId, { refresh: true })
        }
        finally {
          this.changingIdentity.delete(kernelId)
        }
        void this.probeModels(kernelId).catch(() => {})
      },
    })

    this.adapter = new LocalKernelAdapter({
      discovery: this.discovery,
      resolveRequestSession,
      getModels: kernelId => this.modelCache.get(kernelId) ?? [],
      probeModels: (kernelId, signal) => this.probeModels(kernelId, signal),
      onAuthChecked: item => this.recordRequestAuth(item),
      onModelsDiscovered: (kernelId, models, update) => {
        if (update?.partial) {
          // A session-local effort update is not a replacement catalog.
          const current = this.modelCache.get(kernelId)
          const selected = models.find(item => item.id === update.modelId)
          if (current?.length) {
            if (selected?.reasoningEfforts?.length && current.some(item => item.id === selected.id)) {
              this.setModels(kernelId, current.map(item => item.id !== selected.id
                ? item
                : {
                    ...item,
                    reasoningEfforts: selected.reasoningEfforts,
                    defaultReasoningEffort: selected.defaultReasoningEffort,
                  }))
            }
            return
          }
          if (models.length && !this.inflightProbes.has(kernelId))
            this.setModels(kernelId, models)
          return
        }
        this.cancelModelProbe(kernelId)
        this.setModels(kernelId, models)
      },
      resolveCwd: sessionId => this.sessionCwd(sessionId) ?? defaultCwd(),
      resolvePermissionMode: sessionId => resolveSessionPermissionMode(this.ctx, sessionId),
      resolveApprovalPolicy: sessionId => resolveSessionApprovalPolicy(this.ctx, sessionId),
      contextWindowOverrides: this.contextWindowOverrides,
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
      hasPendingSteer: sessionId => this.ctx.get('agents')?.get(sessionId as SessionId)?.inbox?.nextStep?.some(message => message.source?.kind === 'user') === true,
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
    if (!agent)
      return undefined
    const directory = this.ctx.get('workingDirectory') as { get?: (session: Agent['session']) => string | undefined } | undefined
    return directory?.get?.(agent.session) ?? agent.session.header.cwd
  }

  private async resolveExecutable(kernelId: KernelId, signal?: AbortSignal): Promise<ResolvedExecutable> {
    const detected = await this.discovery.recheckAuth(kernelId, signal)
    this.recordRequestAuth(detected)
    if (!detected.installed || !detected.executable)
      throw new Error(`${KERNEL_META[kernelId].name} CLI is not installed.`)
    if (detected.auth === 'missing')
      throw new Error(`${KERNEL_META[kernelId].name} is not signed in.`)
    if (!canUseKernel(detected)) {
      if (detected.authError === 'network')
        throw new Error(`Cannot reach ${KERNEL_META[kernelId].name}. Check your network or proxy settings and retry.`)
      throw new Error(`Could not verify the ${KERNEL_META[kernelId].name} sign-in state.`)
    }
    return detected.executable
  }

  private async withMaintenanceSession<T>(
    kernelId: KernelId,
    sessionId: string | undefined,
    options: { cwd?: string, systemPrompt?: string, signal?: AbortSignal },
    work: (session: KernelDriverSession, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return this.adapter.withMaintenance(sessionId, kernelId, options.signal, async (signal, resumeId, boundCwd) => {
      const cwd = boundCwd ?? options.cwd ?? this.sessionCwd(sessionId) ?? process.cwd()
      const executable = await this.resolveExecutable(kernelId, signal)
      signal.throwIfAborted()
      const session = await driverFor(kernelId).openSession(executable, {
        cwd,
        ...(resumeId ? { resumeId, resumeOnly: true } : { ephemeral: true }),
        permissionMode: 'read-only',
        approvalPolicy: 'never',
        signal,
        ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
      })
      // A normal stream can recover with replay, but an empty replacement
      // thread cannot summarize or compact the conversation we were asked for.
      const validate = (): void => {
        signal.throwIfAborted()
        if (resumeId && (session.resumed !== true || session.id !== resumeId || session.idConfirmed === false))
          throw Object.assign(new Error('The saved local kernel session could not be resumed for maintenance.'), { code: 'LOCAL_AGENT_SESSION_LOST' })
      }
      try {
        validate()
        const result = await work(session, signal)
        validate()
        return result
      }
      finally {
        await session.close().catch(() => {})
      }
    })
  }

  private async runOneShot(kernelId: KernelId, sessionId: string | undefined, request: ThirdKernelAskRequest): Promise<string> {
    return this.withMaintenanceSession(kernelId, sessionId, request, async (session, signal) => {
      let text = ''
      let errorMessage: string | undefined
      await session.runTurn({
        blocks: [{ type: 'text', text: request.prompt }],
        ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
        cwd: session.cwd,
        permissionMode: 'read-only',
        approvalPolicy: 'never',
        signal,
      }, (event) => {
        if (event.type === 'text') {
          text += event.text
        }
        else if (event.type === 'error') {
          errorMessage = event.message
        }
        else if (event.type === 'permission') {
          const reject = event.options.find(option => option.kind === 'reject_once')
          event.reply(reject?.optionId ?? null)
        }
        else if (event.type === 'question') {
          event.reply(null)
        }
      })
      if (errorMessage)
        throw new Error(errorMessage)
      return text
    })
  }

  async askKernel(request: ThirdKernelAskRequest): Promise<string> {
    const kernelId = this.resolveKernelId(request.sessionId, request.kernelId)
    const cwd = request.cwd ?? this.sessionCwd(request.sessionId) ?? process.cwd()
    return this.runOneShot(kernelId, undefined, { ...request, cwd })
  }

  async noteKernel(request: ThirdKernelNoteRequest): Promise<string> {
    const kernelId = this.resolveKernelId(request.sessionId, request.kernelId)
    return this.runOneShot(kernelId, request.sessionId, request)
  }

  async compactKernel(request: ThirdKernelCompactRequest): Promise<boolean> {
    const kernelId = this.resolveKernelId(request.sessionId, request.kernelId)
    const compacted = await this.withMaintenanceSession(kernelId, request.sessionId, request, async (session, signal) => {
      return session.compact ? session.compact(signal) : false
    })
    if (compacted)
      recordCompaction(this.sessionStore, request.sessionId, kernelId)
    return compacted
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

  private cancelModelProbe(id: KernelId): Promise<readonly KernelModelOption[]> | undefined {
    const active = this.inflightProbes.get(id)
    this.inflightProbes.delete(id)
    active?.controller.abort()
    return active?.promise
  }

  private invalidateKernel(id: KernelId): Promise<readonly KernelModelOption[]> | undefined {
    this.pendingDetections.delete(id)
    this.modelCache.delete(id)
    this.modelsLoaded.delete(id)
    return this.cancelModelProbe(id)
  }

  private recordRequestAuth(item: DetectedKernel): void {
    const id = item.id
    if (this.disposed || this.changingIdentity.has(id) || this.discovery.current(id) !== item)
      return
    const previous = this.detected.get(id)
    if (!previous?.installed || !item.installed || previous.executable?.displayPath !== item.executable?.displayPath || previous.version !== item.version)
      return
    this.detected.set(id, item)
    if ((item.auth === 'missing' && previous.auth !== 'missing') || previous.authViaProvider !== item.authViaProvider) {
      this.cancelModelProbe(id)
      this.modelCache.delete(id)
      this.modelsLoaded.delete(id)
      if (this.registeredRoutes.includes(providerFromKernelId(id)))
        this.ctx.emit('llm/models-updated', providerFromKernelId(id))
    }
  }

  private detectKernel(id: KernelId, opts: DetectRequest): Promise<boolean> {
    // A polling read must not supersede a fresh CLI status/version probe.
    const pending = this.pendingDetections.get(id)
    if (pending && !opts.refresh && !opts.authOnly)
      return pending

    const signal = this.lifetime.signal
    const detection = opts.authOnly
      ? this.discovery.recheckAuth(id, signal)
      : this.discovery.detectOne(id, { refresh: opts.refresh, signal })
    const run: Promise<boolean> = detection.then(async (item) => {
      signal.throwIfAborted()
      if (this.pendingDetections.get(id) !== run)
        return false
      const previous = this.detected.get(id)
      this.detected.set(id, item)
      const changedCli = !item.installed || previous?.executable?.displayPath !== item.executable?.displayPath || previous?.version !== item.version
      const loggedOut = item.auth === 'missing' && previous?.auth !== 'missing'
      if (previous?.installed && (changedCli || loggedOut || previous.authViaProvider !== item.authViaProvider)) {
        this.cancelModelProbe(id)
        this.modelCache.delete(id)
        this.modelsLoaded.delete(id)
        if (changedCli || loggedOut || canUseKernel(item))
          await this.adapter.closeKernel(id)
        signal.throwIfAborted()
        if (this.pendingDetections.get(id) !== run)
          return false
        if (this.registeredRoutes.includes(providerFromKernelId(id)))
          this.ctx.emit('llm/models-updated', providerFromKernelId(id))
      }
      this.syncAdapterRoutes()
      return true
    }).finally(() => {
      if (this.pendingDetections.get(id) === run)
        this.pendingDetections.delete(id)
    })
    this.pendingDetections.set(id, run)
    return run
  }

  async detectAll(opts: DetectRequest = {}): Promise<KernelStatus[]> {
    const ids = opts.kernelIds && opts.kernelIds.length > 0 ? opts.kernelIds : KERNEL_IDS
    await Promise.all(ids.map(async (id) => {
      if (await this.detectKernel(id, opts) && !this.modelsLoaded.has(id))
        void this.probeModels(id).catch(() => {})
    }))
    return this.snapshotAll()
  }

  async refreshKernel(kernelId: KernelId, opts: { probeModels?: boolean } = {}): Promise<KernelStatus> {
    if (await this.detectKernel(kernelId, { refresh: true }) && opts.probeModels) {
      this.cancelModelProbe(kernelId)
      await this.probeModels(kernelId).catch(() => {})
    }
    return this.snapshotOne(kernelId)
  }

  private canPublishModels(id: KernelId): boolean {
    const item = this.detected.get(id)
    if (this.disposed || this.changingIdentity.has(id) || !item?.installed || !canUseKernel(item))
      return false
    // Verification happens after file replacement. Before that moment even
    // a fresh poll could pick up the outgoing executable and restart a probe.
    const { stage } = this.installer.status(id)
    return ['idle', 'verifying', 'complete', 'cancelled', 'failed'].includes(stage)
  }

  async probeModels(kernelId: KernelId, signal?: AbortSignal): Promise<readonly KernelModelOption[]> {
    // Only a published detection may launch a model probe. In particular, an
    // adapter request for a retired route cannot resurrect its previous CLI.
    const item = this.detected.get(kernelId)
    if (!item?.executable || !this.canPublishModels(kernelId))
      return []
    signal?.throwIfAborted()
    const existing = this.inflightProbes.get(kernelId)
    if (existing)
      return await existing.promise

    const controller = new AbortController()
    const scoped = AbortSignal.any([this.lifetime.signal, controller.signal, ...(signal ? [signal] : [])])
    const promise = driverFor(kernelId).listModels(item.executable, {
      cwd: process.cwd(),
      signal: scoped,
    }).then((models) => {
      // Some drivers resolve with partial results even after aborting.
      if (scoped.aborted || this.inflightProbes.get(kernelId)?.controller !== controller || !this.canPublishModels(kernelId))
        return []
      this.setModels(kernelId, models)
      return models
    }).finally(() => {
      if (this.inflightProbes.get(kernelId)?.controller === controller)
        this.inflightProbes.delete(kernelId)
    })

    this.inflightProbes.set(kernelId, { controller, promise })
    return await promise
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
      ...(info?.authError ? { authError: info.authError } : {}),
      ...(info?.authViaProvider ? { authViaProvider: true } : {}),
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
      if (this.auth.isBusy(kernelId))
        throw new Error('Finish or cancel sign-in or sign-out first.')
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
    if (req.action === 'login' || req.action === 'allow-chatgpt-login' || req.action === 'logout') {
      const { stage } = this.installer.status(req.kernelId)
      if (!['idle', 'complete', 'failed', 'cancelled'].includes(stage))
        throw new Error('Finish or cancel installation first.')
    }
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
      if (!canUseKernel(detected)) {
        if (detected.authError === 'network')
          throw new Error(`无法连接 ${KERNEL_META[req.kernelId].name} 服务，请检查网络或代理设置后重试，无需重新登录。`)
        throw new Error(`无法确认 ${KERNEL_META[req.kernelId].name} 的登录状态，请在插件设置中重新检测后重试。`)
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
    if (!this.canPublishModels(kernelId))
      return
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
  requestSteerBoundary: (agent: Agent) => void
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
    requestSteerBoundary: (agent) => {
      const provider = agent.model?.current?.()?.provider
      const kernelId = provider && kernelIdFromProvider(provider)
      if (kernelId)
        runtime.adapter.requestSteerBoundary(String(agent.id), kernelId)
    },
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
  create(ctx: Context, config: HostConfig = {}, resolveRequestSession?: LocalKernelAdapterDeps['resolveRequestSession']): KernelHostHandle {
    for (let i = instances.length - 1; i >= 0; i--) {
      const previous = instances[i]
      if (previous.ctx !== ctx)
        continue
      // Config reload: stop the old owner before the new one starts.
      instances.splice(i, 1)
      void previous.dispose()
    }
    const runtime = new KernelRuntime(ctx, config, resolveRequestSession)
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
