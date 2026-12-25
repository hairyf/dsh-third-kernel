import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverEvent, DriverTurnRequest, KernelDriverSession } from '../src/host/drivers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { KERNEL_ACTIVITY_TOOL_NAME, KernelActivityCalls } from '../src/host/activity-calls'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelDiscovery } from '../src/host/discovery'

const openSession = vi.hoisted(() => vi.fn<() => Promise<KernelDriverSession>>())
vi.mock('../src/host/drivers', async importOriginal => ({
  ...await importOriginal<typeof import('../src/host/drivers')>(),
  driverFor: () => ({ openSession }),
}))

function user(id: string, text: string, kind = 'user'): RequestMessage {
  return { id, role: 'user', source: { kind }, content: [{ type: 'text', text }] } as unknown as RequestMessage
}

function result(toolCallId: string, text: string): RequestMessage {
  return { id: 'result', role: 'tool', toolCallId, content: [{ type: 'text', text }] } as unknown as RequestMessage
}

async function suspend(kind: 'activity' | 'question' | 'stream' | 'batch', discovery?: KernelDiscovery, interruptOnSteer = false) {
  const calls = new KernelActivityCalls()
  const turns: DriverTurnRequest[] = []
  const reply = vi.fn()
  const steer = vi.fn<NonNullable<KernelDriverSession['steer']>>()
  const toolRunning = vi.fn(() => false)
  const readImage = vi.fn<NonNullable<LocalKernelAdapterDeps['readImage']>>()
  let adapter: LocalKernelAdapter
  let emit!: (event: DriverEvent) => void
  let release!: () => void
  const cancel = vi.fn(() => release())
  const close = vi.fn(async () => release())
  openSession.mockResolvedValue({
    id: 'cli',
    kernelId: 'codex',
    cwd: '.',
    dead: false,
    steer,
    toolRunning,
    interruptOnSteer,
    cancel,
    close,
    async runTurn(request, push) {
      turns.push(request)
      push({ type: 'accepted', turnId: `turn-${turns.length}` })
      if (turns.length > 1) {
        push({ type: 'text', text: 'new answer' })
        push({ type: 'done' })
        return
      }
      emit = push
      if (kind === 'question') {
        push({ type: 'question', id: 'native', questions: [{ id: 'color', question: 'Which color?' }], reply })
      }
      else if (kind === 'activity') {
        push({ type: 'tool', id: 'activity', phase: 'completed', kind: 'read', name: 'read', title: 'Read file' })
      }
      else if (kind === 'batch') {
        push({ type: 'tool', id: 'first', phase: 'started', kind: 'read', name: 'read', title: 'First' })
        adapter.requestSteerBoundary('session', 'codex')
        push({ type: 'tool', id: 'late', phase: 'started', kind: 'read', name: 'read', title: 'Late' })
      }
      else {
        push({ type: 'thought', text: 'thinking' })
      }
      await new Promise<void>((resolve) => {
        release = resolve
      })
    },
  })
  adapter = new LocalKernelAdapter({
    readImage,
    discovery: discovery ?? {
      recheckAuth: async () => ({ installed: true, auth: 'ok', executable: { file: 'fake', prefixArgs: [], displayPath: 'fake' } }),
    } as unknown as LocalKernelAdapterDeps['discovery'],
    resolveCwd: () => '.',
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    getModels: () => [],
    probeModels: async () => [],
    beginActivityCall: (session, id, onAbort) => calls.open(session, id, onAbort),
    forgetActivityCall: id => calls.forget(id),
    activityToolAvailable: () => true,
  })
  onTestFinished(() => adapter.dispose())
  const run = async (messages: RequestMessage[], signal?: AbortSignal, compacted = false) => {
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      provider: 'third-kernel-codex',
      model: 'default',
      sessionId: 'session',
      messages: compacted ? messages : [user('first', 'go'), ...messages],
      tools: [
        { name: KERNEL_ACTIVITY_TOOL_NAME, description: 'observer', parameters: { type: 'object' } },
        { name: 'ask_user_question', description: 'Ask', parameters: { type: 'object' } },
      ],
      signal,
    } as unknown as GenerateOptions)) {
      chunks.push(chunk)
    }
    return chunks
  }
  const starting = run([])
  if (kind === 'stream') {
    await vi.waitFor(() => expect(turns).toHaveLength(1))
    adapter.requestSteerBoundary('different', 'codex')
    adapter.requestSteerBoundary('session', 'agy')
    adapter.requestSteerBoundary('session', 'codex')
    adapter.requestSteerBoundary('session', 'codex')
  }
  const first = await starting
  const call = first.find(chunk => chunk.type === 'tool-call-delta')
  if (!call?.id)
    throw new Error('Expected a suspended tool call')
  const queueDone = () => {
    emit({ type: 'text', text: 'old answer' })
    emit({ type: 'done' })
  }
  const finish = async () => {
    queueDone()
    release()
    // Let the runTurn promise and its completion handlers unwind.
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  return { run, finish, queueDone, release, turns, steer, toolRunning, emit, reply, cancel, close, id: call.id, first, calls, readImage }
}

describe('suspended kernel turns', () => {
  it('releases even the observers that start after a steer in the same batch', async () => {
    const { calls, first, steer, cancel } = await suspend('batch')
    const ids = first.flatMap(chunk => chunk.type === 'tool-call-delta' && chunk.id ? [chunk.id] : [])
    expect(ids).toHaveLength(2)
    for (const id of ids)
      await expect(calls.wait(id)).resolves.toMatchObject({ status: 'running' })
    expect(cancel).not.toHaveBeenCalled()
    expect(steer).not.toHaveBeenCalled()
  })

  it('coalesces a streaming checkpoint and sends only the user input admitted after compaction', async () => {
    const { first, run, finish, turns, steer, id } = await suspend('stream')
    expect(first.filter(chunk => chunk.type === 'tool-call-delta')).toHaveLength(1)
    expect(steer).not.toHaveBeenCalled()
    steer.mockImplementation(async () => {
      await finish()
      return true
    })
    await run([user('removed', 'history'), result(id, 'ack'), user('next', 'changed')], undefined, true)
    expect(steer.mock.calls[0]?.[0]).toEqual([{ type: 'text', text: 'changed' }])
    expect(turns).toHaveLength(1)
  })

  it('does not pass a settled answer to the stale prompt when interrupted by a human', async () => {
    const { run, cancel, reply, steer, turns, id } = await suspend('question', undefined, true)
    const answer = result(id, JSON.stringify({ answers: [{ id: 'color', selected: ['red'] }] }))
    await run([answer, user('next', 'redirect')])
    expect(cancel).toHaveBeenCalledOnce()
    expect(reply).toHaveBeenCalledExactlyOnceWith(null)
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(reply.mock.invocationCallOrder[0]!)
    expect(steer).not.toHaveBeenCalled()
    expect(turns[1]?.blocks).toEqual([{ type: 'text', text: expect.stringMatching(/Which color\?.*red[\s\S]+redirect$/) }])
  })

  it('does not resume when the user stops while cancel acknowledgement is pending', async () => {
    const { run, cancel, release, turns, id } = await suspend('activity', undefined, true)
    cancel.mockImplementation(() => {})
    const controller = new AbortController()
    const next = run([result(id, 'ack'), user('next', 'redirect')], controller.signal)
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    controller.abort()
    release()
    await expect(next).rejects.toMatchObject({ code: 'ABORTED' })
    expect(turns).toHaveLength(1)
  })

  it('isolates the old peer before reading a slow image and drops its late output', async () => {
    const { run, readImage, emit, cancel, turns, id } = await suspend('activity', undefined, true)
    let finishRead!: () => void
    const gate = new Promise<void>((resolve) => {
      finishRead = resolve
    })
    readImage.mockImplementation(async () => {
      await gate
      return { mediaType: 'image/png', data: Uint8Array.of(42) }
    })
    const image = { ...user('image', ''), content: [{ type: 'image', attachment: { mediaType: 'image/png' } }] } as unknown as RequestMessage
    const next = run([result(id, 'ack'), image])
    await vi.waitFor(() => expect(readImage).toHaveBeenCalledOnce())
    expect(cancel).toHaveBeenCalledOnce()
    expect(turns).toHaveLength(1)
    emit({ type: 'text', text: 'stale' })
    finishRead()
    const chunks = await next
    expect(chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : [])).toEqual(['new answer'])
    expect(turns[1]?.blocks).toEqual([{ type: 'image', mediaType: 'image/png', base64: 'Kg==' }])
  })

  it('closes the detached session if stopped while reading the replacement image', async () => {
    const { run, readImage, cancel, close, turns, id } = await suspend('activity', undefined, true)
    const controller = new AbortController()
    readImage.mockImplementation(async () => {
      controller.abort()
      throw controller.signal.reason
    })
    const image = { ...user('image', ''), content: [{ type: 'image', attachment: { mediaType: 'image/png' } }] } as unknown as RequestMessage
    await expect(run([result(id, 'ack'), image], controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(turns).toHaveLength(1)
  })

  it('does not cancel an interruptible peer for an injected context update', async () => {
    const { run, cancel, finish, turns, id } = await suspend('activity', undefined, true)
    const next = run([result(id, 'ack'), user('clock', 'now', 'time-context')])
    await finish()
    await next
    expect(cancel).not.toHaveBeenCalled()
    expect(turns).toHaveLength(1)
  })

  it('retries a busy refusal at tool idle rather than waiting for the whole task', async () => {
    const { run, finish, emit, toolRunning, turns, steer, id } = await suspend('activity')
    toolRunning.mockReturnValueOnce(true)
    steer.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const next = run([result(id, 'ack'), user('next', 'redirect')])
    await vi.waitFor(() => expect(steer).toHaveBeenCalledOnce())
    emit({ type: 'idle' })
    await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(2))
    expect(steer.mock.calls[1]?.[0]).toEqual(steer.mock.calls[0]?.[0])
    await finish()
    await next
    expect(turns).toHaveLength(1)
  })

  it('keeps refused inputs ordered once across another receipt and a missing done packet', async () => {
    const { run, release, emit, turns, steer, id } = await suspend('activity')
    steer.mockResolvedValueOnce(false).mockResolvedValue(true)
    const history = [result(id, 'ack'), user('second', 'one')]
    const resumed = run(history)
    await vi.waitFor(() => expect(steer).toHaveBeenCalledOnce())
    emit({ type: 'tool', id: 'another', phase: 'completed', kind: 'read', name: 'read', title: 'Another file' })
    const call = (await resumed).find(chunk => chunk.type === 'tool-call-delta')
    if (!call?.id)
      throw new Error('missing activity')
    const next = run([...history, result(call.id, 'ack'), user('third', 'two')])
    await new Promise<void>(resolve => setImmediate(resolve))
    release()
    await next
    expect(steer).toHaveBeenCalledOnce()
    expect(turns).toHaveLength(2)
    expect(turns[1]?.blocks).toEqual([{ type: 'text', text: expect.stringMatching(/^one\s+two$/) }])
  })

  it.each(['activity', 'question'] as const)('does not gate a live %s receipt on a second login process, but rechecks fresh input', async (kind) => {
    const discovery = new KernelDiscovery()
    const detected = { id: 'codex', installed: true, auth: 'ok', executable: { file: 'fake', displayPath: 'fake', prefixArgs: [] } } as const
    const probe = vi.spyOn(discovery, 'recheckAuth').mockResolvedValueOnce(detected).mockResolvedValue({ ...detected, auth: 'unknown' })
    vi.spyOn(discovery, 'current').mockReturnValue(detected)
    const { run, finish, queueDone, release, reply, id, turns } = await suspend(kind, discovery)
    if (kind === 'activity') {
      await finish()
    }
    else {
      reply.mockImplementation(() => {
        queueDone()
        release()
      })
    }
    const answer = result(id, JSON.stringify({ answers: [{ id: 'color', selected: ['blue'] }] }))
    expect((await run([answer])).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(probe).toHaveBeenCalledOnce()
    await expect(run([answer, user('next', 'new work')])).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(turns).toHaveLength(1)
  })

  it('will not reuse the original authorization after invalidation', async () => {
    const discovery = new KernelDiscovery()
    const detected = { id: 'codex', installed: true, auth: 'ok', executable: { file: 'fake', displayPath: 'fake', prefixArgs: [] } } as const
    const probe = vi.spyOn(discovery, 'recheckAuth').mockResolvedValueOnce(detected).mockResolvedValue({ ...detected, auth: 'missing' })
    const { run, id, reply } = await suspend('question', discovery)
    discovery.invalidate('codex')
    await expect(run([result(id, 'blue')])).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(reply).toHaveBeenCalledWith(null)
  })

  it('never requeues a steer whose delivery is uncertain', async () => {
    const { run, finish, turns, steer, id } = await suspend('activity')
    steer.mockImplementation(async () => {
      await finish()
      throw Object.assign(new Error('Steer acknowledgement lost'), { code: 'LOCAL_AGENT_EXIT' })
    })
    await expect(run([result(id, 'ack'), user('second', 'only once')])).rejects.toMatchObject({ code: 'LOCAL_AGENT_EXIT' })
    expect(steer).toHaveBeenCalledOnce()
    expect(turns).toHaveLength(1)
  })

  it('keeps the suspension and its output across a context-only request and an unrelated ACK', async () => {
    const { run, finish, turns, steer, cancel, id } = await suspend('activity')
    const controller = new AbortController()
    await expect(run([user('time', 'clock update', 'time-context')], controller.signal)).rejects.toThrow('waiting for a tool result')
    controller.abort()
    expect(cancel).not.toHaveBeenCalled()
    await finish()
    await expect(run([result('unknown', 'unrelated')])).rejects.toThrow('waiting for a tool result')
    const chunks = await run([result(id, 'observer ack')])
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'old answer' }))
    expect(turns).toHaveLength(1)
    expect(steer).not.toHaveBeenCalled()
    await run([result(id, 'observer ack'), user('next', 'follow up')])
    expect(turns[1]?.blocks).toEqual([{ type: 'text', text: expect.stringContaining('clock update') }])
  })

  it('drains queued output and dispatches user input once if the turn finishes while steer is pending', async () => {
    const { run, finish, turns, steer, id } = await suspend('activity')
    steer.mockImplementation(async () => {
      await finish()
      return false
    })
    const chunks = await run([result(id, 'observer ack'), user('next', 'follow up')])
    expect(steer).toHaveBeenCalledOnce()
    expect(turns).toHaveLength(2)
    expect(turns[1]?.blocks).toEqual([{ type: 'text', text: 'follow up' }])
    expect(chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : [])).toEqual(['old answer', 'new answer'])
    expect(chunks.filter(chunk => chunk.type === 'finish')).toEqual([{ type: 'finish', reason: { kind: 'stop' } }])
  })

  it('keeps the answer emitted synchronously by a live question reply without replaying the result', async () => {
    const { run, queueDone, release, turns, reply, id } = await suspend('question')
    reply.mockImplementation(() => {
      queueDone()
      release()
    })
    const chunks = await run([result(id, JSON.stringify({ answers: [{ id: 'color', selected: ['red'] }] }))])
    expect(turns).toHaveLength(1)
    expect(chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : [])).toEqual(['old answer'])
  })

  it.each(['finished', 'done queued'])('sends a late native answer to a new turn and discards stale output (%s)', async (phase) => {
    const { run, finish, queueDone, release, turns, steer, reply, id } = await suspend('question')
    if (phase === 'finished')
      await finish()
    else
      queueDone()
    const answers = [{ id: 'color', selected: ['red'], custom: 'scarlet' }]
    const answer = JSON.stringify({ answers })
    const resumed = run([result(id, answer)])
    if (phase === 'done queued') {
      await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce())
      expect(turns).toHaveLength(1)
      release()
    }
    const chunks = await resumed
    expect(reply).toHaveBeenCalledExactlyOnceWith(answers)
    expect(steer).not.toHaveBeenCalled()
    expect(turns).toHaveLength(2)
    expect(turns[1]?.blocks).toEqual([{ type: 'text', text: expect.stringContaining(`ask_user_question → ${answer}`) }])
    expect(chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : [])).toEqual(['new answer'])
  })
})
