import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { LoopbackMcpOptions } from '../src/host/mcp/server'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveStdioBridgePath } from '../src/host/mcp/bridge'
import { LoopbackMcp } from '../src/host/mcp/server'
import { flattenToolSchema, inlineToolSchemaRefs, plainToolSchema } from '../src/host/mcp/tool-schema'

const servers: LoopbackMcp[] = []
const children: ChildProcessWithoutNullStreams[] = []
const tempDirs: string[] = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null)
      child.kill()
  }
  await Promise.all(servers.splice(0).map(server => server.close()))
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function createServer(options: Partial<LoopbackMcpOptions> = {}) {
  const server = new LoopbackMcp({
    tools: () => [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
    onCall: async request => ({ content: [{ type: 'text', text: String(request.arguments.text ?? '') }] }),
    ...options,
  })
  servers.push(server)
  return server
}

async function waitUntil(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs)
      throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve
  })
  return { promise, resolve }
}

interface BridgeClient {
  child: ChildProcessWithoutNullStreams
  lines: unknown[]
  stderr: () => string
  send: (message: unknown) => void
  waitFor: (predicate: (message: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>
  exit: () => Promise<number | null>
}

function startBridge(server: LoopbackMcp, extraArgs: string[] = [], url = server.url): BridgeClient {
  const script = join(process.cwd(), 'src', 'host', 'mcp', 'stdio.ts')
  const child = spawn(process.execPath, ['--import', 'tsx', script, ...extraArgs], {
    cwd: process.cwd(),
    env: { ...process.env, THIRD_KERNEL_MCP_URL: url, THIRD_KERNEL_MCP_TOKEN: server.token },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  children.push(child)
  const lines: unknown[] = []
  let buffer = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk
    for (;;) {
      const index = buffer.indexOf('\n')
      if (index < 0)
        break
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line !== '')
        lines.push(JSON.parse(line))
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk
  })
  return {
    child,
    lines,
    stderr: () => stderr,
    send: message => child.stdin.write(`${JSON.stringify(message)}\n`),
    waitFor: async (predicate, timeoutMs = 3_000) => {
      const start = Date.now()
      for (;;) {
        const found = lines.find(line => typeof line === 'object' && line !== null && predicate(line as Record<string, unknown>))
        if (found !== undefined)
          return found as Record<string, unknown>
        if (Date.now() - start > timeoutMs)
          throw new Error(`timed out; lines=${JSON.stringify(lines)} stderr=${stderr}`)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
    },
    exit: () => child.exitCode !== null
      ? Promise.resolve(child.exitCode)
      : new Promise(resolve => child.once('exit', code => resolve(code))),
  }
}

describe('mcp stdio bridge', () => {
  it('rejects non-canonical endpoint URLs before forwarding a token', async () => {
    const server = createServer()
    await server.listen()
    const client = startBridge(server, [], `${server.url}?forward=true`)
    client.child.stdin.end()
    expect(await client.exit()).toBe(1)
    expect(client.stderr()).not.toContain(server.token)
  })

  it('scopes cancellation to the sending stdio client when request IDs coincide', async () => {
    const signals: AbortSignal[] = []
    const pending = deferred<{ content: { type: 'text', text: string }[] }>()
    const server = createServer({
      onCall: ({ signal }) => {
        signals.push(signal)
        return pending.promise
      },
    })
    await server.listen()
    const first = startBridge(server)
    const second = startBridge(server)
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo' } }
    first.send(call)
    await waitUntil(() => signals.length === 1)
    second.send(call)
    await waitUntil(() => signals.length === 2)
    second.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })
    expect(await second.waitFor(message => message.id === 1)).toMatchObject({ result: { isError: true } })
    expect(signals.map(signal => signal.aborted)).toEqual([false, true])
    pending.resolve({ content: [{ type: 'text', text: 'ok' }] })
    expect(await first.waitFor(message => message.id === 1)).toMatchObject({ result: { isError: false } })
  })

  it('relays JSON, SSE progress/result, and the tools/list_changed notification stream', async () => {
    const pending = deferred<{ content: { type: 'text', text: string }[] }>()
    const server = createServer({
      progressIntervalMs: 15,
      tools: () => [
        { name: 'echo', description: 'Echo', inputSchema: { type: 'object' } },
        { name: 'wait', description: 'Wait', inputSchema: { type: 'object' } },
      ],
      onCall: async (request) => {
        if (request.name === 'wait')
          return await pending.promise
        return { content: [{ type: 'text', text: String(request.arguments.text ?? '') }] }
      },
    })
    await server.listen()
    const client = startBridge(server)

    client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
    const init = await client.waitFor(message => message.id === 1) as { result: { capabilities: { tools: { listChanged: boolean } } } }
    expect(init.result.capabilities.tools.listChanged).toBe(true)

    client.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const listed = await client.waitFor(message => message.id === 2) as { result: { tools: { name: string }[] } }
    expect(listed.result.tools.map(tool => tool.name)).toEqual(['echo', 'wait'])

    client.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'wait', arguments: {}, _meta: { progressToken: 'p' } } })
    const progress = await client.waitFor(message => message.method === 'notifications/progress') as { params: { progressToken: string } }
    expect(progress.params.progressToken).toBe('p')
    pending.resolve({ content: [{ type: 'text', text: 'finished' }] })
    const result = await client.waitFor(message => message.id === 3) as { result: { content: { text: string }[] } }
    expect(result.result.content[0]?.text).toBe('finished')

    await waitUntil(() => server.notifyToolsChanged() > 0)
    const changed = await client.waitFor(message => message.method === 'notifications/tools/list_changed')
    expect(changed.jsonrpc).toBe('2.0')

    client.child.stdin.end()
    expect(await client.exit()).toBe(0)
  })

  it('honours --no-notification-stream for Codex', async () => {
    const server = createServer()
    await server.listen()
    const client = startBridge(server, ['--no-notification-stream'])
    client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    const init = await client.waitFor(message => message.id === 1) as { result: { capabilities: { tools: { listChanged: boolean } } } }
    expect(init.result.capabilities.tools.listChanged).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(server.notifyToolsChanged()).toBe(0)
    client.child.kill()
  })

  it('ignores unrelated and late SSE frames and reports an absent terminal result', async () => {
    const server = createHttpServer((request, response) => {
      request.resume()
      if (request.url !== '/mcp') {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const msg of [{ id: '7', result: 'foreign' }, { id: 7 }, { id: 7, result: 'valid' }, { id: 7, result: 'late' }, { method: 'notifications/progress', params: { progress: 99 } }])
        response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n\n`)
      response.end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string')
        throw new Error('no port')
      const client = startBridge(createServer(), [], `http://127.0.0.1:${address.port}/mcp`)
      client.send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo' } })
      await client.waitFor(message => message.result === 'valid')
      client.send({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'echo' } })
      await client.waitFor(message => message.id === 8)
      client.child.stdin.end()
      await client.exit()
      expect(client.lines).toMatchObject([
        { id: 7, result: 'valid' },
        { method: 'notifications/progress' },
        { id: 8, error: { code: -32603 } },
      ])
    }
    finally {
      server.close()
      server.closeAllConnections()
    }
  })

  it('keeps a question alive through stdin close grace even after progress has started', async () => {
    const result = deferred<{ content: { type: 'text', text: string }[] }>()
    const server = createServer({ progressIntervalMs: 10, onCall: () => result.promise })
    await server.listen()
    const client = startBridge(server)
    client.send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'echo' } })
    await client.waitFor(message => message.method === 'notifications/progress')
    client.child.stdin.end()
    await new Promise(resolve => setTimeout(resolve, 100))
    result.resolve({ content: [{ type: 'text', text: 'Blue' }] })
    expect(await client.waitFor(message => message.id === 6)).toMatchObject({ result: { content: [{ text: 'Blue' }] } })
    expect(await client.exit()).toBe(0)
  })

  it('bounds EOF grace for a stalled question with ongoing progress', async () => {
    const server = createServer({ progressIntervalMs: 25, onCall: () => new Promise(() => {}) })
    await server.listen()
    const client = startBridge(server)
    client.send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo' } })
    await client.waitFor(message => message.method === 'notifications/progress')
    client.child.stdin.end()
    expect(await client.exit()).toBe(0)
    expect(client.lines).not.toContainEqual(expect.objectContaining({ id: 7 }))
  }, 8_000)

  it('waits for an in-flight call after stdin closes before exiting', async () => {
    const pending = deferred<{ content: { type: 'text', text: string }[] }>()
    const server = createServer({
      progressIntervalMs: 60_000,
      tools: () => [{ name: 'wait', description: 'Wait', inputSchema: { type: 'object' } }],
      onCall: async () => await pending.promise,
    })
    await server.listen()
    const client = startBridge(server)
    client.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait', arguments: {} } })
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(client.lines).toHaveLength(0)
    client.child.stdin.end()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(client.child.exitCode).toBeNull()
    pending.resolve({ content: [{ type: 'text', text: 'late answer' }] })
    const result = await client.waitFor(message => message.id === 1) as { result: { content: { text: string }[] } }
    expect(result.result.content[0]?.text).toBe('late answer')
    expect(await client.exit()).toBe(0)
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
  it('removes unions, null types/enums, const and local refs without mutating the input', () => {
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
    expect(inlineToolSchemaRefs({
      type: 'object',
      properties: { child: { $ref: '#' }, name: { $ref: '#/$defs/name' } },
      $defs: { name: { type: 'string' } },
    })).toEqual({ type: 'object', properties: { child: {}, name: { type: 'string' } } })
  })

  it('infers shape types and strips refs for the plain schema', () => {
    expect(plainToolSchema({ properties: { value: { type: 'string' } } })).toEqual({ type: 'object', properties: { value: { type: 'string' } } })
    expect(flattenToolSchema(undefined)).toEqual({})
  })
})
