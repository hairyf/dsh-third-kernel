// The plugin-owned loopback MCP server: one per CLI session, Streamable HTTP on
// 127.0.0.1 with a random port and a per-session bearer token. It serves only
// the explicitly allowlisted DSH tools; every call is handed to the adapter,
// which emits it as a DSH tool call and answers here once the result arrives.
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { flattenToolSchema } from './tool-schema'

export interface McpToolSchema {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export type McpToolResultContent
  = | { readonly type: 'text', readonly text: string }
    | { readonly type: 'image', readonly data: string, readonly mimeType: string }

export interface McpToolResult {
  readonly content: readonly McpToolResultContent[]
  readonly isError?: boolean
}

export interface LoopbackMcpCallRequest {
  readonly name: string
  readonly arguments: Record<string, unknown>
  readonly callId: string
  readonly signal: AbortSignal
  readonly admissionEpoch: number
}

export interface LoopbackMcpOptions {
  readonly tools: () => readonly McpToolSchema[]
  readonly onCall: (request: LoopbackMcpCallRequest) => Promise<McpToolResult>
  readonly onToolsListed?: (tools: readonly McpToolSchema[]) => void
  readonly onStreamsEmpty?: () => void
  readonly onCallClosed?: (callId: string) => void
  readonly maxBodyBytes?: number
  readonly bodyTimeoutMs?: number
  readonly progressIntervalMs?: number
  readonly dedupeOpenTools?: readonly string[]
}

const PROTOCOL_VERSION = '2025-03-26'
const SERVER_NAME = 'dsh-third-kernel'
const SERVER_VERSION = '0.3.3'
const KEEPALIVE_MS = 20_000
const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024
const DEFAULT_BODY_TIMEOUT_MS = 30_000
const BODY_SLAB_BYTES = 64 * 1024
const MAX_TIMEOUT_MS = 0x7FFFFFFF
const MAX_BODY_LIMIT_BYTES = 256 * 1024 * 1024
const DEFAULT_DEDUPE_OPEN_TOOLS = ['ask_user_question']

type JsonId = string | number | null

// DNS-rebinding guard for the loopback server, mirroring the external API's
// host-header parsing. A Host header that carries a port must carry THIS
// server's listen port. A browser page pointed at this server through a
// rebound attacker-controlled hostname fails the loopback hostname test, and a
// cross-origin fetch from any non-loopback page is refused by the Origin test
// below — the bearer token alone is never enough for a web page to reach tools.
const HOST_HEADER_RE = /^(?:\[([^\]]+)\]|([^:\s/\\?#@]+))(?::(\d+))?$/

function isLoopbackHostHeader(host: string | undefined, exactPort: number | undefined): boolean {
  const clean = String(host ?? '').toLowerCase()
  if (clean === '::1')
    return true
  const match = HOST_HEADER_RE.exec(clean)
  if (!match || (match[3] !== undefined && Number(match[3]) > 65535))
    return false
  if (exactPort !== undefined && match[3] !== undefined && Number(match[3]) !== exactPort)
    return false
  const hostname = match[1] ?? match[2]
  if (match[1] !== undefined)
    return hostname === '::1'
  return hostname === 'localhost' || (isIP(hostname) === 4 && hostname.startsWith('127.'))
}

// An absent or empty Origin is a non-browser client and passes. A present
// Origin must itself be a canonical loopback http(s) origin; anything else,
// including an opaque 'null', is refused.
function isLoopbackOrigin(origin: string | undefined): boolean {
  if (origin === undefined)
    return true
  const trimmed = origin.trim()
  if (trimmed === '')
    return true
  let url: URL
  try {
    url = new URL(trimmed)
  }
  catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return false
  if (trimmed !== url.origin)
    return false
  if (url.port !== '' && Number(url.port) === 0)
    return false
  return isLoopbackHostHeader(url.host, undefined)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isJsonRpcId(value: unknown): value is JsonId {
  return value === null || typeof value === 'string' || typeof value === 'number'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorResponse(id: JsonId, code: number, message: string): { jsonrpc: '2.0', id: JsonId, error: { code: number, message: string } } {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function toolSignature(tools: readonly { readonly name?: unknown }[]): string {
  return tools.map(tool => String(tool.name ?? '')).filter(Boolean).sort().join('\0')
}

// Canonical JSON of the arguments, so a retried tools/call with the same
// name+arguments can reattach to the call already waiting for its DSH result.
function stableCallArgs(value: unknown): string | undefined {
  const canonical = (node: unknown, seen: Set<object>): unknown => {
    if (node === null || typeof node !== 'object')
      return node
    if (seen.has(node))
      throw new Error('circular')
    seen.add(node)
    try {
      if (Array.isArray(node))
        return node.map(item => canonical(item, seen))
      const record = node as Record<string, unknown>
      const out: Record<string, unknown> = Object.create(null)
      for (const key of Object.keys(record).sort()) {
        if (record[key] !== undefined)
          out[key] = canonical(record[key], seen)
      }
      return out
    }
    finally {
      seen.delete(node)
    }
  }
  try {
    return JSON.stringify(canonical(value ?? {}, new Set()))
  }
  catch {
    return undefined
  }
}

interface ReadError extends Error {
  readonly code: 'BODY_TOO_LARGE' | 'BODY_TIMEOUT' | 'BODY_INCOMPLETE'
}

function bodyReadError(code: ReadError['code'], message: string): ReadError {
  return Object.assign(new Error(message), { code }) as ReadError
}

// Reads one request body with a hard byte ceiling and a total (not idle)
// deadline. Incoming bytes are copied into fixed-size slabs bounded by
// maxBytes so heavily fragmented bodies cannot retain unbounded Buffer wrapper
// objects. The body is decoded once at the end so multi-byte UTF-8 characters
// cannot slip past the cap through UTF-16 lengths or split across chunk
// boundaries. A valid oversized Content-Length fails before the first byte; a
// missing or misleading one is caught by the streaming byte count.
function readBody(request: IncomingMessage, maxBytes: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let slabs: Buffer[] | null = null
    let slab: Buffer | null = null
    let slabOffset = 0
    let total = 0
    let ended = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    function cleanup(): void {
      clearTimeout(timer)
      request.removeListener('data', onData)
      request.removeListener('end', onEnd)
      request.removeListener('error', onError)
      request.removeListener('close', onClose)
      slabs = null
      slab = null
      slabOffset = 0
    }
    function fail(error: Error): void {
      if (settled)
        return
      settled = true
      cleanup()
      // Keep the stream flowing with no listeners so node discards the rest of
      // the body instead of leaving it unread in the socket buffer.
      request.resume()
      reject(error)
    }
    function onData(chunk: Buffer | string): void {
      if (settled)
        return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const length = buffer.length
      if (length === 0)
        return
      if (length > maxBytes - total) {
        fail(bodyReadError('BODY_TOO_LARGE', `request body exceeds the ${maxBytes} byte limit`))
        return
      }
      let sourceOffset = 0
      while (sourceOffset < length) {
        if (slab === null || slabOffset === slab.length) {
          const remainingCap = maxBytes - total
          slab = Buffer.allocUnsafe(Math.min(BODY_SLAB_BYTES, remainingCap))
          slabOffset = 0
          slabs!.push(slab)
        }
        const copyLength = Math.min(length - sourceOffset, slab.length - slabOffset)
        buffer.copy(slab, slabOffset, sourceOffset, sourceOffset + copyLength)
        slabOffset += copyLength
        sourceOffset += copyLength
        total += copyLength
      }
    }
    function onEnd(): void {
      if (settled)
        return
      ended = true
      settled = true
      const filledSlabs = slabs
      const lastOffset = slabOffset
      const byteCount = total
      cleanup()
      try {
        if (byteCount === 0 || filledSlabs === null || filledSlabs.length === 0) {
          resolve('')
          return
        }
        if (filledSlabs.length === 1) {
          resolve(filledSlabs[0].toString('utf8', 0, lastOffset))
          return
        }
        filledSlabs[filledSlabs.length - 1] = filledSlabs[filledSlabs.length - 1].subarray(0, lastOffset)
        resolve(Buffer.concat(filledSlabs, byteCount).toString('utf8'))
      }
      catch (error) {
        reject(error)
      }
    }
    function onError(error: Error): void {
      fail(error)
    }
    function onClose(): void {
      if (!ended)
        fail(bodyReadError('BODY_INCOMPLETE', 'the connection closed before the request body completed'))
    }
    const contentLength = request.headers['content-length']
    if (typeof contentLength === 'string' && /^\d+$/u.test(contentLength) && BigInt(contentLength) > BigInt(maxBytes)) {
      fail(bodyReadError('BODY_TOO_LARGE', `request body exceeds the ${maxBytes} byte limit`))
      return
    }
    slabs = []
    timer = setTimeout(() => fail(bodyReadError('BODY_TIMEOUT', `request body did not complete within ${timeoutMs} ms`)), timeoutMs)
    timer.unref?.()
    request.on('data', onData)
    request.on('end', onEnd)
    request.on('error', onError)
    request.on('close', onClose)
  })
}

function respondJson(response: ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void {
  if (response.writableEnded || response.destroyed)
    return
  try {
    response.writeHead(status, { 'content-type': 'application/json', ...headers })
    response.end(JSON.stringify(body))
  }
  catch {}
}

function closeHttpServer(server: Server): Promise<void> {
  if (!server.listening)
    return Promise.resolve()
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => server.closeAllConnections?.(), 50)
    timer.unref?.()
    server.close(() => {
      clearTimeout(timer)
      resolve()
    })
    server.closeIdleConnections?.()
  })
}

interface CallIdentity {
  readonly id: JsonId
  readonly client: string | undefined
}

interface PendingUpload {
  readonly client: string | undefined
  readonly epoch: number
  readonly cancelled: Set<JsonId>
  cancelledBytes: number
}

interface CallWaiter extends CallIdentity {
  readonly response: ServerResponse
  readonly progressToken: string | number
  progress: number
  timer?: ReturnType<typeof setInterval>
  closed: boolean
}

interface PendingCall {
  readonly callId: string
  readonly admissionEpoch: number
  readonly name: string
  readonly argsKey: string | undefined
  readonly controller: AbortController
  readonly waiters: Set<CallWaiter>
  detached?: CallIdentity
  settled: boolean
}

interface NotificationStream {
  readonly response: ServerResponse
  readonly close: () => void
}

export class LoopbackMcp {
  readonly token = randomBytes(32).toString('hex')
  private readonly options: LoopbackMcpOptions
  private readonly server = createServer((request, response) => {
    void this.handle(request, response).catch(() => {
      respondJson(response, 500, errorResponse(null, -32603, 'Internal error'))
    })
  })

  private readonly calls = new Map<string, PendingCall>()
  private readonly uploads = new Set<PendingUpload>()
  private readonly streams = new Set<NotificationStream>()
  private readonly maxBodyBytes: number
  private readonly bodyTimeoutMs: number
  private readonly progressIntervalMs: number
  private readonly dedupeOpenTools: Set<string>
  private port = 0
  private closed = false
  private admissionEpoch = 0
  private admissionClosedReason?: string
  private starting: Promise<string> | undefined
  private closing: Promise<void> | undefined
  lastServedToolSig: string | undefined

  constructor(options: LoopbackMcpOptions) {
    this.options = options
    this.maxBodyBytes = Number.isSafeInteger(options.maxBodyBytes) && (options.maxBodyBytes ?? 0) > 0 && (options.maxBodyBytes ?? 0) <= MAX_BODY_LIMIT_BYTES
      ? options.maxBodyBytes!
      : DEFAULT_MAX_BODY_BYTES
    this.bodyTimeoutMs = Number.isSafeInteger(options.bodyTimeoutMs) && (options.bodyTimeoutMs ?? 0) > 0 && (options.bodyTimeoutMs ?? 0) <= MAX_TIMEOUT_MS
      ? options.bodyTimeoutMs!
      : DEFAULT_BODY_TIMEOUT_MS
    this.progressIntervalMs = Number.isSafeInteger(options.progressIntervalMs) && (options.progressIntervalMs ?? 0) > 0 && (options.progressIntervalMs ?? 0) <= MAX_TIMEOUT_MS
      ? options.progressIntervalMs!
      : KEEPALIVE_MS
    this.dedupeOpenTools = new Set(options.dedupeOpenTools ?? DEFAULT_DEDUPE_OPEN_TOOLS)
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`
  }

  listen(): Promise<string> {
    if (this.closed)
      return Promise.reject(new Error('MCP server is closed.'))
    if (this.starting)
      return this.starting
    const promise = new Promise<string>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject)
        if (this.closed) {
          void closeHttpServer(this.server)
          reject(new Error('MCP server is closed.'))
          return
        }
        const address = this.server.address()
        if (address === null || typeof address === 'string') {
          void closeHttpServer(this.server)
          reject(new Error('MCP server did not expose a TCP port.'))
          return
        }
        this.port = address.port
        resolve(this.url)
      })
    })
    this.starting = promise.catch((error) => {
      this.starting = undefined
      throw error
    })
    return this.starting
  }

  // Notify connected MCP clients (Streamable HTTP GET SSE streams) that the
  // allowlisted tool list changed so they refresh tools/list without restart.
  // Returns the number of open SSE streams that received the notification.
  notifyToolsChanged(): number {
    if (this.closed)
      return 0
    const payload = `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\n`
    let notified = 0
    for (const stream of [...this.streams]) {
      const response = stream.response
      if (response.writableEnded || response.destroyed) {
        stream.close()
        continue
      }
      try {
        response.write(payload)
        notified += 1
      }
      catch {
        stream.close()
      }
    }
    return notified
  }

  // Gate tools/call, not initialize, listing or notification streams: the CLI
  // can keep its MCP session while the cancelled turn winds down.
  closeAdmission(reason = 'The turn was stopped.'): number {
    this.admissionClosedReason = reason
    return ++this.admissionEpoch
  }

  openAdmission(): number {
    this.admissionClosedReason = undefined
    return ++this.admissionEpoch
  }

  isAdmitted(epoch: number): boolean {
    return !this.closed && this.admissionClosedReason === undefined && epoch === this.admissionEpoch
  }

  // A queued or in-flight tool call that an abort must fail instead of leaving
  // the agent waiting. Fails the DSH-side signal too so adapter-side pending
  // calls can settle; detached waiters (client gone) simply drop their entry.
  failAll(error: Error): void {
    this.admissionEpoch += 1
    const message = error.message || String(error)
    for (const entry of [...this.calls.values()]) {
      if (entry.settled)
        continue
      entry.settled = true
      try {
        entry.controller.abort(error)
      }
      catch {}
      this.calls.delete(entry.callId)
      for (const waiter of [...entry.waiters])
        this.finishWaiter(waiter, { content: [{ type: 'text', text: message }], isError: true })
      entry.waiters.clear()
    }
  }

  close(): Promise<void> {
    if (this.closing)
      return this.closing
    this.closed = true
    this.failAll(new Error('MCP server closed.'))
    for (const stream of [...this.streams])
      stream.close()
    this.closing = (async () => {
      if (this.starting) {
        try {
          await this.starting
        }
        catch {}
      }
      await closeHttpServer(this.server)
    })()
    return this.closing
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Transport-level DNS-rebinding and cross-site checks run before auth: a
    // web page must not even probe token validity through this server.
    const hostHeader = request.headers.host
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined
    if ((hostHeader !== undefined && hostHeader !== '' && !isLoopbackHostHeader(hostHeader, this.port))
      || !isLoopbackOrigin(origin)) {
      respondJson(response, 403, errorResponse(null, -32003, 'forbidden'))
      return
    }
    if (request.headers.authorization !== `Bearer ${this.token}`) {
      respondJson(response, 401, errorResponse(null, -32001, 'unauthorized'))
      return
    }
    if (this.closed) {
      respondJson(response, 503, errorResponse(null, -32000, 'MCP server is closed.'))
      return
    }
    if (request.url !== '/mcp') {
      respondJson(response, 404, errorResponse(null, -32000, 'Not found'))
      return
    }
    if (request.method === 'GET') {
      this.serveStream(response)
      return
    }
    if (request.method !== 'POST') {
      try {
        response.writeHead(405, { allow: 'GET, POST' })
        response.end()
      }
      catch {}
      return
    }
    // Snapshot before awaiting the body: a slow upload must not slip into the
    // next turn after cancellation, even when admission has reopened by then.
    const epoch = this.admissionEpoch
    const client = request.headers['x-third-kernel-client']
    const upload: PendingUpload = { epoch, client: typeof client === 'string' ? client : undefined, cancelled: new Set(), cancelledBytes: 0 }
    this.uploads.add(upload)
    let body: string
    try {
      body = await readBody(request, this.maxBodyBytes, this.bodyTimeoutMs)
    }
    catch (error) {
      this.rejectBody(request, response, error)
      return
    }
    finally {
      this.uploads.delete(upload)
    }
    if (this.closed || response.destroyed || response.writableEnded) {
      respondJson(response, 503, errorResponse(null, -32000, 'MCP server is closed.'))
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(body) as unknown
    }
    catch {
      respondJson(response, 400, errorResponse(null, -32700, 'Parse error'))
      return
    }
    this.respond(parsed, response, upload)
  }

  private rejectBody(request: IncomingMessage, response: ServerResponse, error: unknown): void {
    if (response.destroyed || response.writableEnded)
      return
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
    const status = code === 'BODY_TOO_LARGE' ? 413 : code === 'BODY_TIMEOUT' ? 408 : 400
    const message = status === 413 ? 'request body too large' : status === 408 ? 'request body timeout' : 'request body read failed'
    const incomplete = !request.closed && !request.destroyed && !request.readableEnded
    respondJson(response, status, errorResponse(null, -32000, message), incomplete ? { connection: 'close' } : undefined)
    if (!incomplete)
      return
    // Connection: close lets node close the connection cleanly once the error
    // response flushes rather than racing an immediate socket.destroy().
    const socket = request.socket
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    const clearDrain = (): void => {
      if (drainTimer !== undefined)
        clearTimeout(drainTimer)
      request.removeListener('end', clearDrain)
      request.removeListener('close', clearDrain)
      socket?.removeListener('close', clearDrain)
    }
    drainTimer = setTimeout(() => {
      clearDrain()
      socket?.destroy()
    }, this.bodyTimeoutMs)
    drainTimer.unref?.()
    request.once('end', clearDrain)
    request.once('close', clearDrain)
    socket?.once('close', clearDrain)
  }

  private liveTools(): readonly McpToolSchema[] {
    try {
      const listed = this.options.tools()
      return Array.isArray(listed) ? listed : []
    }
    catch {
      return []
    }
  }

  private respond(parsed: unknown, response: ServerResponse, upload: PendingUpload): void {
    const { epoch, client } = upload
    const batch = Array.isArray(parsed)
    const messages: unknown[] = batch ? parsed : [parsed]
    if (messages.length === 0) {
      respondJson(response, 400, errorResponse(null, -32600, 'Invalid Request'))
      return
    }
    const replies: unknown[] = []
    const toolCalls: Array<{ id: JsonId, params: unknown }> = []
    for (const raw of messages) {
      if (!isRecord(raw)) {
        replies.push(errorResponse(null, -32600, 'Invalid Request'))
        continue
      }
      const method = raw.method
      if (typeof method !== 'string') {
        if (Object.hasOwn(raw, 'result') || Object.hasOwn(raw, 'error'))
          continue
        replies.push(errorResponse(Object.hasOwn(raw, 'id') && isJsonRpcId(raw.id) ? raw.id : null, -32600, 'Invalid Request'))
        continue
      }
      if (!Object.hasOwn(raw, 'id')) {
        if (method === 'notifications/cancelled' && isRecord(raw.params) && epoch === this.admissionEpoch)
          this.cancelRequest(raw.params.requestId, client, epoch)
        continue
      }
      if (!isJsonRpcId(raw.id)) {
        replies.push(errorResponse(null, -32600, 'Invalid Request'))
        continue
      }
      if (method === 'tools/call') {
        toolCalls.push({ id: raw.id, params: raw.params })
        continue
      }
      replies.push(this.answer(raw.id, method, raw.params))
    }

    if (toolCalls.length > 0) {
      // JSON-RPC batching was removed from later MCP protocol revisions. Keep
      // batched non-call requests working, and answer a batched tool call with
      // an explicit protocol error instead of a mixed JSON/SSE response.
      if (batch && messages.length > 1) {
        for (const call of toolCalls)
          replies.push(errorResponse(call.id, -32600, 'tools/call is not supported in a batch request'))
        respondJson(response, 200, replies)
        return
      }
      const call = toolCalls[0]
      if (upload.cancelled.has(call.id) || upload.cancelledBytes > BODY_SLAB_BYTES) {
        respondJson(response, 200, { jsonrpc: '2.0', id: call.id, result: { content: [{ type: 'text', text: 'The tool call was cancelled during upload.' }], isError: true } })
        return
      }
      this.serveCall(call, response, epoch, client)
      return
    }
    if (replies.length === 0) {
      response.writeHead(202)
      response.end()
      return
    }
    respondJson(response, 200, batch ? replies : replies[0])
  }

  private answer(id: JsonId, method: string, params: unknown): unknown {
    try {
      switch (method) {
        case 'initialize': {
          const requested = isRecord(params) ? params.protocolVersion : undefined
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: typeof requested === 'string' && requested !== '' ? requested : PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
            },
          }
        }
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} }
        case 'tools/list': {
          const listed = this.liveTools()
          this.lastServedToolSig = toolSignature(listed)
          this.options.onToolsListed?.(listed)
          return {
            jsonrpc: '2.0',
            id,
            result: {
              tools: listed.map(tool => ({
                name: tool.name,
                description: tool.description ?? '',
                inputSchema: flattenToolSchema(tool.inputSchema ?? { type: 'object', properties: {} }),
              })),
            },
          }
        }
        default:
          return errorResponse(id, -32601, `Method not found: ${method}`)
      }
    }
    catch (error) {
      return errorResponse(id, -32603, errorMessage(error))
    }
  }

  private serveStream(response: ServerResponse): void {
    if (this.closed) {
      response.writeHead(503)
      response.end()
      return
    }
    try {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
      })
      response.flushHeaders?.()
    }
    catch {
      return
    }
    let closed = false
    let timer: ReturnType<typeof setInterval> | undefined
    const stream: NotificationStream = {
      response,
      close: () => {
        if (closed)
          return
        closed = true
        if (timer !== undefined)
          clearInterval(timer)
        this.streams.delete(stream)
        try {
          response.end()
        }
        catch {}
        if (this.streams.size === 0 && !this.closed) {
          try {
            this.options.onStreamsEmpty?.()
          }
          catch {}
        }
      },
    }
    timer = setInterval(() => {
      if (response.writableEnded || response.destroyed) {
        stream.close()
        return
      }
      try {
        response.write(': keepalive\n\n')
      }
      catch {
        stream.close()
      }
    }, this.progressIntervalMs)
    timer.unref?.()
    response.on('close', stream.close)
    this.streams.add(stream)
  }

  private serveCall(call: { id: JsonId, params: unknown }, response: ServerResponse, epoch: number, client: string | undefined): void {
    if (!this.isAdmitted(epoch)) {
      const text = this.admissionClosedReason ?? 'The turn changed. This tool call was not run.'
      respondJson(response, 200, { jsonrpc: '2.0', id: call.id, result: { content: [{ type: 'text', text }], isError: true } })
      return
    }
    const params = isRecord(call.params) ? call.params : {}
    const name = typeof params.name === 'string' ? params.name : ''
    if (name === '') {
      respondJson(response, 200, errorResponse(call.id, -32602, 'tools/call requires a tool name.'))
      return
    }
    const listed = this.liveTools()
    if (!listed.some(tool => tool.name === name)) {
      respondJson(response, 200, errorResponse(call.id, -32602, `Unknown tool: ${name}`))
      return
    }
    const rawArguments = params.arguments
    let args: Record<string, unknown> = {}
    if (rawArguments !== undefined && rawArguments !== null) {
      if (!isRecord(rawArguments)) {
        respondJson(response, 200, errorResponse(call.id, -32602, 'tools/call arguments must be a JSON object.'))
        return
      }
      args = rawArguments
    }
    // A retried call that the previous HTTP connection abandoned reattaches to
    // the still-pending onCall invocation instead of emitting a second DSH
    // tool call. The default ask tool is deduped even while attached.
    const argsKey = stableCallArgs(args)
    let reusable: PendingCall | undefined
    const sameRequest = (identity: CallIdentity): boolean => identity.id === call.id && identity.client === client
    for (const entry of this.calls.values()) {
      if (entry.admissionEpoch !== epoch || entry.settled)
        continue
      const sameTool = argsKey !== undefined && entry.name === name && entry.argsKey === argsKey
      // A transport retry can race the original socket's close. Bind the
      // same in-flight RPC to one operation, even for side-effecting tools.
      if (call.id !== null && (entry.detached ? sameRequest(entry.detached) : [...entry.waiters].some(sameRequest))) {
        if (!sameTool) {
          respondJson(response, 200, errorResponse(call.id, -32600, 'Request ID is already in use.'))
          return
        }
        reusable = entry
        break
      }
      if (!reusable && sameTool && (entry.detached || this.dedupeOpenTools.has(name)))
        reusable = entry
    }
    const meta = isRecord(params._meta) ? params._meta : undefined
    const rawProgressToken = meta?.progressToken
    const progressToken: string | number = typeof rawProgressToken === 'string' || typeof rawProgressToken === 'number'
      ? rawProgressToken
      : `mcp-${randomUUID()}`

    if (reusable !== undefined) {
      this.attachWaiter(reusable, call.id, response, progressToken, client)
      return
    }

    const callId = `mcp-${randomUUID()}`
    const entry: PendingCall = {
      callId,
      admissionEpoch: epoch,
      name,
      argsKey,
      controller: new AbortController(),
      waiters: new Set(),
      settled: false,
    }
    this.calls.set(callId, entry)
    this.attachWaiter(entry, call.id, response, progressToken, client)
    if (entry.detached || entry.settled) {
      this.calls.delete(callId)
      return
    }
    let onCall: Promise<McpToolResult>
    try {
      onCall = Promise.resolve(this.options.onCall({ name, arguments: args, callId, signal: entry.controller.signal, admissionEpoch: epoch }))
    }
    catch (error) {
      onCall = Promise.reject(error)
    }
    onCall.then(
      (result) => {
        this.settleCall(entry, result)
      },
      (error: unknown) => {
        this.settleCall(entry, { content: [{ type: 'text', text: errorMessage(error) }], isError: true })
      },
    )
  }

  // An explicit cancellation is not a disconnect. Only the last subscriber
  // owns cancellation of a coalesced call; retries keep their own result.
  private cancelRequest(id: unknown, client: string | undefined, epoch: number): void {
    if (typeof id !== 'string' && typeof id !== 'number')
      return
    // A notification can finish uploading first. Record it only for uploads
    // already underway, never for a later request that happens to reuse id.
    // If a cancellation flood exceeds the per-upload budget, fail that older
    // upload closed rather than allow an untracked operation to execute.
    for (const upload of this.uploads) {
      if (upload.epoch !== epoch || upload.client !== client || upload.cancelledBytes > BODY_SLAB_BYTES || upload.cancelled.has(id))
        continue
      upload.cancelledBytes += 64 + (typeof id === 'string' ? 2 * id.length : 0)
      if (upload.cancelledBytes <= BODY_SLAB_BYTES)
        upload.cancelled.add(id)
    }
    for (const entry of this.calls.values()) {
      if (entry.admissionEpoch !== epoch || entry.settled)
        continue
      let matched = entry.detached?.id === id && entry.detached.client === client
      for (const waiter of entry.waiters) {
        if (waiter.id !== id || waiter.client !== client)
          continue
        entry.waiters.delete(waiter)
        matched = true
        this.finishWaiter(waiter, { content: [{ type: 'text', text: 'The tool call was cancelled.' }], isError: true })
      }
      if (!matched)
        continue
      if (entry.waiters.size === 0) {
        entry.settled = true
        this.calls.delete(entry.callId)
        entry.controller.abort(new Error('The tool call was cancelled.'))
      }
      return
    }
  }

  private attachWaiter(entry: PendingCall, id: JsonId, response: ServerResponse, progressToken: string | number, client: string | undefined): void {
    const waiter: CallWaiter = { id, client, response, progressToken, progress: 0, closed: false }
    if (response.destroyed || response.writableEnded) {
      this.markDetached(entry, waiter)
      return
    }
    try {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'connection': 'keep-alive' })
      response.flushHeaders?.()
    }
    catch {
      this.markDetached(entry, waiter)
      return
    }
    entry.detached = undefined
    entry.waiters.add(waiter)
    waiter.timer = setInterval(() => {
      if (waiter.closed)
        return
      waiter.progress += 1
      this.writeSse(waiter, {
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: {
          progressToken: waiter.progressToken,
          progress: waiter.progress * this.progressIntervalMs,
          message: 'waiting for the tool result',
        },
      })
    }, this.progressIntervalMs)
    waiter.timer.unref?.()
    response.once('close', () => {
      if (waiter.closed)
        return
      waiter.closed = true
      if (waiter.timer !== undefined)
        clearInterval(waiter.timer)
      entry.waiters.delete(waiter)
      if (entry.waiters.size === 0 && !entry.settled)
        this.markDetached(entry, waiter)
    })
  }

  private markDetached(entry: PendingCall, { id, client }: CallIdentity): void {
    if (entry.detached || entry.settled || entry.waiters.size > 0)
      return
    // Retain the identity for explicit cancellation, but not the dead socket.
    entry.detached = { id, client }
    try {
      this.options.onCallClosed?.(entry.callId)
    }
    catch {}
  }

  private writeSse(waiter: CallWaiter, message: unknown): void {
    if (waiter.closed || waiter.response.writableEnded || waiter.response.destroyed)
      return
    try {
      waiter.response.write(`data: ${JSON.stringify(message)}\n\n`)
    }
    catch {}
  }

  private finishWaiter(waiter: CallWaiter, result: McpToolResult): void {
    if (waiter.closed)
      return
    if (waiter.timer !== undefined)
      clearInterval(waiter.timer)
    if (!waiter.response.writableEnded && !waiter.response.destroyed) {
      try {
        waiter.response.write(`data: ${JSON.stringify({
          jsonrpc: '2.0',
          id: waiter.id,
          result: { content: result.content, isError: result.isError === true },
        })}\n\n`)
      }
      catch {}
    }
    waiter.closed = true
    try {
      waiter.response.end()
    }
    catch {}
  }

  private settleCall(entry: PendingCall, result: McpToolResult): void {
    if (entry.settled)
      return
    entry.settled = true
    this.calls.delete(entry.callId)
    for (const waiter of [...entry.waiters])
      this.finishWaiter(waiter, result)
    entry.waiters.clear()
  }
}
