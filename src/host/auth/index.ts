import type { ChildProcess } from 'node:child_process'
import type { AuthRequest, KernelId, KernelLoginJobView, LoginMethod, LoginState } from '../../shared/types'
import type { KernelDiscovery, ResolvedExecutable } from '../discovery'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'
import { openUrlInBrowser } from '../utils/browser'
import { isNetworkError } from '../utils/network'
import { envForExecutable, runBoundedCommand, terminateChild, withEnvOverrides, withLoopbackNoProxy } from '../utils/process'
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
  if (isNetworkError(message))
    return 'auth-network'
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

const CREDENTIAL_PARAM_KEYS = new Set(['code', 'access_token', 'refresh_token', 'id_token', 'token', 'auth_code', 'authorization_code'])

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host === '[::1]' || host === '::1')
    return true
  return /^127(?:\.\d{1,3}){3}$/.test(host)
}

// Link-local and unspecified addresses never count as a real authorization
// page in either scheme: a metadata endpoint (169.254.169.254) serves over
// HTTPS too, and ::/0.0.0.0 is not a place at all.
function isLinkLocalOrWildcard(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (/^169\.254(?:\.\d{1,3}){2}$/.test(host))
    return true
  if (host === '0.0.0.0')
    return true
  if (/^\[(?:0{0,4}:){2,7}0{0,4}\]$/.test(host) || host === '[::]')
    return true
  if (host.startsWith('[fe80:'))
    return true
  return false
}

function isAllowedAuthHost(hostname: string, hosts: readonly string[]): boolean {
  if (!Array.isArray(hosts))
    return false
  const host = hostname.toLowerCase()
  return hosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`))
}

// Decoded exact-key scan of query AND fragment: URLSearchParams decodes
// percent escapes so `%63ode` cannot smuggle a credential past the check.
function urlCarriesCredentialParams(parsed: URL): boolean {
  const scan = (params: URLSearchParams | null): boolean => {
    if (params === null)
      return false
    for (const key of params.keys()) {
      if (CREDENTIAL_PARAM_KEYS.has(key.toLowerCase()))
        return true
    }
    return false
  }
  if (scan(parsed.searchParams))
    return true
  const fragment = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash
  if (fragment === '')
    return false
  try {
    return scan(new URLSearchParams(fragment))
  }
  catch {
    return true
  }
}

/**
 * DS Bot's sanitizeLoginUrl: an HTTPS page on the CLI's documented auth host
 * (or a subdomain), or plain HTTP on loopback only. A URL whose query or
 * fragment already carries a callback code/token is a leaked credential, not
 * a challenge. Userinfo and link-local/wildcard hosts fail closed.
 */
export function sanitizeLoginUrl(raw: unknown, hosts: readonly string[]): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  }
  catch {
    return undefined
  }
  if (parsed.username !== '' || parsed.password !== '')
    return undefined
  if (isLinkLocalOrWildcard(parsed.hostname))
    return undefined
  if (parsed.protocol === 'https:') {
    if (isLoopbackHost(parsed.hostname))
      return undefined
    if (!isAllowedAuthHost(parsed.hostname, hosts))
      return undefined
  }
  else if (parsed.protocol === 'http:') {
    if (!isLoopbackHost(parsed.hostname))
      return undefined
  }
  else {
    return undefined
  }
  if (urlCarriesCredentialParams(parsed))
    return undefined
  return parsed.href
}

/** Every validated http(s) URL in a line; invalid links are simply skipped. */
export function scanLoginUrls(line: string, hosts: readonly string[]): Array<{ url: string, loopback: boolean }> {
  const matches = String(line ?? '').match(/https?:\/\/[^\s"'<>\]}{()]+/gi) ?? []
  const urls: Array<{ url: string, loopback: boolean }> = []
  for (const match of matches) {
    const clean = match.replace(/[.,;:!?]+$/, '')
    const url = sanitizeLoginUrl(clean, hosts)
    if (url !== undefined)
      urls.push({ url, loopback: isLoopbackHost(new URL(url).hostname) })
  }
  return urls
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
    let externalUrl: string | undefined
    let loopbackUrl: string | undefined
    for (const line of text.split(/\r?\n/)) {
      for (const found of scanLoginUrls(line, allowedHosts)) {
        if (found.loopback) {
          if (loopbackUrl === undefined)
            loopbackUrl = found.url
        }
        else if (externalUrl === undefined) {
          externalUrl = found.url
        }
      }
    }
    const url = externalUrl ?? loopbackUrl
    return url === undefined ? undefined : { url }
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
  controller: AbortController
  stopping?: Promise<void>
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
  private readonly loggingOut = new Map<KernelId, Promise<void>>()
  private readonly lifetime = new AbortController()
  private disposed = false

  constructor(options: KernelAuthManagerOptions) {
    this.options = options
  }

  isBusy(kernelId: KernelId): boolean {
    return this.loggingOut.has(kernelId) || this.starting.has(kernelId) || isUnfinished(this.jobs.get(kernelId))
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
    if (this.loggingOut.has(kernelId))
      throw new Error('Sign-out is still in progress.')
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
    if (this.loggingOut.has(kernelId))
      throw new Error('Sign-out is still in progress.')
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
      controller: new AbortController(),
      cancelled: false,
      timedOut: false,
      submitted: false,
      prompted,
      resolvePrompted,
      done: Promise.resolve(),
    }

    // Reserve the slot before any await. A cancel during discovery must not
    // leave behind a late browser launch or a forced Codex logout.
    this.jobs.set(kernelId, job)
    const { signal } = job.controller
    try {
      const [detected, proxy] = await Promise.all([
        this.options.discovery.recheckAuth(kernelId, signal),
        proxyEnv(signal),
      ])
      signal.throwIfAborted()
      if (!detected.installed || !detected.executable)
        throw new Error(`${kernelId} CLI is not installed on this host.`)

      if (kernelId === 'codex' && detected.auth === 'ok') {
        if (!opts.force)
          throw new Error('Codex is already signed in. Pass force=true to re-authenticate.')
        await this.signOut(kernelId, detected.executable, signal)
        signal.throwIfAborted()
      }
      this.spawnLogin(job, detected.executable, flow, proxy)
    }
    catch (error) {
      if (job.cancelled) {
        job.state = 'cancelled'
        return toView(job)
      }
      job.controller.abort()
      this.jobs.delete(kernelId)
      throw error
    }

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
    if (job.state !== 'waiting' || job.cancelled || job.timedOut || job.error)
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
      job.controller.abort()
      job.challenge = undefined
      this.stopChild(job)
    }
    await Promise.all([this.starting.get(kernelId), job.stopping, job.done])
    return toView(job)
  }

  async logout(kernelId: KernelId): Promise<void> {
    if (this.disposed)
      throw new Error('Auth manager is disposed.')
    const pending = this.loggingOut.get(kernelId)
    if (pending)
      return pending
    const operation = this.beginLogout(kernelId).finally(() => this.loggingOut.delete(kernelId))
    this.loggingOut.set(kernelId, operation)
    return operation
  }

  private async beginLogout(kernelId: KernelId): Promise<void> {
    const { signal } = this.lifetime
    await this.cancel(kernelId)
    signal.throwIfAborted()
    const executable = await this.options.discovery.resolveExecutable(kernelId)
    signal.throwIfAborted()
    if (!executable)
      throw new Error(`${kernelId} CLI is not installed on this host.`)
    await this.signOut(kernelId, executable, signal)
    this.jobs.delete(kernelId)
  }

  private async signOut(kernelId: KernelId, executable: ResolvedExecutable, signal: AbortSignal): Promise<void> {
    // A custom Codex provider may be usable with no OpenAI account at all.
    // Keep that operation idempotent without treating a failed logout as success.
    if (kernelId === 'codex') {
      const before = await this.options.discovery.probeAuth(kernelId, executable, signal, { raw: true })
      signal.throwIfAborted()
      if (before.auth === 'missing') {
        this.options.discovery.invalidate(kernelId)
        await this.options.onAuthChanged?.(kernelId)
        signal.throwIfAborted()
        return
      }
    }
    const args = kernelId === 'claude' ? ['auth', 'logout'] : ['logout']
    const result = await runBoundedCommand(executable.file, [...executable.prefixArgs, ...args], {
      timeoutMs: 10_000,
      maxBytes: 16 * 1024,
      env: executable.env ?? envForExecutable(executable.file),
      signal,
    })
    this.options.discovery.invalidate(kernelId)
    signal.throwIfAborted()
    if (result.code !== 0 || result.aborted || result.timedOut || result.overflowed || result.spawnError)
      throw new Error(`${kernelId} logout failed.`)
    // Verify the actual account, not whether its provider needs a login.
    const status = await this.options.discovery.probeAuth(kernelId, executable, signal, { raw: true })
    signal.throwIfAborted()
    if (status.auth !== 'missing')
      throw new Error(`${kernelId} logout failed.`)
    await this.options.onAuthChanged?.(kernelId)
    signal.throwIfAborted()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.lifetime.abort()
    await Promise.allSettled([
      ...Array.from(this.jobs.keys(), id => this.cancel(id)),
      ...this.starting.values(),
      ...this.loggingOut.values(),
    ])
    this.jobs.clear()
  }

  private stopChild(job: LoginJob): void {
    const child = job.child
    if (child) {
      job.stopping ??= terminateChild(child).finally(() => {
        // An inherited pipe can outlive its parent. Do not leave cancellation
        // or plugin disposal waiting indefinitely for the stream close event.
        child.stdout?.destroy()
        child.stderr?.destroy()
      })
    }
  }

  private spawnLogin(job: LoginJob, executable: ResolvedExecutable, flow: LoginFlowSpec, proxy: NodeJS.ProcessEnv): void {
    const baseEnv = executable.env ?? envForExecutable(executable.file)
    const child = spawn(executable.file, [...executable.prefixArgs, ...flow.args], {
      env: withLoopbackNoProxy(withEnvOverrides(baseEnv, proxy)),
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
      job.challenge = undefined
      this.stopChild(job)
    }, timeoutMs)
    job.timer.unref?.()

    let bytes = 0
    const output = { stdout: '', stderr: '' }
    const onData = (stream: keyof typeof output, chunk: string): void => {
      if (job.cancelled || job.timedOut || job.error)
        return
      bytes += Buffer.byteLength(chunk)
      if (bytes > MAX_OUTPUT_BYTES) {
        job.error = 'auth-output-unsupported'
        job.challenge = undefined
        this.stopChild(job)
        return
      }
      output[stream] += chunk
      if (job.state !== 'starting' || !chunk.includes('\n'))
        return
      // Never open a truncated auth URL (the next chunk may complete a
      // different hostname or add credential parameters).
      const complete = (value: string): string => value.slice(0, value.lastIndexOf('\n') + 1)
      const parsed = flow.parseChallenge(complete(output.stdout) + complete(output.stderr))
      if (parsed === null) {
        job.error = 'auth-output-unsupported'
        this.stopChild(job)
      }
      else if (parsed) {
        job.challenge = parsed
        job.state = 'waiting'
        if (flow.autoOpenBrowser)
          this.openChallengeUrl(parsed.url)
        job.resolvePrompted()
      }
    }

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => onData('stdout', chunk))
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => onData('stderr', chunk))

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
        await job.stopping
        if (job.cancelled) {
          job.state = 'cancelled'
        }
        else if (job.timedOut) {
          job.state = 'timed-out'
        }
        else if (exitCode !== 0 || job.error) {
          job.state = 'failed'
          job.error ??= job.method === 'api-key' ? 'auth-key-failed' : loginFailure(`${output.stdout}\n${output.stderr}`)
        }
        else {
          // Do not let polling stop before the updated sign-in state is published.
          job.state = 'submitting'
          try {
            this.options.discovery.invalidate(job.kernelId)
            const { signal } = job.controller
            signal.throwIfAborted()
            // A usable custom route, weak credential-file evidence, or another
            // CLI on PATH must not verify this exact account operation.
            const status = await this.options.discovery.probeAuth(job.kernelId, executable, signal, { raw: true })
            signal.throwIfAborted()
            // Even an inconclusive result can follow a real identity change.
            // Refresh the host, but don't treat that refresh as login proof.
            await this.options.onAuthChanged?.(job.kernelId)
            signal.throwIfAborted()
            if (status.auth !== 'ok') {
              job.state = 'failed'
              job.error = status.auth === 'missing'
                ? 'auth-failed'
                : status.authError === 'network' ? 'auth-network' : 'auth-refresh'
            }
            else {
              job.state = 'completed'
            }
          }
          catch {
            job.state = job.cancelled ? 'cancelled' : 'failed'
            if (!job.cancelled)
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
