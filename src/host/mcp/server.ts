// The plugin-owned loopback MCP server: one per CLI session, Streamable HTTP on
// 127.0.0.1 with a random port and a per-session bearer token. It serves the
// explicitly allowlisted DSH tools; every call is handed to onCall, which emits
// it as a DSH tool call and answers here once the result arrives.
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { isIP } from 'node:net'

export interface McpToolSchema {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export interface McpToolResultContentText {
  readonly type: 'text'
  readonly text: string
}

export interface McpToolResultContentImage {
  readonly type: 'image'
  readonly data: string
  readonly mimeType: string
}

export interface McpToolResult {
  readonly content: readonly (McpToolResultContentText | McpToolResultContentImage)[]
  readonly isError?: boolean
}

export interface LoopbackMcpCallRequest {
  readonly name: string
  readonly arguments: Record<string, unknown>
  readonly callId: string
  readonly signal: AbortSignal
}

export interface LoopbackMcpOptions {
  readonly tools: () => readonly McpToolSchema[]
  readonly onCall: (request: LoopbackMcpCallRequest) => Promise<McpToolResult>
  readonly onToolsListed?: (signature: string) => void
}

// DNS-rebinding guard for the loopback server. A Host header that carries a
// port must carry THIS server's listen port. A browser page pointed at this
// server through a rebound attacker-controlled hostname fails the loopback
// hostname test, and a cross-origin fetch from any non-loopback page is refused
// by the Origin test below. The bearer token alone is never enough for a web
// page to reach the DSH tools.
const HOST_HEADER_RE = /^(?:\[([^\]]+)\]|([^:\s/\\?#@]+))(?::(\d+))?$/
function isLoopbackHostHeader(host: string, exactPort: number | undefined): boolean {
  const clean = host.toLowerCase()
  if (clean === '::1')
    return true
  const match = HOST_HEADER_RE.exec(clean)
  if (!match || (match[3] !== undefined && Number(match[3]) > 65535))
    return false
  if (exactPort !== undefined && match[3] !== undefined && Number(match[3]) !== exactPort)
    return false
  if (match[1] !== undefined)
    return match[1] === '::1'
  const hostname = match[2]
  return hostname === 'localhost' || (isIP(hostname) === 4 && hostname.startsWith('127.'))
}

// An absent or empty Origin is a non-browser client and passes. A present
// Origin must itself be a loopback http(s) origin (a local MCP inspector page
// on another loopback port is legitimate); anything else, including an opaque
// 'null', is refused. The value must also BE canonical: a real Origin header
// serializes exactly as scheme://host[:port] with no userinfo, path, query or
// fragment, so the raw value must round-trip the URL parser unchanged.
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

const PROTOCOL_VERSION = '2025-03-26'
const SERVER_NAME = 'dsh-third-kernel'
const SERVER_VERSION = '1'
const KEEPALIVE_MS = 20_000
// One JSON-RPC POST can legitimately carry large tool arguments (diffs, file
// contents), so the cap is generous; it exists to stop an unbounded string from
// growing until the host runs out of memory. The read deadline is a total
// deadline, not an idle one: a client trickling one byte at a time (slowloris)
// must not hold the request open forever.
const MAX_BODY_BYTES = 16 * 1024 * 1024
const BODY_TIMEOUT_MS = 30_000
const BODY_SLAB_BYTES = 64 * 1024

type JsonRpcId = string | number | null

interface JsonRpcErrorBody {
  readonly jsonrpc: '2.0'
  readonly id: JsonRpcId
  readonly error: { readonly code: number, readonly message: string }
}

interface PendingCall {
  readonly requestId: JsonRpcId
  readonly fail: (message: string) => void
  readonly cancel: () => void
}

interface NotificationStream {
  readonly response: ServerResponse
  readonly close: () => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === 'string' || typeof value === 'number'
}

function errorResponse(id: JsonRpcId, code: number, message: string): JsonRpcErrorBody {
  return { jsonrpc: '2.0', id, error: { code, message } }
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

interface BodyReadError extends Error {
  readonly code: 'BODY_TOO_LARGE' | 'BODY_TIMEOUT' | 'BODY_INCOMPLETE'
}

function bodyReadError(code: BodyReadError['code'], message: string): BodyReadError {
  return Object.assign(new Error(message), { code })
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
    let slabs: Buffer[] = []
    let slab: Buffer | null = null
    let slabOffset = 0
    let total = 0
    let ended = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    function cleanup(): void {
      if (timer !== undefined)
        clearTimeout(timer)
      request.removeListener('data', onData)
      request.removeListener('end', onEnd)
      request.removeListener('error', onError)
      request.removeListener('close', onClose)
      slabs = []
      slab = null
      slabOffset = 0
    }

    function fail(error: Error): void {
      if (settled)
        return
      settled = true
      cleanup()
      // Keep the stream flowing with no listeners so node discards the rest of
      // the body instead of leaving it unread in the socket buffer; whoever
      // answers the request can then close or reuse the connection cleanly.
      request.resume()
      reject(error)
    }

    function onData(chunk: Buffer | string): void {
      // Chunks that arrive in the same tick as a failure must not reach the
      // slab list: cleanup() already dropped it.
      if (settled)
        return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (buffer.length === 0)
        return
      if (buffer.length > maxBytes - total) {
        fail(bodyReadError('BODY_TOO_LARGE', `request body exceeds the ${maxBytes} byte limit`))
        return
      }
      let sourceOffset = 0
      while (sourceOffset < buffer.length) {
        if (slab === null || slabOffset === slab.length) {
          const remainingCap = maxBytes - total
          slab = Buffer.allocUnsafe(Math.min(BODY_SLAB_BYTES, remainingCap))
          slabOffset = 0
          slabs.push(slab)
        }
        const copyLength = Math.min(buffer.length - sourceOffset, slab.length - slabOffset)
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
        if (byteCount === 0 || filledSlabs.length === 0) {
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

    // 'close' fires after a completed body too; only a close before 'end' means
    // the client went away mid-body and the bytes can never complete.
    function onClose(): void {
      if (!ended)
        fail(bodyReadError('BODY_INCOMPLETE', 'the connection closed before the request body completed'))
    }

    // Header names are lowercase in node. Any plain decimal non-negative integer
    // exceeding maxBytes (including arbitrarily long digit strings) fails before
    // reading; non-numeric values fall through to the authoritative byte count.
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

function closeServer(server: Server): Promise<void> {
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

// Sorted names, so a client can tell from the signature alone whether the tool
// list it last read is still current.
export function toolSignature(tools: readonly { readonly name: string }[]): string {
  return tools.map(tool => tool.name).filter(Boolean).sort().join('\0')
}

export class LoopbackMcp {
  readonly token: string
  private readonly options: LoopbackMcpOptions
  private server: Server | undefined
  private port: number | undefined
  private closed = false
  private startPromise: Promise<string> | undefined
  private closePromise: Promise<void> | undefined
  private readonly calls = new Map<string, PendingCall>()
  private readonly streams = new Set<NotificationStream>()

  constructor(options: LoopbackMcpOptions) {
    this.options = options
    this.token = randomBytes(32).toString('hex')
  }

  get url(): string {
    if (this.port === undefined)
      throw new Error('The MCP server is not listening.')
    return `http://127.0.0.1:${this.port}/mcp`
  }

  listen(): Promise<string> {
    if (this.closed)
      return Promise.reject(new Error('The MCP server is closed.'))
    if (this.startPromise !== undefined)
      return this.startPromise
    this.startPromise = this.start().catch((error) => {
      this.startPromise = undefined
      if (this.server !== undefined && !this.server.listening)
        this.server = undefined
      throw error
    })
    return this.startPromise
  }

  private async start(): Promise<string> {
    const server = createServer((request, response) => {
      void this.serve(request, response).catch(() => {
        respondJson(response, 500, errorResponse(null, -32603, 'Internal error'))
      })
    })
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    if (this.closed) {
      await closeServer(server)
      throw new Error('The MCP server is closed.')
    }
    const address = server.address()
    if (address === null || typeof address === 'string') {
      await closeServer(server)
      throw new Error('The MCP server did not expose a TCP port.')
    }
    this.port = address.port
    return this.url
  }

  // A queued or in-flight tool call that an abort must fail instead of leaving
  // the agent waiting.
  failAll(error: Error): void {
    const message = error.message || String(error)
    for (const call of [...this.calls.values()])
      call.fail(message)
    this.calls.clear()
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
      if (stream.response.writableEnded || stream.response.destroyed) {
        stream.close()
        continue
      }
      try {
        stream.response.write(payload)
        notified += 1
      }
      catch {
        stream.close()
      }
    }
    return notified
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined)
      return this.closePromise
    this.closed = true
    this.failAll(new Error('The MCP server closed.'))
    for (const stream of [...this.streams])
      stream.close()
    this.closePromise = (async () => {
      if (this.startPromise !== undefined) {
        try {
          await this.startPromise
        }
        catch {}
      }
      if (this.server !== undefined)
        await closeServer(this.server)
    })()
    return this.closePromise
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Transport-level DNS-rebinding and cross-site checks run before auth: a
    // web page must not even probe token validity through this server.
    const hostHeader = request.headers.host
    const originHeader = request.headers.origin
    if ((hostHeader !== undefined && hostHeader !== '' && !isLoopbackHostHeader(hostHeader, this.port))
      || !isLoopbackOrigin(originHeader)) {
      respondJson(response, 403, errorResponse(null, -32003, 'forbidden'))
      return
    }
    if (request.headers.authorization !== `Bearer ${this.token}`) {
      respondJson(response, 401, errorResponse(null, -32001, 'unauthorized'))
      return
    }
    if (this.closed) {
      respondJson(response, 503, errorResponse(null, -32000, 'The MCP server is closed.'))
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
    let body: string
    try {
      body = await readBody(request, MAX_BODY_BYTES, BODY_TIMEOUT_MS)
    }
    catch (error) {
      this.rejectBody(request, response, error)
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
    const batch = Array.isArray(parsed)
    const messages: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
    if (messages.length === 0) {
      respondJson(response, 400, errorResponse(null, -32600, 'Invalid Request'))
      return
    }

    const replies: unknown[] = []
    const calls: { id: JsonRpcId, params: unknown }[] = []
    for (const raw of messages) {
      const record = asRecord(raw)
      if (record === undefined) {
        replies.push(errorResponse(null, -32600, 'Invalid Request'))
        continue
      }
      const method = record.method
      const hasId = Object.hasOwn(record, 'id')
      const id = record.id
      if (typeof method !== 'string') {
        if (Object.hasOwn(record, 'result') || Object.hasOwn(record, 'error'))
          continue
        replies.push(errorResponse(hasId && isJsonRpcId(id) ? id : null, -32600, 'Invalid Request'))
        continue
      }
      if (!hasId) {
        // Notifications never get a response. Cancellation is the only one with
        // an effect on this server; initialized and other notifications are
        // accepted silently.
        if (method === 'notifications/cancelled')
          this.cancelPendingCall(record.params)
        continue
      }
      if (!isJsonRpcId(id)) {
        replies.push(errorResponse(null, -32600, 'Invalid Request'))
        continue
      }
      if (method === 'tools/call') {
        calls.push({ id, params: record.params })
        continue
      }
      replies.push(this.answer(id, method, record.params))
    }

    if (calls.length > 0) {
      // JSON-RPC batching was removed from later MCP protocol revisions. Keep
      // batched non-call requests working, and answer a batched tool call with
      // an explicit protocol error instead of a mixed JSON/SSE response.
      if (batch && messages.length > 1) {
        for (const call of calls)
          replies.push(errorResponse(call.id, -32600, 'tools/call is not supported in a batch request'))
        respondJson(response, 200, replies)
        return
      }
      this.serveToolCall(calls[0].id, calls[0].params, response)
      return
    }
    if (replies.length === 0) {
      response.writeHead(202)
      response.end()
      return
    }
    respondJson(response, 200, replyBody(replies, batch))
  }

  private rejectBody(request: IncomingMessage, response: ServerResponse, error: unknown): void {
    if (response.destroyed || response.writableEnded)
      return
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
    const status = code === 'BODY_TOO_LARGE' ? 413 : code === 'BODY_TIMEOUT' ? 408 : 400
    const message = status === 413 ? 'Request body too large.' : status === 408 ? 'Request body timed out.' : 'Request body read failed.'
    const incomplete = !request.destroyed && !request.readableEnded
    respondJson(response, status, errorResponse(null, -32000, message), incomplete ? { connection: 'close' } : undefined)
    if (!incomplete)
      return
    // When the request body is still arriving, Connection: close tells node to
    // close the connection cleanly once the error response flushes rather than
    // racing an immediate socket.destroy() against a TCP RST. Keep a bounded
    // fallback timer in case the peer stalls indefinitely, and clear it as soon
    // as the request or underlying socket closes.
    const socket = request.socket
    const drainTimer = setTimeout(() => socket.destroy(), BODY_TIMEOUT_MS)
    drainTimer.unref?.()
    const clearDrain = (): void => {
      clearTimeout(drainTimer)
      request.removeListener('end', clearDrain)
      request.removeListener('close', clearDrain)
      socket.removeListener('close', clearDrain)
    }
    request.once('end', clearDrain)
    request.once('close', clearDrain)
    socket.once('close', clearDrain)
  }

  private answer(id: JsonRpcId, method: string, params: unknown): unknown {
    try {
      switch (method) {
        case 'initialize': {
          const requested = asRecord(params)?.protocolVersion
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
          const listed = this.options.tools()
          this.options.onToolsListed?.(toolSignature(listed))
          return { jsonrpc: '2.0', id, result: { tools: listed.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) } }
        }
        default:
          return errorResponse(id, -32601, `Method not found: ${method}`)
      }
    }
    catch (error) {
      return errorResponse(id, -32603, errorMessage(error))
    }
  }

  private cancelPendingCall(params: unknown): void {
    const record = asRecord(params)
    const requestId = record?.requestId
    if (!isJsonRpcId(requestId))
      return
    for (const call of this.calls.values()) {
      if (call.requestId === requestId) {
        call.cancel()
        return
      }
    }
  }

  // tools/call answers on an SSE stream: progress notifications keep the agent
  // patient while DSH runs the call, then the result arrives on the same stream.
  private serveToolCall(id: JsonRpcId, params: unknown, response: ServerResponse): void {
    let listed: readonly McpToolSchema[]
    try {
      listed = this.options.tools()
    }
    catch (error) {
      respondJson(response, 200, errorResponse(id, -32603, errorMessage(error)))
      return
    }
    const request = asRecord(params)
    const name = typeof request?.name === 'string' ? request.name : ''
    if (name === '') {
      respondJson(response, 200, errorResponse(id, -32602, 'tools/call requires a tool name.'))
      return
    }
    if (!listed.some(tool => tool.name === name)) {
      respondJson(response, 200, errorResponse(id, -32602, `Unknown tool: ${name}`))
      return
    }
    let args: Record<string, unknown> = {}
    const rawArguments = request?.arguments
    if (rawArguments !== undefined && rawArguments !== null) {
      const parsedArguments = asRecord(rawArguments)
      if (parsedArguments === undefined) {
        respondJson(response, 200, errorResponse(id, -32602, 'tools/call arguments must be a JSON object.'))
        return
      }
      args = parsedArguments
    }

    const callId = `mcp-${randomUUID()}`
    const controller = new AbortController()
    const meta = asRecord(request?._meta)
    const rawProgressToken = meta?.progressToken
    const progressToken: string | number = typeof rawProgressToken === 'string' || typeof rawProgressToken === 'number'
      ? rawProgressToken
      : callId

    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'connection': 'keep-alive',
    })
    response.flushHeaders?.()

    let finished = false
    let progress = 0
    let timer: ReturnType<typeof setInterval> | undefined

    const send = (message: unknown): void => {
      if (finished || response.writableEnded || response.destroyed)
        return
      try {
        response.write(`data: ${JSON.stringify(message)}\n\n`)
      }
      catch {}
    }
    const end = (message?: unknown): void => {
      if (finished)
        return
      if (message !== undefined)
        send(message)
      finished = true
      if (timer !== undefined)
        clearInterval(timer)
      this.calls.delete(callId)
      try {
        response.end()
      }
      catch {}
    }
    const failCall = (message: string): void => {
      if (finished)
        return
      controller.abort(new Error(message))
      end({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: message }], isError: true } })
    }
    const abortCall = (reason: string): void => {
      if (finished)
        return
      controller.abort(new Error(reason))
      end()
    }

    this.calls.set(callId, {
      requestId: id,
      fail: failCall,
      cancel: () => abortCall('The tool call was cancelled.'),
    })
    response.on('close', () => {
      if (finished)
        return
      controller.abort(new Error('The MCP client disconnected.'))
      finished = true
      if (timer !== undefined)
        clearInterval(timer)
      this.calls.delete(callId)
    })

    const sendProgress = (): void => {
      if (finished)
        return
      progress += 1
      send({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progressToken, progress: progress * KEEPALIVE_MS, message: 'waiting for the tool result' },
      })
    }
    sendProgress()
    timer = setInterval(sendProgress, KEEPALIVE_MS)
    timer.unref?.()

    void (async () => {
      if (finished || response.destroyed) {
        abortCall('The MCP client disconnected.')
        return
      }
      try {
        const result = await this.options.onCall({
          name,
          arguments: args,
          callId,
          signal: controller.signal,
        })
        if (!finished)
          end({ jsonrpc: '2.0', id, result: { content: result.content, isError: result.isError === true } })
      }
      catch (error) {
        if (!finished)
          failCall(errorMessage(error))
      }
    })()
  }

  private serveStream(response: ServerResponse): void {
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
      },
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
    }, KEEPALIVE_MS)
    timer.unref?.()
    response.on('close', stream.close)
    this.streams.add(stream)
  }
}

function replyBody(replies: unknown[], batch: boolean): unknown {
  return batch ? replies : replies[0]
}
