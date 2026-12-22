import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { KernelDriverSession } from '../src/host/drivers'
import type { KernelHostHandle } from '../src/host/service/kernel'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelDiscovery } from '../src/host/discovery'
import { DRIVERS } from '../src/host/drivers'
import { kernel } from '../src/host/service/kernel'
import { KernelSessionStore } from '../src/host/session-store'

const owners: Array<KernelHostHandle | LocalKernelAdapter> = []
const request = { sessionId: 'sess', kernelId: 'codex' as const, prompt: 'summarize' }
const executable = { file: 'fake', prefixArgs: [], displayPath: 'fake' }

afterEach(async () => {
  await Promise.all(owners.splice(0).map(owner => owner.dispose()))
  vi.restoreAllMocks()
})

function harness(overrides: Partial<KernelDriverSession> = {}) {
  const session: KernelDriverSession = {
    id: 'saved',
    kernelId: 'codex',
    cwd: '/work',
    dead: false,
    resumed: true,
    runTurn: vi.fn(async () => {}),
    compact: vi.fn(async () => true),
    cancel: vi.fn(),
    close: vi.fn(async () => {}),
    ...overrides,
  }
  const open = vi.spyOn(DRIVERS.codex, 'openSession').mockResolvedValue(session)
  const auth = vi.spyOn(KernelDiscovery.prototype, 'recheckAuth').mockResolvedValue({ id: 'codex', installed: true, auth: 'ok', executable })
  return { session, open, auth }
}

function host(bound = true) {
  const ctx = { get: () => undefined, logger: { warn: () => {} } } as unknown as Context
  // Seed the actual instance's in-memory store without touching any profile.
  const get = vi.spyOn(KernelSessionStore.prototype, 'get')
  const owner = kernel.create(ctx, { disableStartupProbe: true, sessionStorePath: 'unused-maintenance-test.json' })
  vi.spyOn(KernelSessionStore.prototype, 'patch').mockImplementation((_sessionId, route, patch) => ({ ...patch, route }))
  owners.push(owner)
  if (bound)
    get.mockReturnValue({ route: 'codex', cliSessionId: 'saved', cwd: '/work', compactions: 1 })
  return owner
}

describe('local kernel maintenance', () => {
  it.each(['compact', 'note'] as const)('rejects %s without a binding before starting a CLI', async (method) => {
    const { open } = harness()
    const api = host(false).hostApi()
    await expect(api[method](request)).rejects.toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
    expect(open).not.toHaveBeenCalled()
  })

  it.each([{ resumed: false }, { id: 'different' }, { idConfirmed: false }])('does not maintain a replacement thread %o', async (flags) => {
    const { session } = harness(flags)
    const api = host().hostApi()
    await expect(api.note(request)).rejects.toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
    await expect(api.compact(request)).rejects.toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
    expect(session.runTurn).not.toHaveBeenCalled()
    expect(session.compact).not.toHaveBeenCalled()
    expect(session.close).toHaveBeenCalledTimes(2)
    expect(api.context('sess')).toEqual([])
  })

  it('counts only a successful compaction in the requested thread', async () => {
    const { open, session } = harness()
    const api = host().hostApi()
    await expect(api.compact(request)).resolves.toBe(true)
    expect(open).toHaveBeenCalledWith(executable, expect.objectContaining({ resumeId: 'saved', cwd: '/work' }))
    expect(session.close).toHaveBeenCalledOnce()
    expect(KernelSessionStore.prototype.patch).toHaveBeenCalledWith('sess', 'codex', { compactions: 2, context: { stale: true } })
  })

  it('runs an isolated ask and a resumed note without blocking on questions or granting permissions', async () => {
    const question = vi.fn()
    const permission = vi.fn()
    const { open } = harness({
      runTurn: async (turn, emit) => {
        expect(turn).toMatchObject({ permissionMode: 'read-only', approvalPolicy: 'never' })
        emit({ type: 'question', id: 'q', questions: [{ id: 'q', question: 'which?' }], reply: question })
        emit({ type: 'permission', id: 'p', title: 'run', options: [{ kind: 'reject_once', name: 'No', optionId: 'no' }], reply: permission })
        emit({ type: 'text', text: 'answer' })
      },
    })
    const api = host().hostApi()
    await expect(api.ask(request)).resolves.toBe('answer')
    await expect(api.note(request)).resolves.toBe('answer')
    expect(open.mock.calls[0]?.[1]).not.toHaveProperty('resumeId')
    expect(open.mock.calls[1]?.[1].resumeId).toBe('saved')
    expect(question.mock.calls).toEqual([[null], [null]])
    expect(permission.mock.calls).toEqual([['no'], ['no']])
  })

  it('claims the key before opening, rejects overlapping maintenance and closes a late open after cancellation', async () => {
    const { open, session } = harness()
    let release!: () => void
    open.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve(session)
    }))
    const owner = host()
    const api = owner.hostApi()
    const first = api.note(request)
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
    await expect(api.compact(request)).rejects.toMatchObject({ code: 'LOCAL_AGENT_BUSY' })
    await owner.closeSession('sess')
    release()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(session.runTurn).not.toHaveBeenCalled()
    expect(session.close).toHaveBeenCalledOnce()
    await expect(api.compact(request)).resolves.toBe(true)
  })

  it('does not interrupt an opening or suspended conversation', async () => {
    const { session } = harness({
      runTurn: async (_, emit) => {
        emit({ type: 'question', id: 'q', questions: [{ id: 'q', question: 'which?' }], reply: () => {} })
      },
    })
    const adapter = new LocalKernelAdapter({
      discovery: new KernelDiscovery(),
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => '/work',
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
    })
    owners.push(adapter)
    const stream = adapter.stream({
      sessionId: 'sess',
      provider: 'third-kernel-codex',
      model: 'default',
      tools: [{ name: 'ask_user_question', description: 'Ask', parameters: { type: 'object' } }],
      messages: [{ role: 'user', id: 'u', content: [{ type: 'text', text: 'ask' }] }],
    } as unknown as GenerateOptions)
    const work = vi.fn(async () => true)
    const run = async () => {
      const calls = []
      for await (const chunk of stream) {
        if (chunk.type === 'block-end' && chunk.block.type === 'tool-call')
          calls.push(chunk.block.name)
      }
      expect(calls).toEqual(['ask_user_question'])
    }
    const step = run()
    await expect(adapter.withMaintenance('sess', 'codex', undefined, work)).rejects.toMatchObject({ code: 'LOCAL_AGENT_BUSY' })
    await step
    await expect(adapter.withMaintenance('sess', 'codex', undefined, work)).rejects.toMatchObject({ code: 'LOCAL_AGENT_BUSY' })
    expect(work).not.toHaveBeenCalled()
    expect(session.close).not.toHaveBeenCalled()
    expect(session.cancel).not.toHaveBeenCalled()
  })
})
