import type { Context } from '@deepseek-ai/cordis'
import type { DetectedKernel } from '../src/host/discovery'
import type { KernelHostHandle } from '../src/host/service/kernel'
import type { KernelModelOption } from '../src/shared/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as codexConfig from '../src/host/auth/codex-config'
import { KernelDiscovery } from '../src/host/discovery'
import { driverFor } from '../src/host/drivers'
import { KernelInstaller } from '../src/host/installer'
import { kernel } from '../src/host/service/kernel'

const handles: KernelHostHandle[] = []
const installed: DetectedKernel = {
  id: 'codex',
  installed: true,
  executable: { file: 'stub', displayPath: 'stub', prefixArgs: [] },
  version: '1.0.0',
  auth: 'ok',
}
const removed: DetectedKernel = { id: 'codex', installed: false, auth: 'missing' }
const signedOut: DetectedKernel = { ...installed, auth: 'missing' }
const current = [{ id: 'current', name: 'Current' }]
const stale = [{ id: 'stale', name: 'Stale' }]

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fixture() {
  const emit = vi.fn()
  const replace = vi.fn()
  const registerAdapter = vi.fn(() => Object.assign(vi.fn(), { replace }))
  const ctx = { get: () => undefined, emit, llm: { registerAdapter } } as unknown as Context
  const handle = kernel.create(ctx, { disableSessionPersistence: true, disableStartupProbe: true })
  handles.push(handle)
  const detect = vi.spyOn(KernelDiscovery.prototype, 'detectOne').mockResolvedValue(installed)
  const models = vi.spyOn(driverFor('codex'), 'listModels').mockResolvedValue(current)
  const snapshot = async () => (await handle.handleInstall({ action: 'status', kernelId: 'codex' })).kernel
  return { handle, detect, models, snapshot, emit, registerAdapter, replace }
}

afterEach(async () => {
  await Promise.all(handles.splice(0).map(handle => handle.dispose()))
  vi.restoreAllMocks()
})

describe('host detection ownership and model cache', () => {
  it('publishes a configured Codex provider without claiming login and revokes it on uncertain recheck', async () => {
    const { handle, detect, models } = fixture()
    detect.mockResolvedValueOnce({ ...installed, auth: 'unknown', authViaProvider: true })
    expect(await handle.refreshKernel('codex', { probeModels: true })).toMatchObject({ auth: 'unknown', authViaProvider: true, models: current })
    detect.mockResolvedValueOnce({ ...installed, auth: 'unknown' })
    const uncertain = await handle.refreshKernel('codex', { probeModels: true })
    expect(uncertain).toMatchObject({ auth: 'unknown', models: [], modelsLoaded: false })
    expect(uncertain.authViaProvider).toBeUndefined()
    expect(models).toHaveBeenCalledTimes(1)
  })

  it('prevents a late startup detectAll from re-registering an uninstalled kernel', async () => {
    const { handle, detect, models, registerAdapter } = fixture()
    const first = deferred<DetectedKernel>()
    detect.mockReturnValueOnce(first.promise).mockResolvedValueOnce(removed)
    const old = handle.detectAll({ kernelIds: ['codex'], refresh: true })
    expect((await handle.refreshKernel('codex')).installed).toBe(false)
    first.resolve(installed)
    expect((await old).find(item => item.id === 'codex')).toMatchObject({ installed: false, modelsLoaded: false })
    expect(registerAdapter).not.toHaveBeenCalled()
    expect(models).not.toHaveBeenCalled()
  })

  it('shares polling with a forced refresh but lets a newer logout win', async () => {
    const { handle, detect, models } = fixture()
    const first = deferred<DetectedKernel>()
    detect.mockReturnValueOnce(first.promise)
    const refresh = handle.refreshKernel('codex', { probeModels: true })
    const poll = handle.detectAll({ kernelIds: ['codex'] })
    expect(detect).toHaveBeenCalledTimes(1)
    vi.spyOn(KernelDiscovery.prototype, 'recheckAuth').mockResolvedValue(signedOut)
    await handle.detectAll({ kernelIds: ['codex'], authOnly: true })
    first.resolve(installed)
    expect(await refresh).toMatchObject({ auth: 'missing', models: [], modelsLoaded: false })
    expect((await poll).find(item => item.id === 'codex')?.auth).toBe('missing')
    expect(models).not.toHaveBeenCalled()
  })

  it.each([signedOut, removed])('clears cached models and retires the old route after $installed/$auth', async (item) => {
    const { handle, detect, models, replace } = fixture()
    expect((await handle.refreshKernel('codex', { probeModels: true })).models).toEqual(current)
    detect.mockResolvedValueOnce(item)
    expect(await handle.refreshKernel('codex', { probeModels: true })).toMatchObject({ models: [], modelsLoaded: false })
    expect(models).toHaveBeenCalledTimes(1)
    if (!item.installed)
      expect(replace).toHaveBeenCalledWith([])
  })

  it('ignores a late model result after sign-out and does not erase a new account probe', async () => {
    const { handle, detect, models, snapshot } = fixture()
    const first = deferred<KernelModelOption[]>()
    const next = deferred<KernelModelOption[]>()
    models.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise)
    await handle.detectAll({ kernelIds: ['codex'] })
    const signal = models.mock.calls[0][1].signal
    detect.mockResolvedValueOnce(signedOut)
    await handle.refreshKernel('codex')
    expect(signal.aborted).toBe(true)
    await handle.detectAll({ kernelIds: ['codex'] })
    first.resolve(stale)
    await handle.detectAll({ kernelIds: ['codex'] })
    expect(await snapshot()).toMatchObject({ models: [], modelsLoaded: false })
    expect(models).toHaveBeenCalledTimes(2)
    next.resolve(current)
    await vi.waitFor(async () => expect((await snapshot()).models).toEqual(current))
  })

  it('gives a manual model refresh precedence and drops late results after disposal', async () => {
    const { handle, models, emit } = fixture()
    const first = deferred<KernelModelOption[]>()
    const last = deferred<KernelModelOption[]>()
    models.mockReturnValueOnce(first.promise).mockResolvedValueOnce(current).mockReturnValueOnce(last.promise)
    const old = handle.refreshKernel('codex', { probeModels: true })
    await vi.waitFor(() => expect(models).toHaveBeenCalledTimes(1))
    expect((await handle.refreshKernel('codex', { probeModels: true })).models).toEqual(current)
    first.resolve(stale)
    expect((await old).models).toEqual(current)
    const pending = handle.refreshKernel('codex', { probeModels: true })
    await vi.waitFor(() => expect(models).toHaveBeenCalledTimes(3))
    await handle.dispose()
    expect(models.mock.calls[2][1].signal.aborted).toBe(true)
    last.resolve(stale)
    expect((await pending).models).toEqual(current)
    expect(emit).toHaveBeenCalledTimes(1)
  })
})

describe('host setup mutual exclusion', () => {
  it('does not restart an outgoing CLI model probe from a maintenance poll', async () => {
    const { handle, models } = fixture()
    const status = vi.spyOn(KernelInstaller.prototype, 'status').mockReturnValue({ kernelId: 'codex', stage: 'output', tail: [] })
    await handle.detectAll({ kernelIds: ['codex'] })
    expect(models).not.toHaveBeenCalled()
    status.mockReturnValue({ kernelId: 'codex', stage: 'complete', tail: [] })
    await handle.detectAll({ kernelIds: ['codex'] })
    expect(models).toHaveBeenCalledTimes(1)
  })

  it('blocks maintenance while a ChatGPT login is preparing', async () => {
    const { handle } = fixture()
    const gate = deferred<DetectedKernel>()
    vi.spyOn(codexConfig, 'allowCodexChatGptLogin').mockReturnValue({ path: 'stub', changed: false })
    vi.spyOn(KernelDiscovery.prototype, 'recheckAuth').mockReturnValue(gate.promise)
    const start = vi.spyOn(KernelInstaller.prototype, 'start')
    const login = handle.handleAuth({ action: 'allow-chatgpt-login', kernelId: 'codex' })
    await expect(handle.handleInstall({ kernelId: 'codex', action: 'upgrade' })).rejects.toThrow('sign-in')
    expect(start).not.toHaveBeenCalled()
    gate.resolve(removed)
    await expect(login).rejects.toThrow('not installed')
  })

  it('blocks all installation changes while logout resolves the executable', async () => {
    const { handle } = fixture()
    const gate = deferred<undefined>()
    vi.spyOn(KernelDiscovery.prototype, 'resolveExecutable').mockReturnValue(gate.promise)
    const start = vi.spyOn(KernelInstaller.prototype, 'start')
    const logout = handle.handleAuth({ action: 'logout', kernelId: 'codex' })
    for (const action of ['start', 'upgrade', 'uninstall'] as const)
      await expect(handle.handleInstall({ kernelId: 'codex', action })).rejects.toThrow('sign-out')
    expect(start).not.toHaveBeenCalled()
    gate.resolve(undefined)
    await expect(logout).rejects.toThrow('not installed')
  })

  it('blocks sign-in, configuration changes and logout during maintenance', async () => {
    const { handle } = fixture()
    vi.spyOn(KernelInstaller.prototype, 'status').mockReturnValue({ kernelId: 'codex', stage: 'starting', tail: [] })
    for (const action of ['login', 'allow-chatgpt-login', 'logout'] as const)
      await expect(handle.handleAuth({ kernelId: 'codex', action })).rejects.toThrow('installation first')
  })
})
