import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverQuestionAnswer, DriverQuestionItem, KernelDriverSession } from '../src/host/drivers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'

const openSession = vi.hoisted(() => vi.fn<() => Promise<KernelDriverSession>>())
vi.mock('../src/host/drivers', async importOriginal => ({
  ...await importOriginal<typeof import('../src/host/drivers')>(),
  driverFor: () => ({ openSession }),
}))

const ask = { name: 'ask_user_question', description: 'Ask', parameters: { type: 'object', properties: { questions: { type: 'array' } } } }
const runCode = { name: 'run_code', description: 'Execute TypeScript', parameters: { type: 'object', properties: { code: { type: 'string' }, timeoutMs: { type: 'number' } } } }
const bridged = { name: ask.name, description: ask.description, inputSchema: { type: 'object', properties: { timeout: { type: 'integer' }, questions: { type: 'array' } } } }
const question = { id: 'q', question: 'Which color?', header: 'Pick', multiSelect: true, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }] }
const answers = [{ id: 'q', selected: ['Red', 'Blue'], custom: 'purple' }]

async function harness(tools: GenerateOptions['tools'], questions: readonly DriverQuestionItem[] = [question], bridge = false, kernelId: 'codex' | 'agy' = 'agy') {
  const reply = vi.fn<(answers: readonly DriverQuestionAnswer[] | null) => void>()
  let release!: () => void
  openSession.mockResolvedValue({
    id: 'cli',
    kernelId,
    cwd: '.',
    dead: false,
    close: async () => release(),
    cancel: () => release(),
    async runTurn(_request, emit) {
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      emit({ type: 'accepted' })
      emit({
        type: 'question',
        id: 'request',
        questions,
        reply: (result) => {
          reply(result)
          release()
        },
      })
      await wait
      emit({ type: 'done' })
    },
  })
  const adapter = new LocalKernelAdapter({
    discovery: { recheckAuth: async () => ({ installed: true, executable: {}, auth: 'ok' }) } as unknown as LocalKernelAdapterDeps['discovery'],
    resolveCwd: () => '.',
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    getModels: () => [],
    probeModels: async () => [],
    resolveMcpTools: () => bridge ? [bridged] : [],
  })
  onTestFinished(() => adapter.dispose())
  async function run(extra?: RequestMessage) {
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      sessionId: 'real',
      provider: `third-kernel-${kernelId}`,
      model: 'default',
      tools,
      messages: [{ role: 'user', id: 'u1', content: [{ type: 'text', text: 'ask' }] }, ...(extra ? [extra] : [])],
    } as unknown as GenerateOptions)) {
      chunks.push(chunk)
    }
    return chunks
  }
  const chunks = await run()
  const call = chunks.find(chunk => chunk.type === 'tool-call-delta')
  async function answer(payload: string, isError = false, suffix?: string) {
    if (!call)
      throw new Error('Expected an ask_user_question card')
    return run({
      id: 'answer',
      role: 'tool',
      toolCallId: call.id,
      isError,
      content: [payload, ...(suffix ? [suffix] : [])].map(text => ({ type: 'text', text })),
    } as unknown as RequestMessage)
  }
  return { call, reply, answer, text: chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : []).join('') }
}

describe('native questions and the DSH rc.4 tool contract', () => {
  it.each(['codex', 'agy'] as const)('round-trips %s choices, free text and a submitted skip', async (kernelId) => {
    const { call, reply, answer } = await harness([ask, runCode], [question, { id: 'other', question: 'Anything else?' }], true, kernelId)
    expect(call?.name).toBe('ask_user_question')
    const args = JSON.parse(call!.argumentsDelta)
    expect(args).toEqual({ questions: [
      { id: 'q', question: 'Which color?', header: 'Pick', multi_select: true, options: question.options },
      { id: 'other', question: 'Anything else?' },
    ] })
    const submitted = [...answers, { id: 'other', selected: [] }]
    await answer(JSON.stringify({ answers: submitted }))
    expect(reply).toHaveBeenCalledExactlyOnceWith(submitted)
  })

  it.each([undefined, [], [runCode]])('uses readable text, never a fabricated tool, when unavailable (%j)', async (tools) => {
    const { call, reply, text } = await harness(tools)
    expect(call).toBeUndefined()
    expect(text).toContain('Which color?')
    expect(text).toContain('Red：warm')
    expect(reply).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('does not use a registered but undeclared tool outside a PTC root', async () => {
    const { call, reply } = await harness([], [question], true)
    expect(call).toBeUndefined()
    expect(reply).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('does not solicit a secret in a public question card', async () => {
    const { call, reply, text } = await harness([ask], [{ ...question, isSecret: true }])
    expect(call).toBeUndefined()
    expect(text).not.toContain(question.question)
    expect(reply).toHaveBeenCalledExactlyOnceWith(null)
  })

  it.each([false, true])('uses the timed schema and PTC inspect channel (function body: %s)', async (functionBody) => {
    const description = functionBody ? 'The body of an async TypeScript function.' : 'TypeScript REPL'
    const { call, answer, reply } = await harness([{ ...runCode, description }], [question], true)
    expect(call?.name).toBe('run_code')
    const args = JSON.parse(call!.argumentsDelta)
    expect(args.timeoutMs).toBe(600000)
    expect(args.code.startsWith('await (async () =>')).toBe(!functionBody)
    expect(args.code).toContain('inspect(__dshThirdKernelResult)')
    expect(args.code).toContain('tools["ask_user_question"]')
    expect(args.code).toContain('timeout\\":-1')
    await answer(JSON.stringify({ answers }), false, 'File sandbox enforcement is partial on this host.')
    expect(reply).toHaveBeenCalledExactlyOnceWith(answers)
  })

  it.each([
    { pending: true },
    { cancelled: true, answers },
    { answers: [] },
    { answers: [{ id: 'unrelated', selected: ['Red'] }] },
    { answers: [{ id: 'q', selected: [true] }] },
    { answers: [{ id: 'q', custom: 'no selected array' }] },
  ])('rejects incomplete or cancelled batches (%j)', async (payload) => {
    const { answer, reply } = await harness([ask])
    await answer(JSON.stringify(payload))
    expect(reply).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('does not extract an answer from a tool error', async () => {
    const { answer, reply } = await harness([ask])
    await answer(JSON.stringify({ answers }), true)
    expect(reply).toHaveBeenCalledExactlyOnceWith(null)
  })
})
