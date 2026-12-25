import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { apply } from '../src/host/apply'
import { KernelDiscovery } from '../src/host/discovery'
import { bindRequestSessions } from '../src/host/request-session'
import { kernel } from '../src/host/service/kernel'
import { KernelSessionStore } from '../src/host/session-store'
import { DEFAULT_MODEL_ID, KERNEL_IDS, providerFromKernelId } from '../src/shared/constants'

vi.mock('../src/host/server', () => ({ server: () => () => {} }))

const cacheKey = 'h:session:shared-parent-and-fork' as SessionId
const agy = providerFromKernelId('agy')

function agent(id: string, cwd: string, mode: 'danger-full-access' | 'workspace-write') {
  return { id, status: 'running', session: { id, header: { cwd }, mode } }
}

type TestAgent = ReturnType<typeof agent>
type PreStep = (event: { agent: TestAgent, signal: AbortSignal, modelSelection: { provider: string } }, next: () => void) => void

function host(...owners: TestAgent[]) {
  const agents = new Map(owners.map(owner => [owner.id, owner]))
  const approval = vi.fn(async (_request: { agent: TestAgent, toolName: string }) => 'allowed-once')
  const services: Record<string, unknown> = {
    agents: { get: (id: string) => agents.get(id), list: () => [...agents.values()] },
    sandboxPolicy: { resolve: ({ session }: TestAgent) => ({ mode: session.mode }) },
    approval: { request: approval, overrideOf: (session: TestAgent['session']) => session.mode === 'danger-full-access' ? 'never' : 'ask' },
  }
  let preStep: PreStep | undefined
  let inserted: ((event: unknown) => void) | undefined
  let dispose: (() => Promise<void>) | undefined
  let adapter!: LocalKernelAdapter
  const ctx = {
    get: (name: string) => services[name],
    effect: (start: () => typeof dispose) => { dispose = start() },
    on(name: string, callback: PreStep, options: { global: boolean }) {
      if (name === 'agent/inbox/inserted') {
        inserted = callback as (event: unknown) => void
        return () => {
          inserted = undefined
        }
      }
      if (name !== 'agent/pre-step')
        return () => {}
      expect(options.global).toBe(true)
      preStep = callback
      return () => {
        preStep = undefined
      }
    },
    llm: {
      registerAdapter(_routes: string[], registered: LocalKernelAdapter) {
        adapter = registered
        return () => {}
      },
    },
  } as unknown as Context
  return {
    ctx,
    agents,
    approval,
    dispose: () => dispose?.(),
    listening: () => preStep !== undefined,
    insert: (event: unknown) => inserted?.(event),
    step(owner: TestAgent, signal: AbortSignal, provider = agy) {
      const next = vi.fn()
      preStep?.({ agent: owner, signal, modelSelection: { provider } }, next)
      expect(next).toHaveBeenCalledOnce()
    },
    async run(request: GenerateOptions) {
      let text = ''
      for await (const chunk of adapter.stream(request)) {
        if (chunk.type === 'text-delta')
          text += chunk.text
      }
      return text
    },
  }
}

// DS Bot re-enters the provider with a frozen copy, not the loop's original
// request. The signal survives; the session id is a shared cache key.
function reenter(owner: TestAgent, signal: AbortSignal, provider = agy): GenerateOptions {
  const original: GenerateOptions = Object.freeze({
    provider,
    model: DEFAULT_MODEL_ID,
    sessionId: owner.id as SessionId,
    signal,
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: '/poteto-help' }] }],
  })
  return Object.freeze({ ...original, sessionId: cacheKey })
}

describe('host request session ownership', () => {
  it('only wakes the selected kernel for human next-step insertions and detaches on disposal', async () => {
    const human = { id: 'u', source: { kind: 'user' } }
    const context = { id: 'c', source: { kind: 'time-context' } }
    const owner = { ...agent('owner', '.', 'workspace-write'), model: { current: () => ({ provider: agy }) }, inbox: { nextStep: [context] } }
    const h = host(owner)
    const wake = vi.spyOn(LocalKernelAdapter.prototype, 'requestSteerBoundary')
    try {
      apply(h.ctx, { disableStartupProbe: true, disableSessionPersistence: true })
      h.insert({ agent: owner, message: human })
      h.insert({ agent: owner, message: context })
      expect(wake).not.toHaveBeenCalled()
      owner.inbox.nextStep.push(human)
      h.insert({ agent: owner, message: human })
      expect(wake).toHaveBeenCalledExactlyOnceWith('owner', 'agy')
      await h.dispose()
      h.insert({ agent: owner, message: human })
      expect(wake).toHaveBeenCalledOnce()
    }
    finally {
      wake.mockRestore()
      await h.dispose()
    }
  })

  it.each(KERNEL_IDS)('keeps concurrent %s owners isolated across re-entry and same-signal retries', (id) => {
    const provider = providerFromKernelId(id)
    const parent = agent('parent', '/parent', 'danger-full-access')
    const fork = agent('fork', '/fork', 'workspace-write')
    const h = host(parent, fork)
    const sessions = bindRequestSessions(h.ctx)
    const first = new AbortController().signal
    const second = new AbortController().signal
    h.step(parent, first, provider)
    h.step(fork, second, provider)
    const request = reenter(parent, first, provider)
    expect(sessions.resolve(request)).toBe(parent.id)
    expect(sessions.resolve(reenter(fork, second, provider))).toBe(fork.id)
    expect(sessions.resolve(Object.freeze({ ...request }))).toBe(parent.id)
    expect(request.sessionId).toBe(cacheKey)
    sessions.dispose()
    expect(h.listening()).toBe(false)
  })

  it('rejects unbound cache keys and expired, replaced or mismatched owners', () => {
    const owner = agent('real', '/project', 'danger-full-access')
    const h = host(owner)
    const sessions = bindRequestSessions(h.ctx)
    const turn = new AbortController()
    const request = reenter(owner, turn.signal)
    const expectInvalid = (input = request) => {
      expect(() => sessions.resolve(input)).toThrowError(expect.objectContaining({ code: 'INVALID_REQUEST' }))
    }
    expectInvalid()
    expectInvalid({ ...request, signal: undefined })
    expect(sessions.resolve({ ...request, sessionId: owner.id as SessionId })).toBe(owner.id)
    h.step(owner, turn.signal)
    expectInvalid({ ...request, provider: providerFromKernelId('codex') })
    owner.status = 'idle'
    expectInvalid()
    owner.status = 'running'
    h.agents.delete(owner.id)
    expectInvalid()
    h.agents.set(owner.id, { ...owner })
    expectInvalid()
    h.agents.set(owner.id, owner)
    h.step(owner, new AbortController().signal)
    expectInvalid()
    h.step(owner, turn.signal, 'native')
    expectInvalid()
    h.step(owner, turn.signal)
    turn.abort()
    expectInvalid()
    sessions.dispose()
  })

  it('routes ACP Run through the real host: full access auto-allows and workspace-write asks only its agent', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tk-request-session-'))
    const filePath = join(root, 'sessions.json')
    const parent = agent('parent', join(root, 'full'), 'danger-full-access')
    const fork = agent('fork', join(root, 'workspace'), 'workspace-write')
    const h = host(parent, fork)
    const script = fileURLToPath(new URL('./fixtures/host-request-session-agy.mjs', import.meta.url))
    const detected = {
      id: 'agy',
      installed: true,
      auth: 'ok',
      executable: { file: process.execPath, prefixArgs: [script], displayPath: script },
    } as const
    vi.spyOn(KernelDiscovery.prototype, 'detectOne').mockResolvedValue(detected)
    vi.spyOn(KernelDiscovery.prototype, 'recheckAuth').mockResolvedValue(detected)
    try {
      mkdirSync(parent.session.header.cwd)
      mkdirSync(fork.session.header.cwd)
      apply(h.ctx, { disableStartupProbe: true, disableMcpBridge: true, sessionStorePath: filePath })
      await kernel.refreshKernel('agy')
      const first = new AbortController().signal
      const second = new AbortController().signal
      h.step(parent, first)
      h.step(fork, second)
      await expect(h.run(reenter(parent, new AbortController().signal))).rejects.toMatchObject({ failure: { code: 'INVALID_REQUEST' } })
      const replies = await Promise.all([h.run(reenter(parent, first)), h.run(reenter(fork, second))])
      expect(replies).toEqual(['cli-full:auto:yes', 'cli-workspace:accept-edits:yes'])
      expect(h.approval).toHaveBeenCalledOnce()
      expect(h.approval.mock.calls[0][0].agent).toBe(fork)
      expect(h.approval.mock.calls[0][0].toolName).toBe('Run')

      const store = new KernelSessionStore({ filePath })
      expect(store.get(parent.id, 'agy')).toMatchObject({ cwd: parent.session.header.cwd, cliSessionId: 'cli-full' })
      expect(store.get(fork.id, 'agy')).toMatchObject({ cwd: fork.session.header.cwd, cliSessionId: 'cli-workspace' })
      expect(store.get(cacheKey, 'agy')).toBeUndefined()
    }
    finally {
      vi.restoreAllMocks()
      await h.dispose()
      rmSync(root, { recursive: true, force: true })
    }
    expect(h.listening()).toBe(false)
  }, 15_000)
})
