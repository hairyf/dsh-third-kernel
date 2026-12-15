import type { ChildProcess } from 'node:child_process'
import type { AuthRequest, KernelId, KernelLoginJobView, LoginMethod, LoginState } from '../../shared/types'
import type { KernelDiscovery, ResolvedExecutable } from '../discovery'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'
import { openUrlInBrowser } from '../utils/browser'
import { envForExecutable, runBoundedCommand, terminateChild, withLoopbackNoProxy } from '../utils/process'
import { proxyEnv } from '../utils/proxy'
import { allowCodexChatGptLogin, codexConfigPath } from './codex-config'

function loginFailure(output: string): string {
  const message = stripVTControlCharacters(output)
  if (/ChatGPT login is disabled/i.test(message))
    return 'auth-chatgpt-disabled'
  if (/certificate|invalid peer|tls handshake/i.test(message))
    return 'auth-tls'
  if (/device code request failed with status 403\b/i.test(message))
    return 'auth-device-blocked'
  if (/\b(?:403|forbidden|unauthorized|401)\b|device.*disabled/i.test(message))
    return 'auth-denied'
  if (/\b429\b|too many requests/i.test(message))
    return 'auth-limit'
  if (/timed? out|dns|connect|proxy|network|sending request|fetch failed|ECONN|ENOTFOUND/i.test(message))
    return 'auth-network'
  if (/config\.toml|configuration|invalid config/i.test(message))
    return 'auth-config'
  return 'auth-failed'
}

const LOGIN_TIMEOUT_MS = 15 * 60_000
const MAX_OUTPUT_BYTES = 64 * 1024
const CODEX_DEVICE_URL = 'https://auth.openai.com/codex/device'

const SIGN_IN_HOSTS: Readonly<Record<'claude' | 'agy', readonly string[]>> = {
  claude: ['claude.ai', 'claude.com', 'console.anthropic.com', 'platform.claude.com'],
  agy: ['accounts.google.com', 'antigravity.google'],
}

interface ParsedChallenge {
  readonly url: string
  readonly code?: string
}

interface LoginFlowSpec {
  readonly method: LoginMethod
  readonly args: readonly string[]
  readonly stdinMode: 'ignore' | 'pipe'
  readonly parseChallenge: (output: string) => ParsedChallenge | null | undefined
  /** Open the validated sign-in URL automatically instead of requiring the "open page" link. */
  readonly autoOpenBrowser?: boolean
}

function parseCodexDeviceChallenge(output: string): ParsedChallenge | null | undefined {
  const text = stripVTControlCharacters(output)
  const urlMatch = /Open this link in your browser[^\n]*\n[ \t]+(\S+)[ \t]*\r?\n/.exec(text)
    ?? /(https:\/\/auth\.openai\.com\/codex\/device)\b/.exec(text)
  const codeMatch = /Enter this one-time code[^\n]*\n[ \t]+(\S+)[ \t]*\r?\n/.exec(text)
    ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(text)
  if (!urlMatch?.[1] || !codeMatch?.[1])
    return undefined
  const url = urlMatch[1].trim()
  const code = codeMatch[1].trim()
  if (url !== CODEX_DEVICE_URL || !/^[A-Z0-9-]{4,128}$/i.test(code))
    return null
  return { url, code }
}

function makeLinkChallengeParser(allowedHosts: readonly string[]) {
  return (output: string): ParsedChallenge | null | undefined => {
    const text = stripVTControlCharacters(output)
    const match = /(https?:\/\/[^\s"'<>]+)[ \t]*\r?\n/.exec(text)
    if (!match?.[1])
      return undefined
    const rawUrl = match[1].trim()
    if (!rawUrl.startsWith('https://'))
      return null
    try {
      const parsed = new URL(rawUrl)
      if (parsed.username || parsed.password)
        return null
      if (!allowedHosts.includes(parsed.hostname.toLowerCase()))
        return null
      return { url: rawUrl }
    }
    catch {
      return null
    }
  }
}

const FLOWS: Readonly<Record<KernelId, LoginFlowSpec>> = {
  codex: {
    method: 'device-code',
    args: ['login', '--device-auth'],
    stdinMode: 'ignore',
    parseChallenge: parseCodexDeviceChallenge,
    autoOpenBrowser: true,
  },
  claude: {
    method: 'paste-code',
    args: ['auth', 'login'],
    stdinMode: 'pipe',
    parseChallenge: makeLinkChallengeParser(SIGN_IN_HOSTS.claude),
  },
  agy: {
    method: 'paste-code',
    // Keep the CLI in paste-code mode; the host opens the validated URL.
    args: ['login', '--no-browser'],
    stdinMode: 'pipe',
    parseChallenge: makeLinkChallengeParser(SIGN_IN_HOSTS.agy),
    autoOpenBrowser: true,
  },
}

const CODEX_KEY_FLOW: LoginFlowSpec = {
  method: 'api-key',
  args: ['login', '--with-api-key'],
  stdinMode: 'pipe',
  parseChallenge: () => undefined,
}

interface LoginJob {
  id: string
  kernelId: KernelId
  method: LoginMethod
  state: LoginState
  challenge?: ParsedChallenge
  error?: string
  child?: ChildProcess
  timer?: ReturnType<typeof setTimeout>
  cancelled: boolean
  timedOut: boolean
  submitted: boolean
  prompted: Promise<void>
  resolvePrompted: () => void
  done: Promise<void>
}

function isUnfinished(job: LoginJob | undefined): boolean {
  return job?.state === 'starting' || job?.state === 'waiting' || job?.state === 'submitting'
}

function toView(job: LoginJob): KernelLoginJobView {
  return {
    kernelId: job.kernelId,
    loginId: job.id,
    method: job.method,
    state: job.state,
    ...(job.challenge?.url ? { url: job.challenge.url } : {}),
    ...(job.challenge?.code ? { code: job.challenge.code } : {}),
    ...(job.state === 'waiting' ? { acceptsCode: job.method !== 'device-code' } : {}),
    ...(job.error ? { error: job.error } : {}),
  }
}

function validateSubmittedCode(raw: string | undefined): string {
  const code = typeof raw === 'string' ? raw.trim() : ''
  if (code.length === 0 || code.length >= 4096 || !/^[\x20-\x7E]+$/.test(code))
    throw new Error('Authorization code must be a single printable ASCII line under 4 KB.')
  return code
}

export interface KernelAuthManagerOptions {
  discovery: KernelDiscovery
  onAuthChanged?: (kernelId: KernelId) => Promise<void> | void
  loginTimeoutMs?: number
  /** Override the Codex config.toml path (primarily for tests). */
  codexConfigPath?: () => string
  /** Override opening the sign-in URL in the system browser (primarily for tests). */
  openBrowser?: (url: string) => void | Promise<void>
}

export class KernelAuthManager {
  private readonly options: KernelAuthManagerOptions
  private readonly jobs = new Map<KernelId, LoginJob>()
  private readonly starting = new Map<KernelId, Promise<KernelLoginJobView>>()
  private readonly lifetime = new AbortController()
  private disposed = false

  constructor(options: KernelAuthManagerOptions) {
    this.options = options
  }

  status(kernelId: KernelId): KernelLoginJobView {
    const job = this.jobs.get(kernelId)
    if (job)
      return toView(job)
    return {
      kernelId,
      method: FLOWS[kernelId].method,
      state: 'idle',
    }
  }

  async start(kernelId: KernelId, opts: Pick<AuthRequest, 'force' | 'method'> = {}): Promise<KernelLoginJobView> {
    if (this.disposed)
      throw new Error('Auth manager is disposed.')

    const pending = this.starting.get(kernelId)
    if (pending)
      return pending
    const start = this.begin(kernelId, opts).finally(() => this.starting.delete(kernelId))
    this.starting.set(kernelId, start)
    return start
  }

  /**
   * Remove the local Codex ChatGPT login restriction and start a fresh
   * device-code sign-in flow.
   */
  async allowChatGptLogin(kernelId: KernelId): Promise<KernelLoginJobView> {
    if (kernelId !== 'codex')
      throw new Error('Only Codex supports enabling ChatGPT login.')
    if (this.disposed)
      throw new Error('Auth manager is disposed.')
    const current = this.jobs.get(kernelId)
    if (isUnfinished(current))
      return toView(current!)
    allowCodexChatGptLogin({ path: this.options.codexConfigPath?.() ?? codexConfigPath() })
    return await this.start('codex')
  }

  private async begin(kernelId: KernelId, opts: Pick<AuthRequest, 'force' | 'method'>): Promise<KernelLoginJobView> {
    const current = this.jobs.get(kernelId)
    if (isUnfinished(current))
      return toView(current!)

    const signal = this.lifetime.signal
    const [detected, proxy] = await Promise.all([
      this.options.discovery.detectOne(kernelId, { signal }),
      proxyEnv(signal),
    ])
    signal.throwIfAborted()
    if (!detected.installed || !detected.executable)
      throw new Error(`${kernelId} CLI is not installed on this host.`)

    // Codex device-auth drops existing sign-in only when force is true.
    if (kernelId === 'codex' && detected.auth === 'ok') {
      if (!opts.force)
        throw new Error('Codex is already signed in. Pass force=true to re-authenticate.')
      const logoutRes = await runBoundedCommand(
        detected.executable.file,
        [...detected.executable.prefixArgs, 'logout'],
        { timeoutMs: 10_000, maxBytes: 16 * 1024, signal },
      )
      if (logoutRes.code !== 0)
        throw new Error('Failed to sign out existing Codex session.')
    }

    const flow = kernelId === 'codex' && opts.method === 'api-key' ? CODEX_KEY_FLOW : FLOWS[kernelId]
    let resolvePrompted!: () => void
    const prompted = new Promise<void>((resolve) => {
      resolvePrompted = resolve
    })

    const job: LoginJob = {
      id: randomUUID(),
      kernelId,
      method: flow.method,
      state: 'starting',
      cancelled: false,
      timedOut: false,
      submitted: false,
      prompted,
      resolvePrompted,
      done: Promise.resolve(),
    }

    signal.throwIfAborted()
    this.spawnLogin(job, detected.executable, flow, proxy)
    this.jobs.set(kernelId, job)

    // Wait briefly for the sign-in URL / device code to print so the caller gets it immediately.
    await Promise.race([
      job.prompted,
      job.done,
      new Promise<void>(resolve => setTimeout(resolve, 1500).unref()),
    ])
    return toView(job)
  }

  async submit(kernelId: KernelId, loginId: string, rawCode: string): Promise<KernelLoginJobView> {
    const job = this.jobs.get(kernelId)
    if (!job || job.id !== loginId)
      throw new Error('Login flow not found or expired.')
    if (job.method === 'device-code')
      throw new Error(`${kernelId} login does not accept a pasted code.`)

    const code = validateSubmittedCode(rawCode)
    if (job.state !== 'waiting')
      return toView(job)

    if (!job.submitted) {
      job.submitted = true
      job.state = 'submitting'
      job.challenge = undefined
      job.child?.stdin?.end(`${code}\n`)
    }

    await job.done
    return toView(job)
  }

  async cancel(kernelId: KernelId, loginId?: string): Promise<KernelLoginJobView> {
    const job = this.jobs.get(kernelId)
    if (!job || (loginId && job.id !== loginId))
      return this.status(kernelId)
    if (isUnfinished(job)) {
      job.cancelled = true
      if (job.child)
        await terminateChild(job.child)
      await job.done
    }
    return toView(job)
  }

  async logout(kernelId: KernelId): Promise<void> {
    const active = this.jobs.get(kernelId)
    if (isUnfinished(active))
      await this.cancel(kernelId, active!.id)

    const executable = await this.options.discovery.resolveExecutable(kernelId)
    if (!executable)
      return

    const args = kernelId === 'codex'
      ? ['logout']
      : kernelId === 'claude'
        ? ['auth', 'logout']
        : ['logout']

    await runBoundedCommand(executable.file, [...executable.prefixArgs, ...args], {
      timeoutMs: 10_000,
      maxBytes: 16 * 1024,
    })
    this.jobs.delete(kernelId)
    this.options.discovery.invalidate(kernelId)
    await this.options.onAuthChanged?.(kernelId)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.lifetime.abort()
    const active = [...this.jobs.values()]
    for (const job of active) {
      job.cancelled = true
      if (job.timer)
        clearTimeout(job.timer)
      if (job.child)
        void terminateChild(job.child)
    }
    await Promise.all(active.map(job => job.done.catch(() => undefined)))
    await Promise.allSettled(this.starting.values())
    this.jobs.clear()
  }

  private spawnLogin(job: LoginJob, executable: ResolvedExecutable, flow: LoginFlowSpec, proxy: NodeJS.ProcessEnv): void {
    const child = spawn(executable.file, [...executable.prefixArgs, ...flow.args], {
      env: withLoopbackNoProxy(envForExecutable(executable.file, proxy)),
      detached: process.platform !== 'win32',
      stdio: [flow.stdinMode, 'pipe', 'pipe'],
      windowsHide: true,
    })
    job.child = child
    child.stdin?.on('error', () => {})
    if (flow.method === 'api-key') {
      job.state = 'waiting'
      job.resolvePrompted()
    }

    const timeoutMs = this.options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS
    job.timer = setTimeout(() => {
      job.timedOut = true
      void terminateChild(child)
    }, timeoutMs)
    job.timer.unref?.()

    let output = ''
    const onData = (chunk: string): void => {
      output = (output + chunk).slice(-MAX_OUTPUT_BYTES)
      if (job.state !== 'starting')
        return
      const parsed = flow.parseChallenge(output)
      if (parsed === null) {
        job.error = 'auth-output-unsupported'
        job.state = 'failed'
        void terminateChild(child)
        job.resolvePrompted()
      }
      else if (parsed) {
        job.challenge = parsed
        job.state = 'waiting'
        if (flow.autoOpenBrowser)
          this.openChallengeUrl(parsed.url)
        job.resolvePrompted()
      }
    }

    child.stdout?.setEncoding('utf8').on('data', onData)
    child.stderr?.setEncoding('utf8').on('data', onData)

    job.done = new Promise<void>((resolve) => {
      child.once('error', () => {
        job.error = 'auth-launch'
      })
      child.once('close', async (exitCode) => {
        if (job.timer) {
          clearTimeout(job.timer)
          job.timer = undefined
        }
        job.child = undefined
        job.challenge = undefined
        if (job.cancelled) {
          job.state = 'cancelled'
        }
        else if (job.timedOut) {
          job.state = 'timed-out'
        }
        else if (exitCode !== 0 || job.error) {
          job.state = 'failed'
          job.error ??= job.method === 'api-key' ? 'auth-key-failed' : loginFailure(output)
        }
        else {
          // Do not let polling stop before the updated sign-in state is published.
          job.state = 'submitting'
          try {
            this.options.discovery.invalidate(job.kernelId)
            await this.options.onAuthChanged?.(job.kernelId)
            job.state = job.cancelled ? 'cancelled' : 'completed'
          }
          catch {
            job.state = 'failed'
            job.error = 'auth-refresh'
          }
        }
        job.resolvePrompted()
        resolve()
      })
    })
  }

  private openChallengeUrl(url: string): void {
    try {
      void Promise.resolve((this.options.openBrowser ?? openUrlInBrowser)(url)).catch(() => {})
    }
    catch {}
  }
}
