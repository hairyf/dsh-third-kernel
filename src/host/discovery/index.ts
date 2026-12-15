import type { AuthStatus, KernelId, KernelInstallSpec } from '../../shared/types'
import { accessSync, constants, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { KERNEL_IDS, KERNEL_META } from '../../shared/constants'
import { cleanEnv, runBoundedCommand } from '../utils/process'

export interface ResolvedExecutable {
  /** Direct file to spawn (`node` when unwrapping a verified vendor `.cmd`, or the binary itself). */
  readonly file: string
  /** Leading arguments before subcommand args (e.g. `[vendorCliJs]` for unwrapped shims). */
  readonly prefixArgs: readonly string[]
  /** Human-visible executable path reported in status UI. */
  readonly displayPath: string
}

export interface DetectedKernel {
  readonly id: KernelId
  readonly installed: boolean
  readonly executable?: ResolvedExecutable
  readonly version?: string
  readonly auth: AuthStatus
  readonly authDetail?: string
  readonly hint?: string
}

// Relative to node_modules, in launch order. Do not run the Codex JS wrapper
// when its native payload is available: its child doesn't inherit windowsHide.
function windowsNativeEntries(kernelId: KernelId): string[] {
  const arch = process.arch
  const supported = arch === 'arm64' || arch === 'x64'
  if (kernelId === 'claude') {
    const native = `@anthropic-ai/claude-code-win32-${arch}/claude.exe`
    return [
      '@anthropic-ai/claude-code/bin/claude.exe',
      ...(supported ? [`@anthropic-ai/claude-code/node_modules/${native}`, native] : []),
    ]
  }
  if (kernelId !== 'codex')
    return []

  const entries: string[] = []
  if (supported) {
    const triple = `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
    const native = `@openai/codex-win32-${arch}`
    for (const pkg of [`@openai/codex/node_modules/${native}`, native, '@openai/codex']) {
      // Launch in place so sibling codex-path and codex-resources stay discoverable.
      entries.push(`${pkg}/vendor/${triple}/bin/codex.exe`, `${pkg}/vendor/${triple}/codex/codex.exe`)
    }
  }
  return entries
}

const SEARCH_DIR_TTL_MS = 60_000
const DETECT_TTL_MS = 30_000

export function managedNpmPrefixDir(): string {
  const base = process.platform === 'win32'
    ? (process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'))
    : homedir()
  return process.platform === 'win32'
    ? join(base, 'dsh-third-kernel', 'npm')
    : join(base, '.dsh-third-kernel', 'npm')
}

export function managedAgyBinDir(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    return join(localAppData, 'agy', 'bin')
  }
  return join(homedir(), '.local', 'bin')
}

export function agyPlatformKey(platform = process.platform, arch = process.arch): string | undefined {
  const archMap: Record<string, string> = { x64: 'amd64', arm64: 'arm64' }
  const mappedArch = archMap[arch]
  if (!mappedArch)
    return undefined
  if (platform === 'win32')
    return mappedArch === 'amd64' ? 'windows_amd64' : undefined
  if (platform === 'darwin')
    return `darwin_${mappedArch}`
  if (platform === 'linux') {
    const musl = [
      'libc.musl-x86_64.so.1',
      'libc.musl-aarch64.so.1',
      'ld-musl-x86_64.so.1',
      'ld-musl-aarch64.so.1',
    ].some(name => existsSync(`/lib/${name}`))
    return `linux_${mappedArch}${musl ? '_musl' : ''}`
  }
  return undefined
}

export function installSpecFor(id: KernelId): KernelInstallSpec {
  if (id === 'codex') {
    return { supported: true, kind: 'npm', label: 'npm install @openai/codex' }
  }
  if (id === 'claude') {
    return { supported: true, kind: 'npm', label: 'npm install @anthropic-ai/claude-code' }
  }
  const key = agyPlatformKey()
  if (!key) {
    return {
      supported: false,
      kind: 'agy-release',
      label: 'Antigravity CLI',
      reason: `Unsupported platform (${process.platform}/${process.arch})`,
    }
  }
  return { supported: true, kind: 'agy-release', label: `Antigravity CLI (${key})` }
}

function vendorEntry(file: string, entry: string): boolean {
  return file.replace(/\\/g, '/').toLowerCase().endsWith(`/node_modules/${entry}`)
}

function npmModules(dir: string): string {
  return basename(dir).toLowerCase() === '.bin' && basename(dirname(dir)).toLowerCase() === 'node_modules'
    ? dirname(dir)
    : join(dir, 'node_modules')
}

// Look up native packages independently of batch shims. The Codex JS launcher
// spawns a second console process without inheriting windowsHide.
export function windowsNativeExecutable(dir: string, kernelId: KernelId): ResolvedExecutable | undefined {
  const modules = npmModules(dir)
  for (const entry of windowsNativeEntries(kernelId)) {
    const candidate = join(modules, entry)
    if (!existsSync(candidate))
      continue
    const real = realpathSync(candidate)
    if (vendorEntry(real, entry) && isExecutableFile(real))
      return { file: real, prefixArgs: [], displayPath: real }
  }
  return undefined
}

/** Legacy npm shims may only select the official JavaScript entry, never a batch command. */
export function resolveWindowsCmdShim(cmdPath: string, kernelId: KernelId): ResolvedExecutable | undefined {
  if (kernelId === 'agy' || basename(cmdPath).toLowerCase() !== `${kernelId}.cmd`)
    return undefined
  const entry = kernelId === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js'
  const dir = dirname(cmdPath)
  const candidates = [join(npmModules(dir), entry)]
  try {
    for (const match of readFileSync(cmdPath, 'utf8').matchAll(/"%(?:dp0%|~dp0)[\\/]([^"\r\n]+\.js)"/gi)) {
      const target = resolve(dir, match[1].replace(/\\/g, '/'))
      if (vendorEntry(target, entry))
        candidates.push(target)
    }
  }
  catch {}
  for (const candidate of candidates) {
    if (!existsSync(candidate))
      continue
    const real = realpathSync(candidate)
    if (vendorEntry(real, entry) && isExecutableFile(real))
      return { file: process.execPath, prefixArgs: [real], displayPath: cmdPath }
  }
  return undefined
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile())
      return false
    accessSync(filePath, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  }
  catch {
    return false
  }
}

function resolveCandidateFile(filePath: string, kernelId: KernelId): ResolvedExecutable | undefined {
  if (!isExecutableFile(filePath))
    return undefined
  if (process.platform === 'win32' && filePath.toLowerCase().endsWith('.cmd'))
    return resolveWindowsCmdShim(filePath, kernelId)
  try {
    const real = realpathSync(filePath)
    if (/\.[cm]?js$/i.test(real)) {
      return {
        file: process.execPath,
        prefixArgs: [real],
        displayPath: filePath,
      }
    }
  }
  catch {}
  return {
    file: filePath,
    prefixArgs: [],
    displayPath: filePath,
  }
}

function findWindowsBundledExecutable(kernelId: KernelId): ResolvedExecutable | undefined {
  if (process.platform !== 'win32')
    return undefined
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData)
    return undefined

  if (kernelId === 'claude') {
    const root = join(localAppData, 'Claude-Data')
    if (!existsSync(root))
      return undefined
    try {
      for (const account of readdirSync(root)) {
        const ccDir = join(root, account, 'claude-code')
        if (!existsSync(ccDir))
          continue
        const versions = readdirSync(ccDir).sort().reverse()
        for (const ver of versions) {
          const verDir = join(ccDir, ver)
          try {
            for (const sub of readdirSync(verDir)) {
              const exe = join(verDir, sub, 'claude.exe')
              if (isExecutableFile(exe))
                return { file: exe, prefixArgs: [], displayPath: exe }
            }
          }
          catch {}
        }
      }
    }
    catch {}
  }

  return undefined
}

function parseVersion(text: string): string | undefined {
  const match = /\d+\.\d+(?:\.\d+)?(?:-[0-9A-Z.-]+)?/i.exec(text)
  return match?.[0]
}

function hasJsonField(filePath: string, keys: readonly string[]): boolean {
  try {
    if (!existsSync(filePath))
      return false
    const raw = readFileSync(filePath, 'utf8').trim()
    if (!raw)
      return false
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return keys.some((key) => {
      const val = parsed[key]
      if (typeof val === 'string' && val.trim().length > 0)
        return true
      if (val && typeof val === 'object') {
        return Object.values(val as Record<string, unknown>).some(
          nested => typeof nested === 'string' && nested.trim().length > 0,
        )
      }
      return false
    })
  }
  catch {
    return false
  }
}

export interface DiscoveryOptions {
  /** Override search directories (primarily for deterministic unit tests). */
  searchDirs?: () => Promise<readonly string[]>
  /** Global npm prefix, which may not be on a desktop host's PATH. */
  npmPrefix?: () => Promise<string | undefined>
  /** Override executable resolution per kernel (for tests). */
  resolveExecutable?: (kernelId: KernelId) => Promise<ResolvedExecutable | undefined>
  /** Probe timeout in ms. */
  probeTimeoutMs?: number
}

export class KernelDiscovery {
  private readonly options: DiscoveryOptions
  private searchDirCache?: { dirs: Promise<readonly string[]>, expiresAt?: number }
  private detectCache = new Map<KernelId, { result: DetectedKernel, expiresAt: number }>()

  constructor(options: DiscoveryOptions = {}) {
    this.options = options
  }

  invalidate(kernelId?: KernelId): void {
    this.searchDirCache = undefined
    if (kernelId)
      this.detectCache.delete(kernelId)
    else
      this.detectCache.clear()
  }

  async getSearchDirs(forceRefresh = false): Promise<readonly string[]> {
    if (this.options.searchDirs)
      return await this.options.searchDirs()
    // Concurrent kernels share one refresh, including a forced detect-all.
    const cached = this.searchDirCache
    if (cached && (cached.expiresAt === undefined || (!forceRefresh && Date.now() < cached.expiresAt)))
      return cached.dirs

    const dirs = this.collectSearchDirs()
    this.searchDirCache = { dirs }
    try {
      return await dirs
    }
    finally {
      if (this.searchDirCache?.dirs === dirs)
        this.searchDirCache.expiresAt = Date.now() + SEARCH_DIR_TTL_MS
    }
  }

  private async collectSearchDirs(): Promise<readonly string[]> {
    const dirs: string[] = []
    const seen = new Set<string>()
    const add = (dir: string | undefined): void => {
      if (!dir)
        return
      const normalized = process.platform === 'win32' ? dir.toLowerCase() : dir
      if (seen.has(normalized))
        return
      seen.add(normalized)
      dirs.push(dir)
    }

    // 1. Current process PATH
    for (const part of (process.env.PATH ?? '').split(delimiter))
      add(part.trim())

    // 2. Managed install locations first-class
    add(managedAgyBinDir())
    const managedNpm = managedNpmPrefixDir()
    add(process.platform === 'win32' ? managedNpm : join(managedNpm, 'bin'))
    add(join(managedNpm, 'node_modules', '.bin'))

    if (this.options.npmPrefix) {
      try {
        const prefix = await this.options.npmPrefix()
        if (prefix && isAbsolute(prefix))
          add(process.platform === 'win32' ? prefix : join(prefix, 'bin'))
      }
      catch {
        // npm is optional; keep searching standalone and bundled installations.
      }
    }

    // 3. Common user/package-manager bin directories
    const home = homedir()
    if (process.platform === 'win32') {
      // Desktop's own npm may install alongside its embedded runtime.
      add(dirname(process.execPath))
      if (process.env.APPDATA)
        add(join(process.env.APPDATA, 'npm'))
      if (process.env.LOCALAPPDATA) {
        add(join(process.env.LOCALAPPDATA, 'pnpm'))
        add(join(process.env.LOCALAPPDATA, 'agy', 'bin'))
        add(join(process.env.LOCALAPPDATA, 'Programs', 'agy'))
      }
      add(join(home, 'scoop', 'shims'))
      add(join(home, '.local', 'bin'))
      add(join(home, '.bun', 'bin'))
      add(join(home, '.cargo', 'bin'))
    }
    else {
      add(join(home, '.local', 'bin'))
      add(join(home, '.npm-global', 'bin'))
      add(join(home, '.bun', 'bin'))
      add(join(home, '.cargo', 'bin'))
      add('/opt/homebrew/bin')
      add('/usr/local/bin')
      // Read POSIX login shell PATH so GUI-launched DSH sees nvm/mise/homebrew bins.
      const shell = process.env.SHELL
      if (shell && existsSync(shell)) {
        const res = await runBoundedCommand(shell, ['-l', '-c', 'printf %s "$PATH"'], {
          timeoutMs: 3000,
          maxBytes: 32 * 1024,
        })
        if (res.code === 0 && res.stdout) {
          for (const part of res.stdout.split(delimiter))
            add(part.trim())
        }
      }
    }

    return dirs
  }

  async resolveExecutable(kernelId: KernelId, forceRefresh = false): Promise<ResolvedExecutable | undefined> {
    if (this.options.resolveExecutable)
      return await this.options.resolveExecutable(kernelId)
    const dirs = await this.getSearchDirs(forceRefresh)
    const cmd = KERNEL_META[kernelId].command
    for (const dir of dirs) {
      const resolved = process.platform === 'win32'
        ? resolveCandidateFile(join(dir, `${cmd}.exe`), kernelId)
        ?? windowsNativeExecutable(dir, kernelId)
        ?? (kernelId === 'agy' ? undefined : resolveCandidateFile(join(dir, `${cmd}.cmd`), kernelId))
        : resolveCandidateFile(join(dir, cmd), kernelId)
      if (resolved)
        return resolved
    }
    return findWindowsBundledExecutable(kernelId)
  }

  async detectOne(kernelId: KernelId, options: { refresh?: boolean, signal?: AbortSignal } = {}): Promise<DetectedKernel> {
    if (!options.refresh) {
      const cached = this.detectCache.get(kernelId)
      if (cached && Date.now() < cached.expiresAt)
        return cached.result
    }

    const executable = await this.resolveExecutable(kernelId, options.refresh)
    const timeoutMs = this.options.probeTimeoutMs ?? 8000
    const version = executable && await this.probeVersion(executable, timeoutMs, options.signal)
    if (!executable || !version) {
      const missing: DetectedKernel = {
        id: kernelId,
        installed: false,
        auth: 'missing',
        hint: executable
          ? `${KERNEL_META[kernelId].name} CLI failed its --version check.`
          : `${KERNEL_META[kernelId].name} CLI (${KERNEL_META[kernelId].command}) was not found.`,
      }
      if (!options.signal?.aborted)
        this.detectCache.set(kernelId, { result: missing, expiresAt: Date.now() + DETECT_TTL_MS })
      return missing
    }

    const authResult = await this.probeAuth(kernelId, executable, timeoutMs, options.signal)

    const result: DetectedKernel = {
      id: kernelId,
      installed: true,
      executable,
      version,
      auth: authResult.status,
      ...(authResult.detail ? { authDetail: authResult.detail } : {}),
    }
    this.detectCache.set(kernelId, { result, expiresAt: Date.now() + DETECT_TTL_MS })
    return result
  }

  async detect(
    kernelIds: readonly KernelId[] = KERNEL_IDS,
    options: { refresh?: boolean, signal?: AbortSignal } = {},
  ): Promise<DetectedKernel[]> {
    return await Promise.all(kernelIds.map(id => this.detectOne(id, options)))
  }

  private async probeVersion(executable: ResolvedExecutable, timeoutMs: number, signal?: AbortSignal): Promise<string | undefined> {
    const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, '--version'], {
      timeoutMs,
      maxBytes: 16 * 1024,
      signal,
    })
    if (res.code === 0 && !res.spawnError && !res.aborted && !res.timedOut)
      return parseVersion(`${res.stdout}\n${res.stderr}`)
    return undefined
  }

  private async probeAuth(
    kernelId: KernelId,
    executable: ResolvedExecutable,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ status: AuthStatus, detail?: string }> {
    if (kernelId === 'codex') {
      const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, 'login', 'status'], {
        timeoutMs,
        maxBytes: 16 * 1024,
        signal,
      })
      const combined = `${res.stdout}\n${res.stderr}`.trim()
      if (res.code === 0 && !/not logged in/i.test(combined))
        return { status: 'ok', detail: 'Signed in' }
      if (res.code === 1 || /not logged in/i.test(combined))
        return { status: 'missing', detail: 'Not logged in' }
      return { status: 'unknown' }
    }

    if (kernelId === 'claude') {
      const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, 'auth', 'status'], {
        timeoutMs,
        maxBytes: 16 * 1024,
        signal,
      })
      const combined = `${res.stdout}\n${res.stderr}`.trim()
      if (res.code === 0 && !/"loggedIn"\s*:\s*false/i.test(combined))
        return { status: 'ok', detail: 'Signed in' }
      if (res.code !== null && !res.timedOut && !res.aborted)
        return { status: 'missing', detail: 'Not signed in' }
      // Fallback passive credential file check when status command times out
      const credPath = join(homedir(), '.claude', '.credentials.json')
      if (hasJsonField(credPath, ['claudeAiOauth', 'accessToken', 'refreshToken']))
        return { status: 'ok', detail: 'Credentials file present' }
      return { status: 'unknown' }
    }

    // agy (Antigravity)
    const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, 'login', '--status'], {
      timeoutMs,
      maxBytes: 16 * 1024,
      signal,
    })
    if (res.code === 0)
      return { status: 'ok', detail: 'Signed in' }
    if (res.code !== null && !res.timedOut && !res.aborted && !res.spawnError)
      return { status: 'missing', detail: 'Not signed in' }

    // Passive fallback: OS keyring metadata (never reading secrets) or token files
    const passive = await this.probeAgyPassiveAuth(signal)
    if (passive)
      return { status: 'ok', detail: passive }
    return { status: 'unknown' }
  }

  private async probeAgyPassiveAuth(signal?: AbortSignal): Promise<string | undefined> {
    if (process.platform === 'win32') {
      const res = await runBoundedCommand('cmdkey', ['/list'], { timeoutMs: 3000, maxBytes: 64 * 1024, signal })
      if (res.code === 0 && /gemini:antigravity/i.test(res.stdout))
        return 'Windows Credential Manager'
    }
    else if (process.platform === 'darwin') {
      const res = await runBoundedCommand('/usr/bin/security', ['find-generic-password', '-s', 'gemini', '-a', 'antigravity'], {
        timeoutMs: 3000,
        maxBytes: 16 * 1024,
        signal,
      })
      if (res.code === 0)
        return 'macOS Keychain'
    }

    const home = homedir()
    const files = [
      join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
      join(home, '.gemini', 'antigravity-acp', 'acp_token.json'),
    ]
    for (const file of files) {
      if (hasJsonField(file, ['refresh_token', 'token']))
        return 'OAuth token file'
    }
    return undefined
  }
}

export function buildDiscoveryEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return cleanEnv(extra)
}
