import type { AuthRequest, InstallOperation, KernelId, KernelStatus } from '../../shared/types'
import { useSyncExternalStore } from 'react'
import { canUseKernel } from '../../shared/constants'
import {
  fetchBackends,
  postAuth,
  postDetect,
  postInstall,
  postRefreshModels,
  postSelectKernel,
} from '../apis'
import { resolveMessages } from '../locales'

export interface KernelStoreState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error'
  readonly error: string | null
  readonly selectionError: { sessionId: string, kernelId: KernelId | null, message: string } | null
  readonly kernelErrors: Readonly<Partial<Record<KernelId, string>>>
  readonly kernels: readonly KernelStatus[]
  readonly locale: string
  readonly busyRefreshModels: Readonly<Partial<Record<KernelId, boolean>>>
  readonly busyLogout: Readonly<Partial<Record<KernelId, boolean>>>
  readonly pollFailed: Readonly<Partial<Record<KernelId, boolean>>>
  readonly busySelect: boolean
}

export function isInstallActive(kernel: KernelStatus): boolean {
  const stage = kernel.installJob?.stage
  return stage === 'starting' || stage === 'downloading' || stage === 'output' || stage === 'retrying' || stage === 'verifying'
}

export function isLoginActive(kernel: KernelStatus): boolean {
  const state = kernel.loginJob?.state
  return state === 'starting' || state === 'waiting' || state === 'submitting'
}

export class KernelClientStore {
  private state: KernelStoreState = {
    phase: 'idle',
    error: null,
    selectionError: null,
    kernelErrors: {},
    kernels: [],
    locale: typeof navigator !== 'undefined' ? navigator.language : 'zh-CN',
    busyRefreshModels: {},
    busyLogout: {},
    pollFailed: {},
    busySelect: false,
  }

  private readonly listeners = new Set<() => void>()
  private readonly loginStarts = new Map<KernelId, Promise<void>>()
  private readonly submitting = new Set<KernelStatus>()
  private readonly installStarts = new Map<KernelId, Promise<void>>()
  private readonly polling = new Set<KernelId>()
  private readonly requests = new Set<AbortController>()
  private loadRevision = 0
  private pollTimer?: ReturnType<typeof setTimeout>
  private disposed = false

  getSnapshot = (): KernelStoreState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  setLocale = (locale: string): void => {
    if (locale && locale !== this.state.locale)
      this.patch({ locale })
  }

  private async request<T>(send: (signal: AbortSignal) => Promise<T>, timeout = 45_000): Promise<T> {
    const controller = new AbortController()
    this.requests.add(controller)
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      return await send(controller.signal)
    }
    catch (error) {
      if (controller.signal.aborted)
        throw new Error(resolveMessages(this.state.locale).requestTimedOut)
      throw error
    }
    finally {
      clearTimeout(timer)
      this.requests.delete(controller)
    }
  }

  load = async (refresh: boolean | 'auth' = false, only?: KernelId): Promise<void> => {
    if (this.disposed)
      return
    const revision = ++this.loadRevision
    const before = this.state.kernels
    this.patch({ phase: 'loading', error: null, ...(refresh === true ? { kernelErrors: {}, selectionError: null } : {}) })
    try {
      const res = await this.request(signal => refresh
        ? postDetect({ ...(refresh === 'auth' ? { authOnly: true } : { refresh: true }), ...(only ? { kernelIds: [only] } : {}) }, signal)
        : fetchBackends({ signal }))
      if (this.disposed || revision !== this.loadRevision)
        return
      const pollFailed = { ...this.state.pollFailed }
      const kernels = (only ? this.state.kernels : res.kernels).map((kernel) => {
        if (only && kernel.id !== only)
          return kernel
        const item = only ? res.kernels.find(k => k.id === only) : kernel
        if (!item)
          throw new Error(resolveMessages(this.state.locale).loadFailed)
        const current = this.state.kernels.find(k => k.id === item.id)
        if (current && (!before.includes(current) || this.loginStarts.has(item.id) || this.submitting.has(current) || this.installStarts.has(item.id) || this.state.busyLogout[item.id]))
          return current
        pollFailed[item.id] = false
        return item
      })
      this.patch({ phase: 'ready', kernels, pollFailed })
      this.schedulePollIfNeeded()
    }
    catch (error) {
      if (this.disposed || revision !== this.loadRevision)
        return
      this.patch({
        phase: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  refreshModels = async (kernelId: KernelId): Promise<void> => {
    const previous = this.state.kernels.find(k => k.id === kernelId)
    if (this.disposed || this.busy(kernelId) || (previous && !canUseKernel(previous)))
      return
    this.patch({
      busyRefreshModels: { ...this.state.busyRefreshModels, [kernelId]: true },
      kernelErrors: { ...this.state.kernelErrors, [kernelId]: undefined },
    })
    try {
      const res = await this.request(signal => postRefreshModels({ kernelId }, signal))
      if (!this.disposed && this.state.kernels.find(k => k.id === kernelId) === previous)
        this.upsertKernel(res.kernel)
    }
    catch (error) {
      if (!this.disposed && this.state.kernels.find(k => k.id === kernelId) === previous)
        this.setKernelError(kernelId, error)
    }
    finally {
      if (!this.disposed) {
        this.patch({
          busyRefreshModels: { ...this.state.busyRefreshModels, [kernelId]: false },
        })
      }
    }
  }

  startInstall = async (kernelId: KernelId, operation: InstallOperation = 'install'): Promise<void> => {
    if (this.disposed || this.installStarts.has(kernelId) || this.state.busyRefreshModels[kernelId] || this.state.busyLogout[kernelId])
      return
    const previous = this.state.kernels.find(k => k.id === kernelId)
    if (previous && (isInstallActive(previous) || isLoginActive(previous)))
      return
    const start = this.beginInstall(kernelId, operation, previous).finally(() => this.installStarts.delete(kernelId))
    this.installStarts.set(kernelId, start)
    return start
  }

  private async beginInstall(kernelId: KernelId, operation: InstallOperation, previous?: KernelStatus): Promise<void> {
    this.setKernelError(kernelId)
    if (previous)
      this.upsertKernel({ ...previous, installJob: { kernelId, operation, stage: 'starting', tail: [] } })
    try {
      const res = await this.request(signal => postInstall(operation === 'install'
        ? { kernelId, action: 'start' }
        : { kernelId, action: operation, expectedPath: previous?.executablePath }, signal))
      if (this.disposed)
        return
      this.upsertKernel(res.kernel)
      this.schedulePollIfNeeded()
    }
    catch (error) {
      if (!this.disposed) {
        if (previous)
          this.upsertKernel(previous)
        this.setKernelError(kernelId, error)
      }
    }
  }

  cancelInstall = async (kernelId: KernelId): Promise<void> => {
    // Wait for the host to acknowledge the start before cancelling that operation.
    const pending = this.installStarts.get(kernelId)
    if (pending)
      await pending
    const current = this.state.kernels.find(k => k.id === kernelId)
    if (this.disposed || !current || !isInstallActive(current))
      return
    const sameInstall = (): boolean => {
      const latest = this.state.kernels.find(k => k.id === kernelId)
      return !!latest && isInstallActive(latest) && (latest === current || (current.installJob?.startedAt !== undefined && latest.installJob?.startedAt === current.installJob.startedAt))
    }
    this.setKernelError(kernelId)
    try {
      const res = await this.request(signal => postInstall({ kernelId, action: 'cancel' }, signal))
      if (this.disposed || !sameInstall())
        return
      this.upsertKernel(res.kernel)
      this.schedulePollIfNeeded()
    }
    catch (error) {
      if (!this.disposed && sameInstall())
        this.setKernelError(kernelId, error)
    }
  }

  // Codex has two methods; an inconclusive auth probe is not a request to sign in.
  autoLogin = async (kernel: KernelStatus): Promise<void> => {
    const current = this.state.kernels.find(k => k.id === kernel.id)
    if (current && (current !== kernel || this.state.phase !== 'ready'))
      return
    if (kernel.id !== 'codex' && kernel.auth === 'missing' && kernel.installed && !isLoginActive(kernel) && !isInstallActive(kernel))
      await this.startLogin(kernel.id)
  }

  startLogin = async (kernelId: KernelId, method: AuthRequest['method'] = kernelId === 'codex' ? 'device-code' : undefined): Promise<void> => {
    const pending = this.loginStarts.get(kernelId)
    if (pending)
      return pending
    if (this.disposed || this.busy(kernelId))
      return
    const start = this.beginLogin(kernelId, method).finally(() => this.loginStarts.delete(kernelId))
    this.loginStarts.set(kernelId, start)
    return start
  }

  private async beginLogin(kernelId: KernelId, method: AuthRequest['method']): Promise<void> {
    const previous = this.state.kernels.find(k => k.id === kernelId)
    this.setKernelError(kernelId)
    if (previous)
      this.upsertKernel({ ...previous, loginJob: { kernelId, method: method ?? 'paste-code', state: 'starting' } })
    try {
      const res = await this.request(signal => postAuth({ kernelId, action: 'login', method }, signal))
      if (this.disposed)
        return
      this.upsertKernel(res.kernel)
      this.schedulePollIfNeeded()
    }
    catch (error) {
      if (!this.disposed) {
        if (previous)
          this.upsertKernel(previous)
        this.setKernelError(kernelId, error)
      }
    }
  }

  allowChatGptLogin = async (kernelId: KernelId): Promise<void> => {
    const pending = this.loginStarts.get(kernelId)
    if (pending)
      return pending
    if (this.disposed || this.busy(kernelId))
      return
    const start = this.beginAllowChatGptLogin(kernelId).finally(() => this.loginStarts.delete(kernelId))
    this.loginStarts.set(kernelId, start)
    return start
  }

  private async beginAllowChatGptLogin(kernelId: KernelId): Promise<void> {
    const previous = this.state.kernels.find(k => k.id === kernelId)
    this.setKernelError(kernelId)
    if (previous)
      this.upsertKernel({ ...previous, loginJob: { kernelId, method: 'device-code', state: 'starting' } })
    try {
      const res = await this.request(signal => postAuth({ kernelId, action: 'allow-chatgpt-login' }, signal))
      if (this.disposed)
        return
      this.upsertKernel(res.kernel)
      this.schedulePollIfNeeded()
    }
    catch (error) {
      if (!this.disposed) {
        if (previous)
          this.upsertKernel(previous)
        this.setKernelError(kernelId, error)
      }
    }
  }

  submitLoginCode = async (kernelId: KernelId, loginId: string, code: string): Promise<void> => {
    const previous = this.state.kernels.find(k => k.id === kernelId)
    const job = previous?.loginJob
    if (this.disposed || !previous || !job || job.loginId !== loginId || job.state !== 'waiting' || !job.acceptsCode)
      return
    this.setKernelError(kernelId)
    const submitting: KernelStatus = { ...previous, loginJob: { ...job, state: 'submitting', acceptsCode: false } }
    this.submitting.add(submitting)
    this.upsertKernel(submitting)
    try {
      const res = await this.request(signal => postAuth({ kernelId, action: 'submit', loginId, code }, signal))
      if (this.disposed || !this.state.kernels.includes(submitting))
        return
      this.upsertKernel(res.kernel)
      this.schedulePollIfNeeded()
    }
    catch {
      // Never render a response that may echo an API key or callback URL.
      if (!this.disposed && this.state.kernels.includes(submitting)) {
        this.upsertKernel(previous)
        this.setKernelError(kernelId, resolveMessages(this.state.locale).submitFailed)
      }
    }
    finally {
      this.submitting.delete(submitting)
    }
  }

  dismissLogin = async (kernelId: KernelId, expectedLoginId?: string): Promise<void> => {
    // Closing before the first response must still cancel the exact job we started.
    const pending = this.loginStarts.get(kernelId)
    if (pending)
      await pending
    const current = this.state.kernels.find(k => k.id === kernelId)
    const loginId = current?.loginJob?.loginId
    if (this.disposed || !current || !loginId || !isLoginActive(current) || (expectedLoginId && expectedLoginId !== loginId))
      return
    const sameLogin = (): boolean => {
      const latest = this.state.kernels.find(k => k.id === kernelId)
      return !!latest && isLoginActive(latest) && latest.loginJob?.loginId === loginId
    }
    this.setKernelError(kernelId)
    try {
      const res = await this.request(signal => postAuth({ kernelId, action: 'cancel', loginId }, signal))
      if (this.disposed || !sameLogin())
        return
      this.upsertKernel(res.kernel)
      this.schedulePollIfNeeded()
    }
    catch (error) {
      if (!this.disposed && sameLogin())
        this.setKernelError(kernelId, error)
    }
  }

  logout = async (kernelId: KernelId): Promise<void> => {
    if (this.disposed || this.busy(kernelId))
      return
    this.patch({
      busyLogout: { ...this.state.busyLogout, [kernelId]: true },
      kernelErrors: { ...this.state.kernelErrors, [kernelId]: undefined },
    })
    try {
      const res = await this.request(signal => postAuth({ kernelId, action: 'logout' }, signal))
      if (!this.disposed)
        this.upsertKernel(res.kernel)
    }
    catch (error) {
      if (!this.disposed)
        this.setKernelError(kernelId, error)
    }
    finally {
      if (!this.disposed)
        this.patch({ busyLogout: { ...this.state.busyLogout, [kernelId]: false } })
    }
  }

  selectKernel = async (sessionId: string, kernelId: KernelId | null, model?: string): Promise<boolean> => {
    const previous = this.state.kernels.find(k => k.id === kernelId)
    if (this.disposed || this.state.busySelect || (previous && (this.state.phase !== 'ready' || !previous.installed || !canUseKernel(previous) || this.busy(previous.id))))
      return false
    this.patch({ busySelect: true, selectionError: null })
    try {
      await this.request(signal => postSelectKernel({ sessionId, kernelId, model }, signal))
      return !this.disposed
    }
    catch (error) {
      if (!this.disposed) {
        this.patch({ selectionError: { sessionId, kernelId, message: error instanceof Error ? error.message : String(error) } })
        // The host rechecks sign-in before selecting. Don't keep the old green
        // dot if it refused the change, or reload unrelated sessions' state.
        if (previous && this.state.phase === 'ready' && this.state.kernels.includes(previous))
          void this.load('auth', previous.id)
      }
      return false
    }
    finally {
      if (!this.disposed)
        this.patch({ busySelect: false })
    }
  }

  dispose = (): void => {
    this.disposed = true
    for (const request of this.requests)
      request.abort()
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = undefined
    }
    this.listeners.clear()
  }

  private busy(id: KernelId): boolean {
    const kernel = this.state.kernels.find(k => k.id === id)
    return Boolean(this.state.busyLogout[id] || this.state.busyRefreshModels[id] || (kernel && (isInstallActive(kernel) || isLoginActive(kernel))))
  }

  private patch(partial: Partial<KernelStoreState>): void {
    this.state = { ...this.state, ...partial }
    for (const listener of this.listeners)
      listener()
  }

  private setKernelError(kernelId: KernelId, error?: unknown): void {
    const message = error === undefined ? undefined : error instanceof Error ? error.message : String(error)
    if (message !== this.state.kernelErrors[kernelId])
      this.patch({ kernelErrors: { ...this.state.kernelErrors, [kernelId]: message } })
  }

  private upsertKernel(next: KernelStatus): void {
    const existing = this.state.kernels
    const idx = existing.findIndex(item => item.id === next.id)
    const kernels = idx === -1
      ? [...existing, next]
      : existing.map((item, i) => (i === idx ? next : item))
    // A per-kernel acknowledgement cannot resolve an in-flight or failed global detection.
    this.patch({ kernels, phase: this.state.phase === 'idle' ? 'ready' : this.state.phase, pollFailed: { ...this.state.pollFailed, [next.id]: false } })
  }

  private async poll(kernel: KernelStatus): Promise<void> {
    if (this.polling.has(kernel.id) || this.installStarts.has(kernel.id) || this.loginStarts.has(kernel.id) || this.submitting.has(kernel))
      return
    this.polling.add(kernel.id)
    try {
      const poll = isInstallActive(kernel) ? postInstall : postAuth
      const res = await this.request<{ kernel: KernelStatus }>(signal => poll({ kernelId: kernel.id, action: 'status' }, signal), 15_000)
      if (!this.disposed && this.state.kernels.includes(kernel))
        this.upsertKernel(res.kernel)
    }
    catch {
      if (!this.disposed && this.state.kernels.includes(kernel))
        this.patch({ pollFailed: { ...this.state.pollFailed, [kernel.id]: true } })
    }
    finally {
      this.polling.delete(kernel.id)
      this.schedulePollIfNeeded()
    }
  }

  private schedulePollIfNeeded(): void {
    if (this.disposed)
      return
    const active = (k: KernelStatus): boolean => isInstallActive(k) || isLoginActive(k)
    if (!this.state.kernels.some(active)) {
      clearTimeout(this.pollTimer)
      this.pollTimer = undefined
      return
    }
    if (this.pollTimer)
      return
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined
      if (this.disposed)
        return
      for (const kernel of this.state.kernels.filter(active))
        void this.poll(kernel)
      this.schedulePollIfNeeded()
    }, 1500)
  }
}

export function useKernelStore(store: KernelClientStore): KernelStoreState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
