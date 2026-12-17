import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { envForExecutable, redactDiagnostic, terminateChild } from '../utils/process'

export const MAX_LINE_CHARS = 64 * 1024 * 1024
const MAX_STDERR_LINES = 30
const EXIT_DRAIN_GRACE_MS = 250

/**
 * Line assembly adapted from DS Bot's lines.js. A single oversized line is
 * dropped without discarding the other lines in the same chunk, and without
 * closing the transport: tool output can legitimately contain a huge JSON
 * line while later (<limit) messages remain valid.
 */
export function lineSplitter(
  onLine: (line: string) => void,
  { maxLineChars = MAX_LINE_CHARS }: { maxLineChars?: number } = {},
): (chunk: string) => void {
  let pieces: string[] = []
  let pendingChars = 0
  let dropping = false
  return (chunk: string): void => {
    let start = 0
    let at = chunk.indexOf('\n', start)
    while (at !== -1) {
      const slice = chunk.slice(start, at)
      start = at + 1
      if (dropping) {
        dropping = false
        pieces = []
        pendingChars = 0
        at = chunk.indexOf('\n', start)
        continue
      }
      if (pendingChars + slice.length > maxLineChars) {
        pieces = []
        pendingChars = 0
        at = chunk.indexOf('\n', start)
        continue
      }
      pieces.push(slice)
      pendingChars += slice.length
      const line = pieces.join('').trim()
      pieces = []
      pendingChars = 0
      if (line !== '')
        onLine(line)
      at = chunk.indexOf('\n', start)
    }
    if (start < chunk.length) {
      if (dropping)
        return
      const tail = chunk.slice(start)
      if (pendingChars + tail.length > maxLineChars) {
        dropping = true
        pieces = []
        pendingChars = 0
        return
      }
      pieces.push(tail)
      pendingChars += tail.length
    }
  }
}

export interface JsonRpcMessage {
  jsonrpc?: string
  id?: string | number
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number, message?: string, data?: unknown }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

export interface JsonRpcTransportOptions {
  file: string
  args: readonly string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  /** Test-only override of the per-line size cap (default MAX_LINE_CHARS). */
  maxLineChars?: number
  onNotification?: (method: string, params: unknown) => void
  onRequest?: (id: string | number, method: string, params: unknown) => Promise<unknown> | unknown
  onMessage?: (message: Record<string, unknown>) => void
  onExit?: (error: Error) => void
}

/**
 * Bidirectional newline-delimited JSON / JSON-RPC 2.0 stdio transport over a child process.
 * Handles request correlation, server-initiated requests, stderr ring buffering, and clean teardown.
 */
export class JsonRpcTransport {
  private readonly child: ChildProcess
  private readonly pending = new Map<string, PendingRequest>()
  private readonly stderrLines: string[] = []
  private readonly options: JsonRpcTransportOptions
  private nextId = 1
  private readonly splitLine: (chunk: string) => void
  private closed = false
  private closePromise?: Promise<void>
  private exitDrainTimer?: ReturnType<typeof setTimeout>
  private streamsDestroyed = false

  constructor(options: JsonRpcTransportOptions) {
    this.options = options
    this.splitLine = lineSplitter(line => this.handleLine(line), { maxLineChars: options.maxLineChars ?? MAX_LINE_CHARS })
    this.child = spawn(options.file, [...options.args], {
      cwd: options.cwd,
      env: options.env ?? envForExecutable(options.file),
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    this.child.stdin?.on('error', () => {})

    this.child.stdout?.setEncoding('utf8')
    this.child.stdout?.on('data', (chunk: string) => this.feedStdout(String(chunk)))
    this.child.stdout?.on('end', () => this.flushStdout())
    this.child.stdout?.on('error', () => {})
    this.child.stderr?.setEncoding('utf8')
    this.child.stderr?.on('data', (chunk: string) => {
      for (const line of redactDiagnostic(String(chunk)).split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) {
          this.stderrLines.push(trimmed)
          if (this.stderrLines.length > MAX_STDERR_LINES)
            this.stderrLines.shift()
        }
      }
    })
    this.child.stderr?.on('error', () => {})

    this.child.once('error', (error) => {
      this.handleProcessEnded(null, null, error instanceof Error ? error : new Error(String(error)))
    })

    // `exit` may fire while a grandchild still holds stdout open, so `close`
    // may be far away (or never). Give stdout a short drain window, then fail
    // every waiter and destroy the pipes rather than leaving requests hanging.
    this.child.once('exit', (code, signal) => {
      if (this.closed || this.exitDrainTimer)
        return
      this.exitDrainTimer = setTimeout(() => {
        this.exitDrainTimer = undefined
        this.handleProcessEnded(code, signal)
      }, EXIT_DRAIN_GRACE_MS)
      this.exitDrainTimer.unref?.()
    })

    this.child.once('close', (code, signal) => {
      if (this.exitDrainTimer) {
        clearTimeout(this.exitDrainTimer)
        this.exitDrainTimer = undefined
      }
      this.handleProcessEnded(code, signal)
    })
  }

  get dead(): boolean {
    return this.closed
  }

  stderrTail(): string[] {
    return [...this.stderrLines]
  }

  sendRaw(payload: Record<string, unknown>): void {
    if (this.closed || !this.child.stdin || this.child.stdin.destroyed)
      throw new Error('CLI transport is closed.')
    this.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  notify(method: string, params?: unknown): void {
    this.sendRaw({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    })
  }

  request<T = unknown>(method: string, params?: unknown, opts: { timeoutMs?: number, signal?: AbortSignal } = {}): Promise<T> {
    if (this.closed)
      return Promise.reject(new Error('CLI transport is closed.'))

    const id = this.nextId++
    const key = String(id)
    const timeoutMs = opts.timeoutMs ?? 60_000

    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        const entry = this.pending.get(key)
        if (!entry)
          return
        this.pending.delete(key)
        if (entry.timer)
          clearTimeout(entry.timer)
        reject(new Error('Request aborted.'))
      }

      if (opts.signal?.aborted) {
        reject(new Error('Request aborted.'))
        return
      }
      opts.signal?.addEventListener('abort', onAbort, { once: true })

      const timer = timeoutMs > 0
        ? setTimeout(() => {
            const entry = this.pending.get(key)
            if (!entry)
              return
            this.pending.delete(key)
            opts.signal?.removeEventListener('abort', onAbort)
            reject(new Error(`RPC request "${method}" timed out after ${timeoutMs}ms.`))
          }, timeoutMs)
        : undefined
      timer?.unref?.()

      this.pending.set(key, {
        resolve: (value) => {
          opts.signal?.removeEventListener('abort', onAbort)
          resolve(value as T)
        },
        reject: (error) => {
          opts.signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
        timer,
      })

      try {
        this.sendRaw({
          jsonrpc: '2.0',
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        })
      }
      catch (error) {
        const entry = this.pending.get(key)
        if (entry) {
          this.pending.delete(key)
          if (entry.timer)
            clearTimeout(entry.timer)
          opts.signal?.removeEventListener('abort', onAbort)
        }
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  respond(id: string | number, result: unknown): void {
    if (this.closed)
      return
    try {
      this.sendRaw({ jsonrpc: '2.0', id, result })
    }
    catch {}
  }

  respondError(id: string | number, code: number, message: string): void {
    if (this.closed)
      return
    try {
      this.sendRaw({ jsonrpc: '2.0', id, error: { code, message } })
    }
    catch {}
  }

  async close(): Promise<void> {
    if (this.closePromise)
      return await this.closePromise
    this.closed = true
    if (this.exitDrainTimer) {
      clearTimeout(this.exitDrainTimer)
      this.exitDrainTimer = undefined
    }
    this.closePromise = (async () => {
      // Settle in-flight requests immediately; an intentional close is not the
      // CLI dying, so onExit is not reported (it is guarded by the prior flag).
      this.fail(new Error('CLI transport closed.'))
      try {
        this.child.stdin?.end()
      }
      catch {}
      try {
        await terminateChild(this.child)
      }
      catch {}
      this.destroyStreams()
    })()
    return await this.closePromise
  }

  private destroyStreams(): void {
    if (this.streamsDestroyed)
      return
    this.streamsDestroyed = true
    try {
      this.child.stdout?.removeAllListeners('data')
      this.child.stdout?.removeAllListeners('end')
      this.child.stderr?.removeAllListeners('data')
      this.child.stderr?.removeAllListeners('end')
    }
    catch {}
    try {
      this.child.stdin?.destroy()
    }
    catch {}
    try {
      this.child.stdout?.destroy()
    }
    catch {}
    try {
      this.child.stderr?.destroy()
    }
    catch {}
  }

  private handleProcessEnded(code: number | null, signal: NodeJS.Signals | null, error?: Error): void {
    if (this.closed)
      return
    if (this.exitDrainTimer) {
      clearTimeout(this.exitDrainTimer)
      this.exitDrainTimer = undefined
    }
    // stdout 'end' normally ran first; this also covers the exit-drain timer
    // firing while a grandchild still holds the pipe open.
    this.flushStdout()
    const detail = this.stderrLines.length > 0 ? `: ${this.stderrLines.slice(-3).join(' | ')}` : ''
    const reason = error ?? (code === 0
      ? new Error('CLI process exited.')
      : new Error(`CLI process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})${detail}`))
    try {
      this.fail(reason)
    }
    finally {
      this.destroyStreams()
    }
  }

  private feedStdout(chunk: string): void {
    if (this.closed)
      return
    this.splitLine(chunk)
  }

  private flushStdout(): void {
    if (this.closed)
      return
    // Same as DS Bot's lineSplitter: a final line printed without a trailing
    // newline still counts once the stream ends (or the process closes).
    this.feedStdout('\n')
  }

  private fail(error: Error): void {
    const wasClosed = this.closed
    this.closed = true
    if (this.exitDrainTimer) {
      clearTimeout(this.exitDrainTimer)
      this.exitDrainTimer = undefined
    }
    for (const [, entry] of this.pending) {
      if (entry.timer)
        clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    if (!wasClosed) {
      try {
        this.options.onExit?.(error)
      }
      catch {}
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    }
    catch {
      const clean = redactDiagnostic(line)
      if (clean) {
        this.stderrLines.push(clean)
        if (this.stderrLines.length > MAX_STDERR_LINES)
          this.stderrLines.shift()
      }
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return

    const record = parsed as Record<string, unknown>
    try {
      this.options.onMessage?.(record)
    }
    catch {}

    const msg = record as JsonRpcMessage
    // Response to our outbound request
    if (msg.id !== undefined && msg.method === undefined && ('result' in record || 'error' in record)) {
      const key = String(msg.id)
      const entry = this.pending.get(key)
      if (!entry)
        return
      this.pending.delete(key)
      if (entry.timer)
        clearTimeout(entry.timer)
      if (msg.error !== undefined && msg.error !== null) {
        const raw = msg.error as unknown
        const obj = raw !== null && typeof raw === 'object' ? raw as { message?: unknown, code?: unknown, data?: unknown } : undefined
        const err = new Error(typeof obj?.message === 'string' && obj.message ? obj.message : typeof raw === 'string' ? raw : 'JSON-RPC error') as Error & { code?: number, data?: unknown }
        if (typeof obj?.code === 'number')
          err.code = obj.code
        if (obj && 'data' in obj)
          err.data = obj.data
        entry.reject(err)
      }
      else {
        entry.resolve(msg.result)
      }
      return
    }

    // Incoming server-initiated request
    if (msg.id !== undefined && typeof msg.method === 'string') {
      const reqId = msg.id
      const method = msg.method
      const fail = (error: unknown): void => {
        const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'number'
          ? (error as { code: number }).code
          : -32603
        this.respondError(reqId, code, error instanceof Error ? error.message : String(error))
      }
      if (!this.options.onRequest) {
        this.respondError(reqId, -32601, `Method not handled: ${method}`)
        return
      }
      let answer: Promise<unknown> | unknown
      try {
        answer = this.options.onRequest(reqId, method, msg.params)
      }
      catch (error) {
        fail(error)
        return
      }
      Promise.resolve(answer)
        .then(result => this.respond(reqId, result ?? {}))
        .catch(fail)
      return
    }

    // Notification
    if (typeof msg.method === 'string') {
      try {
        this.options.onNotification?.(msg.method, msg.params)
      }
      catch {}
    }
  }
}
