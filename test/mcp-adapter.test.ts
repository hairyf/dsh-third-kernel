import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { LoopbackMcpCallRequest, McpToolResult } from '../src/host/mcp/server'
import { getEventListeners } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { LoopbackMcp } from '../src/host/mcp/server'

interface Entry {
  turn: { controller: AbortController, confirmDelivery: () => void, queue: Array<{ id: string }>, finished: boolean }
  mcp: LoopbackMcp
  state: string
  pendingToolCalls: Map<string, unknown>
  observerAcks: Set<string>
}

interface AdapterBridge {
  handleMcpCall: (entry: Entry, request: LoopbackMcpCallRequest) => Promise<McpToolResult>
  settleToolResults: (entry: Entry, messages: unknown[], context: unknown) => Promise<{ handled: boolean, settled: unknown[] }>
  failPendingToolCalls: (entry: Entry, error: Error) => void
}

const servers: LoopbackMcp[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
})

async function setup() {
  const adapter = new LocalKernelAdapter({} as LocalKernelAdapterDeps) as unknown as AdapterBridge
  const signals: AbortSignal[] = []
  let entry: Entry
  const mcp = new LoopbackMcp({
    tools: () => [{ name: 'write', description: 'write', inputSchema: {} }],
    onCall: (request) => {
      signals.push(request.signal)
      return adapter.handleMcpCall(entry, request)
    },
  })
  servers.push(mcp)
  entry = {
    turn: { controller: new AbortController(), confirmDelivery: vi.fn(), queue: [], finished: false },
    mcp,
    state: 'running',
    pendingToolCalls: new Map(),
    observerAcks: new Set(),
  }
  await mcp.listen()
  const post = (body: object) => fetch(mcp.url, {
    method: 'POST',
    headers: { 'authorization': `Bearer ${mcp.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  })
  const call = (id: number) => post({ id, method: 'tools/call', params: { name: 'write', arguments: { text: 'same' } } })
  const cancel = (requestId: number) => post({ method: 'notifications/cancelled', params: { requestId } })
  return { adapter, entry, signals, call, cancel }
}

describe('mcp adapter call lifecycle', () => {
  it('does not dedupe identical concurrent writes and removes only the cancelled card', async () => {
    const { adapter, entry, signals, call, cancel } = await setup()
    const first = await call(1)
    const second = await call(2)
    expect(entry.pendingToolCalls.size).toBe(2)
    const [, last] = entry.turn.queue
    expect(entry.turn.confirmDelivery).toHaveBeenCalledTimes(2)
    await cancel(1)
    expect(await first.text()).toContain('cancelled')
    expect(entry.turn.queue).toEqual([last])
    expect(entry.pendingToolCalls.size).toBe(1)
    const result = await adapter.settleToolResults(entry, [
      { role: 'tool', toolCallId: last.id, content: [{ type: 'text', text: 'saved' }] },
    ], {})
    expect(result.settled).toEqual([{ name: 'write', isError: false, text: 'saved' }])
    expect(await second.text()).toContain('saved')
    expect(entry.pendingToolCalls.size).toBe(0)
    for (const signal of signals)
      expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  })

  it('does not accept stale or aborted requests as evidence of prompt delivery', async () => {
    const { adapter, entry } = await setup()
    const request = { name: 'write', arguments: {}, callId: 'stale', signal: new AbortController().signal, admissionEpoch: entry.mcp.openAdmission() }
    entry.mcp.closeAdmission()
    const epoch = entry.mcp.openAdmission()
    await expect(adapter.handleMcpCall(entry, request)).resolves.toMatchObject({ isError: true })
    entry.turn.controller.abort()
    await expect(adapter.handleMcpCall(entry, { ...request, admissionEpoch: epoch })).resolves.toMatchObject({ isError: true })
    expect(entry.turn.confirmDelivery).not.toHaveBeenCalled()
    expect(entry.pendingToolCalls.size).toBe(0)
  })

  it('fails in-flight image deliveries during disposal and ignores late read completion', async () => {
    const { adapter, entry, call } = await setup()
    const response = await call(1)
    let finish!: () => void
    const image = new Promise<void>((resolve) => {
      finish = resolve
    })
    const settling = adapter.settleToolResults(entry, [{
      role: 'tool',
      toolCallId: entry.turn.queue[0].id,
      content: [{ type: 'image', attachment: { mediaType: 'image/png' } }],
    }], {
      supportsImages: true,
      readImage: async () => {
        await image
        return { data: new Uint8Array([0]) }
      },
    })
    expect(entry.pendingToolCalls.size).toBe(1)
    adapter.failPendingToolCalls(entry, new Error('disposed'))
    finish()
    expect(await settling).toMatchObject({ handled: false, settled: [] })
    expect(await response.text()).toContain('disposed')
    expect(entry.pendingToolCalls.size).toBe(0)
  })
})
