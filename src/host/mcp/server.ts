import type { IncomingMessage, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

export interface McpToolSchema { readonly name: string, readonly description: string, readonly inputSchema: Record<string, unknown> }
type McpContent = { readonly type: 'text', readonly text: string } | { readonly type: 'image', readonly data: string, readonly mimeType: string }
export interface McpToolResult { readonly content: readonly McpContent[], readonly isError?: boolean }
export interface LoopbackMcpOptions { readonly tools: () => readonly McpToolSchema[], readonly onCall: (request: { readonly name: string, readonly arguments: Record<string, unknown>, readonly callId: string, readonly signal: AbortSignal }) => Promise<McpToolResult> }

type JsonId = string | number | null

const MAX_BODY = 16 * 1024 * 1024

function errorResponse(id: JsonId, code: number, message: string): { jsonrpc: '2.0', id: JsonId, error: { code: number, message: string } } {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function isLoopbackHost(host: string | undefined, port: number): boolean {
  if (!host)
    return true
  const match = /^(?:\[::1\]|127\.\d+\.\d+\.\d+|localhost)(?::(\d+))?$/iu.exec(host)
  return Boolean(match) && (match?.[1] === undefined || Number(match[1]) === port)
}

function isLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin)
    return true
  try {
    const url = new URL(origin)
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  }
  catch {
    return false
  }
}

export class LoopbackMcp {
  readonly token = randomBytes(32).toString('hex')
  private readonly options: LoopbackMcpOptions
  private readonly server = createServer((request, response) => {
    void this.handle(request, response).catch(() => {
      if (!response.headersSent)
        response.writeHead(500)
      response.end()
    })
  })

  private readonly calls = new Set<AbortController>()
  private port = 0
  private closed = false
  private starting: Promise<string> | undefined

  constructor(options: LoopbackMcpOptions) {
    this.options = options
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`
  }

  listen(): Promise<string> {
    if (this.starting)
      return this.starting
    if (this.closed)
      return Promise.reject(new Error('MCP server is closed.'))
    const promise = new Promise<string>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject)
        const address = this.server.address()
        this.port = typeof address === 'object' && address ? address.port : 0
        resolve(this.url)
      })
    })
    this.starting = promise.catch((error) => {
      this.starting = undefined
      throw error
    })
    return this.starting
  }

  failAll(error: Error): void {
    for (const controller of this.calls)
      controller.abort(error)
    this.calls.clear()
  }

  async close(): Promise<void> {
    if (this.closed)
      return
    this.closed = true
    this.failAll(new Error('MCP server closed.'))
    this.server.closeAllConnections()
    await new Promise<void>(resolve => this.server.close(() => resolve()))
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined
    if (request.method !== 'POST' || !request.url?.startsWith('/mcp') || !isLoopbackHost(request.headers.host, this.port) || !isLoopbackOrigin(origin)) {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify(errorResponse(null, -32003, 'forbidden')))
      return
    }
    if (request.headers.authorization !== `Bearer ${this.token}`) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify(errorResponse(null, -32001, 'unauthorized')))
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > MAX_BODY) {
        response.writeHead(413, { 'content-type': 'application/json' })
        response.end(JSON.stringify(errorResponse(null, -32000, 'body too large')))
        return
      }
      chunks.push(buffer)
    }
    let payload: unknown
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    }
    catch {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify(errorResponse(null, -32700, 'Parse error')))
      return
    }
    const reply = await this.dispatch(payload, response)
    if (response.writableEnded || response.destroyed)
      return
    if (reply === undefined) {
      response.writeHead(202)
      response.end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(reply))
  }

  private async dispatch(raw: unknown, response: ServerResponse): Promise<unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return errorResponse(null, -32600, 'Invalid Request')
    const message = raw as Record<string, unknown>
    if (typeof message.method !== 'string')
      return undefined
    const id = typeof message.id === 'string' || typeof message.id === 'number' ? message.id : undefined
    if (id === undefined)
      return undefined
    const params = message.params && typeof message.params === 'object' ? message.params as Record<string, unknown> : {}
    if (message.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'dsh-third-kernel', version: '0.3.2' },
        },
      }
    }
    if (message.method === 'ping')
      return { jsonrpc: '2.0', id, result: {} }
    if (message.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: this.options.tools() } }
    }
    if (message.method !== 'tools/call')
      return errorResponse(id, -32601, `Method not found: ${message.method}`)
    const name = typeof params.name === 'string' ? params.name : ''
    if (!name || !this.options.tools().some(tool => tool.name === name))
      return errorResponse(id, -32602, `Unknown tool: ${name}`)
    if (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== 'object' || Array.isArray(params.arguments)))
      return errorResponse(id, -32602, 'tools/call arguments must be an object.')
    const controller = new AbortController()
    this.calls.add(controller)
    const abort = (): void => controller.abort()
    response.once('close', abort)
    const result = await Promise.race([
      this.options.onCall({
        name,
        arguments: (params.arguments ?? {}) as Record<string, unknown>,
        callId: randomUUID(),
        signal: controller.signal,
      }).catch((error: unknown) => ({
        content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })),
      new Promise<McpToolResult>((resolve) => {
        controller.signal.addEventListener('abort', () => {
          const reason = controller.signal.reason
          resolve({
            content: [{ type: 'text', text: reason instanceof Error ? reason.message : 'Tool call cancelled.' }],
            isError: true,
          })
        }, { once: true })
      }),
    ])
    this.calls.delete(controller)
    response.removeListener('close', abort)
    return response.destroyed || response.writableEnded
      ? undefined
      : { jsonrpc: '2.0', id, result }
  }
}
