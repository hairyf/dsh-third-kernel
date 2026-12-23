// Bridges a local agent's stdio MCP transport to the plugin's loopback
// Streamable HTTP MCP server. Keep zero relative imports so packaged builds can
// copy this single file out of app.asar and run it as a standalone entry.
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const noNotificationStream = args.includes('--no-notification-stream')
const positional = args.filter(arg => arg !== '--no-notification-stream')
const url = process.env.THIRD_KERNEL_MCP_URL || positional[0] || ''
const token = process.env.THIRD_KERNEL_MCP_TOKEN || positional[1] || ''

if (!url || !token) {
  process.stderr.write('MCP stdio bridge requires THIRD_KERNEL_MCP_URL and THIRD_KERNEL_MCP_TOKEN.\n')
  process.exit(1)
}

// Only the exact loopback endpoint produced by LoopbackMcp may receive the
// session bearer and tool arguments. Never follow redirects from that endpoint.
if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/mcp$/u.test(url) || !URL.canParse(url)) {
  process.stderr.write('Invalid loopback MCP endpoint.\n')
  process.exit(1)
}

const STDIN_CLOSE_GRACE_MS = 2_000
const clientId = randomUUID()

let sessionId: string | undefined
const inFlight = new Set<Promise<void>>()
const shutdown = new AbortController()
let exiting = false
let graceTimer: ReturnType<typeof setTimeout> | undefined
let notificationStreamStarted = false

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function sendError(id: unknown, code: number, message: string): void {
  if (id !== undefined)
    send({ jsonrpc: '2.0', id, error: { code, message } })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isReply(message: unknown, id: unknown): boolean {
  return isRecord(message) && message.id === id && !Object.hasOwn(message, 'method')
    && Object.hasOwn(message, 'result') !== Object.hasOwn(message, 'error')
}

function startNotificationStream(): void {
  if (notificationStreamStarted || noNotificationStream || shutdown.signal.aborted)
    return
  notificationStreamStarted = true
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: 'text/event-stream',
  }
  if (sessionId !== undefined)
    headers['mcp-session-id'] = sessionId
  void fetch(url, { method: 'GET', headers, redirect: 'error', signal: shutdown.signal })
    .then(async (response) => {
      if (!response.ok || response.body === null)
        return
      const contentType = response.headers.get('content-type') ?? ''
      if (!contentType.includes('text/event-stream')) {
        await response.body.cancel().catch(() => {})
        return
      }
      await readSse(response.body, (message) => {
        if (!shutdown.signal.aborted && isRecord(message) && typeof message.method === 'string' && !Object.hasOwn(message, 'id'))
          send(message)
      })
    })
    .catch(() => {})
}

function parseSseEvent(block: string, onJson: (message: unknown) => void): void {
  const dataLines: string[] = []
  for (const line of block.split(/\r?\n/u)) {
    if (line.startsWith('data:'))
      dataLines.push(line.slice(5).replace(/^ /u, ''))
  }
  const payload = dataLines.join('\n').trim()
  if (payload === '' || payload === '[DONE]')
    return
  try {
    onJson(JSON.parse(payload))
  }
  catch {}
}

async function readSse(body: ReadableStream<Uint8Array>, onJson: (message: unknown) => void): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      buffer += decoder.decode(value, { stream: true })
      for (;;) {
        const match = /\r?\n\r?\n/u.exec(buffer)
        if (match === null)
          break
        parseSseEvent(buffer.slice(0, match.index), onJson)
        buffer = buffer.slice(match.index + match[0].length)
      }
    }
    buffer += decoder.decode()
    if (buffer.trim() !== '')
      parseSseEvent(buffer, onJson)
  }
  finally {
    reader.releaseLock?.()
  }
}

async function forward(raw: string): Promise<void> {
  if (shutdown.signal.aborted)
    return
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  }
  catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  const requestId = isRecord(parsed) ? parsed.id : undefined
  const hasId = requestId !== undefined
  const headers: Record<string, string> = {
    'authorization': `Bearer ${token}`,
    'x-third-kernel-client': clientId,
    'content-type': 'application/json',
    'accept': 'application/json, text/event-stream',
  }
  if (sessionId !== undefined)
    headers['mcp-session-id'] = sessionId

  const reqAbort = new AbortController()
  const signal = AbortSignal.any([shutdown.signal, reqAbort.signal])
  let response: Response
  try {
    response = await fetch(url, { method: 'POST', headers, body: raw, redirect: 'error', signal })
  }
  catch (error) {
    if (signal.aborted)
      return
    sendError(hasId ? requestId : undefined, -32603, error instanceof Error ? error.message : String(error))
    return
  }
  const nextSession = response.headers.get('mcp-session-id')
  if (nextSession)
    sessionId = nextSession

  if (response.status === 202 || response.status === 204) {
    await response.body?.cancel().catch(() => {})
    if (hasId && !signal.aborted)
      sendError(requestId, -32603, 'MCP HTTP response did not contain a result')
    return
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).trim()
    if (signal.aborted)
      return
    sendError(hasId ? requestId : undefined, -32603, detail || `MCP HTTP ${response.status}`)
    return
  }

  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('text/event-stream') && response.body !== null) {
    let responded = false
    try {
      await readSse(response.body, (message) => {
        if (responded || signal.aborted)
          return
        if (hasId && isReply(message, requestId)) {
          responded = true
          send(message)
          // One POST carries one reply. Ignore later frames even if the HTTP
          // peer keeps the stream open or sends another event in this chunk.
          reqAbort.abort()
        }
        else if (isRecord(message) && typeof message.method === 'string' && !Object.hasOwn(message, 'id')) {
          send(message)
        }
      })
    }
    catch (error) {
      if (signal.aborted || responded)
        return
      sendError(hasId ? requestId : undefined, -32603, error instanceof Error ? error.message : String(error))
      return
    }
    if (hasId && !responded && !signal.aborted)
      sendError(requestId, -32603, 'MCP stream ended without a response')
    return
  }

  let text: string
  try {
    text = (await response.text()).trim()
  }
  catch (error) {
    if (signal.aborted)
      return
    sendError(hasId ? requestId : undefined, -32603, error instanceof Error ? error.message : String(error))
    return
  }
  if (text === '') {
    if (hasId)
      sendError(requestId, -32603, 'Empty MCP HTTP response')
    return
  }
  try {
    const data = JSON.parse(text) as unknown
    if (hasId && !isReply(data, requestId)) {
      sendError(requestId, -32603, 'Invalid or mismatched MCP JSON response')
      return
    }
    if (Array.isArray(data)) {
      for (const item of data)
        send(item)
    }
    else {
      send(data)
      // Codex refreshes cached tools by cold-resuming when no notification
      // stream is open, so it passes --no-notification-stream.
      if (!noNotificationStream && isRecord(parsed) && parsed.method === 'initialize'
        && isRecord(data) && isRecord(data.result) && isRecord(data.result.capabilities)
        && isRecord(data.result.capabilities.tools) && data.result.capabilities.tools.listChanged === true) {
        startNotificationStream()
      }
    }
  }
  catch {
    if (hasId)
      sendError(requestId, -32603, 'Invalid MCP JSON response')
  }
}

function finishExit(): void {
  if (graceTimer !== undefined) {
    clearTimeout(graceTimer)
    graceTimer = undefined
  }
  process.exit(0)
}

function abortAndExit(): void {
  if (exiting)
    return
  exiting = true
  if (graceTimer !== undefined) {
    clearTimeout(graceTimer)
    graceTimer = undefined
  }
  shutdown.abort()
  void Promise.allSettled(inFlight).finally(finishExit)
}

process.on('SIGTERM', abortAndExit)
process.on('SIGINT', abortAndExit)

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed === '')
    return
  const task = forward(trimmed).finally(() => {
    inFlight.delete(task)
  })
  inFlight.add(task)
})
lines.on('close', () => {
  if (exiting)
    return
  if (inFlight.size === 0) {
    abortAndExit()
    return
  }
  // A progress event belongs to an active tool, not the optional GET stream.
  // Give these calls the same bounded drain period as calls without progress.
  graceTimer = setTimeout(abortAndExit, STDIN_CLOSE_GRACE_MS)
  graceTimer.unref?.()
  void Promise.allSettled(inFlight).then(() => {
    if (!exiting)
      abortAndExit()
  })
})
