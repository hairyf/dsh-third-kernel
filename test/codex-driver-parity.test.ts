import type { DriverEvent, DriverTurnRequest, KernelDriverSession } from '../src/host/drivers/types'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { codexDriver } from '../src/host/drivers/codex'

const tempDirs: string[] = []
const STUB_PREAMBLE = `
import readline from 'node:readline'
import { appendFileSync } from 'node:fs'
const logPath = process.argv[2]
const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
const record = message => appendFileSync(logPath, JSON.stringify(message) + '\\n')
const rl = readline.createInterface({ input: process.stdin })
`

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-codex-parity-'))
  tempDirs.push(dir)
  return dir
}

function makeStub(body: string): { dir: string, exec: { file: string, prefixArgs: string[], displayPath: string }, log: string } {
  const dir = makeTempDir()
  const stub = join(dir, 'stub-codex.mjs')
  const log = join(dir, 'requests.jsonl')
  writeFileSync(stub, STUB_PREAMBLE + body)
  return { dir, log, exec: { file: process.execPath, prefixArgs: [stub, log], displayPath: stub } }
}

function readLog(path: string): Array<Record<string, any>> {
  try {
    return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, any>)
  }
  catch {
    return []
  }
}

function eventsOfType<T extends DriverEvent['type']>(events: readonly DriverEvent[], type: T): Array<Extract<DriverEvent, { type: T }>> {
  return events.filter((event): event is Extract<DriverEvent, { type: T }> => event.type === type)
}

function request(dir: string, text: string, signal: AbortSignal = new AbortController().signal): DriverTurnRequest {
  return {
    blocks: [{ type: 'text', text }],
    cwd: dir,
    permissionMode: 'workspace-write',
    approvalPolicy: 'ask',
    signal,
  }
}

async function delay(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function waitUntil(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline)
      throw new Error('Timed out waiting for condition.')
    await delay(10)
  }
}

async function open(exec: { file: string, prefixArgs: string[], displayPath: string }, dir: string, mcpName?: string): Promise<KernelDriverSession> {
  return await codexDriver.openSession(exec, {
    cwd: dir,
    permissionMode: 'workspace-write',
    approvalPolicy: 'ask',
    signal: new AbortController().signal,
    ...(mcpName ? { mcp: { name: mcpName, url: 'http://127.0.0.1:1/mcp', token: 'token', bridgePath: 'bridge.mjs' } } : {}),
  })
}

afterEach(async () => {
  await delay(20)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 })
  }
})

describe('codex driver parity', () => {
  it('ignores stale or foreign completions, errors and deltas while the live turn is running', async () => {
    const { dir, exec } = makeStub(`
      let turnNo = 0
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
          return
        }
        if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
          return
        }
        if (msg.method !== 'turn/start') return
        if (turnNo++ === 0) {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_old' } } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_old', itemId: 'a0', delta: 'old final' } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_old', status: 'completed' } } })
          return
        }
        send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_live' } } })
        send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_live', status: 'inProgress' } } })
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_old', status: 'completed' } } })
          send({ jsonrpc: '2.0', method: 'error', params: { threadId: 'thr_main', turnId: 'turn_old', willRetry: false, error: { message: 'stale boom' } } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_other', turn: { id: 'turn_live', status: 'completed' } } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_unknown', itemId: 'x', delta: 'wrong turn' } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_old', itemId: 'a0', delta: 'old late' } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_live', itemId: 'a1', delta: 'live answer' } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_live', status: 'completed' } } })
        }, 20)
      })
    `)
    const session = await open(exec, dir)
    try {
      const first: DriverEvent[] = []
      await session.runTurn(request(dir, 'first'), event => first.push(event))
      expect(eventsOfType(first, 'text').map(event => event.text).join('')).toBe('old final')

      const second: DriverEvent[] = []
      await session.runTurn(request(dir, 'second'), event => second.push(event))
      expect(eventsOfType(second, 'text').map(event => event.text).join('')).toBe('live answer')
      expect(eventsOfType(second, 'error')).toHaveLength(0)
      expect(eventsOfType(second, 'done')).toEqual([{ type: 'done', stopReason: 'stop', turnId: 'turn_live' }])
    }
    finally {
      await session.close()
    }
  })

  it('does not resurrect a turn whose completion arrived with the turn/start response batch', async () => {
    const { dir, exec, log } = makeStub(`
      let turnNo = 0
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
          return
        }
        if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
          return
        }
        if (msg.method !== 'turn/start') return
        const turnId = 'turn_batch_' + (++turnNo)
        const lines = [
          { jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: turnId, status: 'inProgress' } } },
          { jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } },
          { jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId, itemId: 'm1', delta: 'fast done' } },
          { jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: turnId, status: 'completed' } } },
        ]
        process.stdout.write(lines.map(item => JSON.stringify(item)).join('\\n') + '\\n')
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'race'), event => events.push(event))
      expect(eventsOfType(events, 'done')).toEqual([{ type: 'done', stopReason: 'stop', turnId: 'turn_batch_1' }])
      expect(events.at(-1)).toEqual({ type: 'accepted', turnId: 'turn_batch_1' })
      expect(eventsOfType(events, 'text').map(event => event.text).join('')).toBe('fast done')
      expect(await session.steer?.([{ type: 'text', text: 'should not steer' }])).toBe(false)
      expect(readLog(log).filter(entry => entry.method === 'turn/steer')).toHaveLength(0)
    }
    finally {
      await session.close()
    }
  })

  it('keeps an aborted turn/start alive, interrupts its late turnId and serializes the next prompt', async () => {
    const { dir, exec, log } = makeStub(`
      let firstStart = true
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          if (firstStart) {
            firstStart = false
            setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_aborted' } } }), 70)
            return
          }
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_second' } } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_second', itemId: 's1', delta: 'second works' } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_second', status: 'completed' } } })
        } else if (msg.method === 'turn/interrupt') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
          setTimeout(() => send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: msg.params.turnId, status: 'interrupted' } } }), 20)
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const controller = new AbortController()
      const first = session.runTurn(request(dir, 'first', controller.signal), () => {})
      await delay(20)
      controller.abort(new Error('user stop'))
      await expect(first).rejects.toThrow('user stop')

      const second: DriverEvent[] = []
      await session.runTurn(request(dir, 'second'), event => second.push(event))
      expect(eventsOfType(second, 'text').map(event => event.text).join('')).toBe('second works')
      expect(eventsOfType(second, 'done')).toEqual([{ type: 'done', stopReason: 'stop', turnId: 'turn_second' }])

      const entries = readLog(log)
      const interrupts = entries.filter(entry => entry.method === 'turn/interrupt')
      expect(interrupts).toHaveLength(1)
      expect(interrupts[0].params).toEqual({ threadId: 'thr_main', turnId: 'turn_aborted' })
      const starts = entries.filter(entry => entry.method === 'turn/start')
      expect(starts).toHaveLength(2)
      const interruptIndex = entries.indexOf(interrupts[0])
      const secondStartIndex = entries.indexOf(starts[1])
      expect(interruptIndex).toBeGreaterThan(entries.indexOf(starts[0]))
      expect(secondStartIndex).toBeGreaterThan(interruptIndex)
    }
    finally {
      await session.close()
    }
  })

  it('sends one interrupt for repeated cancel and resolves after the cancelled turn completes', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_cancel' } } })
          send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_cancel', status: 'inProgress' } } })
        } else if (msg.method === 'turn/interrupt') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
          setTimeout(() => send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: msg.params.turnId, status: 'interrupted' } } }), 30)
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      const running = session.runTurn(request(dir, 'cancel me'), event => events.push(event))
      await waitUntil(() => readLog(log).some(entry => entry.method === 'turn/start'))
      await delay(20)
      const firstCancel = session.cancel()
      const secondCancel = session.cancel()
      await Promise.all([firstCancel, secondCancel])
      await running
      const interrupts = readLog(log).filter(entry => entry.method === 'turn/interrupt')
      expect(interrupts).toHaveLength(1)
      expect(interrupts[0].params).toEqual({ threadId: 'thr_main', turnId: 'turn_cancel' })
      expect(eventsOfType(events, 'done')).toHaveLength(0)
    }
    finally {
      await session.close()
    }
  })

  it('fails recovery after an interrupt acknowledgement timeout instead of hanging the next run', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_stuck' } } })
          send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_stuck', status: 'inProgress' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const firstResult = session.runTurn(request(dir, 'stuck'), () => {}).then(() => 'resolved', (error: unknown) => error)
      await waitUntil(() => readLog(log).some(entry => entry.method === 'turn/start'))
      await delay(20)
      await session.cancel()
      expect(session.dead).toBe(false)
      await expect(session.runTurn(request(dir, 'next'), () => {})).rejects.toThrow(/did not acknowledge interrupt/)
      expect(session.dead).toBe(true)
      expect(await firstResult).toBeInstanceOf(Error)
      expect(readLog(log).filter(entry => entry.method === 'turn/interrupt')).toHaveLength(1)
    }
    finally {
      await session.close()
    }
  })

  it('surfaces completed-only agent messages and reasoning snapshots, with reasoning part separation', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_snapshot' } } })
          send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr_main', turnId: 'turn_snapshot', itemId: 'm1', item: { id: 'm1', type: 'agentMessage', text: 'completed-only answer', phase: 'final_answer', delivery: null, questions: null } } })
          send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr_main', turnId: 'turn_snapshot', itemId: 'r1', item: { id: 'r1', type: 'reasoning', summary: ['Summary A', 'Summary B'], content: ['Reasoning body'] } } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_snapshot', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'snapshot'), event => events.push(event))
      expect(eventsOfType(events, 'text').map(event => event.text).join('')).toBe('completed-only answer')
      const thought = eventsOfType(events, 'thought').map(event => event.text).join('')
      expect(thought).toContain('Summary A\n\nSummary B')
      expect(thought).toContain('Reasoning body')
      expect(eventsOfType(events, 'text')[0].turnId).toBe('turn_snapshot')
      expect(eventsOfType(events, 'thought').every(event => event.turnId === 'turn_snapshot')).toBe(true)
    }
    finally {
      await session.close()
    }
  })

  it('reconciles deltas with completed snapshots without duplicating text or reasoning', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_delta' } } })
          const item = { id: 'm1', type: 'agentMessage', text: 'Hello world', phase: 'final_answer', delivery: null, questions: null }
          const reasoning = { id: 'r1', type: 'reasoning', summary: ['Part one', 'Part two'], content: [] }
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_delta', itemId: 'm1', delta: 'Hello ' } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_delta', itemId: 'm1', delta: 'world' } })
          send({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thr_main', turnId: 'turn_delta', itemId: 'r1', summaryIndex: 0, delta: 'Part one' } })
          send({ jsonrpc: '2.0', method: 'item/reasoning/summaryPartAdded', params: { threadId: 'thr_main', turnId: 'turn_delta', itemId: 'r1', summaryIndex: 1 } })
          send({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thr_main', turnId: 'turn_delta', itemId: 'r1', summaryIndex: 1, delta: 'Part two' } })
          send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr_main', turnId: 'turn_delta', itemId: 'm1', item } })
          send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr_main', turnId: 'turn_delta', itemId: 'r1', item: reasoning } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_delta', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'dedupe'), event => events.push(event))
      expect(eventsOfType(events, 'text').map(event => event.text).join('')).toBe('Hello world')
      expect(eventsOfType(events, 'thought').map(event => event.text)).toEqual(['Part one', '\n\nPart two'])
      expect(eventsOfType(events, 'text')).toHaveLength(2)
    }
    finally {
      await session.close()
    }
  })

  it('emits concise started-only tool activity, suppresses meta tools and marks own MCP calls as team', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_tools' } } })
          const start = (item) => send({ jsonrpc: '2.0', method: 'item/started', params: { threadId: 'thr_main', turnId: 'turn_tools', itemId: item.id, item } })
          const complete = (item) => send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr_main', turnId: 'turn_tools', itemId: item.id, item } })
          start({ id: 'c1', type: 'commandExecution', command: '/bin/zsh -lc echo hi' })
          complete({ id: 'c1', type: 'commandExecution', command: '/bin/zsh -lc echo hi', exitCode: 0 })
          start({ id: 'm1', type: 'mcpToolCall', server: 'own', tool: 'schedule_create' })
          start({ id: 'm2', type: 'mcpToolCall', server: 'other', tool: 'search_tool' })
          start({ id: 'm3', type: 'mcpToolCall', server: 'other', tool: 'read_file' })
          complete({ id: 'm3', type: 'mcpToolCall', server: 'other', tool: 'read_file' })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_tools', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir, 'own')
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'tools'), event => events.push(event))
      const activity = eventsOfType(events, 'activity')
      expect(activity.map(event => event.text)).toEqual(['▸ echo hi', '▸ schedule_create', '▸ read_file'])
      expect(activity.filter(event => event.team === true).map(event => event.text)).toEqual(['▸ schedule_create'])
      expect(activity.every(event => event.turnId === 'turn_tools')).toBe(true)
      expect(session.toolRunning?.()).toBe(false)
    }
    finally {
      await session.close()
    }
  })

  it('accounts for cumulative token totals with deltas, cache-write buckets and duplicate suppression', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_usage' } } })
          const first = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 20, cacheWriteInputTokens: 5, reasoningOutputTokens: 2 }
          const second = { inputTokens: 180, outputTokens: 20, cachedInputTokens: 30, cacheWriteInputTokens: 7, reasoningOutputTokens: 3 }
          const last = { ...first, totalTokens: 77 }
          const update = (total, lastValue) => send({ jsonrpc: '2.0', method: 'thread/tokenUsage/updated', params: { threadId: 'thr_main', turnId: 'turn_usage', tokenUsage: { total, last: lastValue, modelContextWindow: 1000 } } })
          update(first, last)
          update(first, last)
          update(second, { ...second, totalTokens: 88 })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_usage', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'usage'), event => events.push(event))
      const usage = eventsOfType(events, 'usage').map(event => event.usage)
      expect(usage).toHaveLength(2)
      expect(usage[0]).toMatchObject({ inputTokens: 75, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5, reasoningTokens: 2 })
      expect(usage[1]).toMatchObject({ inputTokens: 68, outputTokens: 10, cacheReadTokens: 10, cacheWriteTokens: 2, reasoningTokens: 1 })
      expect(eventsOfType(events, 'context').map(event => event.used)).toContain(77)
      expect(eventsOfType(events, 'context').map(event => event.used)).toContain(88)
      expect(eventsOfType(events, 'context').every(event => event.size === 1000 && event.turnId === 'turn_usage')).toBe(true)
    }
    finally {
      await session.close()
    }
  })

  it('normalizes model effort order and omits defaultReasoningEffort', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'model/list') {
          send({ jsonrpc: '2.0', id: msg.id, result: { data: [{ id: 'm1', model: 'm1', displayName: 'Model One', description: 'desc', supportedReasoningEfforts: [{ reasoningEffort: 'high', description: 'deep' }, { reasoningEffort: 'low' }, { reasoningEffort: 'medium' }], defaultReasoningEffort: 'high', inputModalities: ['text', 'image'] }], nextCursor: null } })
        }
      })
    `)
    const models = await codexDriver.listModels(exec, { cwd: dir, signal: new AbortController().signal })
    expect(models).toHaveLength(1)
    expect(models[0].reasoningEfforts?.map(effort => effort.id)).toEqual(['low', 'medium', 'high'])
    expect(models[0].defaultReasoningEffort).toBeUndefined()
    expect(models[0].name).toBe('Model One')
    expect(models[0].description).toBe('desc')
    expect(models[0].inputModalities).toEqual(['text', 'image'])
  })

  it('rejects experimental user-input, permissions and dynamic-tool server requests with -32601', async () => {
    const { dir, exec, log } = makeStub(`
      let pending = 0
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_requests' } } })
          const requests = [
            { id: 501, method: 'item/tool/requestUserInput', params: { threadId: 'thr_main', turnId: 'turn_requests', itemId: 'i1', isBlocking: true, questions: [{ id: 'q1', header: 'H', question: 'Q?', isOther: false, isSecret: false, options: null }] } },
            { id: 502, method: 'item/permissions/requestApproval', params: { threadId: 'thr_main', turnId: 'turn_requests', itemId: 'i2', cwd: '/tmp', startedAtMs: 1, permissions: {} } },
            { id: 503, method: 'item/tool/call', params: { threadId: 'thr_main', turnId: 'turn_requests', callId: 'c1', namespace: null, tool: 'dyn', arguments: {} } },
          ]
          pending = requests.length
          for (const request of requests)
            send({ jsonrpc: '2.0', ...request })
        } else if (msg.id === 501 || msg.id === 502 || msg.id === 503) {
          if (--pending === 0)
            send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_requests', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      await session.runTurn(request(dir, 'unsupported'), () => {})
      const replies = readLog(log).filter(entry => entry.id === 501 || entry.id === 502 || entry.id === 503)
      expect(replies).toHaveLength(3)
      for (const reply of replies) {
        expect(reply.error?.code).toBe(-32601)
        expect(reply.result).toBeUndefined()
      }
    }
    finally {
      await session.close()
    }
  })

  it('honors availableDecisions and replies cancel for a cancelled turn approval', async () => {
    const { dir, exec, log } = makeStub(`
      let sawApproval = false
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_approval' } } })
          send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_approval', status: 'inProgress' } } })
          send({ jsonrpc: '2.0', id: 601, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr_main', turnId: 'turn_approval', itemId: 'x', command: 'echo hi', cwd: '/tmp', availableDecisions: ['acceptWithExecpolicyAmendment', 'accept', 'cancel'] } })
        } else if (msg.method === undefined && msg.id === 601) {
          sawApproval = true
          send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr_main', turnId: 'turn_approval', itemId: 'a1', item: { id: 'a1', type: 'agentMessage', text: 'decision=' + JSON.stringify(msg.result) } } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_approval', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'approve'), (event) => {
        events.push(event)
        if (event.type === 'permission') {
          expect(event.options.map(option => option.optionId)).toEqual(['acceptWithExecpolicyAmendment', 'accept', 'cancel'])
          event.reply('cancel')
        }
      })
      expect(eventsOfType(events, 'text').map(event => event.text).join('')).toContain('"cancel"')
      expect(readLog(log).some(entry => entry.method === 'turn/steer')).toBe(false)
    }
    finally {
      await session.close()
    }
  })

  it('resolves compaction only for its own turn and then accepts a prompt', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'thread/compact/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
          setTimeout(() => send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_wrong', status: 'completed' } } }), 5)
          setTimeout(() => {
            send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_compact', status: 'inProgress' } } })
            send({ jsonrpc: '2.0', method: 'item/started', params: { threadId: 'thr_main', turnId: 'turn_compact', itemId: 'cc1', item: { id: 'cc1', type: 'contextCompaction' } } })
            send({ jsonrpc: '2.0', method: 'item/completed', params: { threadId: 'thr_main', turnId: 'turn_compact', itemId: 'cc1', item: { id: 'cc1', type: 'contextCompaction' } } })
          }, 40)
          setTimeout(() => send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_compact', status: 'completed' } } }), 70)
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_after' } } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr_main', turnId: 'turn_after', itemId: 'a1', delta: 'after compact' } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_after', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      let settled = false
      const compacting = session.compact!(new AbortController().signal).then((ok) => {
        settled = true
        return ok
      })
      await delay(20)
      expect(settled).toBe(false)
      await delay(30)
      expect(settled).toBe(false)
      expect(await compacting).toBe(true)

      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'after compact'), event => events.push(event))
      expect(eventsOfType(events, 'text').map(event => event.text).join('')).toBe('after compact')
      expect(eventsOfType(events, 'done')).toEqual([{ type: 'done', stopReason: 'stop', turnId: 'turn_after' }])
    }
    finally {
      await session.close()
    }
  })

  it('settles the active run when the Codex process exits during a pending turn start', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          setTimeout(() => process.exit(0), 30)
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      await expect(session.runTurn(request(dir, 'exit'), () => {})).rejects.toThrow(/exited|CLI process|Codex session/)
      expect(session.dead).toBe(true)
    }
    finally {
      await session.close()
    }
  })

  it('settles the active run when the session is closed mid-turn', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_close' } } })
          send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_close', status: 'inProgress' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    const outcome = session.runTurn(request(dir, 'close'), () => {}).then(() => 'resolved', (error: unknown) => error)
    await waitUntil(() => readLog(log).some(entry => entry.method === 'turn/start'))
    await delay(20)
    await session.close()
    const result = await Promise.race([outcome, delay(1000).then(() => 'timeout' as const)])
    expect(result).toBeInstanceOf(Error)
    expect(String(result)).toContain('Codex session closed.')
    expect(session.dead).toBe(true)
  })

  it('sends schema-shaped initialize capabilities and text inputs', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_shape' } } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_shape', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      await session.runTurn(request(dir, 'shape check'), () => {})
      const entries = readLog(log)
      const initialize = entries.find(entry => entry.method === 'initialize')
      expect(initialize?.params.capabilities).toEqual({ experimentalApi: false, requestAttestation: false })
      const turnStart = entries.find(entry => entry.method === 'turn/start')
      expect(turnStart?.params.input).toEqual([{ type: 'text', text: 'shape check', text_elements: [] }])
      expect(turnStart?.params.sandboxPolicy).toEqual({
        type: 'workspaceWrite',
        writableRoots: [dir],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      })
    }
    finally {
      await session.close()
    }
  })

  it('auto-cancels an approval that arrives for an already-cancelled turn', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_cancelled_approval' } } })
          send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_cancelled_approval', status: 'inProgress' } } })
        } else if (msg.method === 'turn/interrupt') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
          send({ jsonrpc: '2.0', id: 701, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr_main', turnId: 'turn_cancelled_approval', itemId: 'x', command: 'echo nope', cwd: '/tmp', availableDecisions: ['accept', 'cancel'] } })
        } else if (msg.method === undefined && msg.id === 701) {
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_cancelled_approval', status: 'interrupted' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      const running = session.runTurn(request(dir, 'cancel then approve'), event => events.push(event))
      await waitUntil(() => readLog(log).some(entry => entry.method === 'turn/start'))
      await delay(20)
      await session.cancel()
      await running
      const approval = readLog(log).find(entry => entry.id === 701)
      expect(approval?.result).toEqual({ decision: 'cancel' })
      expect(eventsOfType(events, 'permission')).toHaveLength(0)
    }
    finally {
      await session.close()
    }
  })
})
