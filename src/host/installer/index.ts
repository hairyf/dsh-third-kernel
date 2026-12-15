import type { InstallStage, KernelId, KernelInstallJobView } from '../../shared/types'
import type { KernelDiscovery } from '../discovery'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { Agent, get } from 'node:https'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { agyPlatformKey, installSpecFor, managedAgyBinDir, managedNpmPrefixDir } from '../discovery'
import { envForExecutable, redactDiagnostic, runBoundedCommand } from '../utils/process'
import { proxyEnv } from '../utils/proxy'

const DEFAULT_AGY_MANIFEST_BASE = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
const NPM_MIRROR_REGISTRY = 'https://registry.npmmirror.com/'
const MB = 1 << 20

const NPM_PACKAGES: Readonly<Record<'codex' | 'claude', string>> = {
  codex: '@openai/codex@latest',
  claude: '@anthropic-ai/claude-code@latest',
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

interface ActiveInstall {
  controller: AbortController
  view: KernelInstallJobView
  promise: Promise<KernelInstallJobView>
}

export interface KernelInstallerOptions {
  discovery: KernelDiscovery
  onInstalled?: (kernelId: KernelId) => Promise<void> | void
  /** Override agy release manifest base URL (for offline unit tests). */
  agyManifestBaseUrl?: string
  /** Override agy platform key (for cross-platform unit tests). */
  agyPlatform?: string
  /** Override agy target bin directory (for unit tests). */
  agyBinDir?: string
  /** Override npm managed prefix directory (for unit tests). */
  npmPrefixDir?: string
  /** Override npm runner (for unit tests). */
  runNpm?: (args: readonly string[], opts: { signal: AbortSignal, onLine: (line: string) => void }) => Promise<{ code: number | null, output: string }>
}

export function locateNpmCliJs(extraSearchDirs: readonly string[] = []): string | undefined {
  const nodeDir = dirname(process.execPath)
  const directCandidates = [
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
  for (const dir of searchDirs) {
    const candidates = [
      join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ]
    for (const candidate of candidates) {
      if (existsSync(candidate))
        return candidate
    }
  }
  return undefined
}

export async function globalNpmPrefix(signal: AbortSignal): Promise<string | undefined> {
  const cli = locateNpmCliJs()
  if (!cli)
    return undefined
  const result = await runBoundedCommand(process.execPath, [cli, 'prefix', '-g'], { timeoutMs: 4000, signal })
  return result.code === 0 ? result.stdout.trim() : undefined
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

  start(kernelId: KernelId): KernelInstallJobView {
    if (this.disposed) {
      return {
        kernelId,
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

    active.promise = (async () => {
      try {
        const result = kernelId === 'agy'
          ? await this.installAgy(controller.signal, pushLine, setStage)
          : await this.installNpm(kernelId, controller.signal, pushLine, setStage)

        if (controller.signal.aborted) {
          setStage('cancelled', { error: 'Installation cancelled.', finishedAt: Date.now() })
          return active.view
        }

        if (!result.ok) {
          const error = result.error ?? 'Installation failed.'
          setStage('failed', { error, finishedAt: Date.now() })
          return active.view
        }

        setStage('verifying', { progress: 92, progressText: 'Verifying installation...' })
        this.options.discovery.invalidate(kernelId)
        const verified = await this.options.discovery.detectOne(kernelId, {
          refresh: true,
          signal: controller.signal,
        })

        controller.signal.throwIfAborted()
        if (!verified.installed) {
          const msg = verified.hint ?? 'Installed CLI was not detected on this host.'
          pushLine(msg)
          setStage('failed', { error: msg, finishedAt: Date.now() })
          return active.view
        }

        await this.options.onInstalled?.(kernelId)
        pushLine(`Installed ${kernelId}${verified.version ? ` (${verified.version})` : ''}.`)
        setStage('complete', { progress: 100, finishedAt: Date.now() })
        return active.view
      }
      catch (error) {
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
  ): Promise<{ code: number | null, output: string }> {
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
      env: envForExecutable(process.execPath),
      timeoutMs: 10 * 60_000,
      maxBytes: 512 * 1024,
      signal,
      onLine,
    })
    return {
      code: res.code,
      output: `${res.stdout}\n${res.stderr}`.trim(),
    }
  }

  private async canUseMirror(pkgSpec: string, signal: AbortSignal): Promise<boolean> {
    const scopeMatch = /^(@[^/]+)\//.exec(pkgSpec)
    if (scopeMatch?.[1]) {
      const scoped = await this.runNpmCommand(['config', 'get', `${scopeMatch[1]}:registry`], signal, () => {})
      const val = scoped.output.trim()
      if (val && val !== 'undefined' && !val.includes('registry.npmjs.org'))
        return false
    }
    const base = await this.runNpmCommand(['config', 'get', 'registry'], signal, () => {})
    const registry = base.output.trim()
    return registry === '' || registry.includes('registry.npmjs.org')
  }

  private async installNpm(
    kernelId: 'codex' | 'claude',
    signal: AbortSignal,
    pushLine: (line: string) => void,
    setStage: (stage: InstallStage, patch?: Partial<KernelInstallJobView>) => void,
  ): Promise<{ ok: boolean, error?: string }> {
    const pkg = NPM_PACKAGES[kernelId]
    const globalArgs = ['install', '--global', '--no-audit', '--no-fund', '--include=optional', pkg]

    setStage('output', { progress: 35 })
    let attempt = await this.runNpmCommand(globalArgs, signal, pushLine)
    if (signal.aborted)
      return { ok: false, error: 'Installation cancelled.' }

    // If global install hits EACCES/EPERM, fall back to managed local prefix (scanned by discovery).
    let activeArgs = globalArgs
    if (attempt.code !== 0 && isPermissionFailure(attempt.output)) {
      const prefix = this.options.npmPrefixDir ?? managedNpmPrefixDir()
      mkdirSync(prefix, { recursive: true })
      activeArgs = ['install', '--prefix', prefix, '--no-audit', '--no-fund', '--omit=dev', '--include=optional', pkg]
      setStage('retrying', { progress: 55 })
      attempt = await this.runNpmCommand(activeArgs, signal, pushLine)
      if (signal.aborted)
        return { ok: false, error: 'Installation cancelled.' }
    }

    // Conditional npmmirror fallback ONLY on default registry + network/5xx download error.
    if (attempt.code !== 0 && isRetryableDownloadFailure(attempt.output)) {
      const mirrorAllowed = await this.canUseMirror(pkg, signal)
      if (mirrorAllowed && !signal.aborted) {
        setStage('retrying', { progress: 65 })
        attempt = await this.runNpmCommand([...activeArgs, '--registry', NPM_MIRROR_REGISTRY], signal, pushLine)
      }
    }

    if (attempt.code === 0)
      return { ok: true }
    return { ok: false, error: `npm exited with code ${attempt.code ?? 'null'}` }
  }

  private async installAgy(
    signal: AbortSignal,
    pushLine: (line: string) => void,
    setStage: (stage: InstallStage, patch?: Partial<KernelInstallJobView>) => void,
  ): Promise<{ ok: boolean, error?: string }> {
    const platform = this.options.agyPlatform ?? agyPlatformKey()
    if (!platform)
      return { ok: false, error: `Unsupported platform for agy (${process.platform}/${process.arch})` }

    const manifestBase = (this.options.agyManifestBaseUrl ?? DEFAULT_AGY_MANIFEST_BASE).replace(/\/$/, '')
    const manifestUrl = `${manifestBase}/${platform}.json`
    const targetDir = this.options.agyBinDir ?? managedAgyBinDir()
    const env = this.options.agyManifestBaseUrl ? {} : await proxyEnv(signal)
    const agent = env.HTTPS_PROXY ? new Agent({ proxyEnv: env, keepAlive: false }) : undefined
    const tempDir = mkdtempSync(join(tmpdir(), 'dsh-third-kernel-agy-'))

    try {
      setStage('downloading', { progress: 15 })
      const manifestRes = await releaseFile(manifestUrl, agent, signal, true)

      const manifest = await manifestRes.json() as { version?: string, url?: string, sha512?: string }
      if (typeof manifest.url !== 'string' || typeof manifest.sha512 !== 'string' || !/^[0-9a-f]{128}$/i.test(manifest.sha512))
        return { ok: false, error: 'Release manifest is missing a valid download URL or SHA-512 checksum.' }

      const version = manifest.version ?? 'latest'
      if (!this.options.agyManifestBaseUrl && !manifest.url.startsWith('https://storage.googleapis.com/antigravity-public/antigravity-cli/'))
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
