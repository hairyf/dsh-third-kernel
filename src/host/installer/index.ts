import type { InstallOperation, InstallStage, KernelId, KernelInstallJobView, KernelUpdate } from '../../shared/types'
import type { DetectedKernel, KernelDiscovery } from '../discovery'
import type { InstallSource } from './source'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { Agent, get } from 'node:https'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { agyPlatformKey, installSpecFor, managedAgyBinDir, managedNpmPrefixDir } from '../discovery'
import { envForExecutable, redactDiagnostic, runBoundedCommand } from '../utils/process'
import { proxyEnv } from '../utils/proxy'
import { agySource, isNewerVersion, NPM_PACKAGES, npmSource, releaseVersion } from './source'

const DEFAULT_AGY_MANIFEST_BASE = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
const NPM_MIRROR_REGISTRY = 'https://registry.npmmirror.com/'
const MB = 1 << 20

type NpmSource = Extract<InstallSource, { kind: 'npm' }>

function agyFileIdentity(path: string): string | undefined {
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!file)
    return undefined
  if (!file.isFile())
    throw new Error('The Antigravity installation path is not a regular file.')
  return [file.dev, file.ino, file.size, file.mtimeNs].join(':')
}

const DOWNLOAD_ERROR_PATTERNS = [
  /ETIMEDOUT/i,
  /ECONNRESET/i,
  /ECONNREFUSED/i,
  /ENOTFOUND/i,
  /EAI_AGAIN/i,
  /E502|E503|E504/,
  /network timeout/i,
  /fetch failed/i,
  /socket hang up/i,
]

const LIFECYCLE_ERROR_PATTERNS = [
  /command failed/i,
  /lifecycle/i,
  /preinstall|postinstall|install script/i,
  /node-gyp/i,
]

const PERMISSION_ERROR_PATTERNS = [
  /EACCES/i,
  /EPERM/i,
  /permission denied/i,
]

const NPM_FAILURE_SUMMARY_MAX_CHARS = 1200
const NPM_FAILURE_SUMMARY_MAX_LINES = 8
const NPM_FAILURE_NOISE_PATTERNS = [
  /^(?:npm\s+)?(?:error|ERR!)[:\s]+A complete log of this run/i,
  /^(?:npm\s+)?(?:error|ERR!)[:\s]+Please include the following file/i,
  /^(?:npm\s+)?(?:error|ERR!)\s+at\s+/i,
  /^at\s+/i,
  /^npm (?:warn|notice)\b/i,
]
const NPM_FAILURE_DETAIL_PATTERN = /^(?:npm\s+)?(?:error|ERR!)\b|\b(?:EACCES|EPERM|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENOENT|EBADPLATFORM|E404|E502|E503|E504|ERR_[A-Z0-9_]+)\b/

function summarizeNpmFailure(output: string): string {
  const lines = redactDiagnostic(output)
    .split(/\r?\n/)
    .map(line => line.trim().replace(/\s+/g, ' '))
    .filter(line => line.length > 0 && !NPM_FAILURE_NOISE_PATTERNS.some(pattern => pattern.test(line)))
  const details = lines.filter(line => NPM_FAILURE_DETAIL_PATTERN.test(line))
  const selected = [...new Set((details.length > 0 ? details : lines).slice(-NPM_FAILURE_SUMMARY_MAX_LINES))]
  const summary = selected.join('\n')
  if (summary.length <= NPM_FAILURE_SUMMARY_MAX_CHARS)
    return summary
  return `${summary.slice(0, NPM_FAILURE_SUMMARY_MAX_CHARS - 1).trimEnd()}…`
}

function describeNpmFailure(attempt: NpmCommandResult): string {
  const code = attempt.code ?? 'null'
  const headline = attempt.timedOut
    ? `npm install timed out (exit code ${code})`
    : `npm exited with code ${code}`
  const rawDetails = [attempt.spawnError ?? '', attempt.output].filter(part => part.length > 0).join('\n')
  const summary = summarizeNpmFailure(rawDetails)
  return summary ? `${headline}:\n${summary}` : headline
}

interface NpmCommandResult {
  code: number | null
  output: string
  timedOut?: boolean
  spawnError?: string
}

interface ActiveInstall {
  controller: AbortController
  view: KernelInstallJobView
  promise: Promise<KernelInstallJobView>
}

export interface KernelInstallerOptions {
  discovery: KernelDiscovery
  onBeforeChange?: (kernelId: KernelId) => Promise<void>
  onInstalled?: (kernelId: KernelId) => Promise<void> | void
  /** Recheck paths after an interrupted or unverified change, without terminal setup. */
  onChangeFailed?: (kernelId: KernelId) => Promise<void> | void
  /** Override agy release manifest base URL (for offline unit tests). */
  agyManifestBaseUrl?: string
  /** Override agy platform key (for cross-platform unit tests). */
  agyPlatform?: string
  /** Override agy target bin directory (for unit tests). */
  agyBinDir?: string
  /** Override npm managed prefix directory (for unit tests). */
  npmPrefixDir?: string
  /** Override npm runner (for unit tests). */
  runNpm?: (args: readonly string[], opts: { signal: AbortSignal, onLine: (line: string) => void }) => Promise<NpmCommandResult>
}

/** Candidate npm-cli.js locations relative to one PATH search dir. */
export function npmCliJsCandidates(dir: string): readonly string[] {
  return [
    // npm installed as a package (its bin dir is on PATH): e.g. DSH desktop's
    // dependencies/npm/bin, where npm-cli.js sits directly in the dir.
    join(dir, 'npm-cli.js'),
    // npm's own node_modules layout under a prefix.
    join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
}

export function locateNpmCliJsInDirs(dirs: readonly string[]): string | undefined {
  for (const dir of dirs) {
    if (!isAbsolute(dir))
      continue
    for (const candidate of npmCliJsCandidates(dir)) {
      if (existsSync(candidate))
        return candidate
    }
  }
  return undefined
}

export function locateNpmCliJs(extraSearchDirs: readonly string[] = []): string | undefined {
  const nodeDir = dirname(process.execPath)
  const directCandidates = [
    join(nodeDir, 'npm-cli.js'),
    join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(nodeDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  for (const candidate of directCandidates) {
    if (existsSync(candidate))
      return candidate
  }
  const searchDirs = [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
    ...extraSearchDirs,
  ]
  return locateNpmCliJsInDirs(searchDirs)
}

export async function globalNpmPrefix(signal: AbortSignal): Promise<string | undefined> {
  const cli = locateNpmCliJs()
  if (!cli)
    return undefined
  const result = await runBoundedCommand(process.execPath, [cli, 'prefix', '-g'], { timeoutMs: 4000, signal })
  return result.code === 0 && !result.timedOut && !result.aborted && !result.overflowed ? result.stdout.trim() : undefined
}

// Node's fetch does not use desktop proxy settings by default. Scope the agent
// to this install rather than replacing DSH's process-wide HTTP dispatcher.
async function download(url: string, agent: Agent | undefined, signal: AbortSignal): Promise<Response> {
  if (!agent)
    return fetch(url, { signal, redirect: 'error' })
  return new Promise((resolve, reject) => {
    get(url, { agent, signal }, (response) => {
      const status = response.statusCode ?? 500
      if (status !== 200) {
        response.destroy()
        reject(new Error(`HTTP ${status}`))
        return
      }
      const headers = new Headers()
      if (response.headers['content-length'])
        headers.set('content-length', response.headers['content-length'])
      resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array<ArrayBuffer>>, { headers }))
    }).once('error', reject)
  })
}

async function releaseFile(url: string, agent: Agent | undefined, signal: AbortSignal, manifest: boolean): Promise<Response> {
  const host = new URL(url).hostname
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      const scoped = AbortSignal.any([signal, AbortSignal.timeout(manifest ? 20_000 : 600_000)])
      const res = await download(url, agent, scoped)
      if (res.status === 200 && res.body)
        return res
      await res.body?.cancel()
      throw new Error(`HTTP ${res.status}`)
    }
    catch (error) {
      signal.throwIfAborted()
      const cause = error instanceof Error ? error.cause ?? error : error
      const code = cause instanceof Error && 'code' in cause ? String(cause.code) : ''
      const status = error instanceof Error && /^HTTP \d{3}$/.test(error.message) ? error.message : ''
      const detail = status || (error instanceof Error && error.name === 'TimeoutError' ? 'ETIMEDOUT' : /^[A-Z][A-Z_0-9]+$/.test(code) ? code : 'NETWORK')
      if (!attempt && /^(?:HTTP 50[234]|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT)$/.test(detail))
        continue
      throw new Error(`${manifest ? 'Manifest' : 'Download'}: ${host} (${detail})`)
    }
  }
}

export function isRetryableDownloadFailure(output: string): boolean {
  if (LIFECYCLE_ERROR_PATTERNS.some(pattern => pattern.test(output)))
    return false
  return DOWNLOAD_ERROR_PATTERNS.some(pattern => pattern.test(output))
}

export function isPermissionFailure(output: string): boolean {
  return PERMISSION_ERROR_PATTERNS.some(pattern => pattern.test(output))
}

export class KernelInstaller {
  private readonly options: KernelInstallerOptions
  private readonly jobs = new Map<KernelId, ActiveInstall>()
  private readonly lastViews = new Map<KernelId, KernelInstallJobView>()
  private disposed = false

  constructor(options: KernelInstallerOptions) {
    this.options = options
  }

  status(kernelId: KernelId): KernelInstallJobView {
    const active = this.jobs.get(kernelId)
    if (active)
      return { ...active.view, tail: [...active.view.tail] }
    const last = this.lastViews.get(kernelId)
    if (last)
      return { ...last, tail: [...last.tail] }
    return { kernelId, stage: 'idle', tail: [] }
  }

  private async sourceFor(item: DetectedKernel, signal: AbortSignal): Promise<InstallSource | undefined> {
    const path = item.executable?.displayPath
    if (!item.installed || !path)
      return undefined
    if (item.id === 'agy') {
      const platform = this.options.agyPlatform ?? agyPlatformKey()
      return platform ? agySource(path, this.options.agyBinDir ?? managedAgyBinDir(), platform) : undefined
    }
    const local = npmSource(item.id, path, this.options.npmPrefixDir ?? managedNpmPrefixDir(), false)
    if (local)
      return local
    if (process.platform === 'win32') {
      for (const runtime of [process.execPath, process.env.DSH_NODE_EXECUTABLE]) {
        const desktop = runtime && npmSource(item.id, path, dirname(runtime), true)
        if (desktop)
          return desktop
      }
    }
    const prefix = await this.runNpmCommand(['prefix', '-g'], AbortSignal.any([signal, AbortSignal.timeout(4000)]), () => {})
    return prefix.code === 0 ? npmSource(item.id, path, prefix.output.trim(), true) : undefined
  }

  private manifestUrl(platform: string): string {
    const base = (this.options.agyManifestBaseUrl ?? DEFAULT_AGY_MANIFEST_BASE).replace(/\/$/, '')
    return `${base}/${platform}.json`
  }

  private async latestVersion(kernelId: KernelId, signal: AbortSignal): Promise<string | undefined> {
    const scoped = AbortSignal.any([signal, AbortSignal.timeout(6000)])
    if (kernelId !== 'agy') {
      const result = await this.runNpmCommand(['view', `${NPM_PACKAGES[kernelId]}@latest`, 'version', '--fetch-retries=0', '--loglevel=error'], scoped, () => {})
      return result.code === 0 ? releaseVersion(result.output) : undefined
    }
    const platform = this.options.agyPlatform ?? agyPlatformKey()
    if (!platform)
      return undefined
    const env = this.options.agyManifestBaseUrl ? {} : await proxyEnv(scoped)
    const agent = env.HTTPS_PROXY ? new Agent({ proxyEnv: env, keepAlive: false }) : undefined
    try {
      const res = await releaseFile(this.manifestUrl(platform), agent, scoped, true)
      return releaseVersion((await res.json() as { version?: unknown }).version)
    }
    finally {
      agent?.destroy()
    }
  }

  async checkUpdate(kernelId: KernelId, signal: AbortSignal): Promise<KernelUpdate> {
    signal.throwIfAborted()
    const item = await this.options.discovery.detectOne(kernelId, { signal })
    signal.throwIfAborted()
    if (!item.installed)
      return { manageable: false, updateAvailable: false }
    const [source, latestVersion] = await Promise.all([
      this.sourceFor(item, signal).catch(() => undefined),
      this.latestVersion(kernelId, signal).catch(() => undefined),
    ])
    signal.throwIfAborted()
    return { latestVersion, updateAvailable: isNewerVersion(latestVersion, item.version), manageable: Boolean(source) }
  }

  start(kernelId: KernelId, operation: InstallOperation = 'install', expectedPath?: string): KernelInstallJobView {
    if (this.disposed) {
      return {
        kernelId,
        operation,
        stage: 'failed',
        tail: ['Installer is disposed.'],
        error: 'Installer is disposed.',
      }
    }
    // Single-flight: return existing active job if already running.
    const existing = this.jobs.get(kernelId)
    if (existing)
      return this.status(kernelId)

    const spec = installSpecFor(kernelId)
    if (!spec.supported && !(kernelId === 'agy' && this.options.agyPlatform)) {
      const unsupported: KernelInstallJobView = {
        kernelId,
        operation,
        stage: 'failed',
        tail: [spec.reason ?? 'Auto-install is not supported on this platform.'],
        error: spec.reason ?? 'Auto-install is not supported on this platform.',
        startedAt: Date.now(),
        finishedAt: Date.now(),
      }
      this.lastViews.set(kernelId, unsupported)
      return unsupported
    }

    const controller = new AbortController()
    const view: KernelInstallJobView = {
      kernelId,
      operation,
      stage: 'starting',
      manager: kernelId === 'agy' ? 'agy-release' : 'npm',
      progress: 8,
      tail: [],
      startedAt: Date.now(),
    }

    const active: ActiveInstall = {
      controller,
      view,
      promise: Promise.resolve(view),
    }

    const pushLine = (line: string): void => {
      const clean = redactDiagnostic(line).trim()
      if (!clean)
        return
      const nextTail = [...active.view.tail, clean].slice(-25)
      active.view = { ...active.view, tail: nextTail, progressText: clean }
      this.lastViews.set(kernelId, active.view)
    }

    const setStage = (stage: InstallStage, patch: Partial<KernelInstallJobView> = {}): void => {
      active.view = { ...active.view, ...patch, stage }
      this.lastViews.set(kernelId, active.view)
    }

    let mayHaveChanged = false
    const beforeChange = async (): Promise<void> => {
      mayHaveChanged = true
      await this.options.onBeforeChange?.(kernelId)
      controller.signal.throwIfAborted()
    }
    active.promise = (async () => {
      try {
        const { signal } = controller
        const current = await this.options.discovery.detectOne(kernelId, { refresh: true, signal })
        signal.throwIfAborted()
        if (operation === 'install' && current.installed)
          throw new Error('CLI is already installed. Use Upgrade to update it.')
        if (operation !== 'install' && expectedPath && expectedPath !== current.executable?.displayPath)
          throw new Error('The installation path changed. Refresh and try again.')
        const source = operation === 'install' ? undefined : await this.sourceFor(current, signal)
        if (operation !== 'install' && !source)
          throw new Error('Unknown installation source. Use the original package manager to update or remove this CLI.')
        const original = source?.kind === 'agy' ? agyFileIdentity(source.path) : undefined
        if (source?.kind === 'agy' && !original)
          throw new Error('The Antigravity installation path changed. Refresh and try again.')
        let latest: string | undefined
        if (operation === 'upgrade') {
          latest = await this.latestVersion(kernelId, signal)
          if (!isNewerVersion(latest, current.version))
            throw new Error('No newer release could be verified.')
        }
        signal.throwIfAborted()
        if (source && (operation === 'uninstall' || source.kind === 'npm'))
          await beforeChange()
        signal.throwIfAborted()
        if (kernelId !== 'agy')
          mayHaveChanged = true
        const result = operation === 'uninstall' && source
          ? await this.uninstall(kernelId, source, signal, pushLine, original)
          : kernelId === 'agy'
            ? await this.installAgy(signal, pushLine, setStage, latest, beforeChange, original)
            : await this.installNpm(kernelId, signal, pushLine, setStage, source?.kind === 'npm' ? source : undefined, latest)

        signal.throwIfAborted()
        if (!result.ok)
          throw new Error(result.error ?? 'Installation failed.')

        setStage('verifying', { progress: 92, progressText: 'Verifying installation...' })
        this.options.discovery.invalidate(kernelId)
        const verified = await this.options.discovery.detectOne(kernelId, {
          refresh: true,
          signal: controller.signal,
        })

        controller.signal.throwIfAborted()
        if (operation === 'uninstall') {
          if (verified.installed && verified.executable?.displayPath === current.executable?.displayPath)
            throw new Error('The CLI is still installed at the original location.')
          pushLine(verified.installed ? `Removed ${kernelId}. Another installation was detected.` : `Removed ${kernelId}.`)
        }
        else if (!verified.installed) {
          throw new Error(verified.hint ?? 'Installed CLI was not detected on this host.')
        }
        else if (operation === 'upgrade' && releaseVersion(verified.version) !== latest) {
          throw new Error('The installed CLI version does not match the requested upgrade.')
        }
        else if (operation === 'upgrade' && verified.executable?.displayPath !== current.executable?.displayPath) {
          throw new Error('The installation path changed during the upgrade. Refresh and check the selected CLI.')
        }
        else {
          pushLine(`Installed ${kernelId}${verified.version ? ` (${verified.version})` : ''}.`)
        }
        await this.options.onInstalled?.(kernelId)
        controller.signal.throwIfAborted()
        setStage('complete', { progress: 100, finishedAt: Date.now() })
        return active.view
      }
      catch (error) {
        if (mayHaveChanged) {
          this.options.discovery.invalidate(kernelId)
          if (!this.disposed && this.options.onChangeFailed) {
            // Keep the slot occupied and polling active until the old paths
            // have been refreshed, even if the host refresh itself fails.
            setStage('verifying', { progressText: 'Checking installation state...' })
            try {
              await this.options.onChangeFailed(kernelId)
            }
            catch {}
          }
        }
        if (controller.signal.aborted) {
          setStage('cancelled', { error: 'Installation cancelled.', finishedAt: Date.now() })
          return active.view
        }
        const message = redactDiagnostic(error instanceof Error ? error.message : String(error))
        pushLine(message)
        setStage('failed', { error: message, finishedAt: Date.now() })
        return active.view
      }
      finally {
        if (this.jobs.get(kernelId) === active)
          this.jobs.delete(kernelId)
      }
    })()

    this.jobs.set(kernelId, active)
    this.lastViews.set(kernelId, active.view)
    return this.status(kernelId)
  }

  async wait(kernelId: KernelId): Promise<KernelInstallJobView> {
    const active = this.jobs.get(kernelId)
    if (active)
      return await active.promise
    return this.status(kernelId)
  }

  async cancel(kernelId: KernelId): Promise<KernelInstallJobView> {
    const active = this.jobs.get(kernelId)
    if (!active)
      return this.status(kernelId)
    active.controller.abort()
    await active.promise.catch(() => undefined)
    return this.status(kernelId)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const activeList = [...this.jobs.values()]
    for (const job of activeList)
      job.controller.abort()
    await Promise.all(activeList.map(job => job.promise.catch(() => undefined)))
    this.jobs.clear()
  }

  private async runNpmCommand(
    args: readonly string[],
    signal: AbortSignal,
    onLine: (line: string) => void,
  ): Promise<NpmCommandResult> {
    signal.throwIfAborted()
    if (this.options.runNpm)
      return await this.options.runNpm(args, { signal, onLine })

    const extraDirs = await this.options.discovery.getSearchDirs().catch(() => [])
    const npmCli = locateNpmCliJs(extraDirs)
    if (!npmCli) {
      return {
        code: 1,
        output: 'Could not locate npm-cli.js next to Node.js or in PATH.',
      }
    }

    const res = await runBoundedCommand(process.execPath, [npmCli, ...args], {
      env: envForExecutable(process.execPath, undefined, { pathDirs: extraDirs }),
      timeoutMs: 10 * 60_000,
      maxBytes: 512 * 1024,
      signal,
      onLine,
    })
    return {
      code: res.aborted || res.timedOut || res.overflowed ? null : res.code,
      output: res.code === 0 ? res.stdout.trim() : `${res.stdout}\n${res.stderr}`.trim(),
      timedOut: res.timedOut,
      ...(res.spawnError ? { spawnError: res.spawnError } : {}),
    }
  }

  private async canUseMirror(pkgSpec: string, signal: AbortSignal): Promise<boolean> {
    // A company registry can include npmjs.org in its host or path. Fail
    // closed on config errors instead of sending that request elsewhere.
    const isPublic = (value: string): boolean => /^https:\/\/registry\.npmjs\.org\/?$/i.test(value)
    const scopeMatch = /^(@[^/]+)\//.exec(pkgSpec)
    if (scopeMatch?.[1]) {
      const scoped = await this.runNpmCommand(['config', 'get', `${scopeMatch[1]}:registry`], signal, () => {})
      const val = scoped.output.trim()
      if (scoped.code !== 0 || scoped.timedOut || (val && val !== 'undefined' && !isPublic(val)))
        return false
    }
    const base = await this.runNpmCommand(['config', 'get', 'registry'], signal, () => {})
    return base.code === 0 && !base.timedOut && isPublic(base.output.trim())
  }

  private npmTarget(source: NpmSource): string[] {
    return [...(source.global ? ['--global'] : []), '--prefix', source.prefix]
  }

  private async uninstall(id: KernelId, source: InstallSource, signal: AbortSignal, pushLine: (line: string) => void, original?: string): Promise<{ ok: boolean, error?: string }> {
    if (source.kind === 'agy') {
      if (!original || agyFileIdentity(source.path) !== original)
        throw new Error('The Antigravity installation path changed. Refresh and try again.')
      unlinkSync(source.path)
      return { ok: true }
    }
    if (id === 'agy')
      throw new Error('Invalid installation source.')
    const args = ['uninstall', ...this.npmTarget(source), '--no-audit', '--no-fund', '--ignore-scripts', NPM_PACKAGES[id]]
    const result = await this.runNpmCommand(args, signal, pushLine)
    return result.code === 0 ? { ok: true } : { ok: false, error: `npm uninstall exited with code ${result.code}` }
  }

  private async installNpm(
    kernelId: 'codex' | 'claude',
    signal: AbortSignal,
    pushLine: (line: string) => void,
    setStage: (stage: InstallStage, patch?: Partial<KernelInstallJobView>) => void,
    source?: NpmSource,
    version?: string,
  ): Promise<{ ok: boolean, error?: string }> {
    const pkg = `${NPM_PACKAGES[kernelId]}@${version ?? 'latest'}`
    const globalArgs = ['install', ...(source ? this.npmTarget(source) : ['--global']), '--no-audit', '--no-fund', '--include=optional', pkg]

    setStage('output', { progress: 35 })
    let attempt = await this.runNpmCommand(globalArgs, signal, pushLine)
    if (signal.aborted)
      return { ok: false, error: 'Installation cancelled.' }

    // If global install hits EACCES/EPERM, fall back to managed local prefix (scanned by discovery).
    let activeArgs = globalArgs
    if (!source && !attempt.timedOut && attempt.code !== 0 && isPermissionFailure(attempt.output)) {
      const prefix = this.options.npmPrefixDir ?? managedNpmPrefixDir()
      mkdirSync(prefix, { recursive: true })
      activeArgs = ['install', '--prefix', prefix, '--no-audit', '--no-fund', '--omit=dev', '--include=optional', pkg]
      setStage('retrying', { progress: 55 })
      attempt = await this.runNpmCommand(activeArgs, signal, pushLine)
      if (signal.aborted)
        return { ok: false, error: 'Installation cancelled.' }
    }

    // Conditional npmmirror fallback ONLY on default registry + network/5xx download error.
    if (!attempt.timedOut && attempt.code !== 0 && isRetryableDownloadFailure(attempt.output)) {
      const mirrorAllowed = await this.canUseMirror(pkg, signal)
      if (mirrorAllowed && !signal.aborted) {
        setStage('retrying', { progress: 65 })
        attempt = await this.runNpmCommand([...activeArgs, '--registry', NPM_MIRROR_REGISTRY], signal, pushLine)
      }
    }

    if (attempt.code === 0 && !attempt.timedOut)
      return { ok: true }
    return { ok: false, error: describeNpmFailure(attempt) }
  }

  private async installAgy(
    signal: AbortSignal,
    pushLine: (line: string) => void,
    setStage: (stage: InstallStage, patch?: Partial<KernelInstallJobView>) => void,
    expectedVersion: string | undefined,
    beforeChange: () => Promise<void>,
    original?: string,
  ): Promise<{ ok: boolean, error?: string }> {
    const platform = this.options.agyPlatform ?? agyPlatformKey()
    if (!platform)
      return { ok: false, error: `Unsupported platform for agy (${process.platform}/${process.arch})` }

    const manifestUrl = this.manifestUrl(platform)
    const targetDir = this.options.agyBinDir ?? managedAgyBinDir()
    const env = this.options.agyManifestBaseUrl ? {} : await proxyEnv(signal)
    const tarEnv = envForExecutable('tar', undefined, {
      pathDirs: await this.options.discovery.getSearchDirs().catch(() => []),
    })
    const agent = env.HTTPS_PROXY ? new Agent({ proxyEnv: env, keepAlive: false }) : undefined
    const tempDir = mkdtempSync(join(tmpdir(), 'dsh-third-kernel-agy-'))

    try {
      setStage('downloading', { progress: 15 })
      const manifestRes = await releaseFile(manifestUrl, agent, signal, true)

      const manifest = await manifestRes.json() as { version?: string, url?: string, sha512?: string }
      if (expectedVersion && releaseVersion(manifest.version) !== expectedVersion)
        return { ok: false, error: 'Antigravity release changed. Check for updates again.' }
      if (typeof manifest.url !== 'string' || typeof manifest.sha512 !== 'string' || !/^[0-9a-f]{128}$/i.test(manifest.sha512))
        return { ok: false, error: 'Release manifest is missing a valid download URL or SHA-512 checksum.' }

      const version = manifest.version ?? 'latest'
      const payloadUrl = new URL(manifest.url)
      if (!this.options.agyManifestBaseUrl && !payloadUrl.href.startsWith('https://storage.googleapis.com/antigravity-public/antigravity-cli/'))
        throw new Error('Unexpected Antigravity download location.')
      const payloadRes = await releaseFile(manifest.url, agent, signal, false)

      const totalBytes = Number(payloadRes.headers.get('content-length')) || 0
      const formatMb = (bytes: number): string =>
        `${(bytes / MB).toFixed(1)}${totalBytes > 0 ? `/${(totalBytes / MB).toFixed(1)}` : ''} MB`

      setStage('downloading', { progress: 20, progressText: `${formatMb(0)}` })
      const payloadPath = join(tempDir, manifest.url.endsWith('.exe') ? 'agy.exe' : 'payload')
      const hash = createHash('sha512')
      let received = 0
      let lastReported = 0

      await pipeline(
        Readable.fromWeb(payloadRes.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            hash.update(chunk)
            received += chunk.length
            if (received - lastReported >= 2 * MB) {
              lastReported = received
              const pct = totalBytes > 0
                ? Math.min(86, Math.round(20 + (received / totalBytes) * 66))
                : 50
              setStage('downloading', { progress: pct, progressText: formatMb(received) })
            }
            yield chunk
          }
        },
        createWriteStream(payloadPath),
        { signal },
      )

      const actualHash = hash.digest('hex').toLowerCase()
      if (actualHash !== manifest.sha512.toLowerCase()) {
        const msg = 'SHA-512 checksum mismatch; installation aborted.'
        pushLine(msg)
        return { ok: false, error: msg }
      }

      let binaryPath = payloadPath
      if (manifest.url.includes('.tar.gz')) {
        pushLine('Extracting Antigravity CLI archive...')
        const listRes = await runBoundedCommand('tar', ['-tzf', payloadPath], {
          cwd: tempDir,
          timeoutMs: 30_000,
          signal,
          env: tarEnv,
        })
        if (listRes.code !== 0)
          return { ok: false, error: `Failed to inspect archive: ${listRes.stderr || listRes.stdout}` }

        const entries = listRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        const targetEntry = entries.find(entry => /^(?:\.\/)?(?:antigravity|agy)$/.test(entry))
        if (!targetEntry)
          return { ok: false, error: 'Archive did not contain an executable.' }

        const extractRes = await runBoundedCommand('tar', ['-xzf', payloadPath, targetEntry], {
          cwd: tempDir,
          timeoutMs: 60_000,
          signal,
          env: tarEnv,
        })
        if (extractRes.code !== 0)
          return { ok: false, error: `Failed to extract archive: ${extractRes.stderr || extractRes.stdout}` }
        binaryPath = join(tempDir, targetEntry)
      }

      signal.throwIfAborted()
      mkdirSync(targetDir, { recursive: true })
      const isWin = platform.startsWith('windows')
      const finalName = isWin ? 'agy.exe' : 'agy'
      const stagedPath = join(targetDir, `.agy-${process.pid}-${Date.now()}${isWin ? '.exe' : ''}`)
      const finalPath = join(targetDir, finalName)
      try {
        copyFileSync(binaryPath, stagedPath)
        if (!isWin)
          chmodSync(stagedPath, 0o755)
        await beforeChange()
        signal.throwIfAborted()
        // Never replace a newly appeared binary or one changed during download.
        if (agyFileIdentity(finalPath) !== original)
          throw new Error('The Antigravity installation path changed. Refresh and try again.')
        renameSync(stagedPath, finalPath)
      }
      finally {
        rmSync(stagedPath, { force: true })
      }

      pushLine(`Installed Antigravity CLI ${version} to ${finalPath}`)
      return { ok: true }
    }
    finally {
      agent?.destroy()
      rmSync(tempDir, { recursive: true, force: true })
    }
  }
}
