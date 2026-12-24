import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ReactNode } from 'react'
import type { KernelStatus } from '../src/shared/types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, disabled }: { children: ReactNode, disabled?: boolean }) => createElement('button', { disabled }, children),
  Input: ({ type }: { type: string }) => createElement('input', { type }),
  Menu: () => null,
  MenuItemButton: () => null,
  Modal: ({ children, footer }: { children: ReactNode, footer: ReactNode }) => [children, footer],
  StateDot: () => null,
  Tag: () => null,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

const { apply: applyClient, inject: clientInject, name: clientName } = await import('../src/client')
const { KernelClientStore } = await import('../src/client/store/kernel-store')
const { kernelActions, KernelSettings } = await import('../src/client/components/kernel-settings')
const { InstallProgressBar, KernelModal } = await import('../src/client/components/kernel-modal')
const { resolveMessages } = await import('../src/client/locales')
const { SidebarSessionKernelBadge } = await import('../src/client/components/session-kernel-badge')
const { kernelIdFromProvider, PLUGIN_ID, providerFromKernelId } = await import('../src/shared/constants')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('client plugin slots & reactive store', () => {
  it('maps kernel ids and provider routes symmetrically', () => {
    expect(kernelIdFromProvider(providerFromKernelId('codex'))).toBe('codex')
    expect(kernelIdFromProvider(providerFromKernelId('claude'))).toBe('claude')
    expect(kernelIdFromProvider(providerFromKernelId('agy'))).toBe('agy')
    expect(kernelIdFromProvider('deepseek')).toBeUndefined()
    expect(kernelIdFromProvider(undefined)).toBeUndefined()
  })

  it('renders multi-line npm failure details in the install progress view', () => {
    const html = renderToStaticMarkup(createElement(InstallProgressBar, {
      job: {
        kernelId: 'codex',
        stage: 'failed',
        tail: [],
        error: 'npm exited with code 1:\nnpm error code E404',
      },
      messages: resolveMessages('zh-CN'),
    }))
    expect(html).toContain('npm exited with code 1:')
    expect(html).toContain('npm error code E404')
    expect(html).toContain('whitespace-pre-wrap')
  })

  it('registers the bundle page under its own package key and disposes all slots cleanly', () => {
    expect(clientName).toBe(PLUGIN_ID)
    expect(clientInject).toEqual(['slots'])

    const registered: string[] = []
    const disposed: string[] = []
    const effects: Array<() => void> = []

    const specs: Record<string, { kind: string, scope: string }> = {
      'sidebar.footer.action': { kind: 'list', scope: 'root' },
      'conversation.hero.options': { kind: 'list', scope: 'session' },
      'sidebar.session.row.leading': { kind: 'list', scope: 'root' },
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
    }

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ kernels: [] })))

    const ctx = {
      get: () => undefined,
      slots: {
        spec: (slotName: string) => specs[slotName],
        inject: (_slotName: string, factory: () => () => void) => factory(),
        register: (opts: { name: string, key?: string }) => {
          if (opts.name === 'plugins.bundle.config') {
            expect(opts.key).toBe(PLUGIN_ID)
            expect(opts).not.toHaveProperty('id')
          }
          else {
            expect(opts).toHaveProperty('id', `${PLUGIN_ID}:${opts.name}`)
            expect(opts).not.toHaveProperty('key')
          }
          registered.push(opts.name)
          return () => {
            disposed.push(opts.name)
          }
        },
      },
      effect: (fn: () => (() => void) | void) => {
        const cleanup = fn()
        if (cleanup)
          effects.push(cleanup)
        return () => {}
      },
    }

    applyClient(ctx as unknown as Context)
    expect(registered).toEqual([
      'conversation.hero.options',
      'sidebar.session.row.leading',
      'conversation.session.header.actions',
      'plugins.bundle.config',
    ])
    expect(registered).not.toContain('sidebar.footer.action')
    expect(registered).not.toContain('root')
    expect(registered).not.toContain('conversation.input.model')

    for (const cleanup of effects)
      cleanup()
    expect(disposed).toEqual(registered)
  })

  it('passes a selector to useSessions and subscribes only to the current row provider', () => {
    const snapshot = { projectionsBySession: {
      one: { values: { modelSelection: { next: { provider: providerFromKernelId('agy') } } } },
      two: { values: { modelSelection: { lastUsed: { provider: providerFromKernelId('codex') } } } },
    } } as unknown as SessionListState
    function badge(sessionId: string) {
      return SidebarSessionKernelBadge({
        sessionId: sessionId as SessionId,
        useSessions: selector => selector(snapshot),
      })
    }
    expect(badge('one')?.props.title).toBe('Antigravity')
    expect(badge('two')?.props.title).toBe('Codex')
    expect(badge('missing')).toBeNull()
  })

  it('shows the signed-in dot and actions only when the corresponding conditions hold', () => {
    const base = { installed: false, auth: 'missing' } as KernelStatus
    const installed = { ...base, installed: true }
    const current = { manageable: true, updateAvailable: false }
    expect(kernelActions(base)).toEqual({ signedIn: false, install: true, login: false, upgrade: false, uninstall: false })
    expect(kernelActions(installed, current)).toEqual({ signedIn: false, install: false, login: true, upgrade: false, uninstall: true })
    expect(kernelActions({ ...installed, auth: 'unknown' }).signedIn).toBe(false)
    const custom = { ...installed, id: 'codex', auth: 'unknown', authViaProvider: true } as const
    expect(kernelActions(custom)).toMatchObject({ signedIn: false, login: false })
    expect(kernelActions({ ...custom, id: 'claude' }).login).toBe(false)
    expect(kernelActions({ ...custom, auth: 'missing' }).login).toBe(true)
    expect(kernelActions(installed).upgrade).toBe(false)
    expect(kernelActions(installed).uninstall).toBe(false)
    expect(kernelActions(installed, { ...current, updateAvailable: true }).upgrade).toBe(false)
    const newer = { ...current, updateAvailable: true, latestVersion: '1.6.0' }
    expect(kernelActions({ ...installed, auth: 'ok' }, newer)).toEqual({ signedIn: true, install: false, login: false, upgrade: true, uninstall: true })
    expect(kernelActions(installed, { ...newer, manageable: false })).toMatchObject({ upgrade: false, uninstall: false })
  })

  it('offers both Codex methods first, and only auto-starts missing paste-code logins', async () => {
    const store = new KernelClientStore()
    store.setLocale('en-US')
    const codex = { id: 'codex', name: 'Codex', installed: true, auth: 'missing', models: [] } as unknown as KernelStatus
    const fetch = vi.fn(async () => Response.json({ kernel: codex }))
    vi.stubGlobal('fetch', fetch)
    await store.autoLogin(codex)
    const html = renderToStaticMarkup(createElement(KernelModal, { kernel: codex, store, onClose: () => {} }))
    expect(html).toContain('Use API key')
    expect(html).toContain('Sign in with ChatGPT')
    await store.autoLogin({ ...codex, id: 'claude', auth: 'unknown' })
    await store.autoLogin({ ...codex, id: 'agy', auth: 'ok' })
    expect(fetch).not.toHaveBeenCalled()
    for (const id of ['claude', 'agy'] as const) {
      await store.autoLogin({ ...codex, id })
      expect(fetch).toHaveBeenLastCalledWith('/api/third-kernel/auth', expect.objectContaining({ body: JSON.stringify({ kernelId: id, action: 'login' }) }))
    }
    store.dispose()
  })

  it.each(['codex', 'claude', 'agy'] as const)('offers re-detection and never auto-logs in or selects an unverified %s', async (id) => {
    const store = new KernelClientStore()
    store.setLocale('zh-CN')
    const kernel = { id, installed: true, name: id, auth: 'unknown', models: [] }
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ kernels: [kernel] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const current = store.getSnapshot().kernels[0]
    const html = renderToStaticMarkup(createElement(KernelModal, { kernel: current, store, activeSessionId: 's', onClose: () => {} }))
    expect(html).toContain('<button>重新检测</button>')
    expect(html).not.toContain('切换到此内核')
    expect(html).not.toContain('退出登录')
    expect(kernelActions(current)).toMatchObject({ signedIn: false, login: false })
    await store.autoLogin(current)
    await store.autoLogin({ ...current, auth: 'missing' })
    expect(await store.selectKernel('s', id)).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    store.dispose()
  })

  it.each(['codex', 'claude', 'agy'] as const)('shows a network error notice instead of sign-in buttons when %s fails due to network', async (id) => {
    const store = new KernelClientStore()
    store.setLocale('zh-CN')
    const kernel = { id, installed: true, name: id, auth: 'unknown', authError: 'network', models: [] }
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ kernels: [kernel] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const current = store.getSnapshot().kernels[0]
    const modalHtml = renderToStaticMarkup(createElement(KernelModal, { kernel: current, store, activeSessionId: 's', onClose: () => {} }))
    expect(modalHtml).toContain('网络连接异常')
    expect(modalHtml).toContain('无需重新登录')
    expect(modalHtml).toContain('<button>重新检测</button>')
    expect(modalHtml).not.toContain('立即登录')
    expect(modalHtml).not.toContain('使用 ChatGPT 登录')
    expect(modalHtml).not.toContain('使用 API Key')
    expect(modalHtml).not.toContain('未能确认登录状态')
    const settingsHtml = renderToStaticMarkup(createElement(KernelSettings, { store, view: 'page' }))
    expect(settingsHtml).toContain('网络连接异常')
    expect(settingsHtml).not.toContain('未能确认登录状态')
    store.dispose()
  })

  it('keeps the explicit Codex provider usable without sign-in or sign-out', async () => {
    const store = new KernelClientStore()
    store.setLocale('zh-CN')
    const kernel = { id: 'codex', name: 'Codex', installed: true, auth: 'unknown', authViaProvider: true, models: [] }
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ kernels: [kernel] })).mockResolvedValueOnce(Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const html = renderToStaticMarkup(createElement(KernelModal, { kernel: store.getSnapshot().kernels[0], store, activeSessionId: 's', onClose: () => {} }))
    expect(html).toContain('切换到此内核')
    expect(html).toContain('自定义服务')
    expect(html).not.toContain('退出登录')
    expect(await store.selectKernel('s', 'codex')).toBe(true)
    store.dispose()
  })

  it('refreshes a rejected selection without losing the session-specific error or updating another kernel', async () => {
    const store = new KernelClientStore()
    const kernels = ['agy', 'claude'].map(id => ({ id, installed: true, auth: 'ok', models: [] }))
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels }))
      .mockResolvedValueOnce(new Response('unknown auth', { status: 409 }))
      .mockResolvedValueOnce(Response.json({ kernels: kernels.map(k => ({ ...k, auth: 'unknown' })) }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    expect(await store.selectKernel('s', 'agy')).toBe(false)
    expect(store.getSnapshot().selectionError).toMatchObject({ sessionId: 's', kernelId: 'agy', message: '(409) unknown auth' })
    await vi.waitFor(() => expect(store.getSnapshot().kernels.map(k => k.auth)).toEqual(['unknown', 'ok']))
    expect(store.getSnapshot().selectionError?.message).toBe('(409) unknown auth')
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ kernelIds: ['agy'], authOnly: true })
    store.dispose()
  })

  it('does not restore stale sign-in when the model list resolves after a fresh login check', async () => {
    const store = new KernelClientStore()
    const kernel = { id: 'agy', installed: true, auth: 'ok', models: [] }
    let finish!: (response: Response) => void
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [kernel] }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(Response.json({ kernels: [{ ...kernel, auth: 'unknown' }] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const refresh = store.refreshModels('agy')
    await store.load('auth')
    finish(Response.json({ kernel }))
    await refresh
    expect(store.getSnapshot().kernels[0].auth).toBe('unknown')
    expect(store.getSnapshot().busyRefreshModels.agy).toBe(false)
    store.dispose()
  })

  it('rejects a late cancel for an older sign-in and polls the replacement', async () => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    const kernel = { id: 'agy', installed: true, auth: 'missing' }
    const waiting = (loginId: string) => ({ ...kernel, loginJob: { loginId, state: 'waiting' } })
    let finish!: (response: Response) => void
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [waiting('a')] }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(Response.json({ kernels: [waiting('b')] }))
      .mockResolvedValueOnce(Response.json({ kernel: { ...kernel, auth: 'ok' } }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const closing = store.dismissLogin('agy')
    await store.load('auth')
    finish(Response.json({ kernel: { ...kernel, loginJob: { state: 'cancelled', loginId: 'a' } } }))
    await closing
    expect(store.getSnapshot().kernels[0].loginJob?.loginId).toBe('b')
    await vi.advanceTimersByTimeAsync(1600)
    expect(store.getSnapshot().kernels[0].auth).toBe('ok')
    store.dispose()
  })

  it('accepts an explicit refresh after a failed installation poll and ends polling', async () => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [{ id: 'agy', installJob: { stage: 'downloading' } }] }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ kernels: [{ id: 'agy', installed: true, auth: 'ok', installJob: { stage: 'complete' } }] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    await vi.advanceTimersByTimeAsync(1500)
    expect(store.getSnapshot().pollFailed.agy).toBe(true)
    await store.load(true)
    await vi.advanceTimersByTimeAsync(4000)
    expect(store.getSnapshot().kernels[0].installJob?.stage).toBe('complete')
    expect(store.getSnapshot().pollFailed.agy).toBeFalsy()
    expect(fetch).toHaveBeenCalledTimes(3)
    store.dispose()
  })

  it('polls other kernels while a status response stalls and aborts the read on dispose', async () => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [{ id: 'agy', installJob: { stage: 'downloading' } }, { id: 'codex', loginJob: { state: 'waiting' } }] }))
      .mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))))
      .mockResolvedValueOnce(Response.json({ kernel: { id: 'codex', auth: 'ok' } }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    await vi.advanceTimersByTimeAsync(4800)
    expect(store.getSnapshot().kernels[1].auth).toBe('ok')
    expect(fetch).toHaveBeenCalledTimes(3)
    store.dispose()
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true)
  })

  it('recovers from a stalled detection and never presents a cached sign-in as ready after failure', async () => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    store.setLocale('zh-CN')
    const kernel = { id: 'agy', installed: true, name: 'Antigravity', auth: 'ok', models: [] }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [kernel] }))
      .mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))))
      .mockResolvedValueOnce(Response.json({ kernels: [kernel] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const pending = store.load('auth')
    await vi.advanceTimersByTimeAsync(65_000)
    expect(store.getSnapshot().phase).toBe('error')
    await pending
    const html = renderToStaticMarkup(createElement(KernelModal, { kernel: store.getSnapshot().kernels[0], store, activeSessionId: 's', onClose: () => {} }))
    expect(html).toContain('<button>重新检测</button>')
    expect(html).not.toContain('切换到此内核')
    await store.load(true)
    expect(store.getSnapshot().phase).toBe('ready')
    store.dispose()
  })

  it('exposes management in settings and hides conflicting actions during maintenance', async () => {
    const store = new KernelClientStore()
    store.setLocale('en-US')
    const kernel = { id: 'agy', installed: true, name: 'Antigravity', auth: 'ok', models: [] }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ kernels: [kernel] })))
    await store.load()
    const settings = renderToStaticMarkup(createElement(KernelSettings, { store, view: 'page' }))
    expect(settings).toContain('<button>Manage</button>')
    expect(settings).toContain('<button disabled="">Uninstall</button>')
    const ready = store.getSnapshot().kernels[0]
    const modal = (kernel: KernelStatus) => renderToStaticMarkup(createElement(KernelModal, { kernel, store, activeSessionId: 'one', onClose: () => {} }))
    const normal = modal(ready)
    const maintenance = modal({ ...ready, installJob: { kernelId: 'agy', stage: 'starting', operation: 'upgrade', tail: [] } })
    expect(maintenance).toContain('Upgrading Antigravity')
    for (const label of ['Sign out', 'Refresh models', 'Use in session']) {
      expect(normal).toContain(label)
      expect(maintenance).not.toContain(label)
    }
    store.dispose()
  })

  it.each(['startInstall', 'startLogin', 'refreshModels', 'logout'] as const)('unblocks manual detection after a stalled %s without repeating the operation', async (action) => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    store.setLocale('zh-CN')
    const kernel = { id: 'agy', installed: action !== 'startInstall', auth: action === 'startLogin' ? 'missing' : 'ok', models: [] }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [kernel] }))
      .mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))))
      .mockResolvedValueOnce(Response.json({ kernels: [{ ...kernel, installed: true, auth: 'unknown' }] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const start = store[action]('agy')
    await vi.advanceTimersByTimeAsync(65_000)
    expect(store.getSnapshot().kernelErrors.agy).toContain('请求超时')
    await start
    expect(store.getSnapshot().busyLogout.agy).toBeFalsy()
    expect(store.getSnapshot().busyRefreshModels.agy).toBeFalsy()
    await store.load(true)
    expect(store.getSnapshot().kernelErrors.agy).toBeUndefined()
    expect(store.getSnapshot().kernels[0].auth).toBe('unknown')
    expect(fetch).toHaveBeenCalledTimes(3)
    store.dispose()
  })

  it('cannot cancel another challenge with a stale modal and permits leaving an unavailable kernel', async () => {
    const store = new KernelClientStore()
    const kernel = { id: 'agy', installed: true, auth: 'unknown', loginJob: { loginId: 'new', state: 'waiting' } }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [kernel] }))
      .mockResolvedValueOnce(Response.json({ ok: true, provider: 'dsh', model: 'default' }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    await store.dismissLogin('agy', 'old')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await store.selectKernel('s', null)).toBe(true)
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ sessionId: 's', kernelId: null })
    store.dispose()
  })

  it('allows a host-approved loopback challenge, not arbitrary HTTP, userinfo or expired links', () => {
    const store = new KernelClientStore()
    const html = (url: string, state: 'waiting' | 'failed' = 'waiting') => renderToStaticMarkup(createElement(KernelModal, {
      store,
      onClose: () => {},
      kernel: { id: 'claude', installed: true, auth: 'missing', loginJob: { kernelId: 'claude', method: 'paste-code', url, state, acceptsCode: true } } as KernelStatus,
    }))
    expect(html('http://127.0.0.1:1234/login')).toContain('href="http://127.0.0.1:1234/login"')
    expect(html('https://claude.ai/login')).toContain('type="password"')
    expect(html('http://127.0.0.1.example.org/')).not.toContain('href=')
    expect(html('https://user@claude.ai/')).not.toContain('href=')
    expect(html('https://claude.ai/login', 'failed')).not.toContain('href=')
    store.dispose()
  })

  it('submits only the current challenge once and never reflects a failed secret submission', async () => {
    const store = new KernelClientStore()
    store.setLocale('en-US')
    const kernel = { id: 'codex', installed: true, auth: 'missing', loginJob: { kernelId: 'codex', loginId: 'one', state: 'waiting', method: 'api-key', acceptsCode: true } }
    const fetch = vi.fn(async (_url, init) => init.body ? new Response('test-secret', { status: 400 }) : Response.json({ kernels: [kernel] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    await store.submitLoginCode('codex', 'expired', 'unused')
    const sent = store.submitLoginCode('codex', 'one', 'test-secret')
    expect(store.getSnapshot().kernels[0].loginJob?.state).toBe('submitting')
    await store.submitLoginCode('codex', 'one', 'duplicate')
    await sent
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot().kernelErrors.codex).toBe(resolveMessages('en-US').submitFailed)
    expect(store.getSnapshot().kernels[0].loginJob?.state).toBe('waiting')
    expect(JSON.stringify(store.getSnapshot())).not.toContain('test-secret')
    store.dispose()
  })

  it('waits for the install response before cancelling and stops polling the cancelled job', async () => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    const kernel = { id: 'agy', installed: false, auth: 'missing' }
    let respond!: (response: Response) => void
    const startResponse = new Promise<Response>((resolve) => {
      respond = resolve
    })
    const fetch = vi.fn(async (_url, init) => {
      if (!init.body)
        return Response.json({ kernels: [kernel] })
      if (JSON.parse(init.body).action === 'start')
        return startResponse
      return Response.json({ kernel: { ...kernel, installJob: { stage: 'cancelled' } } })
    })
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const start = store.startInstall('agy')
    const cancel = store.cancelInstall('agy')
    expect(fetch).toHaveBeenCalledTimes(2)
    respond(Response.json({ kernel: { ...kernel, installJob: { stage: 'downloading' } } }))
    await Promise.all([start, cancel])
    expect(store.getSnapshot().kernels[0].installJob?.stage).toBe('cancelled')
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetch).toHaveBeenCalledTimes(3)
    store.dispose()
  })

  it('announces transient polling errors, clears them on recovery and stops on completion', async () => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    const kernel = { id: 'agy', installed: true, auth: 'missing' }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels: [{ ...kernel, loginJob: { state: 'waiting' } }] }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ kernel: { ...kernel, auth: 'ok' } }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    await vi.advanceTimersByTimeAsync(1500)
    expect(store.getSnapshot().pollFailed.agy).toBe(true)
    await vi.advanceTimersByTimeAsync(4500)
    expect(store.getSnapshot().pollFailed.agy).toBe(false)
    expect(store.getSnapshot().kernels[0].auth).toBe('ok')
    expect(fetch).toHaveBeenCalledTimes(3)
    store.dispose()
  })

  it('does not let detection, polling or a late submit response undo cancellation', async () => {
    vi.useFakeTimers()
    const store = new KernelClientStore()
    const loginJob = { kernelId: 'agy', loginId: 'one', state: 'waiting', method: 'paste-code', acceptsCode: true }
    const kernel = { id: 'agy', installed: true, auth: 'missing', loginJob }
    let respond!: (response: Response) => void
    const submit = new Promise<Response>((resolve) => {
      respond = resolve
    })
    const fetch = vi.fn(async (_url, init) => {
      if (!init.body)
        return Response.json({ kernels: [kernel] })
      if (JSON.parse(init.body).action === 'submit')
        return submit
      return Response.json({ kernel: { ...kernel, loginJob: { ...loginJob, state: 'cancelled' } } })
    })
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const pending = store.submitLoginCode('agy', 'one', 'code')
    await store.load()
    await vi.advanceTimersByTimeAsync(3500)
    expect(store.getSnapshot().kernels[0].loginJob?.state).toBe('submitting')
    await store.dismissLogin('agy')
    respond(Response.json({ kernel }))
    await pending
    expect(store.getSnapshot().kernels[0].loginJob?.state).toBe('cancelled')
    expect(fetch).toHaveBeenCalledTimes(4)
    store.dispose()
  })

  it.each(['refreshModels', 'logout'] as const)('keeps a Codex %s failure out of the Antigravity modal and preserves global errors', async (action) => {
    const store = new KernelClientStore()
    const kernels = ['codex', 'agy'].map(id => ({ id, name: id, installed: true, auth: 'ok', models: [] }))
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ kernels }))
      .mockRejectedValueOnce(new Error('Codex operation failed'))
      .mockRejectedValueOnce(new Error('Antigravity operation failed'))
      .mockRejectedValueOnce(new Error('Detection failed'))
      .mockResolvedValueOnce(Response.json({ kernel: kernels[0] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const modal = (index: number) => renderToStaticMarkup(createElement(KernelModal, { kernel: store.getSnapshot().kernels[index], store, onClose: () => {} }))
    await store[action]('codex')
    expect(modal(0)).toContain('Codex operation failed')
    expect(modal(1)).not.toContain('Codex operation failed')
    const settings = renderToStaticMarkup(createElement(KernelSettings, { store, view: 'page' }))
    expect(settings.split('</li>')[0]).toContain('Codex operation failed')
    expect(settings.split('</li>')[1]).not.toContain('Codex operation failed')
    await store[action]('agy')
    expect(modal(0)).not.toContain('Antigravity operation failed')
    expect(modal(0)).toContain('Codex operation failed')
    await store.load('auth')
    expect(modal(0)).toContain('Detection failed')
    expect(modal(1)).toContain('Detection failed')
    await store[action]('codex')
    expect(modal(0)).not.toContain('Codex operation failed')
    expect(modal(1)).toContain('Antigravity operation failed')
    expect(modal(0)).toContain('Detection failed')
    expect(store.getSnapshot().phase).toBe('error')
    store.dispose()
  })

  it('reports selection failures only in the relevant session and can recover by restoring the native session model', async () => {
    const store = new KernelClientStore()
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ message: 'Failed to select model' }, { status: 409 }))
      .mockRejectedValueOnce(new Error('Native model unavailable'))
      .mockResolvedValueOnce(Response.json({ ok: true, provider: 'native', model: 'default' }))
    vi.stubGlobal('fetch', fetch)
    const modal = (activeSessionId?: string, selected = false) => renderToStaticMarkup(createElement(KernelModal, {
      kernel: { id: 'claude', name: 'Claude', installed: true, auth: 'ok', models: [] } as unknown as KernelStatus,
      store,
      activeSessionId,
      selected,
      onClose: () => {},
    }))
    expect(await store.selectKernel('session-1', 'claude')).toBe(false)
    expect(modal('session-1')).toContain('(409) Failed to select model')
    expect(modal('session-2')).not.toContain('Failed to select model')
    expect(modal()).not.toContain('Failed to select model')
    expect(await store.selectKernel('session-1', null)).toBe(false)
    expect(modal('session-1', true)).toContain('Native model unavailable')
    expect(await store.selectKernel('session-1', null)).toBe(true)
    expect(fetch).toHaveBeenLastCalledWith('/api/third-kernel/select', expect.objectContaining({ body: JSON.stringify({ sessionId: 'session-1', kernelId: null }) }))
    expect(store.getSnapshot()).toMatchObject({ busySelect: false, error: null, selectionError: null })
    store.dispose()
  })

  it('rechecks external login and pins maintenance to the displayed executable', async () => {
    const store = new KernelClientStore()
    const kernel = { id: 'agy', installed: true, executablePath: 'test/agy.exe', auth: 'ok' }
    const calls: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (!init.body)
        return Response.json({ kernels: [kernel] })
      const body = JSON.parse(init.body)
      calls.push(body)
      if (body.authOnly)
        return Response.json({ kernels: [{ ...kernel, auth: 'missing' }] })
      return Response.json({ kernel: { ...kernel, installed: body.action !== 'uninstall' } })
    }))
    try {
      await store.load()
      await store.load('auth')
      expect(store.getSnapshot().kernels[0].auth).toBe('missing')
      await store.startInstall('agy', 'upgrade')
      await store.startInstall('agy', 'uninstall')
      expect(calls).toEqual([{ authOnly: true }, ...['upgrade', 'uninstall'].map(action => ({ action, kernelId: 'agy', expectedPath: kernel.executablePath }))])
      expect(store.getSnapshot().kernels[0].installed).toBe(false)
    }
    finally {
      store.dispose()
    }
  })

  it('cancels the exact pending login even if the dialog closes before the login response', async () => {
    const store = new KernelClientStore()
    const kernel = { id: 'codex', installed: true, auth: 'missing' }
    let respond!: (response: Response) => void
    const login = new Promise<Response>((resolve) => {
      respond = resolve
    })
    const job = { kernelId: 'codex', method: 'device-code', loginId: 'login-1', state: 'waiting' }
    const calls: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (!init.body)
        return Response.json({ kernels: [kernel] })
      const body = JSON.parse(init.body)
      calls.push(body)
      if (body.action === 'login')
        return login
      return Response.json({ kernel: { ...kernel, loginJob: { ...job, state: 'cancelled' } } })
    }))
    try {
      await store.load()
      const start = store.startLogin('codex')
      const close = store.dismissLogin('codex')
      respond(Response.json({ job, kernel: { ...kernel, loginJob: job } }))
      await Promise.all([start, close])
      expect(calls[0]).toMatchObject({ kernelId: 'codex', action: 'login', method: 'device-code' })
      expect(calls.at(-1)).toEqual({ kernelId: 'codex', action: 'cancel', loginId: job.loginId })
      expect(store.getSnapshot().kernels[0].loginJob?.state).toBe('cancelled')
      await store.dismissLogin('codex')
      expect(calls).toHaveLength(2)
    }
    finally {
      store.dispose()
    }
  })

  it('sends allow-chatgpt-login when the user authorizes ChatGPT login from a disabled config', async () => {
    const store = new KernelClientStore()
    const kernel = { id: 'codex', installed: true, auth: 'missing' }
    const calls: unknown[] = []
    const job = { kernelId: 'codex', method: 'device-code', loginId: 'login-2', state: 'waiting', code: 'ABCD-12345' }
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (!init.body)
        return Response.json({ kernels: [kernel] })
      const body = JSON.parse(init.body)
      calls.push(body)
      return Response.json({ kernel: { ...kernel, loginJob: job } })
    }))
    try {
      await store.load()
      await store.allowChatGptLogin('codex')
      expect(calls[0]).toEqual({ kernelId: 'codex', action: 'allow-chatgpt-login' })
      expect(store.getSnapshot().kernels[0].loginJob).toMatchObject({ state: 'waiting', code: 'ABCD-12345' })
    }
    finally {
      store.dispose()
    }
  })

  it('store loads kernels, updates install/login state, and stops cleanly on dispose', async () => {
    const sampleKernel: KernelStatus = {
      id: 'agy',
      name: 'Antigravity',
      provider: 'third-kernel-agy',
      command: 'agy',
      installed: false,
      auth: 'missing',
      models: [],
      modelsLoaded: false,
      install: { supported: true, kind: 'agy-release', label: 'Antigravity CLI' },
    }

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/backends'))
        return Response.json({ kernels: [sampleKernel] })
      if (url.endsWith('/install')) {
        return Response.json({
          job: { kernelId: 'agy', stage: 'complete', tail: ['Installed'] },
          kernel: { ...sampleKernel, installed: true, installJob: { kernelId: 'agy', stage: 'complete', tail: ['Installed'] } },
        })
      }
      return Response.json({})
    }))

    const store = new KernelClientStore()
    await store.load(false)
    expect(store.getSnapshot().phase).toBe('ready')
    expect(store.getSnapshot().kernels).toHaveLength(1)

    await store.startInstall('agy')
    expect(store.getSnapshot().kernels[0]?.installed).toBe(true)

    store.setLocale('en-US')
    expect(store.getSnapshot().locale).toBe('en-US')
    store.dispose()
  })
})
