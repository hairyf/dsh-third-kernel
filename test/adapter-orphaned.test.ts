import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverOpenOptions, DriverTurnRequest, KernelDriverSession } from '../src/host/drivers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelSessionStore } from '../src/host/session-store'

const open = vi.hoisted(() => vi.fn<(options: DriverOpenOptions) => Promise<KernelDriverSession>>())
vi.mock('../src/host/drivers', async importOriginal => ({
  ...await importOriginal<typeof import('../src/host/drivers')>(),
  driverFor: () => ({ openSession: (_exe: unknown, options: DriverOpenOptions) => open(options) }),
}))

function text(id: string, role: 'user' | 'assistant' = 'user'): RequestMessage {
  return { id, role, content: [{ type: 'text', text: id }] } as unknown as RequestMessage
}

const answer = JSON.stringify({ answers: [{ id: 'color', selected: ['blue'] }] })
function receipt(toolCallId: string, value = answer): RequestMessage {
  return { id: 'receipt', role: 'tool', toolCallId, content: [{ type: 'text', text: value }] } as unknown as RequestMessage
}

async function harness(kind: 'native' | 'passive' | 'mcp' = 'native') {
  const store = new KernelSessionStore({ disabled: true })
  const status = { cwd: 'root', dead: false }
  const reply = vi.fn()
  const turns: DriverTurnRequest[] = []
  const next: KernelDriverSession = {
    id: 'thread',
    kernelId: 'codex',
    cwd: 'root',
    dead: false,
    resumed: true,
    close: vi.fn(async () => {}),
    cancel: vi.fn(),
    async runTurn(request, emit) {
      turns.push(request)
      emit({ type: 'text', text: 'resumed' })
      emit({ type: 'done' })
    },
  }
  open.mockReset().mockImplementationOnce(async ({ mcp }) => ({
    ...next,
    resumed: false,
    get dead() { return status.dead },
    close: vi.fn(async () => {}),
    async runTurn(request, emit) {
      if (turns.length)
        return next.runTurn(request, emit)
      turns.push(request)
      emit({ type: 'accepted', turnId: 'first-turn' })
      if (kind === 'mcp' && mcp) {
        const response = await fetch(mcp.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${mcp.token}` },
          body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: 'lookup', arguments: {} } }),
        })
        await response.text()
      }
      else {
        emit({
          type: 'question',
          id: 'q',
          questions: [{ id: 'color', question: 'Which color?' }],
          reply,
          ...(kind === 'passive' ? { continuation: 'prompt' as const } : {}),
        })
      }
      emit({ type: 'text', text: 'stale' })
      emit({ type: 'done' })
    },
  })).mockResolvedValue(next)
  const adapter = new LocalKernelAdapter({
    discovery: { recheckAuth: async () => ({ installed: true, executable: {}, auth: 'ok' }) } as unknown as LocalKernelAdapterDeps['discovery'],
    resolveCwd: () => status.cwd,
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    getModels: () => [],
    probeModels: async () => [],
    sessionStore: store,
    resolveMcpTools: () => kind === 'mcp' ? [{ name: 'lookup', description: 'Lookup', inputSchema: {} }] : [],
    mcpToolAllowlist: ['lookup'],
    resolveMcpBridgePath: () => 'unused',
  })
  onTestFinished(() => adapter.dispose())
  const run = async (messages: RequestMessage[], sessionId = 'session', provider = 'third-kernel-codex') => {
    const result: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      provider,
      sessionId,
      model: 'default',
      messages: [text('write once'), ...messages],
      tools: [{ name: 'ask_user_question', description: 'Ask', parameters: {} }, { name: 'lookup', description: 'Lookup', parameters: {} }],
    } as unknown as GenerateOptions))
      result.push(chunk)
    return result
  }
  const call = (await run([])).find(chunk => chunk.type === 'tool-call-delta')
  if (!call?.id)
    throw new Error('Expected a suspended tool call')
  return { id: call.id, run, reply, status, store, next, turns, adapter }
}

describe('receipts after CLI suspension', () => {
  it.each(['passive', 'native', 'mcp'] as const)('resumes the same thread with only the %s receipt exactly once', async (kind) => {
    const { status, id, run, reply, turns, store } = await harness(kind)
    status.dead = true
    await expect(run([receipt('wrong')])).rejects.toThrow('waiting for a tool result')
    expect(open).toHaveBeenCalledOnce()
    const history = [text('assistant call', 'assistant'), receipt(id, kind === 'mcp' ? 'lookup result' : answer)]
    const result = await run(history)
    expect(open.mock.calls[1][0]).toMatchObject({ resumeId: 'thread', resumeOnly: true })
    expect(result.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : [])).toEqual(['resumed'])
    const prompt = JSON.stringify(turns[1].blocks)
    expect(prompt).toContain(kind === 'mcp' ? 'lookup result' : 'blue')
    expect(prompt).not.toContain('write once')
    if (kind !== 'mcp')
      expect(reply).toHaveBeenCalledExactlyOnceWith(null)
    expect(store.get('session', 'codex')?.handedId).toBe('receipt')
    await run(history)
    expect(turns).toHaveLength(2)
  })

  it.each([true, false])('excludes already answered actions when returning to a suspended CLI (dead=%s)', async (dead) => {
    const { run, turns, id, status } = await harness()
    status.dead = dead
    await run([text('other provider action'), text('already handled', 'assistant'), receipt(id), text('new input')])
    expect(turns).toHaveLength(2)
    expect(JSON.stringify(turns[1].blocks)).toContain('new input')
    expect(JSON.stringify(turns[1].blocks)).not.toContain('other provider action')
  })

  it.each(['cwd', 'fresh', 'different thread', 'missing binding'] as const)('never delivers to an unverified destination: %s', async (scenario) => {
    const { run, status, id, turns, next, store } = await harness()
    status.dead = true
    if (scenario === 'cwd')
      status.cwd = 'moved'
    if (scenario === 'fresh')
      open.mockResolvedValue({ ...next, resumed: false })
    if (scenario === 'different thread')
      open.mockResolvedValue({ ...next, id: 'unrelated' })
    if (scenario === 'missing binding')
      store.delete('session', 'codex')
    await expect(run([receipt(id)])).rejects.toThrow(/directory changed|original local kernel session/)
    expect(turns).toHaveLength(1)
  })

  it.each(['subject', 'kernel'] as const)('does not claim a receipt from another %s', async (scenario) => {
    const { run, status, id, turns } = await harness()
    status.dead = true
    const messages = [text('assistant call', 'assistant'), receipt(id)]
    await run(messages, scenario === 'subject' ? 'unrelated' : 'session', scenario === 'kernel' ? 'third-kernel-agy' : 'third-kernel-codex')
    expect(turns).toHaveLength(1)
    await run(messages)
    expect(turns).toHaveLength(2)
  })

  it.each([{ cancelled: true }, { answers: [{ id: 'color', selected: [] }] }, { answers: [{ id: 'wrong', selected: ['red'] }] }])('never continues with an invalid or skipped answer: %j', async (value) => {
    const { run, id, turns, status } = await harness()
    status.dead = true
    await run([receipt(id, JSON.stringify(value))])
    expect(turns).toHaveLength(1)
    expect(open).toHaveBeenCalledOnce()
  })
})
