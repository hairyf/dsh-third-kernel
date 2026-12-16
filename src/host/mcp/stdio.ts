import process from 'node:process'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const positional = args.filter(arg => !arg.startsWith('--'))
const url = process.env.THIRD_KERNEL_MCP_URL || positional[0] || ''
const token = process.env.THIRD_KERNEL_MCP_TOKEN || positional[1] || ''

if (!url || !token) {
  process.stderr.write('MCP stdio bridge requires THIRD_KERNEL_MCP_URL and THIRD_KERNEL_MCP_TOKEN.\n')
  process.exit(1)
}

const shutdown = new AbortController()
let exiting = false

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function sendError(id: unknown, message: string): void {
  if (typeof id === 'string' || typeof id === 'number')
    send({ jsonrpc: '2.0', id, error: { code: -32603, message } })
}

function forwardPayload(text: string, id: unknown): void {
  const trimmed = text.trim()
  if (!trimmed)
    return
  try {
    send(JSON.parse(trimmed) as unknown)
  }
  catch {
    sendError(id, 'Invalid MCP JSON response')
  }
}

async function forward(raw: string): Promise<void> {
  if (shutdown.signal.aborted)
    return
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  }
  catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  const id = parsed?.id
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: raw,
      signal: shutdown.signal,
    })
  }
  catch (error) {
    if (!shutdown.signal.aborted)
      sendError(id, error instanceof Error ? error.message : String(error))
    return
  }
  if (response.status === 202 || response.status === 204) {
    await response.body?.cancel().catch(() => {})
    return
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).trim()
    sendError(id, detail || `MCP HTTP ${response.status}`)
    return
  }
  const text = await response.text()
  forwardPayload(text, id)
}

function exit(): void {
  if (exiting)
    return
  exiting = true
  shutdown.abort()
  process.exit(0)
}

process.on('SIGTERM', exit)
process.on('SIGINT', exit)

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed)
    void forward(trimmed)
})
lines.on('close', () => {
  setTimeout(exit, 2000).unref()
})
