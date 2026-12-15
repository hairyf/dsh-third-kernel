import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'

const STRIPPED_ENV_KEYS = new Set([
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ELECTRON_RUN_AS_NODE',
  'CLAUDECODE',
])

const STRIPPED_ENV_PREFIXES = ['DSH_', 'DEEPSEEK_']

const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1']

export function withLoopbackNoProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const existing = env.NO_PROXY ?? env.no_proxy ?? ''
  const parts = existing.split(',').map(part => part.trim()).filter(Boolean)
  const lower = new Set(parts.map(part => part.toLowerCase()))
  for (const host of LOOPBACK_NO_PROXY) {
    if (!lower.has(host))
      parts.push(host)
  }
  const merged = parts.join(',')
  env.NO_PROXY = merged
  env.no_proxy = merged
  return env
}

export function cleanEnv(extra?: Record<string, string | undefined>, options?: { keepApiKeys?: boolean }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined)
      continue
    const upper = key.toUpperCase()
    if (!options?.keepApiKeys && STRIPPED_ENV_KEYS.has(upper))
      continue
    if (STRIPPED_ENV_PREFIXES.some(prefix => upper.startsWith(prefix)))
      continue
    env[key] = value
  }
  withLoopbackNoProxy(env)
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined)
        delete env[key]
      else
        env[key] = value
    }
  }
  return env
}

/**
 * Build a sanitized environment for a specific executable. When spawning Node
 * (`process.execPath`) under an Electron host (`ELECTRON_RUN_AS_NODE=1`), keep
 * `ELECTRON_RUN_AS_NODE` so JS entrypoints (npm-cli.js, unwrapped vendor shims)
 * run as Node instead of launching a GUI Electron window.
 */
export function envForExecutable(file: string, extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env = cleanEnv(extra)
  if (file === process.execPath && process.env.ELECTRON_RUN_AS_NODE)
    env.ELECTRON_RUN_AS_NODE = process.env.ELECTRON_RUN_AS_NODE
  return env
}

export function redactDiagnostic(text: string, secrets: readonly string[] = []): string {
  let clean = stripVTControlCharacters(text)
  clean = clean.replace(/([?&](?:code|access_token|refresh_token|id_token|token)=)[^&\s]+/gi, '$1[redacted]')
  for (const secret of secrets) {
    if (secret.length > 0)
      clean = clean.replaceAll(secret, '[redacted]')
  }
  return clean
}

export async function terminateChild(child: ChildProcess, graceMs = 1500): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null)
    return
  const pid = child.pid
  if (!pid) {
    try {
      child.kill()
    }
    catch {}
    return
  }

  const closed = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    child.once('close', () => resolve())
  })

  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
      killer.once('error', () => {
        try {
          child.kill()
        }
        catch {}
        resolve()
      })
      killer.once('close', () => resolve())
    })
    await Promise.race([
      closed,
      new Promise<void>(resolve => setTimeout(resolve, graceMs)),
    ])
    return
  }

  try {
    process.kill(-pid, 'SIGTERM')
  }
  catch {
    try {
      child.kill('SIGTERM')
    }
    catch {}
  }

  const exited = await Promise.race([
    closed.then(() => true),
    new Promise<boolean>(resolve => setTimeout(resolve, graceMs, false)),
  ])
  if (!exited) {
    try {
      process.kill(-pid, 'SIGKILL')
    }
    catch {
      try {
        child.kill('SIGKILL')
      }
      catch {}
    }
    await Promise.race([
      closed,
      new Promise<void>(resolve => setTimeout(resolve, 1000)),
    ])
  }
}

export interface BoundedCommandOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  maxBytes?: number
  signal?: AbortSignal
  onLine?: (line: string) => void
}

export interface BoundedCommandResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
  spawnError?: string
}

export async function runBoundedCommand(
  file: string,
  args: readonly string[],
  options: BoundedCommandOptions = {},
): Promise<BoundedCommandResult> {
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxBytes = options.maxBytes ?? 256 * 1024
  const spawnOptions: SpawnOptions = {
    cwd: options.cwd,
    env: options.env ?? envForExecutable(file),
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }

  return await new Promise<BoundedCommandResult>((resolve) => {
    let settled = false
    let timedOut = false
    let aborted = false
    let spawnError: string | undefined
    let stdout = ''
    let stderr = ''
    let outBytes = 0
    let errBytes = 0
    let lineBuffer = ''

    let child: ChildProcess
    try {
      child = spawn(file, [...args], spawnOptions)
    }
    catch (error) {
      resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        spawnError: error instanceof Error ? error.message : String(error),
      })
      return
    }

    const flushLines = (chunk: string): void => {
      if (!options.onLine)
        return
      lineBuffer += chunk
      const parts = lineBuffer.split(/\r?\n/)
      lineBuffer = parts.pop() ?? ''
      for (const part of parts) {
        const clean = stripVTControlCharacters(part).trim()
        if (clean)
          options.onLine(clean)
      }
    }

    const stop = (): void => {
      void terminateChild(child)
    }

    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)
    timer.unref?.()

    const onAbort = (): void => {
      aborted = true
      stop()
    }
    if (options.signal?.aborted) {
      aborted = true
      stop()
    }
    else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      flushLines(chunk)
      const size = Buffer.byteLength(chunk)
      if (outBytes + size <= maxBytes) {
        stdout += chunk
        outBytes += size
      }
      else if (outBytes < maxBytes) {
        stdout += chunk.slice(0, maxBytes - outBytes)
        outBytes = maxBytes
      }
    })

    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      flushLines(chunk)
      const size = Buffer.byteLength(chunk)
      if (errBytes + size <= maxBytes) {
        stderr += chunk
        errBytes += size
      }
      else if (errBytes < maxBytes) {
        stderr += chunk.slice(0, maxBytes - errBytes)
        errBytes = maxBytes
      }
    })

    child.once('error', (error) => {
      spawnError = error.message
    })

    child.once('close', (code, signal) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (options.onLine && lineBuffer.trim())
        options.onLine(stripVTControlCharacters(lineBuffer).trim())
      resolve({
        code,
        signal,
        stdout: stripVTControlCharacters(stdout),
        stderr: stripVTControlCharacters(stderr),
        timedOut,
        aborted,
        ...(spawnError ? { spawnError } : {}),
      })
    })
  })
}
