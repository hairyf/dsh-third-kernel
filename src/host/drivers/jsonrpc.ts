import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { envForExecutable, redactDiagnostic, terminateChild } from '../utils/process'

const MAX_LINE_LENGTH = 32 * 1024 * 1024
const MAX_STDERR_LINES = 30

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
  private stdoutBuf = ''
  private closed = false
  private closePromise?: Promise<void>

  constructor(options: JsonRpcTransportOptions) {
    this.options = options
    this.child = spawn(options.file, [...options.args], {
      cwd: options.cwd,
      env: options.env ?? envForExecutable(options.file),
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    this.child.stdin?.on('error', () => {})

    this.child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      this.stdoutBuf += chunk
      if (this.stdoutBuf.length > MAX_LINE_LENGTH) {
        this.fail(new Error('CLI stdout line exceeded 32 MiB limit.'))
        return
      }
      let idx = this.stdoutBuf.indexOf('\n')
      while (idx !== -1) {
        const line = this.stdoutBuf.slice(0, idx).trim()
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1)
        if (line.length > 0)
          this.handleLine(line)
        idx = this.stdoutBuf.indexOf('\n')
      }
    })

    this.child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      for (const line of redactDiagnostic(chunk).split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) {
          this.stderrLines.push(trimmed)
          if (this.stderrLines.length > MAX_STDERR_LINES)
            this.stderrLines.shift()
        }
      }
    })

    this.child.once('error', (error) => {
      this.fail(error instanceof Error ? error : new Error(String(error)))
    })

    this.child.once('close', (code, signal) => {
      const detail = this.stderrLines.length > 0 ? `: ${this.stderrLines.slice(-3).join(' | ')}` : ''
      const reason = code === 0
        ? new Error('CLI process exited.')
        : new Error(`CLI process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})${detail}`)
      this.fail(reason)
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
    this.closePromise = (async () => {
      try {
        this.child.stdin?.end()
      }
      catch {}
      await terminateChild(this.child)
      this.fail(new Error('CLI transport closed.'))
    })()
    return await this.closePromise
  }

  private fail(error: Error): void {
    const wasClosed = this.closed
    this.closed = true
    for (const [, entry] of this.pending) {
      if (entry.timer)
        clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    if (!wasClosed)
      this.options.onExit?.(error)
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
    this.options.onMessage?.(record)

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
      if (msg.error) {
        const err = new Error(msg.error.message || 'JSON-RPC error') as Error & { code?: number, data?: unknown }
        err.code = msg.error.code
        err.data = msg.error.data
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
      if (!this.options.onRequest) {
        this.respondError(reqId, -32601, `Method not handled: ${method}`)
        return
      }
      Promise.resolve(this.options.onRequest(reqId, method, msg.params))
        .then(result => this.respond(reqId, result ?? {}))
        .catch((error) => {
          const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : -32000
          this.respondError(reqId, code, error instanceof Error ? error.message : String(error))
        })
      return
    }

    // Notification
    if (typeof msg.method === 'string')
      this.options.onNotification?.(msg.method, msg.params)
  }
}
