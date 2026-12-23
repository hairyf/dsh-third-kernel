import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import type { LoopbackMcpOptions, McpToolSchema } from '../src/host/mcp/server'
import { Buffer } from 'node:buffer'
import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { LoopbackMcp } from '../src/host/mcp/server'
import { flattenToolSchema } from '../src/host/mcp/tool-schema'

const servers: LoopbackMcp[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
})

function createServer(options: Partial<LoopbackMcpOptions> = {}) {
  const server = new LoopbackMcp({
    tools: () => [{
      name: 'echo',
      description: 'Echo text',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    }],
    onCall: async request => ({ content: [{ type: 'text', text: String(request.arguments.text ?? '') }] }),
    ...options,
  })
  servers.push(server)
  return server
}

function headers(server: LoopbackMcp, extra: Record<string, string> = {}) {
  return { 'authorization': `Bearer ${server.token}`, 'content-type': 'application/json', ...extra }
}

async function rpc(server: LoopbackMcp, body: unknown, token = server.token) {
  return await fetch(server.url, {
    method: 'POST',
    headers: headers(server, { authorization: `Bearer ${token}` }),
    body: JSON.stringify(body),
  })
}

function parseSse(text: string): unknown[] {
  const events: unknown[] = []
  for (const block of text.split(/\r?\n\r?\n/u)) {
    const data = block.split(/\r?\n/u)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n')
      .trim()
    if (data === '')
      continue
    events.push(JSON.parse(data))
  }
  return events
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs)
      throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

interface RawResponse { status: number, headers: IncomingHttpHeaders, body: string }

async function rawPost(url: string, options: { method?: string, headers?: Record<string, string>, body?: string } = {}): Promise<RawResponse> {
  return await new Promise((resolve, reject) => {
    const target = new URL(url)
    const request = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: options.method ?? 'POST',
      headers: options.headers ?? {},
    }, (response: IncomingMessage) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    request.on('error', reject)
    if (options.body !== undefined)
      request.write(options.body)
    request.end()
  })
}

describe('loopback MCP bridge', () => {
  it('serves initialization, flattened tool listing, and SSE tool calls', async () => {
    const listed: (readonly McpToolSchema[])[] = []
    const server = createServer({
      tools: () => [{
        name: 'echo',
        description: 'Echo text',
        inputSchema: {
          type: 'object',
          properties: {
            text: { anyOf: [{ type: 'string' }, { type: 'null' }], const: 'x' },
          },
        },
      }],
      onToolsListed: tools => listed.push(tools),
    })
    await server.listen()

    expect((await fetch(server.url, { method: 'POST', body: '{}' })).status).toBe(401)

    const init = await (await rpc(server, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).json() as { result: { protocolVersion: string, capabilities: { tools: { listChanged: boolean } } } }
    expect(init.result.protocolVersion).toBe('2025-03-26')
    expect(init.result.capabilities.tools.listChanged).toBe(true)

    const ping = await (await rpc(server, { jsonrpc: '2.0', id: 2, method: 'ping' })).json() as { result: object }
    expect(ping.result).toEqual({})

    const listedResponse = await rpc(server, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const tools = (await listedResponse.json() as { result: { tools: McpToolSchema[] } }).result.tools
    expect(tools.map(tool => tool.name)).toEqual(['echo'])
    expect(JSON.stringify(tools[0]?.inputSchema)).not.toContain('anyOf')
    expect(JSON.stringify(tools[0]?.inputSchema)).not.toContain('const')
    expect(tools[0]?.inputSchema.properties).toEqual({ text: { type: 'string' } })
    expect(listed).toHaveLength(1)
    expect(server.lastServedToolSig).toBe('echo')

    const called = await rpc(server, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hello' } } })
    expect(called.headers.get('content-type')).toContain('text/event-stream')
    const events = parseSse(await called.text()) as Array<{ id: number, result: { content: { text: string }[], isError: boolean } }>
    expect(events).toHaveLength(1)
    expect(events[0]?.id).toBe(4)
    expect(events[0]?.result.content[0]?.text).toBe('hello')
    expect(events[0]?.result.isError).toBe(false)
  })

  it('streams progress for the caller token, reports tool errors, and answers JSON-RPC errors', async () => {
    const pending = deferred<{ content: { type: 'text', text: string }[] }>()
    const calls: Array<{ name: string, args: Record<string, unknown> }> = []
    const server = createServer({
      progressIntervalMs: 10,
      onCall: async (request) => {
        calls.push({ name: request.name, args: request.arguments })
        if (request.name === 'fail')
          throw new Error('boom')
        return await pending.promise
      },
      tools: () => [
        { name: 'wait', description: 'Wait', inputSchema: { type: 'object' } },
        { name: 'fail', description: 'Fail', inputSchema: { type: 'object' } },
      ],
    })
    await server.listen()

    const responsePromise = rpc(server, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'wait', arguments: {}, _meta: { progressToken: 'caller-token' } },
    })
    const response = await responsePromise
    await waitUntil(() => calls.length === 1)
    await new Promise(resolve => setTimeout(resolve, 60))
    pending.resolve({ content: [{ type: 'text', text: 'done' }] })
    const events = parseSse(await response.text()) as Array<{ method?: string, params?: { progressToken: string, progress: number }, result?: { content: { text: string }[], isError: boolean } }>
    const progress = events.filter(event => event.method === 'notifications/progress')
    expect(progress.length).toBeGreaterThanOrEqual(1)
    expect(progress[0]?.params?.progressToken).toBe('caller-token')
    expect(progress[0]?.params?.progress).toBeTypeOf('number')
    const final = events.at(-1)
    expect(final?.result?.content[0]?.text).toBe('done')
    expect(final?.result?.isError).toBe(false)

    const failed = await rpc(server, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fail', arguments: {} } })
    const failedEvents = parseSse(await failed.text()) as Array<{ result: { content: { text: string }[], isError: boolean } }>
    expect(failedEvents.at(-1)?.result.isError).toBe(true)
    expect(failedEvents.at(-1)?.result.content[0]?.text).toBe('boom')

    const unknownTool = await rpc(server, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'missing', arguments: {} } })
    expect(unknownTool.status).toBe(200)
    expect(await unknownTool.json()).toMatchObject({ error: { code: -32602 } })

    const badArguments = await rpc(server, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'wait', arguments: [] } })
    expect(await badArguments.json()).toMatchObject({ error: { code: -32602 } })

    const unknownMethod = await rpc(server, { jsonrpc: '2.0', id: 5, method: 'nope' })
    expect(await unknownMethod.json()).toMatchObject({ error: { code: -32601 } })

    const badJson = await fetch(server.url, {
      method: 'POST',
      headers: headers(server),
      body: '{not json',
    })
    expect(badJson.status).toBe(400)
    expect(await badJson.json()).toMatchObject({ error: { code: -32700 } })
  })

  it('handles JSON-RPC batches and notifications', async () => {
    const server = createServer()
    await server.listen()

    const batch = await rpc(server, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ])
    expect(batch.status).toBe(200)
    const replies = await batch.json() as Array<{ id: number, result?: unknown }>
    expect(replies).toHaveLength(2)
    expect(replies[0]?.result).toBeDefined()

    const withCall = await rpc(server, [
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { text: 'x' } } },
      { jsonrpc: '2.0', id: 4, method: 'ping' },
    ])
    expect(withCall.headers.get('content-type')).toContain('application/json')
    const callReplies = await withCall.json() as Array<{ id: number, result?: unknown, error?: { code: number } }>
    expect(callReplies.find(reply => reply.id === 3)?.error?.code).toBe(-32600)
    expect(callReplies.find(reply => reply.id === 4)?.result).toEqual({})

    const notification = await rpc(server, { jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(notification.status).toBe(202)

    const emptyBatch = await rpc(server, [])
    expect(emptyBatch.status).toBe(400)
    expect(await emptyBatch.json()).toMatchObject({ error: { code: -32600 } })
  })

  it('checks Host and Origin before auth', async () => {
    const server = createServer()
    await server.listen()
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })

    const badHost = await rawPost(server.url, {
      headers: { ...headers(server), host: 'attacker.example' },
      body,
    })
    expect(badHost.status).toBe(403)
    expect(JSON.parse(badHost.body)).toMatchObject({ error: { code: -32003 } })

    const badOrigin = await rawPost(server.url, {
      headers: { ...headers(server), origin: 'http://attacker.example' },
      body,
    })
    expect(badOrigin.status).toBe(403)

    const smuggledOrigin = await rawPost(server.url, {
      headers: { ...headers(server), origin: 'http://attacker.example@localhost' },
      body,
    })
    expect(smuggledOrigin.status).toBe(403)

    const goodOrigin = await rawPost(server.url, {
      headers: { ...headers(server), origin: 'http://localhost:1234' },
      body,
    })
    expect(goodOrigin.status).toBe(200)

    const wrongPort = await rawPost(server.url, {
      headers: { ...headers(server), host: `127.0.0.1:${Number(new URL(server.url).port) + 1}` },
      body,
    })
    expect(wrongPort.status).toBe(403)

    const methodNotAllowed = await rawPost(server.url, { method: 'PUT', headers: headers(server) })
    expect(methodNotAllowed.status).toBe(405)

    const wrongPath = await rawPost(`${server.url}/other`, { headers: headers(server), body })
    expect(wrongPath.status).toBe(404)
  })

  it('does not dispatch a partial upload across a cancelled turn, even after reopening', async () => {
    const calls: number[] = []
    const server = createServer({
      onCall: async ({ admissionEpoch }) => {
        calls.push(admissionEpoch)
        return { content: [] }
      },
    })
    await server.listen()
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo' } }
    const text = JSON.stringify(body)
    // Node emits 100 Continue immediately before invoking the request handler,
    // so the server has captured the epoch by the time we finish the upload.
    const stale = await new Promise<string>((resolve, reject) => {
      const request = httpRequest(server.url, {
        method: 'POST',
        headers: headers(server, { 'expect': '100-continue', 'content-length': String(Buffer.byteLength(text)) }),
      }, (response) => {
        let data = ''
        response.setEncoding('utf8')
        response.on('data', chunk => data += chunk)
        response.on('end', () => resolve(data))
      })
      request.on('error', reject)
      request.once('continue', () => {
        server.closeAdmission('cancelled')
        server.failAll(new Error('cancelled'))
        server.openAdmission()
        request.end(text)
      })
      request.flushHeaders()
    })
    expect(JSON.parse(stale)).toMatchObject({ id: 1, result: { isError: true } })
    server.closeAdmission('cancelled')
    expect(await (await rpc(server, body)).json()).toMatchObject({ result: { isError: true } })
    expect(await (await rpc(server, { id: 2, method: 'tools/list' })).json()).toHaveProperty('result.tools')
    expect(calls).toEqual([])
    const epoch = server.openAdmission()
    expect(parseSse(await (await rpc(server, body)).text())).toMatchObject([{ result: { isError: false } }])
    expect(calls).toEqual([epoch])
  })

  it('cancels only the targeted waiter, aborting the shared tool only when the last waiter cancels', async () => {
    const signals: AbortSignal[] = []
    const server = createServer({
      dedupeOpenTools: ['echo'],
      onCall: ({ signal }) => {
        signals.push(signal)
        return new Promise(() => {})
      },
    })
    await server.listen()
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo' } }
    const first = await rpc(server, call)
    const second = await rpc(server, { ...call, id: '1' })
    const independent = await rpc(server, { ...call, id: 2, params: { name: 'echo', arguments: JSON.parse('{"__proto__":1}') } })
    const cancel = (requestId: string | number) => rpc(server, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } })
    expect(signals).toHaveLength(2)
    expect((await cancel('1')).status).toBe(202)
    expect(parseSse(await second.text())).toMatchObject([{ id: '1', result: { isError: true } }])
    expect(signals[0].aborted).toBe(false)
    expect((await cancel(1)).status).toBe(202)
    expect(parseSse(await first.text())).toMatchObject([{ id: 1, result: { isError: true } }])
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
    await cancel(2)
    await independent.text()
    expect(signals[1].aborted).toBe(true)
  })

  it('honours a cancellation received during an older upload but does not poison future IDs', async () => {
    let calls = 0
    const server = createServer({ onCall: async () => {
      calls++
      return { content: [] }
    } })
    await server.listen()
    const call = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo' } }
    const data = JSON.stringify(call)
    const complete = deferred<string>()
    const ready = deferred<void>()
    const request = httpRequest(server.url, {
      method: 'POST',
      headers: headers(server, { 'expect': '100-continue', 'content-length': String(Buffer.byteLength(data)) }),
    }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => body += chunk)
      response.on('end', () => complete.resolve(body))
    })
    request.on('error', ready.reject)
    request.once('continue', () => ready.resolve())
    request.flushHeaders()
    await ready.promise
    const cancel = await rpc(server, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } })
    expect(cancel.status).toBe(202)
    request.end(data)
    expect(await complete.promise).toContain('cancelled')
    expect(calls).toBe(0)
    expect(await (await rpc(server, call)).text()).toContain('"isError":false')
    expect(calls).toBe(1)
  })

  it('never dispatches a second write for an in-flight retry of the same RPC ID', async () => {
    const signals: AbortSignal[] = []
    const server = createServer({ onCall: ({ signal }) => {
      signals.push(signal)
      return new Promise(() => {})
    } })
    await server.listen()
    const call = { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'echo', arguments: { text: 'write' } } }
    const first = await rpc(server, call)
    const second = await rpc(server, call)
    expect(signals).toHaveLength(1)
    const conflict = await rpc(server, { ...call, params: { name: 'echo', arguments: { text: 'different' } } })
    expect(await conflict.json()).toMatchObject({ id: 4, error: { code: -32600 } })
    await rpc(server, { method: 'notifications/cancelled', params: { requestId: 4 } })
    expect(signals[0].aborted).toBe(true)
    expect(await first.text()).toContain('cancelled')
    expect(await second.text()).toContain('cancelled')
  })

  it('honours explicit cancellation after transport disconnect and ignores a late answer', async () => {
    const pending = deferred<{ content: [] }>()
    const signals: AbortSignal[] = []
    let disconnected = false
    const server = createServer({
      onCall: ({ signal }) => {
        signals.push(signal)
        return pending.promise
      },
      onCallClosed: () => { disconnected = true },
    })
    await server.listen()
    const post = (client: string, body: object) => fetch(server.url, {
      method: 'POST',
      headers: headers(server, { 'x-third-kernel-client': client }),
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    })
    const response = await post('a', { id: 7, method: 'tools/call', params: { name: 'echo' } })
    await response.body!.cancel()
    await waitUntil(() => disconnected)
    const cancel = { method: 'notifications/cancelled', params: { requestId: 7 } }
    await post('b', cancel)
    expect(signals[0].aborted).toBe(false)
    await post('a', cancel)
    expect(signals[0].aborted).toBe(true)
    pending.resolve({ content: [] })
    expect(signals).toHaveLength(1)
  })

  it('keeps a pending call alive after its client disconnects and reattaches a retry', async () => {
    const pending = deferred<{ content: { type: 'text', text: string }[] }>()
    let calls = 0
    const closed: string[] = []
    let signal: AbortSignal | undefined
    const server = createServer({
      tools: () => [{ name: 'wait', description: 'Wait', inputSchema: { type: 'object' } }],
      onCall: async (request) => {
        calls += 1
        signal = request.signal
        return await pending.promise
      },
      onCallClosed: callId => closed.push(callId),
    })
    await server.listen()
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait', arguments: { a: 1 } } }

    const abort = new AbortController()
    const first = await fetch(server.url, { method: 'POST', headers: headers(server), body: JSON.stringify(body), signal: abort.signal })
    expect(first.headers.get('content-type')).toContain('text/event-stream')
    await waitUntil(() => calls === 1)
    abort.abort()
    await first.body?.cancel().catch(() => {})
    await waitUntil(() => closed.length === 1)

    expect(signal?.aborted).toBe(false)

    const retry = await rpc(server, body)
    expect(retry.headers.get('content-type')).toContain('text/event-stream')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(calls).toBe(1)
    pending.resolve({ content: [{ type: 'text', text: 'kept' }] })
    const events = parseSse(await retry.text()) as Array<{ result: { content: { text: string }[] } }>
    expect(events.at(-1)?.result.content[0]?.text).toBe('kept')
  })

  it('dedupes an open ask_user_question call even while its first client is attached', async () => {
    const pending = deferred<{ content: { type: 'text', text: string }[] }>()
    let calls = 0
    const server = createServer({
      tools: () => [{ name: 'ask_user_question', description: 'Ask', inputSchema: { type: 'object' } }],
      onCall: async () => {
        calls += 1
        return await pending.promise
      },
    })
    await server.listen()
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_user_question', arguments: { question: 'q' } } }
    const first = await rpc(server, body)
    await waitUntil(() => calls === 1)
    const second = await rpc(server, { ...body, id: 2 })
    await waitUntil(() => second.headers.get('content-type')?.includes('text/event-stream') ?? false)
    pending.resolve({ content: [{ type: 'text', text: 'answer' }] })
    const firstEvents = parseSse(await first.text()) as Array<{ result: { content: { text: string }[] } }>
    const secondEvents = parseSse(await second.text()) as Array<{ result: { content: { text: string }[] } }>
    expect(firstEvents.at(-1)?.result.content[0]?.text).toBe('answer')
    expect(secondEvents.at(-1)?.result.content[0]?.text).toBe('answer')
    expect(calls).toBe(1)
  })

  it('failAll fails attached calls and aborts their signal; close rejects a later listen', async () => {
    let signal: AbortSignal | undefined
    const server = createServer({
      tools: () => [{ name: 'wait', description: 'Wait', inputSchema: { type: 'object' } }],
      onCall: async (request) => {
        signal = request.signal
        return await new Promise(() => {})
      },
    })
    await server.listen()
    const response = await rpc(server, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait', arguments: {} } })
    await waitUntil(() => signal !== undefined)
    server.failAll(new Error('disposed now'))
    const events = parseSse(await response.text()) as Array<{ result: { content: { text: string }[], isError: boolean } }>
    expect(signal?.aborted).toBe(true)
    expect(events.at(-1)?.result.isError).toBe(true)
    expect(events.at(-1)?.result.content[0]?.text).toBe('disposed now')

    await server.close()
    await expect(server.listen()).rejects.toThrow('MCP server is closed.')
  })

  it('serves a GET SSE notification stream and reports streams empty', async () => {
    let emptyCalls = 0
    const server = createServer({
      onStreamsEmpty: () => {
        emptyCalls += 1
      },
    })
    await server.listen()
    const response = await fetch(server.url, { method: 'GET', headers: { authorization: `Bearer ${server.token}`, accept: 'text/event-stream' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(server.notifyToolsChanged()).toBe(1)
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    await waitUntil(() => false, 100).catch(() => {})
    const chunk = await reader.read()
    text += decoder.decode(chunk.value, { stream: true })
    expect(text).toContain('notifications/tools/list_changed')
    await reader.cancel()
    await waitUntil(() => emptyCalls === 1)
    expect(server.notifyToolsChanged()).toBe(0)

    expect((await fetch(server.url, { method: 'GET' })).status).toBe(401)
  })

  it('rejects an oversized body early and times out a stalled body', async () => {
    const server = createServer({ maxBodyBytes: 64, bodyTimeoutMs: 40 })
    await server.listen()
    const oversized = await rpc(server, { jsonrpc: '2.0', id: 1, method: 'ping', padding: 'x'.repeat(200) })
    expect(oversized.status).toBe(413)
    expect(await oversized.json()).toMatchObject({ error: { code: -32000 } })

    const target = new URL(server.url)
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest({
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'POST',
        headers: { ...headers(server), 'content-length': '50' },
      }, (response) => {
        response.resume()
        response.on('end', () => resolve(response.statusCode ?? 0))
      })
      request.on('error', reject)
      request.write('{"jsonrpc":')
    })
    expect(status).toBe(408)
  })
})

describe('tool schema flattening', () => {
  it('removes unions, null types, null enum values, const and local refs', () => {
    const flattened = flattenToolSchema({
      type: 'object',
      properties: {
        choice: { anyOf: [{ type: 'string', const: 'a' }, { type: 'null' }] },
        maybe: { type: ['string', 'null'] },
      },
      $defs: { unused: { type: 'string' } },
      $ref: '#/$defs/unused',
    })
    const text = JSON.stringify(flattened)
    expect(text).not.toContain('anyOf')
    expect(text).not.toContain('const')
    expect(text).not.toContain('$ref')
    expect(text).not.toContain('null')
  })
})
