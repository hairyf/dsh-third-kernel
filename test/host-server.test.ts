import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { BackendsResponse } from '../src/shared/types'
import process from 'node:process'
import { describe, expect, it, vi } from 'vitest'
import { apply, inject, name } from '../src'
import { KernelHostService } from '../src/host/service'
import * as terminal from '../src/host/utils/terminal'
import { API_PREFIX, PLUGIN_ID } from '../src/shared/constants'

function createMinimalHostContext() {
  const routes = new Map<string, ConnectionFetchRoute>()
  const effects: Array<() => unknown> = []
  const registeredAdapters: Array<{ providers: string[], adapter: LlmAdapter }> = []
  const emitted: Array<{ event: string, args: unknown[] }> = []

  const ctx = {
    connection: {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    },
    llm: {
      registerAdapter: (providers: string[], adapter: LlmAdapter) => {
        const record = { providers: [...providers], adapter }
        registeredAdapters.push(record)
        const handle = Object.assign(
          () => {
            const idx = registeredAdapters.indexOf(record)
            if (idx !== -1)
              registeredAdapters.splice(idx, 1)
          },
          {
            replace: (next: string[]) => {
              record.providers = [...next]
            },
          },
        )
        return handle
      },
    },
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    get: (_key: string) => undefined,
    on: (_event: string, _listener: unknown) => () => {},
    emit: (event: string, ...args: unknown[]) => {
      emitted.push({ event, args })
    },
    effect: (fn: () => (() => unknown) | void) => {
      const cleanup = fn()
      if (cleanup)
        effects.push(cleanup)
      return () => {}
    },
  }

  return {
    ctx: ctx as unknown as Context,
    routes,
    registeredAdapters,
    emitted,
    async dispose() {
      for (const cleanup of effects.reverse())
        await cleanup()
    },
  }
}

describe('host plugin registration & HTTP routes', () => {
  it('automatically exposes supported installations without tying discovery to PATH writes', async () => {
    const env = createMinimalHostContext()
    const service = new KernelHostService(env.ctx, { disableStartupProbe: true, disableSessionPersistence: true })
    const executable = { file: 'fixture', displayPath: 'fixture', prefixArgs: [] }
    vi.spyOn(service.discovery, 'detect').mockResolvedValue([
      { id: 'codex', installed: true, executable, auth: 'missing' },
      { id: 'claude', installed: true, executable, auth: 'missing' },
      { id: 'agy', installed: true, executable, auth: 'missing' },
    ])
    vi.spyOn(terminal, 'canEnableTerminal').mockImplementation(id => id !== 'claude')
    vi.spyOn(terminal, 'terminalAvailable').mockReturnValue(false)
    const enable = vi.spyOn(terminal, 'enableTerminal').mockResolvedValue(undefined).mockRejectedValueOnce(new Error('read only'))
    try {
      await service.startup()
      await service.detectAll({ refresh: true })
      expect(enable.mock.calls.map(([id]) => id)).toEqual(['codex', 'agy'])
      expect(service.snapshotOne('codex').installed).toBe(true)
    }
    finally {
      await service.dispose()
      vi.restoreAllMocks()
    }
  })

  it('declares minimal core injections and canonical plugin name', () => {
    expect(name).toBe(PLUGIN_ID)
    expect(inject).toEqual(['connection', 'llm'])
  })

  it('registers /api/third-kernel/* synchronously on apply() with only connection + llm present (never 404)', async () => {
    const env = createMinimalHostContext()
    apply(env.ctx, {
      disableStartupProbe: true,
      discovery: {
        resolveExecutable: async () => undefined,
      },
    })

    // Routes must exist immediately and synchronously — zero async delay, zero 404.
    expect(env.routes.has(`${API_PREFIX}/backends`)).toBe(true)
    expect(env.routes.has(`${API_PREFIX}/detect`)).toBe(true)
    expect(env.routes.has(`${API_PREFIX}/models/refresh`)).toBe(true)
    expect(env.routes.has(`${API_PREFIX}/install`)).toBe(true)
    expect(env.routes.has(`${API_PREFIX}/auth`)).toBe(true)
    expect(env.routes.has(`${API_PREFIX}/select`)).toBe(true)

    const backendsRoute = env.routes.get(`${API_PREFIX}/backends`)!
    const res = await backendsRoute.fetch(new Request(`http://127.0.0.1${API_PREFIX}/backends`, { method: 'GET' }))
    expect(res.status).toBe(200)
    const body = await res.json() as BackendsResponse
    expect(body.kernels.map(k => k.id)).toEqual(['codex', 'claude', 'agy'])
    expect(body.kernels.every(k => k.installed === false)).toBe(true)

    // Invalid kernelId returns 400 RequestError.
    const installRoute = env.routes.get(`${API_PREFIX}/install`)!
    const badRes = await installRoute.fetch(new Request(`http://127.0.0.1${API_PREFIX}/install`, {
      method: 'POST',
      body: JSON.stringify({ kernelId: 'unknown', action: 'start' }),
    }))
    expect(badRes.status).toBe(400)

    for (const action of ['upgrade', 'uninstall', 'enable-terminal', 'unknown']) {
      const response = await installRoute.fetch(new Request(`http://localhost${installRoute.path}`, {
        method: 'POST',
        body: JSON.stringify({ kernelId: 'agy', action }),
      }))
      expect(response.status).toBe(400)
    }
    const check = await installRoute.fetch(new Request(`http://localhost${installRoute.path}`, {
      method: 'POST',
      body: JSON.stringify({ kernelId: 'agy', action: 'check' }),
    }))
    expect(await check.json()).toMatchObject({ update: { updateAvailable: false, manageable: false }, job: { stage: 'idle' } })

    for (const [kernelId, method] of [['claude', 'api-key'], ['agy', 'device-code'], ['codex', 'other']]) {
      const route = env.routes.get(`${API_PREFIX}/auth`)!
      const response = await route.fetch(new Request(`http://localhost${route.path}`, {
        method: 'POST',
        body: JSON.stringify({ kernelId, action: 'login', method }),
      }))
      expect(response.status).toBe(400)
    }
    await env.dispose()
    expect(env.routes.size).toBe(0)
  })

  it('polls the current login job without spawning additional CLI probes', async () => {
    const env = createMinimalHostContext()
    const stub = `
      if (process.argv.includes('--version')) console.log('0.177.4')
      else if (process.argv.includes('status')) { console.error('Not logged in'); process.exitCode = 1 }
      else { console.log('https://auth.openai.com/codex/device\\nABCD-12345'); setInterval(() => {}, 1000) }
    `
    const resolveExecutable = vi.fn(async () => ({ file: process.execPath, prefixArgs: ['-e', stub, '--'], displayPath: 'codex' }))
    const opened: string[] = []
    apply(env.ctx, {
      disableStartupProbe: true,
      discovery: { resolveExecutable },
      openBrowser: (url) => {
        opened.push(url)
      },
    })
    const route = env.routes.get(`${API_PREFIX}/auth`)!
    async function call(action: string) {
      const response = await route.fetch(new Request(`http://localhost${route.path}`, {
        method: 'POST',
        body: JSON.stringify({ action, kernelId: 'codex' }),
      }))
      expect(response.status).toBe(200)
      return response.json()
    }
    try {
      const { job } = await call('login')
      expect(job.state).toBe('waiting')
      expect(opened).toEqual(['https://auth.openai.com/codex/device'])
      expect((await call('status')).job).toEqual(job)
      expect((await call('status')).job).toEqual(job)
      expect(resolveExecutable).toHaveBeenCalledTimes(1)
      expect((await call('cancel')).job).toMatchObject({ state: 'cancelled' })
      expect(JSON.stringify(await call('status'))).not.toContain('ABCD-12345')
    }
    finally {
      await env.dispose()
    }
  })

  it('restores the original DSH model and effort after switching local kernels in one session', async () => {
    const env = createMinimalHostContext()
    const original = { provider: 'deepseek', model: 'flash', reasoningEffort: 'high' }
    let selected: { provider: string, model: string, reasoningEffort?: string } = original
    const agent = {
      session: {},
      model: {
        current: () => selected,
        select(next: typeof selected) {
          selected = next
        },
      },
    }
    const services = { agents: { get: () => agent }, agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'other' }) } }
    Object.assign(env.ctx, { get: (key: keyof typeof services) => services[key] })
    apply(env.ctx, { disableStartupProbe: true, discovery: {
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: ['-e', `console.log('1.5.31')`, '--'], displayPath: 'fixture' }),
    } })
    const route = env.routes.get(`${API_PREFIX}/select`)!
    async function select(kernelId: string | null) {
      const result = await route.fetch(new Request(`http://localhost${route.path}`, {
        method: 'POST',
        body: JSON.stringify({ sessionId: 'one', kernelId }),
      }))
      expect(result.status).toBe(200)
    }
    try {
      await select('agy')
      expect(selected.provider).toBe('third-kernel-agy')
      await select('codex')
      expect(selected.provider).toBe('third-kernel-codex')
      await select(null)
      expect(selected).toEqual(original)
      await select(null)
      expect(selected).toEqual(original)
    }
    finally {
      await env.dispose()
    }
  })

  it('unwraps cold-session { agent } from sessionController.resolveAgent and falls back to selectModel on { error }', async () => {
    const selectedCalls: unknown[] = []
    const fallbackCalls: unknown[] = []
    const routes = new Map<string, ConnectionFetchRoute>()
    const effects: Array<() => unknown> = []

    const services: Record<string, unknown> = {
      agents: { get: () => undefined },
      sessionController: {
        resolveAgent: async (sessionId: string) => {
          if (sessionId === 'cold_ok') {
            return {
              agent: {
                model: { select: (sel: unknown) => selectedCalls.push(sel) },
                session: {},
              },
            }
          }
          return { error: new Error('not-found') }
        },
        selectModel: async (req: unknown) => {
          fallbackCalls.push(req)
        },
      },
    }

    const ctx = {
      connection: {
        fetch: {
          register: (route: ConnectionFetchRoute) => {
            routes.set(route.path, route)
            return async () => {
              routes.delete(route.path)
            }
          },
        },
      },
      llm: {
        registerAdapter: () => Object.assign(() => {}, { replace: () => {} }),
      },
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
      get: (key: string) => services[key],
      on: () => () => {},
      emit: () => {},
      effect: (fn: () => (() => unknown) | void) => {
        const cleanup = fn()
        if (cleanup)
          effects.push(cleanup)
        return () => {}
      },
    } as unknown as Context

    apply(ctx, {
      disableStartupProbe: true,
      discovery: {
        resolveExecutable: async id => id === 'agy'
          ? { file: process.execPath, prefixArgs: ['-e', `console.log('1.5.31')`, '--'], displayPath: 'agy' }
          : undefined,
      },
    })

    const selectRoute = routes.get(`${API_PREFIX}/select`)!
    const okRes = await selectRoute.fetch(new Request(`http://127.0.0.1${API_PREFIX}/select`, {
      method: 'POST',
      body: JSON.stringify({ sessionId: 'cold_ok', kernelId: 'agy', model: 'gemini-4-neon' }),
    }))
    expect(okRes.status).toBe(200)
    expect(selectedCalls).toEqual([{ provider: 'third-kernel-agy', model: 'gemini-4-neon' }])

    const fbRes = await selectRoute.fetch(new Request(`http://127.0.0.1${API_PREFIX}/select`, {
      method: 'POST',
      body: JSON.stringify({ sessionId: 'cold_err', kernelId: 'agy' }),
    }))
    expect(fbRes.status).toBe(200)
    expect(fallbackCalls).toEqual([{ sessionId: 'cold_err', provider: 'third-kernel-agy', model: 'default' }])

    for (const cleanup of effects.reverse())
      await cleanup()
  })
})
