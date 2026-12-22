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

  it('emits structured tool start/completion events, suppresses meta tools and own MCP calls', async () => {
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
      const tools = eventsOfType(events, 'tool')
      expect(tools.filter(event => event.phase === 'started').map(event => [event.id, event.title])).toEqual([
        ['c1', 'echo hi'],
        ['m3', 'other/read_file'],
      ])
      expect(tools.filter(event => event.phase === 'completed').map(event => event.id)).toEqual(['c1', 'm3'])
      expect(tools.some(event => event.id === 'm1' || event.id === 'm2')).toBe(false)
      expect(tools.every(event => event.turnId === 'turn_tools')).toBe(true)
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

  it('bridges user-input and permissions requests and rejects unsupported dynamic-tool requests with -32601', async () => {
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
            { id: 502, method: 'item/permissions/requestApproval', params: { threadId: 'thr_main', turnId: 'turn_requests', itemId: 'i2', cwd: '/tmp', startedAtMs: 1, permissions: { network: { enabled: true } } } },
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
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'unsupported'), (event) => {
        events.push(event)
        if (event.type === 'question')
          event.reply([{ id: 'q1', selected: ['Red'] }])
        if (event.type === 'permission')
          event.reply('accept')
      })
      const replies = readLog(log).filter(entry => entry.id === 501 || entry.id === 502 || entry.id === 503)
      expect(replies).toHaveLength(3)
      const byId = new Map(replies.map(reply => [reply.id, reply]))
      expect(byId.get(501)?.result).toEqual({ answers: { q1: { answers: ['Red'] } } })
      expect(byId.get(502)?.result).toEqual({ permissions: { network: { enabled: true } } })
      expect(byId.get(503)?.error?.code).toBe(-32601)
      expect(byId.get(503)?.result).toBeUndefined()
      expect(events.some(event => event.type === 'question' && event.questions[0]?.question === 'Q?')).toBe(true)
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
          expect(event.options.map(option => option.optionId)).toEqual(['accept', 'cancel'])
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

describe('codex event fidelity', () => {
  it('preserves agent-message block identity and phase across separate items', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_blocks' } } })
          const event = (method, params) => send({ jsonrpc: '2.0', method, params: { threadId: 'thr_main', turnId: 'turn_blocks', ...params } })
          event('item/started', { itemId: 'm1', item: { id: 'm1', type: 'agentMessage', text: '', phase: 'commentary' } })
          event('item/agentMessage/delta', { itemId: 'm1', delta: 'first ' })
          event('item/agentMessage/delta', { itemId: 'm1', delta: 'message' })
          event('item/completed', { itemId: 'm1', item: { id: 'm1', type: 'agentMessage', text: 'first message', phase: 'commentary' } })
          event('item/started', { itemId: 'r1', item: { id: 'r1', type: 'reasoning', summary: [], content: [] } })
          event('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 0, delta: 'think ' })
          event('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 0, delta: 'hard' })
          event('item/completed', { itemId: 'r1', item: { id: 'r1', type: 'reasoning', summary: ['think hard'], content: [] } })
          event('item/started', { itemId: 'm2', item: { id: 'm2', type: 'agentMessage', text: '', phase: 'final_answer' } })
          event('item/agentMessage/delta', { itemId: 'm2', delta: 'final' })
          event('item/agentMessage/delta', { itemId: 'm2', delta: ' answer' })
          event('item/completed', { itemId: 'm2', item: { id: 'm2', type: 'agentMessage', text: 'final answer', phase: 'final_answer' } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_blocks', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'blocks'), event => events.push(event))
      const text = eventsOfType(events, 'text')
      expect(text.map(event => [event.blockId, event.phase, event.text])).toEqual([
        ['m1', 'commentary', 'first '],
        ['m1', 'commentary', 'message'],
        ['m2', 'final_answer', 'final'],
        ['m2', 'final_answer', ' answer'],
      ])
      expect(eventsOfType(events, 'thought').map(event => [event.blockId, event.text])).toEqual([
        ['r1', 'think '],
        ['r1', 'hard'],
      ])
    }
    finally {
      await session.close()
    }
  })

  it('maps command and MCP tool lifecycle fields including output, status and duration', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_tool_fields' } } })
          const event = (method, params) => send({ jsonrpc: '2.0', method, params: { threadId: 'thr_main', turnId: 'turn_tool_fields', ...params } })
          event('item/started', { itemId: 'c9', item: { id: 'c9', type: 'commandExecution', command: 'echo field-check', cwd: '/work', status: 'inProgress' } })
          event('item/completed', { itemId: 'c9', item: { id: 'c9', type: 'commandExecution', command: 'echo field-check', cwd: '/work', status: 'completed', exitCode: 0, durationMs: 12, aggregatedOutput: 'hello\\n' } })
          event('item/started', { itemId: 'm9', item: { id: 'm9', type: 'mcpToolCall', server: 'srv', tool: 'search', arguments: { q: 'x' }, status: 'inProgress' } })
          event('item/completed', { itemId: 'm9', item: { id: 'm9', type: 'mcpToolCall', server: 'srv', tool: 'search', arguments: { q: 'x' }, status: 'completed', durationMs: 5, result: { content: [{ type: 'text', text: 'found' }] } } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_tool_fields', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'fields'), event => events.push(event))
      const tools = eventsOfType(events, 'tool')
      expect(tools.find(event => event.id === 'c9' && event.phase === 'completed')).toMatchObject({
        kind: 'command',
        name: 'commandExecution',
        title: 'echo field-check',
        command: 'echo field-check',
        cwd: '/work',
        output: 'hello\n',
        exitCode: 0,
        durationMs: 12,
        failed: false,
      })
      expect(tools.find(event => event.id === 'm9' && event.phase === 'completed')).toMatchObject({
        kind: 'mcp',
        name: 'search',
        title: 'srv/search',
        detail: '{"q":"x"}',
        output: 'found',
        durationMs: 5,
        failed: false,
      })
    }
    finally {
      await session.close()
    }
  })

  it('answers a skipped user-input request with an empty answer list per question', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_skip' } } })
          send({ jsonrpc: '2.0', id: 801, method: 'item/tool/requestUserInput', params: { threadId: 'thr_main', turnId: 'turn_skip', itemId: 'i1', isBlocking: true, questions: [{ id: 'q1', header: 'H', question: 'Q1?' }, { id: 'q2', header: 'H2', question: 'Q2?', options: [{ label: 'A', description: 'a' }] }] } })
        } else if (msg.id === 801) {
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_skip', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const questions: unknown[] = []
      await session.runTurn(request(dir, 'skip'), (event) => {
        if (event.type === 'question') {
          questions.push(event.questions)
          event.reply(null)
        }
      })
      expect(questions).toHaveLength(1)
      const reply = readLog(log).find(entry => entry.id === 801)
      expect(reply?.result).toEqual({ answers: { q1: { answers: [] }, q2: { answers: [] } } })
    }
    finally {
      await session.close()
    }
  })
  it('continues after a text/reasoning snapshot and surfaces non-prefix revisions in a new block', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_snap' } } })
          const event = (method, params) => send({ jsonrpc: '2.0', method, params: { threadId: 'thr_main', turnId: 'turn_snap', ...params } })
          event('item/started', { itemId: 'm1', item: { id: 'm1', type: 'agentMessage', text: '', phase: 'commentary' } })
          event('item/agentMessage/delta', { itemId: 'm1', delta: 'Hello' })
          event('item/completed', { itemId: 'm1', item: { id: 'm1', type: 'agentMessage', text: 'Hello world', phase: 'commentary' } })
          event('item/agentMessage/delta', { itemId: 'm1', delta: '!' })
          event('item/completed', { itemId: 'm1', item: { id: 'm1', type: 'agentMessage', text: 'Hello world!', phase: 'commentary' } })
          event('item/started', { itemId: 'm2', item: { id: 'm2', type: 'agentMessage', text: '', phase: 'final_answer' } })
          event('item/agentMessage/delta', { itemId: 'm2', delta: 'Hello word' })
          event('item/completed', { itemId: 'm2', item: { id: 'm2', type: 'agentMessage', text: 'Hello world', phase: 'final_answer' } })
          event('item/started', { itemId: 'r1', item: { id: 'r1', type: 'reasoning', summary: [], content: [] } })
          event('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 0, delta: 'Think' })
          event('item/completed', { itemId: 'r1', item: { id: 'r1', type: 'reasoning', summary: ['Think more'], content: [] } })
          event('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 0, delta: '!' })
          event('item/completed', { itemId: 'r1', item: { id: 'r1', type: 'reasoning', summary: ['Think more!'], content: [] } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_snap', status: 'completed' } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'snapshots'), event => events.push(event))
      expect(eventsOfType(events, 'text').map(event => [event.blockId, event.text])).toEqual([
        ['m1', 'Hello'],
        ['m1', ' world'],
        ['m1', '!'],
        ['m2', 'Hello word'],
        ['m2#r1', 'Hello world'],
      ])
      expect(eventsOfType(events, 'thought').map(event => [event.blockId, event.text])).toEqual([
        ['r1', 'Think'],
        ['r1', ' more'],
        ['r1', '!'],
      ])
    }
    finally {
      await session.close()
    }
  })
})

describe('codex terminal edge cases', () => {
  it('answers a pending approval with decline when the turn is cancelled', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_pc' } } })
          send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: 'thr_main', turn: { id: 'turn_pc', status: 'inProgress' } } })
          send({ jsonrpc: '2.0', id: 901, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr_main', turnId: 'turn_pc', itemId: 'x', command: 'echo hi', cwd: '/tmp', availableDecisions: ['accept', 'decline', 'cancel'] } })
        } else if (msg.id === 901) {
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_pc', status: 'interrupted' } } })
        } else if (msg.method === 'turn/interrupt') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      const running = session.runTurn(request(dir, 'cancel pending approval'), event => events.push(event))
      await waitUntil(() => events.some(event => event.type === 'permission'))
      await session.cancel()
      await running
      const reply = readLog(log).find(entry => entry.id === 901)
      expect(reply?.result).toEqual({ decision: 'decline' })
    }
    finally {
      await session.close()
    }
  })

  it('reconciles agent messages from the authoritative turn/completed items snapshot', async () => {
    const { dir, exec } = makeStub(`
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_main' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_items' } } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr_main', turn: { id: 'turn_items', status: 'completed', items: [{ id: 'm_turn', type: 'agentMessage', text: 'recovered final', phase: 'final_answer' }] } } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'final items only'), event => events.push(event))
      expect(eventsOfType(events, 'text')).toMatchObject([{ type: 'text', text: 'recovered final', blockId: 'm_turn', phase: 'final_answer' }])
    }
    finally {
      await session.close()
    }
  })
})

describe('codex approval and lifecycle safeguards', () => {
  const startup = `
    const threadId = 'thread'
    const turnId = 'live'
    const notice = (method, params) => send({ method, params: { threadId, turnId, ...params } })
    const finish = () => notice('turn/completed', { turn: { id: turnId, status: 'completed' } })
    rl.on('line', line => {
      const msg = JSON.parse(line)
      record(msg)
      if (msg.method === 'initialize') send({ id: msg.id, result: {} })
      if (msg.method === 'thread/start') send({ id: msg.id, result: { threadId } })
    })
  `

  it('never treats amendments as one-shot grants or refusals; supports both patch aliases and authoritative cwd', async () => {
    const { dir, exec, log } = makeStub(`${startup}
      const amend = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['deny'] } }
      const requests = [
        ['item/commandExecution/requestApproval', { cwd: '/actual', command: 'echo ok', availableDecisions: [amend, 'acceptWithExecpolicyAmendment', 'accept', 'cancel'] }],
        ['item/fileChange/requestApproval', { cwd: '/wrong', grantRoot: '/extra', availableDecisions: ['accept', 'decline'] }],
        ['execCommandApproval', { command: ['echo','hi'], input: { cwd: '/wrong' }, decisions: ['approved', 'abort'] }],
        ['patchApproval', { cwd: '/wrong' }],
        ['applyPatchApproval', { cwd: '/wrong' }],
        ['item/commandExecution/requestApproval', { availableDecisions: [amend, 'unknown', 'cancel'] }],
        ['item/commandExecution/requestApproval', { availableDecisions: [] }],
        ['item/commandExecution/requestApproval', { availableDecisions: ['acceptForSession', 'decline'] }],
      ]
      let pending = requests.length
      rl.on('line', line => {
        const msg = JSON.parse(line)
        if (msg.method === 'turn/start') {
          send({ id: msg.id, result: { turnId } })
          requests.forEach(([method, params], i) => send({ id: 100+i, method, params: { threadId, turnId, ...params } }))
        } else if (!msg.method && --pending === 0) finish()
      })
    `)
    const session = await open(exec, dir)
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'approve'), (event) => {
        events.push(event)
        if (event.type === 'permission')
          event.reply(event.options.find(option => option.kind === 'allow_once')?.optionId ?? 'accept')
      })
      const permissions = eventsOfType(events, 'permission')
      expect(permissions.map(event => JSON.parse(event.detail!).cwd)).toEqual(['/actual', dir, undefined, dir, dir, undefined])
      expect(permissions[0].options.map(option => option.optionId)).toEqual(['accept', 'cancel'])
      expect(permissions[1].detail).toContain('/extra')
      const replies = readLog(log).filter(msg => !msg.method).sort((a, b) => a.id - b.id)
      expect(replies.map(msg => msg.result?.decision)).toEqual(['accept', 'accept', 'approved', 'approved', 'approved', 'cancel', 'decline', 'decline'])
    }
    finally {
      await session.close()
    }
  })

  it('rejects stale server requests even in the start reply batch and limits own MCP approval to the live turn', async () => {
    const { dir, exec, log } = makeStub(`${startup}
      const mcp = { serverName: 'own', _meta: { codex_approval_kind: 'mcp_tool_call' } }
      const requests = [
        ['item/commandExecution/requestApproval', { command: 'never' }],
        ['item/permissions/requestApproval', { permissions: { network: { enabled: true } } }],
        ['item/tool/requestUserInput', { questions: [{ id: 'q', question: 'Ignore?' }] }],
        ['mcpServer/elicitation/request', mcp],
        ['mcpServer/elicitation/request', { ...mcp, turnId }],
        ['item/fileChange/requestApproval', { threadId: 'different', turnId }],
        ['execCommandApproval', { decisions: ['approved', 'denied'] }],
      ]
      let pending = requests.length
      rl.on('line', line => {
        const msg = JSON.parse(line)
        if (msg.method === 'turn/start') {
          const batch = [{ id: msg.id, result: { turnId } }, ...requests.map(([method, params], i) => ({ id: 100+i, method, params: { threadId, turnId: 'stale', ...params } }))]
          process.stdout.write(batch.map(item => JSON.stringify(item)).join('\\n') + '\\n')
        } else if (!msg.method && --pending === 0) finish()
      })
    `)
    const session = await open(exec, dir, 'own')
    try {
      const events: DriverEvent[] = []
      await session.runTurn(request(dir, 'live'), (event) => {
        events.push(event)
        if (event.type === 'permission' || event.type === 'question')
          event.reply(null)
      })
      expect(eventsOfType(events, 'permission')).toHaveLength(0)
      expect(eventsOfType(events, 'question')).toHaveLength(0)
      const replies = readLog(log).filter(msg => !msg.method).sort((a, b) => a.id - b.id)
      expect(replies).toMatchObject([
        { result: { decision: 'decline' } },
        { result: { permissions: {} } },
        { result: { answers: { q: { answers: [] } } } },
        { result: { action: 'decline' } },
        { result: { action: 'accept' } },
        { error: { code: -32603 } },
        { result: { decision: { denied: { rejection: 'Declined by client.' } } } },
      ])
      expect(replies[1].result.permissions).toEqual({})
    }
    finally {
      await session.close()
    }
  })

  it('interrupts a cancelled turn on its start notice without waiting for the RPC reply or granting late approvals', async () => {
    const { dir, exec, log } = makeStub(`${startup}
      let startId
      rl.on('line', line => {
        const msg = JSON.parse(line)
        if (msg.method === 'turn/start') {
          startId = msg.id
          notice('item/agentMessage/delta', { delta: 'abort now' })
          notice('turn/started', { turn: { id: turnId } })
          send({ id: 100, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, availableDecisions: ['accept', 'cancel'] } })
        } else if (msg.method === 'turn/interrupt') {
          send({ id: msg.id, result: {} })
          notice('turn/cancelled', {})
          send({ id: startId, result: { turnId } })
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const controller = new AbortController()
      await expect(session.runTurn(request(dir, 'stop', controller.signal), (event) => {
        if (event.type === 'text')
          controller.abort(new Error('stop now'))
      })).rejects.toThrow('stop now')
      await waitUntil(() => readLog(log).some(msg => msg.id === 100))
      const entries = readLog(log)
      expect(entries.filter(msg => msg.method === 'turn/interrupt')).toMatchObject([{ params: { turnId: 'live' } }])
      expect(entries.find(msg => msg.id === 100)?.result).toEqual({ decision: 'cancel' })
      expect(await session.steer?.([{ type: 'text', text: 'late' }])).toBe(false)
    }
    finally {
      await session.close()
    }
  })

  it('serializes the next prompt after cancelling an unacknowledged compaction and releases on legacy cancellation', async () => {
    const { dir, exec, log } = makeStub(`${startup}
      let compactId
      rl.on('line', line => {
        const msg = JSON.parse(line)
        if (msg.method === 'thread/compact/start') {
          compactId = msg.id
          setTimeout(() => notice('item/started', { turnId: 'compact', item: { type: 'contextCompaction' } }), 80)
        } else if (msg.method === 'turn/interrupt') {
          send({ id: msg.id, result: {} })
          notice('turn/cancelled', { turnId: 'compact' })
          send({ id: compactId, result: {} })
        } else if (msg.method === 'turn/start') {
          send({ id: msg.id, result: { turnId } })
          finish()
        }
      })
    `)
    const session = await open(exec, dir)
    try {
      const compact = session.compact!(new AbortController().signal)
      await waitUntil(() => readLog(log).some(msg => msg.method === 'thread/compact/start'))
      const cancelled = session.cancel()
      await expect(compact).resolves.toBe(false)
      await session.runTurn(request(dir, 'next'), () => {})
      await cancelled
      expect(readLog(log).filter(msg => msg.method?.startsWith('turn/'))).toMatchObject([
        { method: 'turn/interrupt', params: { turnId: 'compact' } },
        { method: 'turn/start' },
      ])
    }
    finally {
      await session.close()
    }
  })

  it('uses resume catch-up totals, retries the fallback prompt after a rejected start and applies per-turn sandbox changes', async () => {
    const { dir, exec, log } = makeStub(`${startup}
      let failed = false
      const usage = (id, inputTokens) => notice('thread/tokenUsage/updated', { turnId: id, tokenUsage: { total: { inputTokens }, last: { inputTokens: 20, totalTokens: 77 } } })
      rl.on('line', line => {
        const msg = JSON.parse(line)
        if (msg.method === 'thread/resume') {
          usage('past', 100)
          send({ id: msg.id, result: { threadId } })
        } else if (msg.method === 'thread/inject_items') {
          send({ id: msg.id, error: { code: -32601, message: 'unavailable' } })
        } else if (msg.method === 'turn/start') {
          if (!failed) {
            failed = true
            send({ id: msg.id, error: { code: -32603, message: 'try again' } })
            return
          }
          send({ id: msg.id, result: { turnId } })
          usage(turnId, 100)
          usage(turnId, 155)
          finish()
        }
      })
    `)
    const session = await codexDriver.openSession(exec, {
      cwd: dir,
      resumeId: 'thread',
      permissionMode: 'full-access',
      approvalPolicy: 'never',
      systemPromptChanged: true,
      systemPrompt: 'new instructions',
      signal: new AbortController().signal,
    })
    try {
      const events: DriverEvent[] = []
      await expect(session.runTurn(request(dir, 'first'), () => {})).rejects.toThrow('try again')
      await session.runTurn({ ...request(dir, 'second'), permissionMode: 'read-only' }, event => events.push(event))
      expect(eventsOfType(events, 'usage').map(event => event.usage.inputTokens)).toEqual([55])
      const entries = readLog(log)
      expect(entries.find(msg => msg.method === 'thread/resume')?.params).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'never' })
      const retry = entries.filter(msg => msg.method === 'turn/start')[1].params
      expect(retry).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } })
      expect(JSON.stringify(retry.input)).toContain('new instructions')
    }
    finally {
      await session.close()
    }
  })

  it('falls back from an invalid fork without fabricating thread ids and rejects a malformed start', async () => {
    const { dir, exec, log } = makeStub(`
      rl.on('line', line => {
        const msg = JSON.parse(line)
        record(msg)
        if (msg.method === 'initialize' || msg.method === 'thread/fork') send({ id: msg.id, result: {} })
        if (msg.method === 'thread/start') send({ id: msg.id, result: msg.params.developerInstructions ? { threadId: 'real' } : {} })
      })
    `)
    const opts = { cwd: dir, permissionMode: 'workspace-write', approvalPolicy: 'never', signal: new AbortController().signal } as const
    const session = await codexDriver.openSession(exec, { ...opts, forkFromId: 'parent', systemPrompt: 'instructions' })
    try {
      expect(session).toMatchObject({ id: 'real', forked: false })
      expect(readLog(log).filter(msg => msg.method?.startsWith('thread/'))).toMatchObject([
        { method: 'thread/fork', params: { sandbox: 'workspace-write', approvalPolicy: 'never' } },
        { method: 'thread/start', params: { sandbox: 'workspace-write', approvalPolicy: 'never' } },
      ])
    }
    finally {
      await session.close()
    }
    await expect(codexDriver.openSession(exec, opts)).rejects.toThrow('no thread id')
  })

  it('clears tool activity on an id-only completion and retains argv details for the card', async () => {
    const { dir, exec } = makeStub(`${startup}
      rl.on('line', line => {
        const msg = JSON.parse(line)
        if (msg.method !== 'turn/start') return
        send({ id: msg.id, result: { turnId } })
        notice('item/started', { itemId: 'tool', item: { type: 'commandExecution', command: ['/bin/bash', '-lc', 'echo ok'] } })
        notice('item/completed', { item: { id: 'tool' } })
        finish()
      })
    `)
    const session = await open(exec, dir)
    try {
      const tools: unknown[] = []
      await session.runTurn(request(dir, 'tools'), (event) => {
        if (event.type === 'tool')
          tools.push([event.id, event.command, session.toolRunning?.()])
      })
      expect(tools).toEqual([['tool', 'echo ok', true], ['tool', 'echo ok', false]])
    }
    finally {
      await session.close()
    }
  })
})
