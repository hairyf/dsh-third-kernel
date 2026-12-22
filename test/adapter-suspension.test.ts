import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverEvent, DriverTurnRequest, KernelDriverSession } from '../src/host/drivers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { KERNEL_ACTIVITY_TOOL_NAME, KernelActivityCalls } from '../src/host/activity-calls'
import { LocalKernelAdapter } from '../src/host/adapter'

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

async function suspend(kind: 'activity' | 'question') {
  const calls = new KernelActivityCalls()
  const turns: DriverTurnRequest[] = []
  const reply = vi.fn()
  const steer = vi.fn<NonNullable<KernelDriverSession['steer']>>()
  let emit!: (event: DriverEvent) => void
  let release!: () => void
  const cancel = vi.fn(() => release())
  openSession.mockResolvedValue({
    id: 'cli',
    kernelId: 'codex',
    cwd: '.',
    dead: false,
    steer,
    cancel,
    close: async () => release(),
    async runTurn(request, push) {
      turns.push(request)
      push({ type: 'accepted', turnId: `turn-${turns.length}` })
      if (turns.length > 1) {
        push({ type: 'text', text: 'new answer' })
        push({ type: 'done' })
        return
      }
      emit = push
      if (kind === 'question')
        push({ type: 'question', id: 'native', questions: [{ id: 'color', question: 'Which color?' }], reply })
      else
        push({ type: 'tool', id: 'activity', phase: 'completed', kind: 'read', name: 'read', title: 'Read file' })
      await new Promise<void>((resolve) => {
        release = resolve
      })
    },
  })
  const adapter = new LocalKernelAdapter({
    discovery: {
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
  const run = async (messages: RequestMessage[], signal?: AbortSignal) => {
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      provider: 'third-kernel-codex',
      model: 'default',
      sessionId: 'session',
      messages: [user('first', 'go'), ...messages],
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
  const first = await run([])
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
  return { run, finish, queueDone, release, turns, steer, reply, cancel, id: call.id }
}

describe('suspended kernel turns', () => {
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
