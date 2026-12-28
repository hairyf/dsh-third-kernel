import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverContentBlock, DriverEvent, DriverTurnRequest, KernelDriver, KernelDriverSession } from '../src/host/drivers'
import type { LoopbackMcp, McpToolResult } from '../src/host/mcp/server'
import type { KernelSessionRecord, StoredPendingContext } from '../src/host/session-store'
import type { KernelId } from '../src/shared/types'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KERNEL_ACTIVITY_TOOL_NAME, KernelActivityCalls } from '../src/host/activity-calls'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelSessionStore } from '../src/host/session-store'
import { providerFromKernelId } from '../src/shared/constants'

const hoisted = vi.hoisted(() => ({ fakeDriver: undefined as unknown as KernelDriver }))

vi.mock('../src/host/drivers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host/drivers')>()
  return {
    ...actual,
    driverFor: (kernelId: KernelId) => kernelId === 'codex' || kernelId === 'claude' ? hoisted.fakeDriver : actual.driverFor(kernelId),
  }
})

const CWD = 'G:/fake/adapter-parity'

interface TestTurn {
  readonly request: DriverTurnRequest
  readonly onEvent: (event: DriverEvent) => void
}

class FakeSession implements KernelDriverSession {
  readonly kernelId = 'codex' as const
  readonly cwd = CWD
  readonly supportsImages: boolean
  readonly resumed: boolean
  readonly forked: boolean
  readonly idConfirmed: boolean
  dead = false
  readonly turns: TestTurn[] = []
  readonly steerCalls: DriverContentBlock[][] = []
  steerResult = true
  cancelCalls = 0
  toolRunningValue?: boolean
  private resolveTurn?: () => void
  private rejectTurn?: (error: Error) => void

  constructor(
    readonly id: string,
    flags: { resumed?: boolean, forked?: boolean, idConfirmed?: boolean, supportsImages?: boolean } = {},
  ) {
    this.resumed = flags.resumed === true
    this.forked = flags.forked === true
    this.idConfirmed = flags.idConfirmed !== false
    this.supportsImages = flags.supportsImages !== false
  }

  get toolRunning(): (() => boolean) | undefined {
    return this.toolRunningValue === undefined ? undefined : () => this.toolRunningValue === true
  }

  async runTurn(request: DriverTurnRequest, onEvent: (event: DriverEvent) => void): Promise<void> {
    this.turns.push({ request, onEvent })
    await new Promise<void>((resolve, reject) => {
      this.resolveTurn = () => {
        this.resolveTurn = undefined
        this.rejectTurn = undefined
        resolve()
      }
      this.rejectTurn = (error) => {
        this.resolveTurn = undefined
        this.rejectTurn = undefined
        reject(error)
      }
    })
  }

  async steer(blocks: readonly DriverContentBlock[]): Promise<boolean> {
    this.steerCalls.push([...blocks])
    return this.steerResult
  }

  cancel(): void {
    this.cancelCalls += 1
    this.resolveCurrent()
  }

  async close(): Promise<void> {
    this.dead = true
    this.resolveCurrent()
  }

  emit(event: DriverEvent): void {
    const turn = this.turns.at(-1)
    if (!turn)
      throw new Error('No fake turn has started.')
    turn.onEvent(event)
  }

  emitCurrent(event: DriverEvent): void {
    this.emit(event)
    this.resolveCurrent()
  }

  resolveCurrent(): void {
    this.resolveTurn?.()
  }

  rejectCurrent(error: Error): void {
    this.rejectTurn?.(error)
  }
}

class FakeDriver implements KernelDriver {
  readonly kernelId = 'codex' as const
  readonly opened: Array<{ resumeId?: string, forkFromId?: string }> = []
  nextSession = new FakeSession('fake-new')

  async listModels(): Promise<[]> {
    return []
  }

  async openSession(_executable: unknown, opts: { resumeId?: string, forkFromId?: string }): Promise<KernelDriverSession> {
    this.opened.push({ ...(opts.resumeId ? { resumeId: opts.resumeId } : {}), ...(opts.forkFromId ? { forkFromId: opts.forkFromId } : {}) })
    return this.nextSession
  }
}

interface TestEntry {
  readonly mcp?: LoopbackMcp
  readonly turn?: {
    finished: boolean
    queue: unknown[]
    pendingBlocks: DriverContentBlock[][]
    continuation?: string
    continuationHadOutput?: boolean
    error?: Error
    lastSentMessageId?: string
  }
  readonly pendingToolCalls: Map<string, unknown>
  readonly pendingContext: StoredPendingContext[]
  readonly handedId?: string
  readonly state: string
  readonly record?: KernelSessionRecord
}

interface AdapterInternals {
  readonly liveSessions: Map<string, TestEntry>
  handleMcpCall: (entry: TestEntry, request: {
    name: string
    arguments: Record<string, unknown>
    callId: string
    signal: AbortSignal
  }) => Promise<McpToolResult>
}

function internals(adapter: LocalKernelAdapter): AdapterInternals {
  return adapter as unknown as AdapterInternals
}

function createHarness(overrides: Partial<LocalKernelAdapterDeps> = {}): {
  adapter: LocalKernelAdapter
  driver: FakeDriver
  store: KernelSessionStore
} {
  const driver = new FakeDriver()
  hoisted.fakeDriver = driver
  const store = new KernelSessionStore({ disabled: true })
  const adapter = new LocalKernelAdapter({
    discovery: {
      recheckAuth: async () => ({ installed: true, auth: 'ok', executable: { file: 'fake-codex', prefixArgs: [], displayPath: 'fake-codex' } }),
    } as unknown as LocalKernelAdapterDeps['discovery'],
    getModels: () => [],
    probeModels: async () => [],
    resolveCwd: () => CWD,
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    sessionStore: store,
    ...overrides,
  })
  return { adapter, driver, store }
}

function user(id: string, text: string): RequestMessage {
  return {
    id,
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  } as unknown as RequestMessage
}

function contextMessage(id: string, kind: string, text: string): RequestMessage {
  return {
    id,
    role: 'user',
    source: { kind },
    content: [{ type: 'text', text }],
  } as unknown as RequestMessage
}

function assistant(id: string, text: string): RequestMessage {
  return {
    id,
    role: 'assistant',
    source: { kind: 'model', provider: 'third-kernel-codex', model: 'default' },
    content: [{ type: 'text', text }],
  } as unknown as RequestMessage
}

function toolResult(id: string, callId: string, text: string): RequestMessage {
  return {
    id,
    role: 'tool',
    toolCallId: callId,
    content: [{ type: 'text', text }],
  } as unknown as RequestMessage
}

function options(sessionId: string, messages: RequestMessage[], extra: Record<string, unknown> = {}): GenerateOptions {
  return {
    provider: providerFromKernelId('codex'),
    model: 'default',
    sessionId,
    messages,
    ...extra,
  } as unknown as GenerateOptions
}

async function collectChunks(iterable: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of iterable)
    chunks.push(chunk)
  return chunks
}

async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i++)
    await Promise.resolve()
}

async function waitFor(predicate: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (predicate())
      return
    await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  throw new Error('Timed out waiting for fake driver state.')
}

function textOf(chunks: readonly StreamChunk[]): string {
  return chunks.filter((chunk): chunk is Extract<StreamChunk, { type: 'text-delta' }> => chunk.type === 'text-delta')
    .map(chunk => chunk.text)
    .join('')
}

function reasoningOf(chunks: readonly StreamChunk[]): string {
  return chunks.filter((chunk): chunk is Extract<StreamChunk, { type: 'reasoning-delta' }> => chunk.type === 'reasoning-delta')
    .map(chunk => chunk.text)
    .join('')
}

function blockText(blocks: readonly DriverContentBlock[] | undefined): string {
  return (blocks ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
}

const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanup.length > 0)
    await cleanup.pop()!().catch(() => {})
})

function track(adapter: LocalKernelAdapter): LocalKernelAdapter {
  cleanup.push(() => adapter.dispose())
  return adapter
}

describe('localKernelAdapter DS Bot parity', () => {
  it.each(['foreign', 'moved', 'rewind', 'parent'] as const)('isolates CLI history on a %s binding', async (scenario) => {
    const { adapter, driver, store } = createHarness({
      resolveParentSessionId: () => scenario === 'foreign' ? undefined : 'parent',
    })
    track(adapter)
    store.patch('h:session:old', 'codex', { cwd: CWD, cliSessionId: 'wrong', handedId: 'past' })
    if (scenario === 'moved')
      store.patch('child', 'codex', { cwd: 'G:/old', cliSessionId: 'old-workspace', handedId: 'past', pendingContext: [{ text: 'old-only', id: 'stale' }] })
    store.patch('parent', 'codex', { cwd: CWD, cliSessionId: 'actual-parent', handedId: scenario === 'rewind' ? 'future' : 'past' })
    const session = driver.nextSession = new FakeSession('fresh', { forked: scenario === 'parent' })
    const stream = collectChunks(adapter.stream(options('child', [user('past', 'past'), user('new', 'new')])))
    await waitFor(() => session.turns.length === 1)
    expect(driver.opened).toEqual([scenario === 'parent' ? { forkFromId: 'actual-parent' } : {}])
    expect(blockText(session.turns[0].request.blocks)).not.toContain('old-only')
    session.emitCurrent({ type: 'done', stopReason: 'stop' })
    await stream
    expect(store.get('child', 'codex')).toMatchObject({ cwd: CWD, cliSessionId: 'fresh' })
  })

  it.each(['dispose', 'closeSession', 'closeKernel'] as const)('revokes a pending open on %s and closes its late child', async (action) => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession
    let release!: (session: KernelDriverSession) => void
    const opening = vi.spyOn(driver, 'openSession').mockImplementation(() => new Promise((resolve) => {
      release = resolve
    }))
    const request = options('pending', [user('m1', 'do not run')])
    const stream = collectChunks(adapter.stream(request))
    await waitFor(() => opening.mock.calls.length > 0)
    await expect(collectChunks(adapter.stream(request))).rejects.toThrow('already has a turn')
    expect(opening).toHaveBeenCalledOnce()
    if (action === 'dispose')
      await adapter.dispose()
    else if (action === 'closeSession')
      await adapter.closeSession('pending')
    else
      await adapter.closeKernel('codex')
    release(session)
    await expect(stream).rejects.toMatchObject({ name: 'AbortError' })
    expect(session.dead).toBe(true)
    expect(session.turns).toHaveLength(0)
    expect(internals(adapter).liveSessions.size).toBe(0)
  })

  it.each(['rejected', 'cancelled', 'unavailable'] as const)('never upgrades a pending %s approval after switching to full access', async (outcome) => {
    let mode: 'full-access' | 'workspace-write' = 'workspace-write'
    const { adapter, driver } = createHarness({
      resolvePermissionMode: () => mode,
      requestApproval: async () => outcome,
    })
    track(adapter)
    const session = driver.nextSession
    const stream = collectChunks(adapter.stream(options('pending', [user('m1', 'run')])))
    await waitFor(() => session.turns.length > 0)
    const replies: (string | null)[] = []
    const permission = {
      type: 'permission',
      id: 'p',
      title: 'Run',
      changes: true,
      options: [
        { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ],
      reply: (id: string | null) => replies.push(id),
    } as const
    session.emit({ type: 'accepted', turnId: 'current' })
    session.emit({ ...permission, turnId: 'current' })
    mode = 'full-access'
    await waitFor(() => replies.length === 1)
    session.emit({ ...permission, turnId: 'stale' })
    expect(replies).toEqual(['no', null])
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'current' })
    await stream
  })

  it('drops stale turn events and never exposes thinking or tool activity as reasoning/text', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('stale-turn')
    let settled = false
    const collecting = collectChunks(adapter.stream(options('sess-stale', [user('u1', 'do work')]))).then((chunks) => {
      settled = true
      return chunks
    })
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-real' })
    session.emit({ type: 'text', text: 'real answer', turnId: 'turn-real' })
    session.emit({ type: 'thought', text: 'real reasoning', turnId: 'turn-real' })
    session.emit({ type: 'tool', id: 'real-tool', phase: 'started', kind: 'command', name: 'shell', title: 'Running: ls', turnId: 'turn-real' })
    session.emit({ type: 'tool', id: 'team-tool', phase: 'started', kind: 'mcp', name: 'ask_user_question', title: 'MCP dsh_third_kernel/ask_user_question', team: true, turnId: 'turn-real' })
    session.emit({ type: 'text', text: 'stale answer', turnId: 'turn-old' })
    session.emit({ type: 'tool', id: 'stale-tool', phase: 'started', kind: 'command', name: 'shell', title: 'stale tool', turnId: 'turn-old' })
    session.emit({ type: 'done', stopReason: 'stop', turnId: 'turn-old' })
    session.emit({ type: 'thought', text: 'real thought after stale', turnId: 'turn-real' })
    session.emit({ type: 'done', stopReason: 'stop', turnId: 'turn-real' })
    session.resolveCurrent()
    const chunks = await collecting
    expect(settled).toBe(true)
    expect(textOf(chunks)).toBe('real answer')
    expect(reasoningOf(chunks)).toBe('real reasoningreal thought after stale')
    expect(textOf(chunks)).not.toContain('stale')
    expect(chunks.some(chunk => JSON.stringify(chunk).includes('Running: ls'))).toBe(false)
    expect(chunks.some(chunk => JSON.stringify(chunk).includes('MCP dsh_third_kernel'))).toBe(false)
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('refreshes the suspended bridge before returning answers and rechecks permissions after recycling a changed schema', async () => {
    let mode: 'read-only' | 'full-access' = 'full-access'
    const { adapter, driver } = createHarness({
      resolvePermissionMode: () => mode,
      resolveApprovalPolicy: () => mode === 'read-only' ? 'never' : 'ask',
      resolveMcpBridgePath: () => 'unused',
      resolveMcpTools: (_id, opts) => (opts.tools ?? []).map(t => ({ name: t.name, description: t.description, inputSchema: t.parameters })),
    })
    track(adapter)
    const open = vi.spyOn(driver, 'openSession')
    const session = driver.nextSession
    const original = user('u', 'choose')
    const tools = (key: string) => [{ name: 'ask_user_question', description: 'Ask', parameters: { type: 'object', properties: { [key]: { type: 'string' } } } }]
    const first = collectChunks(adapter.stream(options('schema', [original], { tools: tools('before') })))
    await waitFor(() => session.turns.length === 1)
    const entry = internals(adapter).liveSessions.get('schema\0codex')!
    const mcp = entry.mcp!
    const notify = vi.spyOn(mcp, 'notifyToolsChanged')
    const post = (method: string) => fetch(mcp.url, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${mcp.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name: 'ask_user_question', arguments: {} } }),
    })
    const response = await post('tools/call')
    const call = (await first).find(c => c.type === 'tool-call-delta')!
    const history = [original, toolResult('t', call.id, 'Blue')]
    const second = collectChunks(adapter.stream(options('schema', history, { tools: tools('after') })))
    expect(await response.text()).toContain('Blue')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(await (await post('tools/list')).text()).toContain('after')
    session.emit({ type: 'text', text: 'ok' })
    session.emitCurrent({ type: 'done' })
    await second
    const next = driver.nextSession = new FakeSession('fresh')
    vi.spyOn(session, 'close').mockImplementation(async () => {
      mode = 'read-only'
      session.dead = true
    })
    const third = collectChunks(adapter.stream(options('schema', [...history, user('u2', 'next')], { tools: tools('after') })))
    await waitFor(() => next.turns.length === 1)
    expect(open.mock.calls[1][1]).toMatchObject({ permissionMode: 'read-only', approvalPolicy: 'never' })
    next.emitCurrent({ type: 'done' })
    await third
  })

  it('starts a genuine continuation turn for a late tool result after the CLI turn finished', async () => {
    const { adapter, driver, store } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('late-turn')
    const first = collectChunks(adapter.stream(options('sess-late', [user('u1', 'late ask')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const entry = internals(adapter).liveSessions.get('sess-late\0codex')!
    const mcpResult = internals(adapter).handleMcpCall(entry, {
      name: 'ask_user_question',
      arguments: { prompt: 'Continue?' },
      callId: 'http-1',
      signal: new AbortController().signal,
    })
    const firstChunks = await first
    const callBlock = firstChunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    expect(callBlock).toBeDefined()
    expect(callBlock?.block.type === 'tool-call' && callBlock.block.name).toBe('ask_user_question')
    const dshCallId = callBlock?.block.type === 'tool-call' ? callBlock.block.id : ''
    expect(firstChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })

    // The CLI times out the bridged call and completes its own turn while the
    // DSH tool card stays open.
    session.emit({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    session.resolveCurrent()
    await waitFor(() => entry.turn?.finished === true)

    const second = collectChunks(adapter.stream(options('sess-late', [
      user('u1', 'late ask'),
      toolResult('r1', dshCallId, 'yes, continue'),
    ])))
    await waitFor(() => session.turns.length === 2)
    expect(blockText(session.turns[1]!.request.blocks)).toContain('The calls that were waiting on the user are settled:')
    expect(blockText(session.turns[1]!.request.blocks)).toContain('ask_user_question → yes, continue')
    expect(blockText(session.turns[1]!.request.blocks)).toContain('Continue from where the turn stopped.')

    session.emit({ type: 'accepted', turnId: 'turn-2' })
    session.emit({ type: 'text', text: 'resumed answer', turnId: 'turn-2' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-2' })
    const secondChunks = await second
    expect(textOf(secondChunks)).toContain('resumed answer')
    expect(secondChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect((await mcpResult).content).toEqual([{ type: 'text', text: 'yes, continue' }])
    expect(store.get('sess-late', 'codex')?.handedId).toBe('r1')
  })

  it('keeps a pending MCP call across request abort and deduplicates retries by canonical arguments', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('detached-call')
    const stream = collectChunks(adapter.stream(options('sess-detached', [user('u1', 'ask')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const entry = internals(adapter).liveSessions.get('sess-detached\0codex')!
    const requestAbort = new AbortController()
    let firstSettled = false
    const firstResult = internals(adapter).handleMcpCall(entry, {
      name: 'ask_user_question',
      arguments: { a: 1, b: { y: 2, x: 1 } },
      callId: 'http-1',
      signal: requestAbort.signal,
    }).then((result) => {
      firstSettled = true
      return result
    })
    const firstChunks = await stream
    expect(firstChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
    requestAbort.abort(new Error('HTTP response closed'))
    await flush()
    expect(firstSettled).toBe(false)
    expect(entry.pendingToolCalls.size).toBe(1)

    const retryResult = internals(adapter).handleMcpCall(entry, {
      name: 'ask_user_question',
      arguments: { b: { x: 1, y: 2 }, a: 1 },
      callId: 'http-2',
      signal: new AbortController().signal,
    })
    expect(entry.pendingToolCalls.size).toBe(1)
    const callBlock = firstChunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    const dshCallId = callBlock?.block.type === 'tool-call' ? callBlock.block.id : ''
    const resume = collectChunks(adapter.stream(options('sess-detached', [
      user('u1', 'ask'),
      toolResult('r1', dshCallId, 'approved'),
    ])))
    await flush()
    expect(session.turns.length).toBe(1)
    session.emit({ type: 'text', text: 'finished with answer', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    const resumeChunks = await resume
    expect(textOf(resumeChunks)).toContain('finished with answer')
    expect(resumeChunks.filter(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')).toHaveLength(0)
    expect(await firstResult).toEqual({ content: [{ type: 'text', text: 'approved' }], isError: false })
    expect(await retryResult).toEqual({ content: [{ type: 'text', text: 'approved' }], isError: false })
    expect(entry.pendingToolCalls.size).toBe(0)
  })

  it('drains a failed steer through a new driver turn without losing the settled result or queued user input', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('failed-steer')
    session.steerResult = false
    const first = collectChunks(adapter.stream(options('sess-steer', [user('u1', 'first')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const entry = internals(adapter).liveSessions.get('sess-steer\0codex')!
    const pending = internals(adapter).handleMcpCall(entry, {
      name: 'ask_user_question',
      arguments: { prompt: 'Need input' },
      callId: 'http-steer',
      signal: new AbortController().signal,
    })
    const firstChunks = await first
    const callBlock = firstChunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    const callId = callBlock?.block.type === 'tool-call' ? callBlock.block.id : ''
    const second = collectChunks(adapter.stream(options('sess-steer', [
      user('u1', 'first'),
      toolResult('r1', callId, 'answer'),
      user('u2', 'also do this'),
    ])))
    await flush(30)
    expect(session.steerCalls.length).toBe(1)
    expect(entry.turn?.pendingBlocks).toHaveLength(1)
    // The running CLI turn finishes and refuses the steer: its pending block
    // starts a fresh runTurn inside the same ActiveTurn, kept from old events.
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await waitFor(() => session.turns.length === 2)
    expect(blockText(session.turns[1]!.request.blocks)).toContain('ask_user_question → answer')
    expect(blockText(session.turns[1]!.request.blocks)).toContain('also do this')
    session.emit({ type: 'accepted', turnId: 'turn-2' })
    session.emit({ type: 'text', text: 'answer to queued input', turnId: 'turn-2' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-2' })
    const chunks = await second
    expect(textOf(chunks)).toContain('answer to queued input')
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect((await pending).content).toEqual([{ type: 'text', text: 'answer' }])
  })

  it('aborts a tool-call batch without emitting a tool-call step', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('abort-batch')
    const cancel = new AbortController()
    const stream = collectChunks(adapter.stream(options('sess-abort', [user('u1', 'tool')], { signal: cancel.signal })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const entry = internals(adapter).liveSessions.get('sess-abort\0codex')!
    const pending = internals(adapter).handleMcpCall(entry, {
      name: 'ask_user_question',
      arguments: { q: 'stop me' },
      callId: 'http-1',
      signal: new AbortController().signal,
    })
    // Let the generator consume the first tool-call and enter its bounded
    // coalescing wait, then abort it.
    await flush(30)
    expect(session.cancelCalls).toBe(0)
    cancel.abort(new Error('user stopped'))
    const chunks = await stream
    expect(chunks.some(chunk => chunk.type === 'tool-call-delta')).toBe(false)
    expect(chunks.some(chunk => chunk.type === 'block-start' && chunk.blockType === 'tool-call')).toBe(false)
    expect(chunks.at(-1)?.type).toBe('finish')
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
    const result = await pending
    expect(result.isError).toBe(true)
  })

  it('fails approval closed when no approval service or no outcome is available, and rejects allow_always-only', async () => {
    for (const mode of ['missing', 'undefined'] as const) {
      const calls: string[] = []
      const { adapter, driver } = createHarness({
        ...(mode === 'undefined' ? { requestApproval: async () => undefined } : {}),
      })
      track(adapter)
      const session = driver.nextSession = new FakeSession(`permission-${mode}`)
      const stream = collectChunks(adapter.stream(options(`sess-perm-${mode}`, [user('u1', 'delete')])))
      await waitFor(() => session.turns.length === 1)
      session.emit({ type: 'accepted', turnId: 'turn-1' })
      session.emit({
        type: 'permission',
        id: 'p1',
        title: 'Delete file',
        changes: true,
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
        reply: id => calls.push(id ?? 'null'),
        turnId: 'turn-1',
      })
      await waitFor(() => calls.length === 1)
      expect(calls).toEqual(['deny'])
      session.emit({ type: 'text', text: 'denied', turnId: 'turn-1' })
      session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
      const chunks = await stream
      expect(textOf(chunks)).toContain('Approval service unavailable: Delete file')
      expect(reasoningOf(chunks)).toBe('')
    }

    const { adapter, driver } = createHarness({
      requestApproval: async () => {
        throw new Error('should not ask')
      },
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('permission-always-only')
    const stream = collectChunks(adapter.stream(options('sess-always-only', [user('u1', 'delete')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const replies: string[] = []
    session.emit({
      type: 'permission',
      id: 'p2',
      title: 'Delete file',
      changes: true,
      options: [
        { optionId: 'always', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
      reply: id => replies.push(id ?? 'null'),
      turnId: 'turn-1',
    })
    expect(replies).toEqual(['deny'])
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await stream
  })

  it('re-reads permission mode before requesting approval and again when the approval resolves', async () => {
    let mode: 'workspace-write' | 'read-only' | 'full-access' = 'workspace-write'
    let approvalCalls = 0
    const { adapter, driver } = createHarness({
      resolvePermissionMode: () => mode,
      requestApproval: async () => {
        approvalCalls += 1
        return 'allowed-once'
      },
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('permission-live-mode')
    const stream = collectChunks(adapter.stream(options('sess-live-mode', [user('u1', 'write')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const replies: string[] = []
    mode = 'read-only'
    session.emit({
      type: 'permission',
      id: 'p1',
      title: 'Modify files',
      changes: true,
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
      reply: id => replies.push(id ?? 'null'),
      turnId: 'turn-1',
    })
    expect(replies).toEqual(['deny'])
    expect(approvalCalls).toBe(0)
    mode = 'full-access'
    session.emit({
      type: 'permission',
      id: 'p2',
      title: 'Run command',
      changes: true,
      options: [
        { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
      reply: id => replies.push(id ?? 'null'),
      turnId: 'turn-1',
    })
    expect(replies).toEqual(['deny', 'allow-once'])
    expect(approvalCalls).toBe(0)
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    const chunks = await stream
    expect(textOf(chunks)).toContain('Blocked in read-only mode: Modify files')
    expect(reasoningOf(chunks)).toBe('')

    let resolveApproval!: (outcome: 'allowed-once') => void
    let asyncMode: 'workspace-write' | 'read-only' = 'workspace-write'
    const second = createHarness({
      resolvePermissionMode: () => asyncMode,
      requestApproval: () => new Promise((resolve) => {
        resolveApproval = resolve
      }),
    })
    track(second.adapter)
    const secondSession = second.driver.nextSession = new FakeSession('permission-async-mode')
    const secondStream = collectChunks(second.adapter.stream(options('sess-async-mode', [user('u1', 'write')])))
    await waitFor(() => secondSession.turns.length === 1)
    secondSession.emit({ type: 'accepted', turnId: 'turn-1' })
    const asyncReplies: string[] = []
    secondSession.emit({
      type: 'permission',
      id: 'p1',
      title: 'Run command',
      changes: true,
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
      reply: id => asyncReplies.push(id ?? 'null'),
      turnId: 'turn-1',
    })
    await waitFor(() => typeof resolveApproval === 'function')
    asyncMode = 'read-only'
    resolveApproval('allowed-once')
    await waitFor(() => asyncReplies.length === 1)
    expect(asyncReplies).toEqual(['deny'])
    secondSession.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    const secondChunks = await secondStream
    expect(textOf(secondChunks)).toContain('Blocked in read-only mode: Run command')
  })

  it('keeps an approval valid when it arrives before the accepted turn tag', async () => {
    let resolveApproval: ((outcome: 'allowed-once') => void) | undefined
    const { adapter, driver } = createHarness({
      requestApproval: () => {
        return new Promise((resolve) => {
          resolveApproval = resolve
        })
      },
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('approval-before-accepted')
    const stream = collectChunks(adapter.stream(options('sess-early-approval', [user('u1', 'write')])))
    await waitFor(() => session.turns.length === 1)
    const replies: string[] = []
    session.emit({
      type: 'permission',
      id: 'p1',
      title: 'Run command',
      changes: true,
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
      reply: id => replies.push(id ?? 'null'),
      turnId: 'turn-1',
    })
    await waitFor(() => resolveApproval !== undefined)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    resolveApproval!('allowed-once')
    await waitFor(() => replies.length === 1)
    expect(replies).toEqual(['allow'])
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await stream
  })

  it('grants only allow_once after an allowed-once outcome and re-reads approval policy when it resolves', async () => {
    let policy: 'ask' | 'never' = 'ask'
    let approvalCalls = 0
    let resolveApproval: ((outcome: 'allowed-once') => void) | undefined
    const { adapter, driver } = createHarness({
      resolveApprovalPolicy: () => policy,
      requestApproval: () => {
        approvalCalls += 1
        return new Promise((resolve) => {
          resolveApproval = resolve
        })
      },
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('permission-grant')
    const stream = collectChunks(adapter.stream(options('sess-grant', [user('u1', 'write')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const replies: string[] = []
    const optionsList = [
      { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' as const },
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' as const },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' as const },
    ]
    session.emit({
      type: 'permission',
      id: 'p1',
      title: 'Run command',
      changes: true,
      options: optionsList,
      reply: id => replies.push(id ?? 'null'),
      turnId: 'turn-1',
    })
    await waitFor(() => resolveApproval !== undefined)
    expect(approvalCalls).toBe(1)
    resolveApproval!('allowed-once')
    await waitFor(() => replies.length === 1)
    expect(replies).toEqual(['allow-once'])

    // The policy flips to never while a second approval is pending: the
    // allowed-once outcome must be refused and the user told why.
    resolveApproval = undefined
    session.emit({
      type: 'permission',
      id: 'p2',
      title: 'Delete file',
      changes: true,
      options: optionsList,
      reply: id => replies.push(id ?? 'null'),
      turnId: 'turn-1',
    })
    await waitFor(() => resolveApproval !== undefined)
    expect(approvalCalls).toBe(2)
    policy = 'never'
    resolveApproval!('allowed-once')
    await waitFor(() => replies.length === 2)
    expect(replies).toEqual(['allow-once', 'deny'])
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    const chunks = await stream
    expect(textOf(chunks)).toContain('Blocked by approval policy (never): Delete file')
    expect(textOf(chunks)).not.toContain('Run command')
    expect(reasoningOf(chunks)).toBe('')
  })

  it('merges usage across one stream and keeps the cumulative value as the final chunk', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('usage-merge')
    const stream = collectChunks(adapter.stream(options('sess-usage', [user('u1', 'count')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'usage', usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, totalTokens: 12 }, turnId: 'turn-1' })
    session.emit({ type: 'usage', usage: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 4, reasoningTokens: 1, totalTokens: 6 }, turnId: 'turn-1' })
    session.emit({ type: 'text', text: 'done', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    const chunks = await stream
    const usage = chunks.filter((chunk): chunk is Extract<StreamChunk, { type: 'usage' }> => chunk.type === 'usage')
    expect(usage).toHaveLength(2)
    expect(usage[0]?.usage).toEqual({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, totalTokens: 12 })
    expect(usage[1]?.usage).toEqual({
      inputTokens: 15,
      outputTokens: 3,
      cacheReadTokens: 5,
      cacheWriteTokens: 4,
      reasoningTokens: 1,
      totalTokens: 18,
    })
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('replaces context on fresh reports and tracks compaction before/during/completed', async () => {
    const { adapter, driver, store } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('context-compaction')
    const stream = collectChunks(adapter.stream(options('sess-context', [user('u1', 'work')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'context', used: 100, size: 1000, turnId: 'turn-1' })
    expect(store.get('sess-context', 'codex')?.context).toEqual({ used: 100, size: 1000 })
    session.emit({ type: 'compaction', status: 'started', turnId: 'turn-1' })
    session.emit({ type: 'compaction', status: 'started', turnId: 'turn-1' })
    session.emit({ type: 'compaction', status: 'failed', turnId: 'turn-1' })
    expect(store.get('sess-context', 'codex')?.context).toEqual({ used: 100, size: 1000 })
    expect(store.get('sess-context', 'codex')?.compactions ?? 0).toBe(0)
    session.emit({ type: 'compaction', status: 'started', turnId: 'turn-1' })
    expect(store.get('sess-context', 'codex')?.context).toEqual({ used: 100, size: 1000, stale: true })
    session.emit({ type: 'context', used: 40, size: 1000, turnId: 'turn-1' })
    expect(store.get('sess-context', 'codex')?.context).toEqual({ used: 40, size: 1000 })
    session.emit({ type: 'compaction', status: 'completed', turnId: 'turn-1' })
    expect(store.get('sess-context', 'codex')?.compactions).toBe(1)
    expect(store.get('sess-context', 'codex')?.context).toEqual({ used: 40, size: 1000 })
    session.emit({ type: 'compaction', status: 'started', turnId: 'turn-1' })
    session.emit({ type: 'compaction', status: 'completed', turnId: 'turn-1' })
    expect(store.get('sess-context', 'codex')?.compactions).toBe(2)
    expect(store.get('sess-context', 'codex')?.context).toEqual({ used: 40, size: 1000, stale: true })
    session.emit({ type: 'context', used: 20, size: 1000, turnId: 'turn-1' })
    expect(store.get('sess-context', 'codex')?.context).toEqual({ used: 20, size: 1000 })

    // Completed-only compaction (Claude compact_boundary) still invalidates old usage.
    const claude = createHarness()
    track(claude.adapter)
    const other = claude.driver.nextSession = new FakeSession('completed-only')
    const otherStream = collectChunks(claude.adapter.stream(options('sess-completed-only', [user('u1', 'work')])))
    await waitFor(() => other.turns.length === 1)
    other.emit({ type: 'accepted', turnId: 'turn-1' })
    other.emit({ type: 'context', used: 80, size: 1000, turnId: 'turn-1' })
    other.emit({ type: 'compaction', status: 'completed', turnId: 'turn-1' })
    expect(claude.store.get('sess-completed-only', 'codex')?.compactions).toBe(1)
    expect(claude.store.get('sess-completed-only', 'codex')?.context).toEqual({ used: 80, size: 1000, stale: true })

    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    other.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await Promise.all([stream, otherStream])
  })

  it('replays history when resume reports a different CLI session id and resets carried counters', async () => {
    const { adapter, driver, store } = createHarness()
    track(adapter)
    store.patch('sess-resume', 'codex', {
      cliSessionId: 'old-session',
      handedId: 'm1',
      cwd: CWD,
      compactions: 3,
      context: { used: 900, size: 1000, stale: true },
      promptHash: 'old-hash',
      effort: 'high',
    })
    const session = driver.nextSession = new FakeSession('new-session', { resumed: true })
    const stream = collectChunks(adapter.stream(options('sess-resume', [
      user('m1', 'earlier question'),
      assistant('a1', 'earlier answer'),
      user('m2', 'follow up'),
    ])))
    await waitFor(() => session.turns.length === 1)
    expect(driver.opened[0]?.resumeId).toBe('old-session')
    const prompt = blockText(session.turns[0]!.request.blocks)
    expect(prompt).toContain('earlier question')
    expect(prompt).toContain('earlier answer')
    expect(prompt).toContain('follow up')
    expect(prompt).toContain('[Previous conversation context]')
    const reset = store.get('sess-resume', 'codex')
    expect(reset?.cliSessionId).toBe('new-session')
    expect(reset?.handedId).toBeUndefined()
    expect(reset?.compactions).toBe(0)
    expect(reset?.context).toEqual({ size: 1000 })
    expect(reset?.effort).toBeUndefined()
    expect(reset?.promptHash).toBeUndefined()
    session.emit({ type: 'accepted', turnId: 'resume-turn' })
    session.emit({ type: 'text', text: 'answer after replay', turnId: 'resume-turn' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'resume-turn' })
    expect(textOf(await stream)).toContain('answer after replay')
    expect(store.get('sess-resume', 'codex')?.handedId).toBe('m2')
  })

  it('stages context-only input without starting the CLI and carries it with the next real user turn', async () => {
    // No sessionStore at all: the handed cursor must still live in memory.
    const { adapter, driver } = createHarness({ sessionStore: undefined })
    track(adapter)
    const session = driver.nextSession = new FakeSession('context-only')
    const first = collectChunks(adapter.stream(options('sess-context-only', [user('m1', 'old question')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'text', text: 'old answer', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await first

    const contextOnly = await collectChunks(adapter.stream(options('sess-context-only', [
      user('m1', 'old question'),
      assistant('a1', 'old answer'),
      contextMessage('c1', 'time-context', 'Current time: 2026-12-17'),
    ])))
    expect(session.turns).toHaveLength(1)
    expect(contextOnly.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(textOf(contextOnly)).toBe('')

    const next = collectChunks(adapter.stream(options('sess-context-only', [
      user('m1', 'old question'),
      assistant('a1', 'old answer'),
      contextMessage('c1', 'time-context', 'Current time: 2026-12-17'),
      user('m2', 'new question'),
    ])))
    await waitFor(() => session.turns.length === 2)
    const blocks = session.turns[1]!.request.blocks
    expect(blockText(blocks)).toContain('Current time: 2026-12-17')
    expect(blockText(blocks)).toContain('new question')
    expect(blockText(blocks)).not.toContain('old question')
    session.emit({ type: 'accepted', turnId: 'turn-2' })
    session.emit({ type: 'text', text: 'new answer', turnId: 'turn-2' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-2' })
    expect(textOf(await next)).toContain('new answer')
  })

  it('wraps bridged tool calls in run_code for PTC-only roots', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('ptc')
    const stream = collectChunks(adapter.stream(options('sess-ptc', [user('u1', 'ask')], {
      tools: [{ name: 'run_code', description: 'Run code', parameters: { type: 'object', properties: { timeoutMs: { type: 'number' } } } }],
    })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    const entry = internals(adapter).liveSessions.get('sess-ptc\0codex')!
    const pending = internals(adapter).handleMcpCall(entry, {
      name: 'ask_user_question',
      arguments: { prompt: 'Pick one', options: ['a'] },
      callId: 'http-ptc',
      signal: new AbortController().signal,
    })
    const chunks = await stream
    const end = chunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    expect(end?.block.type === 'tool-call' && end.block.name).toBe('run_code')
    const args = end?.block.type === 'tool-call' ? JSON.parse(end.block.arguments) as { description: string, code: string, timeoutMs?: number } : undefined
    expect(args?.description).toContain('ask_user_question')
    expect(args?.code).toContain('tools["ask_user_question"]')
    expect(args?.code).toContain('return __dshThirdKernelResult')
    expect(args?.timeoutMs).toBe(600_000)
    await adapter.dispose()
    await pending.catch(() => undefined)
  })

  it.each(['ok', 'again', 'accepted', 'output', 'changed-owner'])('guards first-prompt Claude recovery: %s', async (condition) => {
    const { adapter, driver, store } = createHarness()
    track(adapter)
    store.patch('resume', 'claude', {
      cliSessionId: 'old',
      handedId: 'u1',
      cwd: CWD,
      compactions: 4,
      pendingContext: [{ text: 'remember this', kind: 'snapshot' }],
    })
    const stale = driver.nextSession = new FakeSession('old', { resumed: true })
    const collecting = collectChunks(adapter.stream(options('resume', [user('u1', 'first'), assistant('a1', 'history'), user('u2', 'second')], { provider: providerFromKernelId('claude') })))
    await waitFor(() => stale.turns.length === 1)
    const next = driver.nextSession = new FakeSession('new')
    stale.emit({ type: 'accepted', ...(condition === 'accepted' ? { turnId: 'live' } : {}) })
    if (condition === 'output')
      stale.emit({ type: 'text', text: 'partial' })
    if (condition === 'changed-owner')
      store.patch('resume', 'claude', { cliSessionId: 'changed' })
    const lost = LlmError.fromFailure({ code: 'LOCAL_AGENT_SESSION_LOST', message: 'missing' })
    stale.rejectCurrent(lost)
    if (condition === 'again' || condition === 'ok') {
      await waitFor(() => next.turns.length === 1)
      expect(driver.opened).toEqual([{ resumeId: 'old' }, {}])
      expect(stale.dead).toBe(true)
      const prompt = blockText(next.turns[0]!.request.blocks)
      expect(prompt).toContain('history')
      expect(prompt).toContain('remember this')
      expect(prompt).toContain('second')
      expect(store.get('resume', 'claude')?.compactions).toBe(0)
      if (condition === 'again')
        next.rejectCurrent(lost)
      else
        next.emitCurrent({ type: 'done', stopReason: 'stop' })
    }
    else {
      await flush(30)
      expect(driver.opened).toHaveLength(1)
    }
    const chunks = await collecting
    expect(chunks.filter(c => c.type === 'finish')).toHaveLength(1)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: condition === 'ok' ? 'stop' : 'error' } })
    if (condition === 'changed-owner')
      expect(store.get('resume', 'claude')?.cliSessionId).toBe('changed')
  })

  it('permits explicit provider use but rejects an inconclusive probe; propagates event status', async () => {
    let custom = false
    const { adapter, driver } = createHarness({
      discovery: { recheckAuth: async () => ({ installed: true, id: 'codex', auth: 'unknown', authViaProvider: custom, executable: {} }) } as unknown as LocalKernelAdapterDeps['discovery'],
    })
    track(adapter)
    const request = options('provider', [user('u1', 'test')])
    await expect(collectChunks(adapter.stream(request))).rejects.toThrow(/无法确认/)
    expect(driver.opened).toHaveLength(0)
    custom = true
    const result = collectChunks(adapter.stream(request))
    await waitFor(() => driver.nextSession.turns.length === 1)
    driver.nextSession.emitCurrent({ type: 'error', code: 'RATE_LIMIT', status: 429, message: 'busy' })
    expect((await result).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT', status: 429 } } })
  })

  it('preserves structured driver rejection codes in the terminal finish chunk', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('typed-error')
    const stream = collectChunks(adapter.stream(options('sess-typed-error', [user('u1', 'fail')])))
    await waitFor(() => session.turns.length === 1)
    session.rejectCurrent(LlmError.fromFailure({ code: 'RATE_LIMIT', message: 'slow down', status: 429 }))
    const chunks = await stream
    expect(chunks.at(-1)).toEqual({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'slow down', status: 429 } },
    })
  })

  it('closes a stalled running turn with a typed LOCAL_AGENT_EXIT failure', async () => {
    vi.useFakeTimers()
    try {
      const { adapter, driver } = createHarness()
      track(adapter)
      const session = driver.nextSession = new FakeSession('watchdog')
      session.toolRunningValue = false
      const collecting = collectChunks(adapter.stream(options('sess-watchdog', [user('u1', 'hang')])))
      await flush(30)
      expect(session.turns).toHaveLength(1)
      session.emit({ type: 'accepted', turnId: 'turn-1' })
      session.emit({ type: 'text', text: 'partial', turnId: 'turn-1' })
      await vi.advanceTimersByTimeAsync(9 * 60_000)
      session.emit({ type: 'idle' })
      await vi.advanceTimersByTimeAsync(9 * 60_000)
      expect(session.dead).toBe(false)
      session.emit({ type: 'status', text: 'Working…' })
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      await flush(30)
      const chunks = await collecting
      expect(textOf(chunks)).toBe('partial')
      expect(chunks.at(-1)).toMatchObject({
        type: 'finish',
        reason: { kind: 'error', failure: { code: 'LOCAL_AGENT_EXIT' } },
      })
      expect(session.cancelCalls + (session.dead ? 1 : 0)).toBeGreaterThan(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('splits text and reasoning blocks when the driver block identity changes', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('block-ids')
    const collecting = collectChunks(adapter.stream(options('sess-block-ids', [user('u1', 'go')])))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'text', text: 'first', blockId: 'm1', turnId: 'turn-1' })
    session.emit({ type: 'text', text: ' + more', blockId: 'm1', turnId: 'turn-1' })
    session.emit({ type: 'text', text: 'second', blockId: 'm2', turnId: 'turn-1' })
    session.emit({ type: 'thought', text: 'think one', blockId: 'r1', turnId: 'turn-1' })
    session.emit({ type: 'thought', text: 'think two', blockId: 'r2', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    const chunks = await collecting
    const textBlocks = chunks.filter((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'text')
    expect(textBlocks.map(chunk => chunk.block.type === 'text' ? chunk.block.text : '')).toEqual(['first + more', 'second'])
    expect(new Set(textBlocks.map(chunk => chunk.index)).size).toBe(2)
    const thoughtBlocks = chunks.filter((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'reasoning')
    expect(thoughtBlocks.map(chunk => chunk.block.type === 'reasoning' ? chunk.block.text : '')).toEqual(['think one', 'think two'])
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('renders kernel tools through an inert observer call and resumes after the kernel finished', async () => {
    const calls = new KernelActivityCalls()
    const { adapter, driver } = createHarness({
      beginActivityCall: (sessionId, callId) => calls.open(sessionId, callId),
      forgetActivityCall: callId => calls.forget(callId),
      activityToolAvailable: () => true,
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('observer')
    const tools = [{ name: KERNEL_ACTIVITY_TOOL_NAME, description: 'observer', parameters: { type: 'object', properties: {} } }]
    const first = collectChunks(adapter.stream(options('sess-observer', [user('u1', 'go')], { tools })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'text', text: 'checking', blockId: 'm1', turnId: 'turn-1' })
    session.emit({
      type: 'tool',
      id: 'k1',
      phase: 'started',
      kind: 'command',
      name: 'commandExecution',
      title: 'echo hi',
      command: 'echo hi',
      cwd: '/work',
      turnId: 'turn-1',
    })
    const firstChunks = await first
    const toolBlock = firstChunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    expect(toolBlock?.block.type === 'tool-call' ? toolBlock.block.name : undefined).toBe(KERNEL_ACTIVITY_TOOL_NAME)
    const dshCallId = toolBlock?.block.type === 'tool-call' ? toolBlock.block.id : ''
    const activityArgs = toolBlock?.block.type === 'tool-call' ? JSON.parse(toolBlock.block.arguments) as Record<string, unknown> : {}
    expect(activityArgs).toMatchObject({
      activityId: dshCallId,
      kernel: 'codex',
      kind: 'command',
      name: 'commandExecution',
      title: 'echo hi',
      command: 'echo hi',
      cwd: '/work',
    })
    expect(firstChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })

    const waiting = calls.wait(dshCallId)
    session.emit({
      type: 'tool',
      id: 'k1',
      phase: 'completed',
      kind: 'command',
      name: 'commandExecution',
      title: 'echo hi',
      command: 'echo hi',
      cwd: '/work',
      output: 'hi\n',
      exitCode: 0,
      durationMs: 12,
      failed: false,
      turnId: 'turn-1',
    })
    await expect(waiting).resolves.toMatchObject({ status: 'completed', output: 'hi\n', exitCode: 0, durationMs: 12 })
    // The kernel finishes while DSH is still executing the observer card.
    session.emit({ type: 'text', text: 'final answer', blockId: 'm2', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })

    const second = collectChunks(adapter.stream(options('sess-observer', [
      user('u1', 'go'),
      toolResult('r1', dshCallId, 'hi\n'),
    ], { tools })))
    const secondChunks = await second
    expect(textOf(secondChunks)).toBe('final answer')
    expect(secondChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(secondChunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')).toBe(false)
  })

  it('settles an observer wait when the kernel turn ends without a matching tool completion', async () => {
    const calls = new KernelActivityCalls()
    const { adapter, driver } = createHarness({
      beginActivityCall: (sessionId, callId, onAbort) => calls.open(sessionId, callId, onAbort),
      forgetActivityCall: callId => calls.forget(callId),
      activityToolAvailable: () => true,
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('observer-no-completion')
    const tools = [{ name: KERNEL_ACTIVITY_TOOL_NAME, description: 'observer', parameters: { type: 'object', properties: {} } }]
    const first = collectChunks(adapter.stream(options('sess-observer-no-completion', [user('u1', 'go')], { tools })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'tool', id: 'k1', phase: 'started', kind: 'command', name: 'commandExecution', title: 'echo hi', command: 'echo hi', turnId: 'turn-1' })
    const chunks = await first
    const block = chunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    const dshCallId = block?.block.type === 'tool-call' ? block.block.id : ''
    const waiting = calls.wait(dshCallId)
    session.emit({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await expect(waiting).resolves.toMatchObject({ status: 'completed', name: 'commandExecution' })
    session.resolveCurrent()
    await flush()
  })

  it('routes a driver question through ask_user_question and returns its structured answer', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('question')
    const first = collectChunks(adapter.stream(options('sess-question', [user('u1', 'ask')], {
      tools: [{ name: 'ask_user_question', description: 'Ask', parameters: { type: 'object' } }],
    })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    let replied: readonly { id: string, selected: readonly string[], custom?: string }[] | null | undefined
    session.emit({
      type: 'question',
      id: 'qreq',
      questions: [{
        id: 'q1',
        header: 'H',
        question: 'Pick?',
        options: [{ label: 'A' }, { label: 'B', description: 'bee' }],
        isOther: true,
        isSecret: false,
      }],
      reply: (answers) => { replied = answers },
      turnId: 'turn-1',
    })
    const firstChunks = await first
    expect(firstChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
    const questionBlock = firstChunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    expect(questionBlock?.block.type === 'tool-call' ? questionBlock.block.name : undefined).toBe('ask_user_question')
    const dshCallId = questionBlock?.block.type === 'tool-call' ? questionBlock.block.id : ''
    const args = questionBlock?.block.type === 'tool-call' ? JSON.parse(questionBlock.block.arguments) as { questions: unknown[] } : { questions: [] }
    expect(args.questions).toEqual([{
      id: 'q1',
      header: 'H',
      question: 'Pick?',
      options: [{ label: 'A' }, { label: 'B', description: 'bee' }],
    }])
    expect(replied).toBeUndefined()

    const second = collectChunks(adapter.stream(options('sess-question', [
      user('u1', 'ask'),
      toolResult('r1', dshCallId, JSON.stringify({ answers: [{ id: 'q1', selected: ['B'], custom: 'also C' }] })),
    ])))
    await waitFor(() => replied !== undefined)
    expect(replied).toEqual([{ id: 'q1', selected: ['B'], custom: 'also C' }])
    session.emit({ type: 'text', text: 'knew you would pick B', blockId: 'm1', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    const secondChunks = await second
    expect(textOf(secondChunks)).toBe('knew you would pick B')
    expect(secondChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('forces the blocking ask_user_question form when the timed schema offers a timeout', async () => {
    const { adapter, driver } = createHarness()
    track(adapter)
    const session = driver.nextSession = new FakeSession('question-timed')
    const tools = [{
      name: 'ask_user_question',
      description: 'Ask the user',
      parameters: { type: 'object', properties: { questions: { type: 'array' }, timeout: { type: 'integer' } } },
    }]
    const first = collectChunks(adapter.stream(options('sess-question-timed', [user('u1', 'ask')], { tools })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({
      type: 'question',
      id: 'qreq',
      questions: [{ id: 'q1', question: 'Pick?' }],
      reply: () => {},
      turnId: 'turn-1',
    })
    const firstChunks = await first
    const block = firstChunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    const args = block?.block.type === 'tool-call' ? JSON.parse(block.block.arguments) as { timeout?: number } : undefined
    expect(args?.timeout).toBe(-1)
    await adapter.dispose()
  })

  it('cancels the kernel turn when DSH aborts the observer tool wait', async () => {
    const calls = new KernelActivityCalls()
    const { adapter, driver } = createHarness({
      beginActivityCall: (sessionId, callId, onAbort) => calls.open(sessionId, callId, onAbort),
      forgetActivityCall: callId => calls.forget(callId),
      activityToolAvailable: () => true,
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('observer-abort')
    const tools = [{ name: KERNEL_ACTIVITY_TOOL_NAME, description: 'observer', parameters: { type: 'object', properties: {} } }]
    const first = collectChunks(adapter.stream(options('sess-observer-abort', [user('u1', 'go')], { tools })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'tool', id: 'k1', phase: 'started', kind: 'command', name: 'commandExecution', title: 'sleep', command: 'sleep 10', turnId: 'turn-1' })
    const chunks = await first
    const block = chunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    const dshCallId = block?.block.type === 'tool-call' ? block.block.id : ''
    const controller = new AbortController()
    const waiting = calls.wait(dshCallId, controller.signal)
    controller.abort()
    await expect(waiting).rejects.toThrow('cancelled')
    await waitFor(() => session.cancelCalls > 0)
    await waitFor(() => session.dead)
    expect(internals(adapter).liveSessions.has('sess-observer-abort\0codex')).toBe(false)
  })

  it('does not steer a finished kernel turn and starts a new turn for the queued user message', async () => {
    const calls = new KernelActivityCalls()
    const { adapter, driver } = createHarness({
      beginActivityCall: (sessionId, callId, onAbort) => calls.open(sessionId, callId, onAbort),
      forgetActivityCall: callId => calls.forget(callId),
      activityToolAvailable: () => true,
    })
    track(adapter)
    const session = driver.nextSession = new FakeSession('observer-steer')
    const tools = [{ name: KERNEL_ACTIVITY_TOOL_NAME, description: 'observer', parameters: { type: 'object', properties: {} } }]
    const first = collectChunks(adapter.stream(options('sess-observer-steer', [user('u1', 'go')], { tools })))
    await waitFor(() => session.turns.length === 1)
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emit({ type: 'tool', id: 'k1', phase: 'started', kind: 'command', name: 'commandExecution', title: 'echo hi', command: 'echo hi', turnId: 'turn-1' })
    const firstChunks = await first
    const block = firstChunks.find((chunk): chunk is Extract<StreamChunk, { type: 'block-end' }> =>
      chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    const dshCallId = block?.block.type === 'tool-call' ? block.block.id : ''
    const waiting = calls.wait(dshCallId)
    session.emit({ type: 'tool', id: 'k1', phase: 'completed', kind: 'command', name: 'commandExecution', title: 'echo hi', command: 'echo hi', output: 'hi', exitCode: 0, turnId: 'turn-1' })
    await waiting
    session.emit({ type: 'text', text: 'old final', blockId: 'm2', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await waitFor(() => internals(adapter).liveSessions.get('sess-observer-steer\0codex')?.turn?.finished === true)
    const second = collectChunks(adapter.stream(options('sess-observer-steer', [
      user('u1', 'go'),
      toolResult('r1', dshCallId, 'hi'),
      user('u2', 'follow up'),
    ], { tools })))
    await waitFor(() => session.turns.length === 2)
    expect(session.steerCalls).toHaveLength(0)
    expect(blockText(session.turns[1]!.request.blocks)).toContain('follow up')
    expect(blockText(session.turns[1]!.request.blocks)).not.toContain('old final')
    session.emit({ type: 'accepted', turnId: 'turn-2' })
    session.emit({ type: 'text', text: 'new answer', blockId: 'm3', turnId: 'turn-2' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-2' })
    const secondChunks = await second
    expect(textOf(secondChunks)).toBe('old finalnew answer')
    expect(secondChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })
})

describe('adapter replay sanitization', () => {
  it('does not replay synthetic observer tool results back into the kernel', async () => {
    const { adapter, driver, store } = createHarness()
    track(adapter)
    store.patch('sess-observer-replay', 'codex', { cliSessionId: 'old-session', handedId: 'm1', cwd: CWD })
    const observerAssistant = {
      id: 'a-obs',
      role: 'assistant',
      source: { kind: 'model', provider: providerFromKernelId('codex'), model: 'default' },
      content: [
        { type: 'text', text: 'ran the command' },
        { type: 'tool-call', id: 'tk-obs', name: KERNEL_ACTIVITY_TOOL_NAME, arguments: '{}' },
      ],
    } as unknown as RequestMessage
    const session = driver.nextSession = new FakeSession('new-session', { resumed: true })
    const stream = collectChunks(adapter.stream(options('sess-observer-replay', [
      user('m1', 'earlier question'),
      observerAssistant,
      toolResult('r-obs', 'tk-obs', 'synthetic observer output'),
      user('m2', 'next question'),
    ])))
    await waitFor(() => session.turns.length === 1)
    const prompt = blockText(session.turns[0]!.request.blocks)
    expect(prompt).toContain('ran the command')
    expect(prompt).toContain('next question')
    expect(prompt).not.toContain('synthetic observer output')
    session.emit({ type: 'accepted', turnId: 'turn-1' })
    session.emitCurrent({ type: 'done', stopReason: 'stop', turnId: 'turn-1' })
    await stream
  })
})
