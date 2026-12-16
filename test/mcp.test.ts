import type { LoopbackMcpCallRequest, LoopbackMcpOptions, McpToolResult, McpToolSchema } from '../src/host/mcp/server'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveStdioBridgePath } from '../src/host/mcp/bridge'
import { LoopbackMcp, toolSignature } from '../src/host/mcp/server'
import { flattenToolSchema, inlineToolSchemaRefs, plainToolSchema } from '../src/host/mcp/tool-schema'

const TOOLS: readonly McpToolSchema[] = [
  { name: 'zeta', description: 'Zeta tool', inputSchema: { type: 'object', properties: {} } },
  { name: 'alpha', description: 'Alpha tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
]

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1' },
  },
}

const servers: LoopbackMcp[] = []
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close().catch(() => {})))
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const okOnCall: LoopbackMcpOptions['onCall'] = async () => ({ content: [{ type: 'text', text: 'ok' }] })

async function startMcp(options: Partial<LoopbackMcpOptions> & Pick<LoopbackMcpOptions, 'onCall'>): Promise<LoopbackMcp> {
  const server = new LoopbackMcp({
    tools: options.tools ?? (() => TOOLS),
    onCall: options.onCall,
    onToolsListed: options.onToolsListed,
  })
  servers.push(server)
  await server.listen()
  return server
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageById(messages: unknown[], id: number): Record<string, unknown> | undefined {
  return messages.find((message): message is Record<string, unknown> => isRecord(message) && message.id === id)
}

function headersFor(server: LoopbackMcp, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${server.token}`, ...extra }
}

function postJson(server: LoopbackMcp, message: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(server.url, {
    method: 'POST',
    headers: headersFor(server, { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' }),
    body: JSON.stringify(message),
    signal,
  })
}

function parseSse(text: string): unknown[] {
  const messages: unknown[] = []
  for (const block of text.split(/\r?\n\r?\n/u)) {
    const data = block.split(/\r?\n/u)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).replace(/^ /u, ''))
      .join('\n')
      .trim()
    if (data === '' || data === '[DONE]')
      continue
    messages.push(JSON.parse(data) as unknown)
  }
  return messages
}

function rawRequest(url: string, options: { method: string, headers: Record<string, string>, body?: string }): Promise<{ status: number, body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const request = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: options.method,
      headers: options.headers,
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    request.on('error', reject)
    if (options.body !== undefined)
      request.write(options.body)
    request.end()
  })
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

function createPendingCall(): { started: Promise<LoopbackMcpCallRequest>, onCall: LoopbackMcpOptions['onCall'] } {
  let onStarted: ((request: LoopbackMcpCallRequest) => void) | undefined
  const started = new Promise<LoopbackMcpCallRequest>((resolve) => {
    onStarted = resolve
  })
  const onCall: LoopbackMcpOptions['onCall'] = (request) => {
    onStarted?.(request)
    return new Promise<McpToolResult>(() => {
      // The test settles the call through failAll(), cancellation, or close().
    })
  }
  return { started, onCall }
}

async function notifyWhenStreamReady(server: LoopbackMcp): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const notified = server.notifyToolsChanged()
    if (notified > 0)
      return notified
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return 0
}

describe('loopback MCP server', () => {
  it('binds a random loopback port with a bearer token and checks host/origin before auth', async () => {
    const server = await startMcp({ onCall: okOnCall })
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u)
    expect(server.token).toMatch(/^[0-9a-f]{64}$/u)
    const port = new URL(server.url).port
    expect(Number(port)).toBeGreaterThan(0)

    const unauthorized = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(INITIALIZE),
    })
    expect(unauthorized.status).toBe(401)
    expect(await unauthorized.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32001 } })

    const wrongToken = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'authorization': `Bearer ${'0'.repeat(64)}` },
      body: JSON.stringify(INITIALIZE),
    })
    expect(wrongToken.status).toBe(401)
    await wrongToken.body?.cancel()

    const unauthenticatedStream = await fetch(server.url, { headers: { accept: 'text/event-stream' } })
    expect(unauthenticatedStream.status).toBe(401)
    await unauthenticatedStream.body?.cancel()

    const reboundHost = await rawRequest(server.url, {
      method: 'POST',
      headers: {
        'host': `rebind.example:${port}`,
        'authorization': `Bearer ${server.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(INITIALIZE),
    })
    expect(reboundHost.status).toBe(403)
    expect(JSON.parse(reboundHost.body)).toMatchObject({ error: { code: -32003 } })

    const crossOrigin = await rawRequest(server.url, {
      method: 'POST',
      headers: {
        'origin': 'http://evil.example',
        'authorization': `Bearer ${server.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(INITIALIZE),
    })
    expect(crossOrigin.status).toBe(403)

    // A forbidden origin is refused even without a token, so a web page never
    // gets to probe whether its token guess is valid.
    const crossOriginWithoutToken = await rawRequest(server.url, {
      method: 'GET',
      headers: { origin: 'http://evil.example' },
    })
    expect(crossOriginWithoutToken.status).toBe(403)

    const localOriginWithoutToken = await rawRequest(server.url, {
      method: 'POST',
      headers: { 'origin': 'http://localhost:3000', 'content-type': 'application/json' },
      body: JSON.stringify(INITIALIZE),
    })
    expect(localOriginWithoutToken.status).toBe(401)
  })

  it('serves initialize, ping, and tools/list and picks up live tool list changes', async () => {
    const onToolsListed = vi.fn<(signature: string) => void>()
    let tools = [...TOOLS]
    const server = await startMcp({
      tools: () => tools,
      onCall: okOnCall,
      onToolsListed,
    })

    const initialize = await postJson(server, INITIALIZE)
    expect(initialize.status).toBe(200)
    expect(initialize.headers.get('content-type')).toContain('application/json')
    expect(await initialize.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'dsh-third-kernel' },
      },
    })

    const initialized = await postJson(server, { jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(initialized.status).toBe(202)
    await initialized.body?.cancel()

    const ping = await postJson(server, { jsonrpc: '2.0', id: 2, method: 'ping' })
    expect(await ping.json()).toEqual({ jsonrpc: '2.0', id: 2, result: {} })

    const firstList = await postJson(server, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const firstBody = await firstList.json() as { result: { tools: McpToolSchema[] } }
    expect(firstBody.result.tools).toEqual(TOOLS)
    expect(onToolsListed).toHaveBeenLastCalledWith('alpha\0zeta')

    tools = [...TOOLS, { name: 'beta', description: 'Added live', inputSchema: { type: 'object', properties: {} } }]
    const secondList = await postJson(server, { jsonrpc: '2.0', id: 4, method: 'tools/list' })
    const secondBody = await secondList.json() as { result: { tools: McpToolSchema[] } }
    expect(secondBody.result.tools.map(tool => tool.name)).toEqual(['zeta', 'alpha', 'beta'])
    expect(onToolsListed).toHaveBeenLastCalledWith('alpha\0beta\0zeta')
    expect(toolSignature(tools)).toBe('alpha\0beta\0zeta')

    const unknownMethod = await postJson(server, { jsonrpc: '2.0', id: 5, method: 'resources/list' })
    expect(await unknownMethod.json()).toMatchObject({ id: 5, error: { code: -32601 } })
  })

  it('streams progress and a final result for tools/call, and reports tool errors and unknown tools', async () => {
    const called: LoopbackMcpCallRequest[] = []
    const server = await startMcp({
      tools: () => [
        { name: 'echo', description: 'Echo a value', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
        { name: 'explode', description: 'Fail', inputSchema: { type: 'object', properties: {} } },
      ],
      onCall: async (request) => {
        called.push(request)
        if (request.name === 'explode')
          throw new Error('boom')
        return {
          content: [
            { type: 'text', text: `echo ${String(request.arguments.text)}` },
            { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
          ],
        }
      },
    })

    const response = await postJson(server, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'echo', arguments: { text: 'hi' }, _meta: { progressToken: 'progress-1' } },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const messages = parseSse(await response.text())
    const progress = messages.filter((message): message is Record<string, unknown> =>
      isRecord(message) && message.method === 'notifications/progress')
    expect(progress.length).toBeGreaterThanOrEqual(1)
    expect(progress[0]).toMatchObject({ jsonrpc: '2.0', params: { progressToken: 'progress-1' } })
    expect(messageById(messages, 6)).toEqual({
      jsonrpc: '2.0',
      id: 6,
      result: {
        content: [
          { type: 'text', text: 'echo hi' },
          { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
        ],
        isError: false,
      },
    })
    expect(called).toHaveLength(1)
    expect(called[0]).toMatchObject({ name: 'echo', arguments: { text: 'hi' } })
    expect(called[0].callId).toMatch(/^mcp-/u)
    expect(called[0].signal.aborted).toBe(false)

    const failed = await postJson(server, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'explode', arguments: {} },
    })
    const failedMessages = parseSse(await failed.text())
    expect(messageById(failedMessages, 7)).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { content: [{ type: 'text', text: 'boom' }], isError: true },
    })

    const unknownTool = await postJson(server, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'missing', arguments: {} },
    })
    expect(unknownTool.headers.get('content-type')).toContain('application/json')
    expect(await unknownTool.json()).toMatchObject({ jsonrpc: '2.0', id: 8, error: { code: -32602 } })
    expect(called).toHaveLength(2)
  })

  it('keeps a tool call open and failAll settles it as an error', async () => {
    const pending = createPendingCall()
    const server = await startMcp({ onCall: pending.onCall })
    const responsePromise = postJson(server, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'alpha', arguments: {} },
    })
    const request = await pending.started
    const response = await responsePromise
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    const firstChunk = decoder.decode((await reader.read()).value, { stream: true })
    expect(firstChunk).toContain('notifications/progress')
    expect(firstChunk).not.toContain('"id":11')

    const aborted = waitForAbort(request.signal)
    server.failAll(new Error('host stopped'))
    await aborted
    expect(request.signal.aborted).toBe(true)

    let rest = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      rest += decoder.decode(value, { stream: true })
    }
    rest += decoder.decode()
    const messages = parseSse(firstChunk + rest)
    expect(messageById(messages, 11)).toEqual({
      jsonrpc: '2.0',
      id: 11,
      result: { content: [{ type: 'text', text: 'host stopped' }], isError: true },
    })
  })

  it('aborts a pending call when the HTTP client disconnects and still serves later requests', async () => {
    const pending = createPendingCall()
    const server = await startMcp({ onCall: pending.onCall })
    const client = new AbortController()
    const responsePromise = postJson(server, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'alpha', arguments: {} },
    }, client.signal)
    void responsePromise.catch(() => {})
    const request = await pending.started
    const aborted = waitForAbort(request.signal)

    client.abort()
    await aborted
    expect(request.signal.aborted).toBe(true)

    const ping = await postJson(server, { jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(await ping.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
  })

  it('aborts a pending call on notifications/cancelled and ends its stream without a result', async () => {
    const pending = createPendingCall()
    const server = await startMcp({ onCall: pending.onCall })
    const responsePromise = postJson(server, {
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: { name: 'alpha', arguments: {} },
    })
    const request = await pending.started
    const response = await responsePromise
    const aborted = waitForAbort(request.signal)

    const cancelled = await postJson(server, {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 21 },
    })
    expect(cancelled.status).toBe(202)
    await cancelled.body?.cancel()
    await aborted
    expect(request.signal.aborted).toBe(true)

    const messages = parseSse(await response.text())
    expect(messageById(messages, 21)).toBeUndefined()
  })

  it('close aborts pending calls and rejects new listens', async () => {
    const pending = createPendingCall()
    const server = await startMcp({ onCall: pending.onCall })
    const responsePromise = postJson(server, {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: { name: 'alpha', arguments: {} },
    })
    void responsePromise.catch(() => {})
    const request = await pending.started
    const aborted = waitForAbort(request.signal)

    const closing = server.close()
    await aborted
    expect(request.signal.aborted).toBe(true)
    await closing

    await expect(server.listen()).rejects.toThrow(/closed/iu)
  })

  it('notifies open GET SSE streams and reports the number of streams reached', async () => {
    const server = await startMcp({ onCall: okOnCall })
    expect(server.notifyToolsChanged()).toBe(0)

    const client = new AbortController()
    const response = await fetch(server.url, {
      method: 'GET',
      headers: headersFor(server, { accept: 'text/event-stream' }),
      signal: client.signal,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()

    expect(await notifyWhenStreamReady(server)).toBe(1)
    let text = ''
    while (!text.includes('notifications/tools/list_changed')) {
      const { done, value } = await reader.read()
      if (done)
        break
      text += decoder.decode(value, { stream: true })
    }
    expect(text).toContain('notifications/tools/list_changed')
    expect(text).toContain('"jsonrpc":"2.0"')

    client.abort()
  })
})

describe('resolveStdioBridgePath', () => {
  it('locates mcp-stdio.js next to the importing module for a normal path', () => {
    const root = mkdtempSync(join(tmpdir(), 'tk-mcp-paths-'))
    tempDirs.push(root)
    const dist = join(root, 'dist')
    mkdirSync(dist, { recursive: true })
    writeFileSync(join(dist, 'index.js'), '// importer\n')
    writeFileSync(join(dist, 'mcp-stdio.js'), '// stdio bridge\n')

    const moduleUrl = pathToFileURL(join(dist, 'index.js')).href
    expect(resolveStdioBridgePath(moduleUrl)).toBe(join(dist, 'mcp-stdio.js'))
    expect(resolveStdioBridgePath()).toMatch(/[\\/]mcp-stdio\.js$/u)
  })

  it('extracts an .asar bridge once into a private temp file and reuses it', () => {
    const root = mkdtempSync(join(tmpdir(), 'tk-mcp-asar-'))
    tempDirs.push(root)
    const asarDist = join(root, 'app.asar', 'dist')
    mkdirSync(asarDist, { recursive: true })
    writeFileSync(join(asarDist, 'mcp-stdio.js'), 'export const bridge = true\n')

    const moduleUrl = pathToFileURL(join(asarDist, 'index.js')).href
    const extracted = resolveStdioBridgePath(moduleUrl)
    try {
      expect(extracted).not.toContain('.asar')
      expect(readFileSync(extracted, 'utf8')).toBe('export const bridge = true\n')
      expect(resolveStdioBridgePath(moduleUrl)).toBe(extracted)
      if (process.platform !== 'win32') {
        expect(statSync(dirname(extracted)).mode & 0o777).toBe(0o700)
        expect(statSync(extracted).mode & 0o777).toBe(0o600)
      }
    }
    finally {
      rmSync(dirname(extracted), { recursive: true, force: true })
    }
  })
})

describe('tool schema flattening', () => {
  it('removes unions, null types, null enum values, const, and local refs', () => {
    const schema = {
      type: 'object',
      properties: {
        text: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        count: { type: ['integer', 'null'], default: 1 },
        mode: { enum: ['fast', 'slow', null] },
        nested: { type: 'array', items: { oneOf: [{ type: 'number' }, { type: 'string' }] } },
        fixed: { const: 'x', type: 'string' },
        name: { $ref: '#/$defs/name' },
      },
      required: ['text'],
      $defs: { name: { type: 'string', description: 'Name' } },
    }
    const snapshot = JSON.stringify(schema)

    const flattened = flattenToolSchema(schema)
    expect(flattened).toEqual({
      type: 'object',
      properties: {
        text: { type: 'string' },
        count: { type: 'integer', default: 1 },
        mode: { type: 'string', enum: ['fast', 'slow'] },
        nested: { type: 'array', items: { type: 'number' } },
        fixed: { type: 'string' },
        name: { type: 'string', description: 'Name' },
      },
      required: ['text'],
    })
    expect(JSON.stringify(flattened)).not.toMatch(/"(?:oneOf|anyOf|allOf|\$ref|\$defs|const)"/u)
    expect(JSON.stringify(schema)).toBe(snapshot)
  })

  it('inlines local refs and breaks recursive reference cycles', () => {
    const schema = {
      type: 'object',
      properties: {
        child: { $ref: '#' },
        name: { $ref: '#/$defs/name' },
      },
      $defs: { name: { type: 'string' } },
    }
    expect(inlineToolSchemaRefs(schema)).toEqual({
      type: 'object',
      properties: {
        child: {},
        name: { type: 'string' },
      },
    })
  })

  it('infers shape types and strips refs when asked for the plain schema only', () => {
    expect(plainToolSchema({ properties: { value: { type: 'string' } } })).toEqual({
      type: 'object',
      properties: { value: { type: 'string' } },
    })
    expect(plainToolSchema({ items: { type: 'string' } })).toEqual({
      type: 'array',
      items: { type: 'string' },
    })
    expect(plainToolSchema({ $ref: '#/$defs/name', $defs: { name: { type: 'string' } } })).toEqual({})
    expect(flattenToolSchema(undefined)).toEqual({})
    expect(flattenToolSchema('not a schema')).toEqual({})
  })
})
