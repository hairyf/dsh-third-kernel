import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { KernelStatus } from '../src/shared/types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: () => null,
  Input: () => null,
  Menu: () => null,
  MenuItemButton: () => null,
  Modal: () => null,
  StateDot: () => null,
  Tag: () => null,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

const { apply: applyClient, inject: clientInject, name: clientName } = await import('../src/client')
const { KernelClientStore } = await import('../src/client/store/kernel-store')
const { kernelActions } = await import('../src/client/components/kernel-settings')
const { InstallProgressBar } = await import('../src/client/components/kernel-modal')
const { resolveMessages } = await import('../src/client/locales')
const { SidebarSessionKernelBadge } = await import('../src/client/components/session-kernel-badge')
const { kernelIdFromProvider, PLUGIN_ID, providerFromKernelId } = await import('../src/shared/constants')

afterEach(() => {
  vi.restoreAllMocks()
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
    expect(kernelActions(installed).upgrade).toBe(false)
    expect(kernelActions(installed, { ...current, updateAvailable: true }).upgrade).toBe(false)
    const newer = { ...current, updateAvailable: true, latestVersion: '1.6.0' }
    expect(kernelActions({ ...installed, auth: 'ok' }, newer)).toEqual({ signedIn: true, install: false, login: false, upgrade: true, uninstall: true })
    expect(kernelActions(installed, { ...newer, manageable: false })).toMatchObject({ upgrade: false, uninstall: false })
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
