import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { delimiter } from 'node:path'
import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'

// DS Bot's local-agent env boundary: the CLI signs in by itself, so host API
// keys and other backends' variables must neither shadow that login nor leak
// into the child. `ELECTRON_RUN_AS_NODE` is special: cleanEnv strips it, and
// envForExecutable restores it only when the child is our own Node runtime.
const STRIPPED_ENV_KEYS = new Set([
  'ACP_BACKEND',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'XAI_API_KEY',
  'ELECTRON_RUN_AS_NODE',
  'CLAUDECODE',
])

const STRIPPED_ENV_PREFIXES = ['DSH_', 'DEEPSEEK_', 'DS_BOT_', 'ANTIGRAVITY_', 'AGY_']

// DSH's scrubbedParentEnv() drops names matching /KEY|PASSWORD|SECRET|TOKEN/i,
// which strips GIT_CONFIG_KEY_n while leaving GIT_CONFIG_COUNT and
// GIT_CONFIG_VALUE_n. Git then exits 128 ("missing config key") for every
// command. Drop the whole inherited command-line Git config group; keep
// GIT_CONFIG_GLOBAL / GIT_CONFIG_SYSTEM, which are files, not injections.
const INJECTED_GIT_CONFIG_ENV_RE = /^GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)$/i

export function isInjectedGitConfigEnvKey(key: string): boolean {
  return INJECTED_GIT_CONFIG_ENV_RE.test(String(key ?? ''))
}

export function isDroppedEnvKey(key: string): boolean {
  const upper = String(key ?? '').toUpperCase()
  return isInjectedGitConfigEnvKey(upper)
    || STRIPPED_ENV_KEYS.has(upper)
    || STRIPPED_ENV_PREFIXES.some(prefix => upper.startsWith(prefix))
}

/** Same contract as DS Bot's setCaseInsensitiveEnv: Windows has one PATH, one NO_PROXY. */
export function setCaseInsensitiveEnv(env: NodeJS.ProcessEnv, name: string, value: string | undefined): void {
  const upper = name.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key !== name && key.toUpperCase() === upper)
      delete env[key]
  }
  if (value === undefined)
    delete env[name]
  else
    env[name] = value
}

const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1', '[::1]']

function mergeLoopbackEntries(rawValue: string | undefined): string {
  // Only the exact literal `*` (before trimming or splitting) means global
  // bypass in curl; ' * ', '*,*' and '*,' are not global wildcards. Rewriting
  // a standalone '*' into '*,127.0.0.1,...' would silently re-enable proxying
  // for every host the user excluded, so it survives untouched.
  if (rawValue === '*')
    return '*'
  const values: string[] = []
  if (typeof rawValue === 'string') {
    for (const entry of rawValue.split(',')) {
      const trimmed = entry.trim()
      if (trimmed !== '' && !values.some(seen => seen.toLowerCase() === trimmed.toLowerCase()))
        values.push(trimmed)
    }
  }
  for (const entry of LOOPBACK_NO_PROXY) {
    if (!values.some(seen => seen.toLowerCase() === entry))
      values.push(entry)
  }
  return values.join(',')
}

/**
 * Merge loopback exclusions into a copy of `env`.
 *
 * POSIX children get both canonical spellings because curl honors only the
 * lowercase form while other readers honor only uppercase. Windows has one
 * case-insensitive environment block: a narrow `no_proxy` and a global
 * `NO_PROXY=*` in the same block would let an unpredictable sorted merge pick
 * one for both, so every casing is folded into exactly one `NO_PROXY`.
 */
export function withLoopbackNoProxy(env: NodeJS.ProcessEnv, { platform = process.platform }: { platform?: NodeJS.Platform } = {}): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  const nonEmpty = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)
  let upperRaw: string | undefined
  let lowerRaw: string | undefined
  let oddRaw: string | undefined
  for (const key of Object.keys(next)) {
    if (key.toUpperCase() !== 'NO_PROXY')
      continue
    const value = next[key]
    delete next[key]
    if (key === 'NO_PROXY')
      upperRaw = value
    else if (key === 'no_proxy')
      lowerRaw = value
    else if (oddRaw === undefined && nonEmpty(value) !== undefined)
      oddRaw = value
  }
  const upper = nonEmpty(upperRaw)
  const lower = nonEmpty(lowerRaw)
  const odd = nonEmpty(oddRaw)
  if (platform === 'win32') {
    const base = lower ?? upper ?? odd
    next.NO_PROXY = mergeLoopbackEntries(base)
    return next
  }
  // Keep each canonical spelling's own non-empty exclusion list when both are
  // set, so an overridden uppercase NO_PROXY is never promoted into lowercase
  // no_proxy (which curl prefers) and vice versa.
  const baseUpper = upper ?? lower ?? odd
  const baseLower = lower ?? upper ?? odd
  next.NO_PROXY = mergeLoopbackEntries(baseUpper)
  next.no_proxy = mergeLoopbackEntries(baseLower)
  return next
}

export interface CleanEnvOptions {
  /** Test/embedding escape hatch kept from the original helper. */
  keepApiKeys?: boolean
  /**
   * Discovery search dirs (PATH first, then login-shell/npm/homebrew dirs).
   * DS Bot's cleanEnv exports the same list as the child's PATH so a CLI found
   * outside a sparse desktop PATH can still find its interpreter and tools.
   */
  pathDirs?: readonly string[]
}

export function cleanEnv(extra?: Record<string, string | undefined>, options?: CleanEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined)
      continue
    const upper = key.toUpperCase()
    if (isInjectedGitConfigEnvKey(upper))
      continue
    if (!options?.keepApiKeys && STRIPPED_ENV_KEYS.has(upper))
      continue
    if (STRIPPED_ENV_PREFIXES.some(prefix => upper.startsWith(prefix)))
      continue
    env[key] = value
  }
  if (options?.pathDirs && options.pathDirs.length > 0) {
    const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
    setCaseInsensitiveEnv(env, pathKey, options.pathDirs.join(delimiter))
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra))
      setCaseInsensitiveEnv(env, key, value)
  }
  // Loopback merge comes last: a caller-supplied NO_PROXY (proxyEnv) must be
  // merged rather than allowed to wipe the loopback entries cleanEnv adds.
  return withLoopbackNoProxy(env)
}

/** Merge caller overrides case-insensitively (Windows Path/PATH, https_proxy/HTTPS_PROXY). */
export function withEnvOverrides(env: NodeJS.ProcessEnv, extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  if (!extra)
    return env
  const next: NodeJS.ProcessEnv = { ...env }
  for (const [key, value] of Object.entries(extra))
    setCaseInsensitiveEnv(next, key, value)
  return next
}

/** Background probes must not trigger mise's auto-install/network metadata fetch. */
export function withProbeEnv(env: NodeJS.ProcessEnv = cleanEnv()): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  const existingKey = Object.keys(next).find(key => key.toUpperCase() === 'MISE_OFFLINE' && next[key] !== undefined)
  if (existingKey === undefined || String(next[existingKey] ?? '').trim() === '')
    setCaseInsensitiveEnv(next, existingKey ?? 'MISE_OFFLINE', '1')
  return next
}

export function probeEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return withProbeEnv(cleanEnv(extra))
}

/**
 * Build a sanitized environment for a specific executable. When spawning Node
 * (`process.execPath`) under an Electron host (`ELECTRON_RUN_AS_NODE=1`), keep
 * `ELECTRON_RUN_AS_NODE` so JS entrypoints (npm-cli.js, unwrapped vendor shims)
 * run as Node instead of launching a GUI Electron window.
 */
export function envForExecutable(
  file: string,
  extra?: Record<string, string | undefined>,
  options?: { pathDirs?: readonly string[] },
): NodeJS.ProcessEnv {
  const env = cleanEnv(extra, options)
  if (file === process.execPath && process.env.ELECTRON_RUN_AS_NODE)
    env.ELECTRON_RUN_AS_NODE = process.env.ELECTRON_RUN_AS_NODE
  return env
}

export function redactDiagnostic(text: string, secrets: readonly string[] = []): string {
  let clean = stripVTControlCharacters(text)
  clean = clean.replace(/(https?:\/\/)[^/\s?#@]+@/gi, '$1[redacted]@')
  clean = clean.replace(/([?&#](?:code|access_token|refresh_token|id_token|token|auth_code|authorization_code)=)[^&#\s]+/gi, '$1[redacted]')
  for (const secret of secrets) {
    if (secret.length > 0)
      clean = clean.replaceAll(secret, '[redacted]')
  }
  return clean
}

function isChildAlive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null
}

/** Whether ANY process of the detached child's POSIX process group still lives. */
export function processGroupAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1)
    return false
  try {
    process.kill(-pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === 'EPERM'
  }
}

export function signalProcessGroup(pid: number, signal: NodeJS.Signals): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1)
    return false
  try {
    process.kill(-pid, signal)
    return true
  }
  catch {
    return false
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitForChildClosed(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  while (true) {
    if (!isChildAlive(child))
      return true
    const remaining = deadline - Date.now()
    if (remaining <= 0)
      return false
    await delay(Math.min(25, remaining))
  }
}

async function waitForTargetGone(child: ChildProcess, pid: number | undefined, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  const gone = (): boolean => !isChildAlive(child) && (pid === undefined || !processGroupAlive(pid))
  while (true) {
    if (gone())
      return true
    const remaining = deadline - Date.now()
    if (remaining <= 0)
      return gone()
    await delay(Math.min(25, remaining))
  }
}

/**
 * Stop a child and its tree/process group. On Windows `taskkill /T /F` runs
 * first (child.kill only kills the leader; descendants are orphaned), falling
 * back to child.kill when taskkill fails. On POSIX a detached child is a
 * process group: SIGTERM the group, and keep the SIGKILL escalation armed
 * while the group still has live members even if the leader already exited.
 */
export async function terminateChild(child: ChildProcess, graceMs = 1500): Promise<void> {
  const pid = child.pid
  if (!pid) {
    try {
      child.kill()
    }
    catch {}
    return
  }

  if (process.platform === 'win32') {
    if (!isChildAlive(child))
      return
    await new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled)
          return
        settled = true
        resolve()
      }
      const fallback = (): void => {
        if (isChildAlive(child)) {
          try {
            child.kill()
          }
          catch {}
        }
        done()
      }
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
        killer.once('error', fallback)
        killer.once('close', (code) => {
          if (code !== 0)
            fallback()
          else
            done()
        })
      }
      catch {
        fallback()
      }
    })
    await waitForChildClosed(child, graceMs)
    return
  }

  const groupMode = pid > 1
  const targetGone = (): boolean => !isChildAlive(child) && (!groupMode || !processGroupAlive(pid))
  if (targetGone())
    return

  let signalled = false
  if (groupMode)
    signalled = signalProcessGroup(pid, 'SIGTERM')
  if (!signalled && isChildAlive(child)) {
    try {
      child.kill('SIGTERM')
    }
    catch {}
  }

  if (await waitForTargetGone(child, groupMode ? pid : undefined, graceMs))
    return

  if (groupMode && processGroupAlive(pid))
    signalProcessGroup(pid, 'SIGKILL')
  if (isChildAlive(child)) {
    try {
      child.kill('SIGKILL')
    }
    catch {}
  }
  await waitForTargetGone(child, groupMode ? pid : undefined, 1000)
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
  overflowed: boolean
  spawnError?: string
}

const PROBE_FORCE_KILL_AFTER_MS = 1000
const POST_KILL_CLOSE_MS = 250

export async function runBoundedCommand(
  file: string,
  args: readonly string[],
  options: BoundedCommandOptions = {},
): Promise<BoundedCommandResult> {
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxBytes = options.maxBytes ?? 256 * 1024
  if (options.signal?.aborted) {
    return {
      code: null,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: true,
      overflowed: false,
    }
  }

  const spawnOptions: SpawnOptions = {
    cwd: options.cwd,
    env: options.env ?? envForExecutable(file),
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }

  return await new Promise<BoundedCommandResult>((resolve) => {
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
        overflowed: false,
        spawnError: error instanceof Error ? error.message : String(error),
      })
      return
    }

    let settled = false
    let timedOut = false
    let aborted = false
    let overflowed = false
    let spawnError: string | undefined
    let killing = false
    let stdout = ''
    let stderr = ''
    let outBytes = 0
    let errBytes = 0
    let lineBuffer = ''
    let timeoutTimer: NodeJS.Timeout | undefined
    let forceKillTimer: NodeJS.Timeout | undefined
    let postKillTimer: NodeJS.Timeout | undefined

    function cleanupTimers(): void {
      if (timeoutTimer)
        clearTimeout(timeoutTimer)
      if (forceKillTimer)
        clearTimeout(forceKillTimer)
      if (postKillTimer)
        clearTimeout(postKillTimer)
      timeoutTimer = undefined
      forceKillTimer = undefined
      postKillTimer = undefined
      options.signal?.removeEventListener('abort', onAbort)
    }

    function flushLineBuffer(): void {
      if (options.onLine && lineBuffer.trim())
        options.onLine(stripVTControlCharacters(lineBuffer).trim())
      lineBuffer = ''
    }

    function finish(code: number | null = null, signal: NodeJS.Signals | null = null): void {
      if (settled)
        return
      settled = true
      cleanupTimers()
      flushLineBuffer()
      resolve({
        code,
        signal,
        stdout: stripVTControlCharacters(stdout),
        stderr: stripVTControlCharacters(stderr),
        timedOut,
        aborted,
        overflowed,
        ...(spawnError ? { spawnError } : {}),
      })
    }

    function schedulePostKillClose(): void {
      if (postKillTimer)
        clearTimeout(postKillTimer)
      postKillTimer = setTimeout(() => {
        try {
          child.stdout?.destroy()
          child.stderr?.destroy()
        }
        catch {}
        finish(child.exitCode ?? null, child.signalCode ?? 'SIGKILL')
      }, POST_KILL_CLOSE_MS)
      postKillTimer.unref?.()
    }

    function beginKill(): void {
      if (killing || settled)
        return
      killing = true
      if (timeoutTimer)
        clearTimeout(timeoutTimer)
      if (process.platform === 'win32') {
        void terminateChild(child).catch(() => {})
        schedulePostKillClose()
        return
      }
      const pid = child.pid
      let signalled = false
      if (pid !== undefined && pid > 1)
        signalled = signalProcessGroup(pid, 'SIGTERM')
      if (!signalled && isChildAlive(child)) {
        try {
          child.kill('SIGTERM')
        }
        catch {}
      }
      forceKillTimer = setTimeout(() => {
        if (settled)
          return
        if (pid !== undefined && pid > 1 && processGroupAlive(pid))
          signalProcessGroup(pid, 'SIGKILL')
        if (isChildAlive(child)) {
          try {
            child.kill('SIGKILL')
          }
          catch {}
        }
        schedulePostKillClose()
      }, PROBE_FORCE_KILL_AFTER_MS)
      forceKillTimer.unref?.()
    }

    function onAbort(): void {
      if (killing || settled)
        return
      aborted = true
      beginKill()
    }

    function appendLineChunk(chunk: string): void {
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

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (settled || overflowed || killing)
        return
      const size = Buffer.byteLength(chunk)
      if (outBytes + size > maxBytes) {
        overflowed = true
        beginKill()
        return
      }
      outBytes += size
      stdout += chunk
      appendLineChunk(chunk)
    })

    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (settled || overflowed || killing)
        return
      const size = Buffer.byteLength(chunk)
      if (errBytes + size > maxBytes) {
        overflowed = true
        beginKill()
        return
      }
      errBytes += size
      stderr += chunk
      appendLineChunk(chunk)
    })

    child.once('error', (error) => {
      spawnError = error.message
      finish(null, null)
    })

    child.once('close', (code, signal) => {
      // Keep the group cleanup promise: a leader can close while descendants
      // in its process group still live (e.g. MCP children).
      if (killing && process.platform !== 'win32' && child.pid !== undefined && processGroupAlive(child.pid))
        signalProcessGroup(child.pid, 'SIGKILL')
      finish(code, signal)
    })

    timeoutTimer = setTimeout(() => {
      if (killing || settled)
        return
      timedOut = true
      beginKill()
    }, Math.max(0, timeoutMs))
    timeoutTimer.unref?.()

    if (options.signal?.aborted) {
      aborted = true
      beginKill()
    }
    else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }
  })
}
