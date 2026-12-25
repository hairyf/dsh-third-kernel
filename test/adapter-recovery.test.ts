import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverEvent, KernelDriverSession } from '../src/host/drivers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { DRIVERS } from '../src/host/drivers'
import { KernelSessionStore } from '../src/host/session-store'

const sessionId = 'recovery-test'
const adapters: LocalKernelAdapter[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(adapters.splice(0).map(adapter => adapter.dispose()))
})

function message(id: string, kind = 'user'): RequestMessage {
  return {
    id,
    role: kind === 'assistant' ? 'assistant' : 'user',
    source: { kind },
    content: [{ type: 'text', text: id }],
  } as unknown as RequestMessage
}

function harness(firstAttempt?: (emit: (event: DriverEvent) => void) => void) {
  const store = new KernelSessionStore({ disabled: true })
  const prompts: string[] = []
  const session: KernelDriverSession = {
    id: 'cli',
    kernelId: 'agy',
    cwd: '.',
    dead: false,
    resumed: true,
    cancel: () => {},
    close: async () => {},
    runTurn: async (request, emit) => {
      prompts.push(request.blocks.map(block => block.type === 'text' ? block.text : '').join('\n'))
      if (firstAttempt && prompts.length === 1) {
        firstAttempt(emit)
        return
      }
      emit({ type: 'accepted' })
      emit({ type: 'done', stopReason: 'stop' })
    },
  }
  vi.spyOn(DRIVERS.agy, 'openSession').mockResolvedValue(session)
  const adapter = new LocalKernelAdapter({
    discovery: { recheckAuth: async () => ({ installed: true, executable: {}, auth: 'ok' }) } as unknown as LocalKernelAdapterDeps['discovery'],
    getModels: () => [],
    probeModels: async () => [],
    resolveCwd: () => '.',
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    sessionStore: store,
  })
  adapters.push(adapter)
  const run = async (...messages: RequestMessage[]) => {
    const chunks: StreamChunk[] = []
    const options = { provider: 'third-kernel-agy', sessionId, messages, model: 'default', system: 'new prompt' }
    for await (const chunk of adapter.stream(options as unknown as GenerateOptions))
      chunks.push(chunk)
    return chunks.at(-1)
  }
  return { store, adapter, run, prompts, record: () => store.get(sessionId, 'agy') }
}

describe('adapter delivery recovery', () => {
  it.each(['throw', 'event'])('keeps the cursor and staged context on an unconfirmed start (%s)', async (failure) => {
    const { adapter, run, prompts, record, store } = harness((emit) => {
      emit({ type: 'accepted' })
      emit({ type: 'context', size: 50_000 })
      if (failure === 'throw')
        throw new Error('prompt RPC failed')
      emit({ type: 'error', message: 'prompt RPC failed' })
    })
    store.patch(sessionId, 'agy', { cliSessionId: 'cli', handedId: 'clock', promptHash: 'previous', pendingContext: [{ id: 'clock', text: 'stored time' }] })
    const history = [message('clock', 'time-context'), message('new request')]
    expect(await run(...history)).toMatchObject({ reason: { kind: 'error' } })
    expect(prompts).toHaveLength(1)
    expect(record()).toMatchObject({ handedId: 'clock', promptHash: 'previous', pendingContext: [{ text: 'stored time' }] })
    if (failure === 'event')
      await adapter.closeSession(sessionId)
    expect(await run(...history)).toMatchObject({ reason: { kind: 'stop' } })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toBe(prompts[0])
    expect(prompts[1]).toContain('stored time')
    expect(record()).toMatchObject({ handedId: 'new request', pendingContext: [] })
    expect(record()?.promptHash).not.toBe('previous')
  })

  it.each<DriverEvent>([
    { type: 'accepted', turnId: 'confirmed' },
    { type: 'text', text: 'already answered' },
    { type: 'tool', phase: 'started', id: '1', name: 'write', kind: 'edit', title: 'write' },
  ])('does not replay a confirmed dispatch after an exit ($type)', async (confirmation) => {
    const { run, prompts, record } = harness((emit) => {
      emit(confirmation)
      throw new Error('process exited')
    })
    expect(await run(message('do once'))).toMatchObject({ reason: { kind: 'error' } })
    expect(record()?.handedId).toBe('do once')
    await run(message('do once'))
    expect(prompts).toHaveLength(1)
  })

  it('replays bounded history on a missing cursor but never re-runs answered input', async () => {
    const { run, prompts, store } = harness()
    store.patch(sessionId, 'agy', { cliSessionId: 'cli', handedId: 'removed' })
    await run(message('earlier question'), message('earlier reply', 'assistant'), message('internal', 'skill-catalog'), message('new request'))
    expect(prompts[0]).toContain('earlier question')
    expect(prompts[0]).toContain('earlier reply')
    expect(prompts[0]).not.toContain('internal')
    expect(prompts[0]).toMatch(/\[End previous context\]\s+new request$/)
    await run(message('another question'), message('another answer', 'assistant'), message('notice', 'agent-instructions'))
    expect(prompts).toHaveLength(1)
  })

  it('does not turn cold instructions into a request or include DSH-only context on retry', async () => {
    const { run, prompts } = harness()
    const instructions = [message('internal', 'runtime-context'), message('rules', 'agent-instructions')]
    await run(...instructions)
    expect(prompts).toEqual([])
    await run(...instructions, message('request'))
    expect(prompts[0]).not.toContain('internal')
    expect(prompts[0]?.match(/rules/g)).toHaveLength(1)
    expect(prompts[0]).toContain('request')
  })

  it('keeps the entire unread batch outside the truncated replay window', async () => {
    const { run, prompts, record } = harness()
    const long = 'a'.repeat(2600)
    await run(message('history'), message('done', 'assistant'), message(long), message('clock', 'time-context'), message('second'), message('third'))
    const live = prompts[0]?.split('[End previous context]').at(-1)
    expect(live).toContain(long)
    expect(live).toMatch(/second\s+third$/)
    expect(prompts[0]?.match(/clock/g)).toHaveLength(1)
    expect(record()?.handedId).toBe('third')
  })

  it('keeps confirmed input out of the live batch when resume drops the old session', async () => {
    const { run, prompts, store, record } = harness()
    store.patch(sessionId, 'agy', { cliSessionId: 'lost', handedId: 'already sent' })
    await run(message('already sent'), message('first new'), message('second new'))
    expect(prompts[0]?.split('[End previous context]').at(-1)?.trim()).toMatch(/^first new\s+second new$/)
    expect(record()?.handedId).toBe('second new')
  })

  it('skips already answered delta actions when returning from another provider', async () => {
    const { run, prompts, store } = harness()
    store.patch(sessionId, 'agy', { cliSessionId: 'cli', handedId: 'old cursor' })
    const history = [message('old cursor'), message('previous operation'), message('done', 'assistant')]
    await run(...history, message('follow-up'))
    expect(prompts).toEqual(['follow-up'])
  })

  it('does not replay a dispatched action when only its foreign receipt remains', async () => {
    const receipt = { role: 'tool', id: 'result', toolCallId: 'foreign', content: [{ type: 'text', text: 'already done' }] } as unknown as RequestMessage
    const { run, prompts } = harness()
    await run(message('do not repeat'), receipt)
    expect(prompts).toHaveLength(0)
    await run(message('do not repeat'), receipt, message('new task'))
    expect(prompts).toEqual(['new task'])
  })
})
