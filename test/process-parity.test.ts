import type { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sanitizeLoginUrl, scanLoginUrls } from '../src/host/auth'
import { bundledClaudeExecutable, bundledCodexExecutableFromRegistry, classifySignIn, KernelDiscovery, parseJsonSignIn, parseVersion } from '../src/host/discovery'
import { JsonRpcTransport, lineSplitter } from '../src/host/drivers/jsonrpc'
import { locateNpmCliJsInDirs, npmCliJsCandidates } from '../src/host/installer'
import { cleanEnv, envForExecutable, isDroppedEnvKey, processGroupAlive, runBoundedCommand, terminateChild, withEnvOverrides, withLoopbackNoProxy, withProbeEnv } from '../src/host/utils/process'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-tk-parity-')))
  tempDirs.push(dir)
  return dir
}

function envGet(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find(candidate => candidate.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

afterEach(() => {
  vi.unstubAllEnvs()
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('env parity', () => {
  it('drops the injected Git config group (case-insensitive) and DS Bot boundary variables', () => {
    vi.stubEnv('GIT_CONFIG_COUNT', '2')
    vi.stubEnv('GIT_CONFIG_PARAMETERS', '\'user.name=Injected\'')
    vi.stubEnv('GIT_CONFIG_KEY_0', 'user.name')
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'Injected')
    vi.stubEnv('git_config_key_1', 'http.extraHeader')
    vi.stubEnv('git_config_value_1', 'Authorization: fake')
    vi.stubEnv('GIT_CONFIG_GLOBAL', 'C:\\fixture\\global.gitconfig')
    vi.stubEnv('GIT_CONFIG_SYSTEM', 'C:\\fixture\\system.gitconfig')
    vi.stubEnv('ACP_BACKEND', 'other-backend')
    vi.stubEnv('XAI_API_KEY', 'xai-secret')
    vi.stubEnv('ANTIGRAVITY_API_KEY', 'antigravity-secret')
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    vi.stubEnv('DS_BOT_MODE', 'team')
    vi.stubEnv('DSH_SESSION_ID', 'session')

    const env = cleanEnv()
    expect(Object.keys(env).filter(key => /^GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)$/i.test(key))).toEqual([])
    expect(env.GIT_CONFIG_GLOBAL).toBe('C:\\fixture\\global.gitconfig')
    expect(env.GIT_CONFIG_SYSTEM).toBe('C:\\fixture\\system.gitconfig')
    for (const key of ['ACP_BACKEND', 'XAI_API_KEY', 'ANTIGRAVITY_API_KEY', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', 'DS_BOT_MODE', 'DSH_SESSION_ID'])
      expect(env[key]).toBeUndefined()

    expect(isDroppedEnvKey('git_config_count')).toBe(true)
    expect(isDroppedEnvKey('Git_Config_Value_9')).toBe(true)
    expect(isDroppedEnvKey('GIT_CONFIG_GLOBAL')).toBe(false)
    expect(isDroppedEnvKey('ANTIGRAVITY_TOKEN')).toBe(true)
    expect(isDroppedEnvKey('AGY_CLI_FORCE_FILE_TOKEN_STORAGE')).toBe(true)
  })

  it('hydrates child PATH from discovery dirs and attaches runtime/probe env to resolved executables', async () => {
    vi.stubEnv('MISE_OFFLINE', '')
    const dir = makeTempDir()
    const command = process.platform === 'win32' ? 'codex.exe' : 'codex'
    writeFileSync(join(dir, command), 'fixture', { mode: 0o755 })
    const discovery = new KernelDiscovery({ searchDirs: async () => [dir] })
    const resolved = await discovery.resolveExecutable('codex')
    expect(resolved).toBeDefined()
    expect(resolved!.env).toBeDefined()
    expect(resolved!.probeEnv).toBeDefined()
    expect(envGet(resolved!.env!, 'PATH')).toBe(dir)
    expect(envGet(resolved!.probeEnv!, 'PATH')).toBe(dir)
    expect(envGet(resolved!.env!, 'MISE_OFFLINE')).toBe('')
    expect(envGet(resolved!.probeEnv!, 'MISE_OFFLINE')).toBe('1')
    expect(resolved!.env).not.toBe(resolved!.probeEnv)
  })

  it('restores ELECTRON_RUN_AS_NODE only when the executed file is process.execPath', () => {
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    expect(envForExecutable(process.execPath).ELECTRON_RUN_AS_NODE).toBe('1')
    expect(envForExecutable('/not/our/node').ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('leaves NO_PROXY=* intact and preserves distinct upper/lower POSIX lists', () => {
    expect(withLoopbackNoProxy({ NO_PROXY: '*' }, { platform: 'win32' })).toEqual({ NO_PROXY: '*' })
    const posixWildcard = withLoopbackNoProxy({ NO_PROXY: '*', no_proxy: 'example.com' }, { platform: 'linux' })
    expect(posixWildcard.NO_PROXY).toBe('*')
    expect(posixWildcard.no_proxy).toContain('example.com')
    expect(posixWildcard.no_proxy).toContain('[::1]')

    const split = withLoopbackNoProxy({ NO_PROXY: 'a.example', no_proxy: 'b.example' }, { platform: 'linux' })
    expect(split.NO_PROXY).toBe('a.example,127.0.0.1,localhost,::1,[::1]')
    expect(split.no_proxy).toBe('b.example,127.0.0.1,localhost,::1,[::1]')
  })

  it('folds Windows NO_PROXY casings into one canonical key', () => {
    const env = withLoopbackNoProxy({ No_Proxy: 'custom.example', OTHER: 'x' }, { platform: 'win32' })
    expect(env.NO_PROXY).toContain('custom.example')
    expect(env.NO_PROXY).toContain('[::1]')
    expect(Object.keys(env).filter(key => key.toUpperCase() === 'NO_PROXY')).toEqual(['NO_PROXY'])
  })

  it('merges extra proxy env after loopback and dedupes keys case-insensitively', () => {
    vi.stubEnv('NO_PROXY', 'host.example')
    const env = cleanEnv({ NO_PROXY: 'extra.example', HTTPS_PROXY: 'http://127.0.0.1:7890' })
    expect(env.NO_PROXY).toContain('extra.example')
    expect(env.NO_PROXY).not.toContain('host.example')
    expect(env.NO_PROXY).toContain('127.0.0.1')
    expect(env.NO_PROXY).toContain('[::1]')

    const merged = withEnvOverrides({ https_proxy: 'old', Path: 'old-path', keep: '1' }, { HTTPS_PROXY: 'new', PATH: 'new-path' })
    expect(Object.keys(merged).filter(key => key.toUpperCase() === 'HTTPS_PROXY')).toEqual(['HTTPS_PROXY'])
    expect(merged.HTTPS_PROXY).toBe('new')
    expect(Object.keys(merged).filter(key => key.toUpperCase() === 'PATH')).toEqual(['PATH'])
    expect(merged.PATH).toBe('new-path')
    expect(merged.keep).toBe('1')
  })

  it('sets MISE_OFFLINE only for background probes and keeps an explicit non-empty value', () => {
    expect(withProbeEnv({ PATH: '/usr/bin' }).MISE_OFFLINE).toBe('1')
    expect(withProbeEnv({ MISE_OFFLINE: '   ' }).MISE_OFFLINE).toBe('1')
    expect(withProbeEnv({ MISE_OFFLINE: '0' }).MISE_OFFLINE).toBe('0')
    const lower = withProbeEnv({ mise_offline: '1' })
    expect(lower.MISE_OFFLINE).toBeUndefined()
    expect(lower.mise_offline).toBe('1')
  })
})

describe('discovery parity helpers', () => {
  it('picks the newest OpenAI.Codex_ Store package and ignores non-Store roots', () => {
    const older = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.9.0.0_x64__abc'
    const newer = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.10.0.0_x64__abc'
    const unrelated = 'C:\\Program Files\\WindowsApps\\Other.App_99.0.0.0_x64__abc'
    const output = [
      'HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\OpenAI.Codex_26.9.0.0_x64__abc',
      `    PackageRootFolder    REG_SZ    ${older}`,
      '    PackageID    REG_SZ    OpenAI.Codex_26.9.0.0_x64__abc',
      `    PackageRootFolder    REG_SZ    ${newer}`,
      `    PackageRootFolder    REG_SZ    ${unrelated}`,
      '    PackageRootFolder    REG_SZ    relative\\OpenAI.Codex_1.0.0',
    ].join('\r\n')
    const olderExe = win32.join(older, 'app', 'resources', 'codex.exe')
    const newerExe = win32.join(newer, 'app', 'resources', 'codex.exe')
    expect(bundledCodexExecutableFromRegistry(output, file => file === olderExe || file === newerExe)).toBe(newerExe)
    expect(bundledCodexExecutableFromRegistry(`    PackageRootFolder    REG_SZ    ${unrelated}`, () => true)).toBeUndefined()
    expect(bundledCodexExecutableFromRegistry('    PackageRootFolder    REG_SZ    relative\\OpenAI.Codex_1.0.0', () => true)).toBeUndefined()
  })

  it('uses semver and requires .verified + claude.exe for bundled Claude', () => {
    const base = 'C:\\Users\\tester\\AppData\\Local'
    const account = win32.join(base, 'Claude-Data', 'acct')
    const versions = win32.join(account, 'claude-code')
    const builds = new Map<string, readonly string[]>([
      [win32.join(base, 'Claude-Data'), ['acct']],
      [versions, ['1.9.0', '1.10.0', '2.1.351', 'garbage']],
      [win32.join(versions, '1.9.0'), ['build']],
      [win32.join(versions, '1.10.0'), ['build']],
      [win32.join(versions, '2.1.351'), ['build']],
      [win32.join(versions, 'garbage'), ['build']],
    ])
    const files = new Set<string>()
    const addValid = (version: string): void => {
      const root = win32.join(versions, version, 'build')
      files.add(win32.join(root, '.verified'))
      files.add(win32.join(root, 'claude.exe'))
    }
    addValid('1.9.0')
    addValid('1.10.0')
    // The highest semver has claude.exe but no .verified: it is a partial download.
    files.add(win32.join(versions, '2.1.351', 'build', 'claude.exe'))
    const result = bundledClaudeExecutable(base, dir => builds.get(dir) ?? [], file => files.has(file))
    expect(result).toBe(win32.join(versions, '1.10.0', 'build', 'claude.exe'))
    expect(result).not.toBe(win32.join(versions, '1.9.0', 'build', 'claude.exe'))
  })

  it('parses versions from the version line, not a warning line containing a number', () => {
    expect(parseVersion('\u001B[31mwarning: failed to read keychain item 2.0\u001B[0m\ncodex-cli 0.177.4\n')).toBe('0.177.4')
    expect(parseVersion('Error: TLS handshake 1.2\n2.1.351 (Claude Code)\n')).toBe('2.1.351')
    expect(parseVersion('warning: 1.2\nerror: 2.3\n')).toBeUndefined()
  })

  it('classifies DS Bot sign-in JSON/text variants', () => {
    expect(parseJsonSignIn('{"loggedIn": false}')).toBe(false)
    expect(parseJsonSignIn('noise\n{"logged_in": true}')).toBe(true)
    expect(parseJsonSignIn('{"authenticated": false}')).toBe(false)
    expect(classifySignIn('{"signedIn": true}')).toBe(true)
    expect(classifySignIn('{"authenticated": false}')).toBe(false)
    expect(classifySignIn('You are not authenticated')).toBe(false)
    expect(classifySignIn('no active credentials found')).toBe(false)
    expect(classifySignIn('Please sign in to continue.')).toBe(false)
    expect(classifySignIn('Signed in as user@example.com')).toBe(true)
    expect(classifySignIn('Authenticated')).toBe(true)
    expect(classifySignIn('something unexpected')).toBeNull()
  })

  it('uses a credential-file fallback only after an inconclusive completed Claude probe', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-claude.mjs')
    writeFileSync(stub, `
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('2.1.351'); process.exit(0) }
      if (args[0] === 'auth' && args[1] === 'status') process.exit(1)
      process.exit(2)
    `)
    const configDir = join(dir, 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-token' } }))
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir)
    const discovery = new KernelDiscovery({
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub], displayPath: stub }),
    })
    expect((await discovery.detectOne('claude')).auth).toBe('ok')

    writeFileSync(stub, `
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('2.1.351'); process.exit(0) }
      if (args[0] === 'auth' && args[1] === 'status') { console.error('Not logged in'); process.exit(1) }
    `)
    discovery.invalidate('claude')
    expect((await discovery.detectOne('claude')).auth).toBe('missing')
  })
})

describe('auth URL scanner parity', () => {
  const hosts = ['claude.ai', 'claude.com', 'console.anthropic.com', 'platform.claude.com', 'accounts.google.com', 'antigravity.google']

  it('finds a valid URL embedded in prose or after unrelated links', () => {
    const embedded = 'Visit https://claude.ai/oauth/authorize and paste the code'
    expect(scanLoginUrls(embedded, hosts).map(found => found.url)).toEqual(['https://claude.ai/oauth/authorize'])
    const twoLines = 'https://docs.example.com\nhttps://claude.ai/oauth/authorize\n'
    expect(scanLoginUrls(twoLines, hosts).map(found => found.url)).toEqual(['https://claude.ai/oauth/authorize'])
    const prose = 'Sign in at <https://accounts.google.com/o/oauth2/auth?client_id=abc>.'
    expect(scanLoginUrls(prose, hosts).map(found => found.url)).toEqual(['https://accounts.google.com/o/oauth2/auth?client_id=abc'])
  })

  it('allows subdomains and plain HTTP loopback, rejects credential params/userinfo/bad hosts', () => {
    expect(sanitizeLoginUrl('https://login.claude.ai/oauth/authorize', hosts)).toBe('https://login.claude.ai/oauth/authorize')
    expect(sanitizeLoginUrl('http://127.0.0.1:54545/callback', hosts)).toBe('http://127.0.0.1:54545/callback')
    expect(sanitizeLoginUrl('https://claude.ai/oauth/authorize?code=SECRET', hosts)).toBeUndefined()
    expect(sanitizeLoginUrl('https://claude.ai/oauth/authorize?%63ode=SECRET', hosts)).toBeUndefined()
    expect(sanitizeLoginUrl('https://claude.ai/oauth/authorize#access_token=SECRET', hosts)).toBeUndefined()
    expect(sanitizeLoginUrl('https://user:pass@claude.ai/oauth/authorize', hosts)).toBeUndefined()
    expect(sanitizeLoginUrl('https://evil.example.com/oauth/authorize', hosts)).toBeUndefined()
    expect(sanitizeLoginUrl('http://claude.ai/oauth/authorize', hosts)).toBeUndefined()
    expect(sanitizeLoginUrl('https://169.254.169.254/latest/meta-data', hosts)).toBeUndefined()
    expect(sanitizeLoginUrl('javascript:alert(1)', hosts)).toBeUndefined()
    expect(scanLoginUrls('https://claude.ai/oauth/authorize?code=LEAK https://claude.ai/oauth/authorize', hosts).map(found => found.url))
      .toEqual(['https://claude.ai/oauth/authorize'])
  })
})

describe('process parity', () => {
  it('runBoundedCommand does not spawn when the signal is already aborted', async () => {
    const dir = makeTempDir()
    const marker = join(dir, 'marker')
    const result = await runBoundedCommand(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x')`], {
      signal: AbortSignal.abort(),
      timeoutMs: 1000,
    })
    expect(result).toMatchObject({ aborted: true, timedOut: false, overflowed: false, code: null })
    expect(existsSync(marker)).toBe(false)
  })

  it('runBoundedCommand kills on overflow and resolves', async () => {
    const result = await runBoundedCommand(process.execPath, ['-e', `process.stdout.write('x'.repeat(4096)); setInterval(() => {}, 1000)`], {
      maxBytes: 64,
      timeoutMs: 5000,
    })
    expect(result.overflowed).toBe(true)
    expect(result.timedOut).toBe(false)
    expect(result.stdout.length).toBeLessThan(200)
  })

  it('runBoundedCommand resolves timedOut even when a grandchild keeps stdout open', async () => {
    const script = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 3000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
      g.unref();
      setInterval(() => {}, 1000);
    `
    const started = Date.now()
    const result = await runBoundedCommand(process.execPath, ['-e', script], { timeoutMs: 150 })
    expect(result.timedOut).toBe(true)
    expect(result.aborted).toBe(false)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('terminateChild stops a running child', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      windowsHide: true,
    })
    await terminateChild(child, 500)
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  })

  it.runIf(process.platform !== 'win32')('terminateChild SIGKILLs a POSIX process group after its leader exits', async () => {
    const script = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
      console.log(g.pid);
      setInterval(() => {}, 1000);
    `
    const child = spawn(process.execPath, ['-e', script], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    try {
      const line = await new Promise<string>((resolve) => {
        child.stdout!.once('data', (chunk: Buffer) => resolve(String(chunk)))
      })
      const pid = child.pid!
      expect(Number(line.trim())).toBeGreaterThan(1)
      expect(processGroupAlive(pid)).toBe(true)
      await terminateChild(child, 500)
      expect(processGroupAlive(pid)).toBe(false)
    }
    finally {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        }
        catch {}
      }
    }
  })
})

describe('json-rpc transport parity', () => {
  it('dropping an oversized line does not lose following lines or kill the transport', () => {
    const lines: string[] = []
    const split = lineSplitter(line => lines.push(line), { maxLineChars: 8 })
    split('123456789\nok\n')
    expect(lines).toEqual(['ok'])
    split('1234567890')
    split('tail\nstill-ok\n')
    expect(lines).toEqual(['ok', 'still-ok'])

    const dir = makeTempDir()
    const stub = join(dir, 'stub.mjs')
    writeFileSync(stub, `
      let buf = ''
      process.stdin.on('data', (chunk) => {
        buf += chunk.toString()
        const at = buf.indexOf('\\n')
        if (at === -1) return
        const msg = JSON.parse(buf.slice(0, at))
        process.stdout.write('x'.repeat(500) + '\\n')
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: 42 }) + '\\n')
      })
    `)
    const transport = new JsonRpcTransport({ file: process.execPath, args: [stub], cwd: dir, maxLineChars: 200 })
    return (async () => {
      try {
        await expect(transport.request('ping', {}, { timeoutMs: 5000 })).resolves.toBe(42)
      }
      finally {
        await transport.close()
      }
    })()
  })

  it('flushes a final JSON line that has no trailing newline', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'flush.mjs')
    writeFileSync(stub, `
      let buf = ''
      process.stdin.on('data', (chunk) => {
        buf += chunk.toString()
        const at = buf.indexOf('\\n')
        if (at === -1) return
        const msg = JSON.parse(buf.slice(0, at))
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }))
        process.exit(0)
      })
    `)
    const transport = new JsonRpcTransport({ file: process.execPath, args: [stub], cwd: dir })
    try {
      await expect(transport.request('initialize', {}, { timeoutMs: 5000 })).resolves.toEqual({ ok: true })
    }
    finally {
      await transport.close()
    }
  })

  it('fails pending requests when the child exits while a grandchild holds stdout, onExit once', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'exit-holding-stdout.mjs')
    writeFileSync(stub, `
      const { spawn } = require('node:child_process')
      process.stdin.once('data', () => {
        const g = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 3000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
        g.unref()
        process.exit(0)
      })
    `)
    const exits: Error[] = []
    const transport = new JsonRpcTransport({
      file: process.execPath,
      args: [stub],
      cwd: dir,
      onExit: error => exits.push(error),
    })
    const started = Date.now()
    try {
      await expect(transport.request('initialize', {}, { timeoutMs: 5000 })).rejects.toThrow(/CLI process exited/)
      expect(Date.now() - started).toBeLessThan(2000)
      expect(transport.dead).toBe(true)
      expect(exits).toHaveLength(1)
    }
    finally {
      await transport.close()
    }
  })

  it('close during an active request settles it without reporting onExit', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'quiet.mjs')
    writeFileSync(stub, `process.stdin.on('data', () => {}); setInterval(() => {}, 1000)`)
    const exits: Error[] = []
    const transport = new JsonRpcTransport({
      file: process.execPath,
      args: [stub],
      cwd: dir,
      onExit: error => exits.push(error),
    })
    const pending = transport.request('never', {}, { timeoutMs: 10_000 })
    const rejection = expect(pending).rejects.toThrow(/closed/i)
    await new Promise(resolve => setTimeout(resolve, 100))
    await transport.close()
    await rejection
    expect(exits).toEqual([])
  })

  it('ignores an unknown response id and resolves a null-error response', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'null-error.mjs')
    writeFileSync(stub, `
      process.stdin.once('data', (chunk) => {
        const msg = JSON.parse(chunk.toString().split('\\n')[0])
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 99999, result: { wrong: true } }) + '\\n')
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: null, result: 7 }) + '\\n')
      })
    `)
    const transport = new JsonRpcTransport({ file: process.execPath, args: [stub], cwd: dir })
    try {
      await expect(transport.request('ping', {}, { timeoutMs: 5000 })).resolves.toBe(7)
    }
    finally {
      await transport.close()
    }
  })
})

describe('installer npm-cli lookup parity', () => {
  it('finds npm-cli.js directly inside a PATH directory (DSH dependencies/npm/bin layout)', () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'npm-cli.js'), '// fixture\n')
    expect(npmCliJsCandidates(dir)).toContain(join(dir, 'npm-cli.js'))
    expect(locateNpmCliJsInDirs([dir])).toBe(join(dir, 'npm-cli.js'))
  })
})
