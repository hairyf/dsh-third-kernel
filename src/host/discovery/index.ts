import type { AuthErrorKind, AuthStatus, KernelId, KernelInstallSpec } from '../../shared/types'
import { accessSync, constants, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve, win32 } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { KERNEL_IDS, KERNEL_META } from '../../shared/constants'
import { isNetworkError } from '../utils/network'
import { cleanEnv, envForExecutable, runBoundedCommand, withProbeEnv } from '../utils/process'
import { codexConfigSkipsOpenAiAuth } from './codex-provider'

export interface ResolvedExecutable {
  /** Direct file to spawn (`node` when unwrapping a verified vendor `.cmd`, or the binary itself). */
  readonly file: string
  /** Leading arguments before subcommand args (e.g. `[vendorCliJs]` for unwrapped shims). */
  readonly prefixArgs: readonly string[]
  /** Human-visible executable path reported in status UI. */
  readonly displayPath: string
  /**
   * Sanitized runtime environment for this executable (PATH hydrated from the
   * discovery search dirs; ELECTRON_RUN_AS_NODE kept only for process.execPath).
   * Present on results returned by KernelDiscovery.resolveExecutable/detectOne;
   * absent on the low-level helpers and on test stubs (callers fall back to
   * envForExecutable(executable.file)).
   */
  readonly env?: NodeJS.ProcessEnv
  /** Same as env plus the MISE_OFFLINE=1 background-probe default. For probes/listModels only. */
  readonly probeEnv?: NodeJS.ProcessEnv
}

export interface DetectedKernel {
  readonly id: KernelId
  readonly installed: boolean
  readonly executable?: ResolvedExecutable
  readonly version?: string
  readonly auth: AuthStatus
  readonly authError?: AuthErrorKind
  readonly authDetail?: string
  /** Codex reports no OpenAI login, but the selected provider does not require one. */
  readonly authViaProvider?: true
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

function directoryNames(dir: string): readonly string[] {
  try {
    return readdirSync(dir)
  }
  catch {
    return []
  }
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u

function parseBundledSemver(value: string): { major: number, minor: number, patch: number, pre: string[] | null } | null {
  const match = SEMVER_RE.exec(value.trim())
  if (!match)
    return null
  const pre = match[4] === undefined ? null : match[4].split('.')
  if (pre !== null && pre.includes(''))
    return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre }
}

function compareBundledSemver(a: string, b: string): number {
  const left = parseBundledSemver(a)
  const right = parseBundledSemver(b)
  if (!left || !right)
    return 0
  if (left.major !== right.major)
    return left.major > right.major ? 1 : -1
  if (left.minor !== right.minor)
    return left.minor > right.minor ? 1 : -1
  if (left.patch !== right.patch)
    return left.patch > right.patch ? 1 : -1
  if (left.pre === null && right.pre === null)
    return 0
  if (left.pre === null)
    return 1
  if (right.pre === null)
    return -1
  const len = Math.max(left.pre.length, right.pre.length)
  for (let i = 0; i < len; i++) {
    const l = left.pre[i]
    const r = right.pre[i]
    if (l === undefined)
      return -1
    if (r === undefined)
      return 1
    if (l === r)
      continue
    const lNum = /^\d+$/u.test(l)
    const rNum = /^\d+$/u.test(r)
    if (lNum && rNum) {
      const diff = Number(l) - Number(r)
      if (diff !== 0)
        return diff > 0 ? 1 : -1
      continue
    }
    if (lNum !== rNum)
      return lNum ? -1 : 1
    return l > r ? 1 : -1
  }
  return 0
}

/**
 * Claude desktop keeps account/version/build/claude.exe under
 * LOCALAPPDATA\Claude-Data. DS Bot only accepts the highest semver directory
 * that carries both claude.exe and its .verified marker (a half-downloaded
 * build can leave a runnable-looking exe behind).
 */
export function bundledClaudeExecutable(
  localAppData: string,
  readDirs: (dir: string) => readonly string[] = directoryNames,
  fileExists: (path: string) => boolean = isExecutableFile,
): string | undefined {
  const base = win32.join(localAppData, 'Claude-Data')
  let newest: string | undefined
  let executable: string | undefined
  for (const pkg of readDirs(base)) {
    const versions = win32.join(base, pkg, 'claude-code')
    for (const version of readDirs(versions)) {
      if (!parseBundledSemver(version) || (newest !== undefined && compareBundledSemver(version, newest) <= 0))
        continue
      const dir = win32.join(versions, version)
      for (const build of readDirs(dir)) {
        const root = win32.join(dir, build)
        const cli = win32.join(root, 'claude.exe')
        if (!fileExists(win32.join(root, '.verified')) || !fileExists(cli))
          continue
        newest = version
        executable = cli
        break
      }
    }
  }
  return executable
}

const WINDOWS_CODEX_PACKAGES_KEY = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'

/** Parse `reg query ... /f OpenAI.Codex_ /d` output (testable without spawning reg.exe). */
export function bundledCodexExecutableFromRegistry(
  output: string,
  fileExists: (path: string) => boolean = isExecutableFile,
): string | undefined {
  const roots: string[] = []
  for (const line of String(output ?? '').split(/\r?\n/)) {
    const prefix = /^[ \t]*PackageRootFolder[ \t]+REG_SZ[ \t]+/i.exec(line)
    if (prefix)
      roots.push(line.slice(prefix[0].length).trim())
  }
  const filtered = roots
    .filter(root => win32.isAbsolute(root) && /^OpenAI\.Codex_/iu.test(win32.basename(root)))
  filtered.sort((a, b) => win32.basename(b).localeCompare(win32.basename(a), 'en', { numeric: true }))
  return filtered.map(root => win32.join(root, 'app', 'resources', 'codex.exe')).find(fileExists)
}

async function findWindowsBundledCodex(): Promise<ResolvedExecutable | undefined> {
  if (process.platform !== 'win32')
    return undefined
  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !win32.isAbsolute(systemRoot))
    return undefined
  const result = await runBoundedCommand(win32.join(systemRoot, 'System32', 'reg.exe'), [
    'query',
    WINDOWS_CODEX_PACKAGES_KEY,
    '/s',
    '/f',
    'OpenAI.Codex_',
    '/d',
  ], { timeoutMs: 3000, maxBytes: 128 * 1024 })
  if (result.code !== 0 || result.spawnError || result.timedOut || result.aborted || result.overflowed)
    return undefined
  const file = bundledCodexExecutableFromRegistry(result.stdout)
  return file ? { file, prefixArgs: [], displayPath: file } : undefined
}

function findWindowsBundledExecutable(kernelId: KernelId): ResolvedExecutable | undefined {
  if (process.platform !== 'win32')
    return undefined
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData)
    return undefined

  if (kernelId === 'claude') {
    const file = bundledClaudeExecutable(localAppData)
    return file ? { file, prefixArgs: [], displayPath: file } : undefined
  }
  return undefined
}

/**
 * DS Bot probeVersion semantics: ANSI-free line selection rather than the
 * first number anywhere. A keychain/TLS warning printed before the real
 * version line must not become the reported version.
 */
export function parseVersion(text: string): string | undefined {
  const lines = stripVTControlCharacters(String(text ?? ''))
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const noise = (line: string): boolean => /^(?:error|warn(?:ing)?):/iu.test(line)
  const usable = lines.filter(line => !noise(line))
  const selected = usable.find(line => /\d+\.\d+/.test(line)) ?? usable[0]
  if (!selected)
    return undefined
  return /\d+\.\d+(?:\.\d+)?(?:-[0-9A-Z.-]+)?/i.exec(selected)?.[0]
}

export function parseJsonSignIn(stdout: string): boolean | null {
  const trimmed = String(stdout ?? '').trim()
  if (trimmed === '')
    return null
  const candidate = trimmed.startsWith('{') ? trimmed : trimmed.match(/\{[\s\S]*\}$/u)?.[0]
  if (!candidate)
    return null
  try {
    const parsed = JSON.parse(candidate) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      return null
    const record = parsed as Record<string, unknown>
    for (const key of ['loggedIn', 'logged_in', 'authenticated', 'signedIn', 'signed_in']) {
      if (typeof record[key] === 'boolean')
        return record[key]
    }
  }
  catch {}
  return null
}

/** DS Bot classifySignIn text/JSON classification (null means inconclusive). */
export function classifySignIn(stdout: string, stderr = ''): boolean | null {
  const text = `${stdout ?? ''}\n${stderr ?? ''}`
  if (isNetworkError(text))
    return null
  const fromStdout = parseJsonSignIn(stdout)
  if (fromStdout !== null)
    return fromStdout
  const fromStderr = parseJsonSignIn(stderr)
  if (fromStderr !== null)
    return fromStderr
  if (/not (?:logged|signed) in|not authenticated|unauthenticated|partially authenticated|no (?:active )?(?:account|credentials|token)|please (?:log ?in|sign ?in|authenticate)|\b(?:signed|logged) out\b/iu.test(text))
    return false
  if (/(?:logged|signed) in/iu.test(text) || /^authenticated(?:\s|$|[:.,])/imu.test(text))
    return true
  return null
}

/**
 * Codex status usually writes a single account line to stderr. A diagnostic
 * like "could not determine if logged in" is not evidence of an account.
 */
function statusVerdict(stdout: string, stderr: string): boolean | null {
  if (isNetworkError(`${stdout}\n${stderr}`))
    return null
  const verdicts = new Set<boolean>()
  for (const stream of [stdout, stderr]) {
    const json = parseJsonSignIn(stream)
    if (json !== null) {
      verdicts.add(json)
      continue
    }
    for (const line of stream.split('\n')) {
      const text = line.trim()
      // Enterprise LLM Gateway mode reports `Signed in via ...` (#38).
      if (/^(?:(?:logged|signed) in(?: (?:as|using|with|via) .+)?|authenticated(?: (?:as|using|with|via) .+)?)[.!]?$/iu.test(text))
        verdicts.add(true)
      // Match a status, not e.g. `cannot tell whether you are signed out`.
      else if (/^(?:error:\s*)?(?:you are )?(?:not (?:logged in|signed in|authenticated)|unauthenticated|partially authenticated|no (?:active )?(?:account|credentials|token)|please (?:log ?in|sign ?in|authenticate)|(?:signed|logged) out)\b/iu.test(text))
        verdicts.add(false)
    }
  }
  return verdicts.size === 1 ? verdicts.has(true) : null
}

function containsNonEmptyString(value: unknown): boolean {
  if (typeof value === 'string')
    return value.trim() !== ''
  if (Array.isArray(value))
    return value.some(item => containsNonEmptyString(item))
  if (value !== null && typeof value === 'object')
    return Object.values(value as Record<string, unknown>).some(item => containsNonEmptyString(item))
  return false
}

/**
 * DS Bot's Claude credential-file fallback: only reached after a status
 * command that actually completed but was inconclusive. A timed-out probe
 * must not consult a file that may outlive a sign-out (the plugin's
 * no-stale-file rule).
 */
function hasClaudeCredentialFile(env: NodeJS.ProcessEnv): boolean {
  const configured = typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : ''
  const file = configured && isAbsolute(configured)
    ? join(configured, '.credentials.json')
    : join(homedir(), '.claude', '.credentials.json')
  try {
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
    if (!text)
      return false
    return containsNonEmptyString(JSON.parse(text) as unknown)
  }
  catch {
    return false
  }
}

const AUTH_STATUS_ARGS: Readonly<Record<KernelId, readonly string[]>> = {
  codex: ['login', 'status'],
  claude: ['auth', 'status'],
  agy: ['login', '--status'],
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
  private latestProbe = new Map<KernelId, symbol>()

  constructor(options: DiscoveryOptions = {}) {
    this.options = options
  }

  /** Read-only snapshot for an in-flight tool receipt, not a new prompt. */
  current(kernelId: KernelId): DetectedKernel | undefined {
    return this.detectCache.get(kernelId)?.result
  }

  invalidate(kernelId?: KernelId): void {
    this.searchDirCache = undefined
    if (kernelId) {
      this.latestProbe.delete(kernelId)
      this.detectCache.delete(kernelId)
    }
    else {
      this.latestProbe.clear()
      this.detectCache.clear()
    }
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
      if (!dir || !isAbsolute(dir))
        return
      const normalized = process.platform === 'win32' ? dir.toLowerCase() : dir
      if (seen.has(normalized))
        return
      seen.add(normalized)
      dirs.push(dir)
    }

    // 1. Current process PATH
    for (const part of (process.env.PATH ?? '').split(delimiter)) {
      const dir = part.trim()
      add(process.platform === 'win32' ? dir.replace(/^"(.*)"$/, '$1') : dir)
    }

    // 2. POSIX login-shell PATH. A GUI-launched host inherits a sparse PATH
    // (nvm/mise/homebrew installs live in the login shell), so read it early,
    // immediately after the process PATH, like DS Bot's found.dirs.
    if (process.platform !== 'win32') {
      const shell = process.env.SHELL || '/bin/sh'
      if (existsSync(shell)) {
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

    // 3. Global npm prefix, which may not be on a desktop host's PATH.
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

    // 4. Managed install locations first-class
    add(managedAgyBinDir())
    const managedNpm = managedNpmPrefixDir()
    add(process.platform === 'win32' ? managedNpm : join(managedNpm, 'bin'))
    add(join(managedNpm, 'node_modules', '.bin'))

    // 5. Common user/package-manager bin directories
    const home = homedir()
    if (process.platform === 'win32') {
      // Desktop's own npm may install alongside its embedded runtime.
      add(dirname(process.execPath))
      add(join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'))
      if (process.env.LOCALAPPDATA) {
        add(join(process.env.LOCALAPPDATA, 'pnpm'))
        add(join(process.env.LOCALAPPDATA, 'agy', 'bin'))
        add(join(process.env.LOCALAPPDATA, 'Programs', 'agy'))
      }
      add(join(home, 'scoop', 'shims'))
      add(join(home, '.local', 'bin'))
      add(join(home, '.bun', 'bin'))
      add(join(home, '.cargo', 'bin'))
      add(join(home, 'bin'))
    }
    else {
      add(join(home, '.local', 'bin'))
      add(join(home, '.npm-global', 'bin'))
      add(join(home, '.bun', 'bin'))
      add(join(home, '.cargo', 'bin'))
      add(join(home, 'bin'))
      add(process.platform === 'darwin' ? join(home, 'Library', 'pnpm') : join(home, '.local', 'share', 'pnpm'))
      add('/opt/homebrew/bin')
      add('/usr/local/bin')
    }

    return dirs
  }

  async resolveExecutable(kernelId: KernelId, forceRefresh = false): Promise<ResolvedExecutable | undefined> {
    if (this.options.resolveExecutable)
      return await this.options.resolveExecutable(kernelId)
    const dirs = await this.getSearchDirs(forceRefresh)
    const cmd = KERNEL_META[kernelId].command
    const attachEnv = (resolved: ResolvedExecutable): ResolvedExecutable => {
      const env = envForExecutable(resolved.file, undefined, { pathDirs: dirs })
      return { ...resolved, env, probeEnv: withProbeEnv(env) }
    }
    for (const dir of dirs) {
      const resolved = process.platform === 'win32'
        ? resolveCandidateFile(join(dir, `${cmd}.exe`), kernelId)
        ?? windowsNativeExecutable(dir, kernelId)
        ?? (kernelId === 'agy' ? undefined : resolveCandidateFile(join(dir, `${cmd}.cmd`), kernelId))
        : resolveCandidateFile(join(dir, cmd), kernelId)
      if (resolved)
        return attachEnv(resolved)
    }
    if (kernelId === 'codex') {
      const bundled = await findWindowsBundledCodex()
      if (bundled)
        return attachEnv(bundled)
    }
    const bundled = findWindowsBundledExecutable(kernelId)
    return bundled ? attachEnv(bundled) : undefined
  }

  async detectOne(kernelId: KernelId, options: { refresh?: boolean, signal?: AbortSignal } = {}): Promise<DetectedKernel> {
    options.signal?.throwIfAborted()
    if (!options.refresh) {
      const cached = this.detectCache.get(kernelId)
      if (cached && Date.now() < cached.expiresAt)
        return cached.result
    }

    // A login, install or forced refresh can supersede a slow background probe.
    // Return its result to its own caller, but never repopulate a newer cache.
    const probe = Symbol(kernelId)
    this.latestProbe.set(kernelId, probe)
    const executable = await this.resolveExecutable(kernelId, options.refresh)
    options.signal?.throwIfAborted()
    const timeoutMs = this.options.probeTimeoutMs ?? 8000
    const version = executable && await this.probeVersion(executable, timeoutMs, options.signal)
    options.signal?.throwIfAborted()
    if (!executable || !version) {
      const missing: DetectedKernel = {
        id: kernelId,
        installed: false,
        auth: 'missing',
        hint: executable
          ? `${KERNEL_META[kernelId].name} CLI failed its --version check.`
          : `${KERNEL_META[kernelId].name} CLI (${KERNEL_META[kernelId].command}) was not found.`,
      }
      if (this.latestProbe.get(kernelId) === probe)
        this.detectCache.set(kernelId, { result: missing, expiresAt: Date.now() + DETECT_TTL_MS })
      return missing
    }

    const authResult = await this.inventoryAuth(kernelId, executable, options.signal)

    const result: DetectedKernel = {
      id: kernelId,
      installed: true,
      executable,
      version,
      ...authResult,
    }
    if (this.latestProbe.get(kernelId) === probe)
      this.detectCache.set(kernelId, { result, expiresAt: Date.now() + DETECT_TTL_MS })
    return result
  }

  /** Reuse only the installation metadata; CLI login/logout can occur outside DSH. */
  async recheckAuth(kernelId: KernelId, signal?: AbortSignal): Promise<DetectedKernel> {
    signal?.throwIfAborted()
    const cached = this.detectCache.get(kernelId)
    const executable = cached?.result.executable
    const entry = executable?.prefixArgs[0]
    if (!cached || !executable || !existsSync(executable.file)
      || (entry && isAbsolute(entry) && !existsSync(entry))) {
      return this.detectOne(kernelId, { refresh: true, signal })
    }
    if (Date.now() >= cached.expiresAt)
      return this.detectOne(kernelId, { signal })

    const probe = Symbol(kernelId)
    this.latestProbe.set(kernelId, probe)
    const auth = await this.inventoryAuth(kernelId, executable, signal)
    // A newer completed refresh (e.g. explicit logout) supersedes this
    // verdict for the caller too, not just for the next reader of the cache.
    const published = this.detectCache.get(kernelId)
    if (published !== cached) {
      if (published)
        return published.result
      return { id: kernelId, installed: true, executable, auth: 'unknown', authDetail: 'Sign-in check invalidated' }
    }
    // Reuse only installation metadata. Never carry a provider exemption
    // across a config change, sign-in, or inconclusive CLI recheck.
    const { id, installed, version } = cached.result
    const result = { id, installed, executable, version, ...auth }
    // Do not resurrect an invalidated entry or extend the installation TTL.
    if (this.latestProbe.get(kernelId) === probe && this.detectCache.get(kernelId) === cached)
      this.detectCache.set(kernelId, { result, expiresAt: cached.expiresAt })
    return result
  }

  async detect(
    kernelIds: readonly KernelId[] = KERNEL_IDS,
    options: { refresh?: boolean, signal?: AbortSignal } = {},
  ): Promise<DetectedKernel[]> {
    return await Promise.all(kernelIds.map(id => this.detectOne(id, options)))
  }

  private async probeVersion(executable: ResolvedExecutable, timeoutMs: number, signal?: AbortSignal): Promise<string | undefined> {
    const env = executable.probeEnv ?? withProbeEnv(executable.env ?? envForExecutable(executable.file))
    const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, '--version'], {
      timeoutMs,
      maxBytes: 16 * 1024,
      signal,
      env,
    })
    if (res.code === 0 && !res.spawnError && !res.aborted && !res.timedOut && !res.overflowed)
      return parseVersion(`${res.stdout}\n${res.stderr}`)
    return undefined
  }

  // Only repeat the read-only inventory command. Never retry a user prompt,
  // login or logout, and never convert a previous success into a new grant.
  private async inventoryAuth(kernelId: KernelId, executable: ResolvedExecutable, signal?: AbortSignal): Promise<Pick<DetectedKernel, 'auth' | 'authDetail' | 'authViaProvider' | 'authError'>> {
    const deadline = Date.now() + (this.options.probeTimeoutMs ?? 8000)
    const previous = this.detectCache.get(kernelId)?.result
    const first = await this.probeAuth(kernelId, executable, signal)
    if (first.auth === 'ok' || first.authViaProvider || (first.auth === 'missing' && previous?.auth !== 'ok'))
      return first
    if (deadline - Date.now() < 300)
      return first.auth === 'unknown' ? first : { auth: 'unknown', authDetail: 'Could not verify sign-in' }
    await delay(100, undefined, { signal })
    signal?.throwIfAborted()
    const second = await this.probeAuth(kernelId, executable, signal, { timeoutMs: Math.max(1, deadline - Date.now()) })
    if (second.auth === 'unknown' && !second.authError && first.authError)
      return first
    return second
  }

  async probeAuth(
    kernelId: KernelId,
    executable: ResolvedExecutable,
    signal?: AbortSignal,
    options: { raw?: boolean, timeoutMs?: number } = {},
  ): Promise<Pick<DetectedKernel, 'auth' | 'authDetail' | 'authViaProvider' | 'authError'>> {
    const env = executable.probeEnv ?? withProbeEnv(executable.env ?? envForExecutable(executable.file))
    const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, ...AUTH_STATUS_ARGS[kernelId]], {
      timeoutMs: options.timeoutMs ?? this.options.probeTimeoutMs ?? 8000,
      maxBytes: 16 * 1024,
      signal,
      env,
    })
    signal?.throwIfAborted()
    const output = stripVTControlCharacters(res.stdout).trim()
    const diagnostic = stripVTControlCharacters(res.stderr).trim()
    const networkError = isNetworkError(`${output}\n${diagnostic}`)
    // Token files and keyring entries can outlive a sign-out.
    if (res.spawnError || res.timedOut || res.aborted || res.overflowed || res.code === null) {
      if (networkError || (res.timedOut && kernelId === 'agy'))
        return { auth: 'unknown', authError: 'network', authDetail: 'Network error while verifying sign-in' }
      return { auth: 'unknown', authDetail: 'Could not verify sign-in' }
    }
    const verdict = statusVerdict(output, diagnostic)
    const empty = !output && !diagnostic
    // A positive status line must pair with exit 0; a nonzero exit remains
    // inconclusive even when the text claims a sign-in (#38).
    if (res.code === 0 && verdict === true && !networkError)
      return { auth: 'ok', authDetail: 'Signed in' }
    if (networkError)
      return { auth: 'unknown', authError: 'network', authDetail: 'Network error while verifying sign-in' }
    if (kernelId === 'codex') {
      // The exit code alone cannot distinguish an account from an error or
      // an unsupported subcommand. Only a definite negative needs the config.
      if (verdict === null || (verdict && res.code !== 0))
        return { auth: 'unknown', authDetail: 'Could not verify sign-in' }
      if (!verdict && !options.raw) {
        const viaProvider = await codexConfigSkipsOpenAiAuth(env)
        signal?.throwIfAborted()
        if (viaProvider)
          return { auth: 'unknown', authViaProvider: true, authDetail: 'Provider does not require OpenAI sign-in' }
      }
    }
    if (verdict === false)
      return { auth: 'missing', authDetail: 'Not signed in' }
    // Legacy Claude builds may print nothing and legacy agy builds may print
    // `ok` on success. Only non-raw inventory probes accept those exact shapes
    // with exit 0: arbitrary exit-0 text and empty agy output are not proof of
    // sign-in, while timeouts and spawn failures returned above.
    const legacyStatus = !options.raw && (
      (kernelId === 'claude' && empty)
      || (kernelId === 'agy' && output === 'ok' && !diagnostic)
    )
    if (res.code === 0 && legacyStatus)
      return { auth: 'ok', authDetail: 'Signed in' }
    // The status command ran and was inconclusive (not timed out): DS Bot's
    // Claude credential-file fallback. A stale file is never consulted after
    // a failed probe or when the CLI explicitly says it is signed out.
    if (kernelId === 'claude' && !options.raw && empty && res.code === 1 && hasClaudeCredentialFile(executable.env ?? process.env))
      return { auth: 'ok', authDetail: 'Signed in' }
    // Exit 1 also covers keyring contention, network and startup errors. In
    // particular, agy 1.6.x emits an explicit 'not signed in' on actual logout.
    return { auth: 'unknown', authDetail: 'Could not verify sign-in' }
  }
}

export function buildDiscoveryEnv(extra?: Record<string, string | undefined>, pathDirs?: readonly string[]): NodeJS.ProcessEnv {
  return cleanEnv(extra, pathDirs && pathDirs.length > 0 ? { pathDirs } : undefined)
}
