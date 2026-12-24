import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agyPlatformKey, classifySignIn, KernelDiscovery, resolveWindowsCmdShim, windowsNativeExecutable } from '../src/host/discovery'
import { envForExecutable } from '../src/host/utils/process'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-tk-disc-')))
  tempDirs.push(dir)
  return dir
}

function fixture(dir: string, relative: string, contents = ''): string {
  const file = join(dir, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents, { mode: 0o755 })
  return file
}

afterEach(() => {
  vi.unstubAllEnvs()
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('kernel discovery', () => {
  it('resolves allowlisted Windows .cmd vendor shims to node + JS entry and rejects unknown shims', () => {
    const dir = makeTempDir()
    const codexJs = fixture(dir, 'node_modules/@openai/codex/bin/codex.js', 'console.log("ok")\n')
    const codexCmd = join(dir, 'codex.cmd')
    writeFileSync(codexCmd, '@echo off\r\n')

    const resolved = resolveWindowsCmdShim(codexCmd, 'codex')
    expect(resolved).toBeDefined()
    expect(resolved!.file).toBe(process.execPath)
    expect(resolved!.prefixArgs).toEqual([codexJs])

    // Unrecognized arbitrary .cmd without vendor JS entry must be refused (no cmd.exe execution).
    const evilDir = makeTempDir()
    const evilCmd = join(evilDir, 'codex.cmd')
    writeFileSync(evilCmd, '@echo off\r\ncalc.exe\r\n')
    expect(resolveWindowsCmdShim(evilCmd, 'codex')).toBeUndefined()

    // agy never allows .cmd shims.
    expect(resolveWindowsCmdShim(codexCmd, 'agy')).toBeUndefined()
  })

  it.each([
    ['claude.cmd', 'node_modules'],
    ['node_modules/.bin/claude.cmd', '..'],
  ])('prefers native Claude over legacy JS at %s', (shim, relative) => {
    const dir = makeTempDir()
    const cmd = fixture(dir, shim, `"%dp0%\\${relative}\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*`)
    const js = fixture(dir, 'node_modules/@anthropic-ai/claude-code/cli.js')
    expect(resolveWindowsCmdShim(cmd, 'claude')?.prefixArgs).toEqual([js])
    const file = fixture(dir, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe')
    expect(windowsNativeExecutable(dirname(cmd), 'claude')).toEqual({ file, prefixArgs: [], displayPath: file })
  })

  const codexPackage = `@openai/codex-win32-${process.arch}`
  const triple = `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
  it.each([
    [`@openai/codex/node_modules/${codexPackage}`, 'bin'],
    [codexPackage, 'bin'],
    [codexPackage, 'codex'],
    ['@openai/codex', 'codex'],
  ])('bypasses the Codex JS launcher for %s (vendor/%s)', (pkg, bin) => {
    const dir = makeTempDir()
    const cmd = fixture(dir, 'codex.cmd', '"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*')
    fixture(dir, 'node_modules/@openai/codex/bin/codex.js')
    const file = fixture(dir, `node_modules/${pkg}/vendor/${triple}/${bin}/codex.exe`)
    expect(windowsNativeExecutable(dirname(cmd), 'codex')).toEqual({ file, prefixArgs: [], displayPath: file })
  })

  it('resolves versioned package trees without accepting arbitrary .exe targets', () => {
    const dir = makeTempDir()
    const root = 'store/node_modules/@anthropic-ai/claude-code/bin'
    const cmd = fixture(dir, 'claude.cmd', '"%dp0%\\store\\node_modules\\@anthropic-ai\\claude-code\\bin\\other.exe" %*')
    fixture(dir, `${root}/other.exe`)
    fixture(dir, `${root}/claude.exe`)
    expect(resolveWindowsCmdShim(cmd, 'claude')).toBeUndefined()
    writeFileSync(cmd, 'IF EXIST "%dp0%\\node.exe"\r\n"%dp0%\\store\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*')
    expect(resolveWindowsCmdShim(cmd, 'claude')).toBeUndefined()
    const file = fixture(dir, 'store/node_modules/@anthropic-ai/claude-code/cli.js')
    writeFileSync(cmd, '"%dp0%/store/node_modules/@anthropic-ai/claude-code/cli.js" %*')
    expect(resolveWindowsCmdShim(cmd, 'claude')?.prefixArgs).toEqual([file])
  })

  it('shares npm prefix discovery across parallel refreshes and retries after invalidation', async () => {
    const prefix = makeTempDir()
    vi.stubEnv('PATH', '')
    vi.stubEnv('SHELL', '')
    vi.stubEnv('LOCALAPPDATA', makeTempDir())
    const npmPrefix = vi.fn(async () => prefix)
    const discovery = new KernelDiscovery({ npmPrefix })
    const [dirs] = await Promise.all([discovery.getSearchDirs(true), discovery.getSearchDirs(true)])
    const npmBin = process.platform === 'win32' ? prefix : join(prefix, 'bin')
    expect(dirs).toContain(npmBin)
    if (process.platform === 'win32') {
      expect(dirs).toContain(dirname(process.execPath))
      const file = fixture(prefix, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe')
      fixture(prefix, 'claude.cmd')
      expect((await discovery.resolveExecutable('claude'))?.file).toBe(file)
    }
    await discovery.getSearchDirs()
    expect(npmPrefix).toHaveBeenCalledTimes(1)
    await discovery.getSearchDirs(true)
    expect(npmPrefix).toHaveBeenCalledTimes(2)
    discovery.invalidate()
    npmPrefix.mockRejectedValueOnce(new Error('npm unavailable'))
    expect(await discovery.getSearchDirs()).not.toContain(npmBin)
    expect(npmPrefix).toHaveBeenCalledTimes(3)
  })

  it('rejects an unlaunchable executable', async () => {
    const file = fixture(makeTempDir(), 'broken.exe', 'not a binary')
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file, prefixArgs: [], displayPath: file }) })
    const item = await discovery.detectOne('claude')
    expect(item.installed).toBe(false)
    expect(item.executable).toBeUndefined()
    expect(item.hint).toContain('--version')
  })

  it('does not let a stale probe replace an install or login refresh', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const resolveExecutable = vi.fn()
      .mockImplementationOnce(async () => { await blocked })
      .mockResolvedValue({ file: process.execPath, prefixArgs: ['-e', `console.log('1.0.0')`, '--'], displayPath: 'codex' })
    const discovery = new KernelDiscovery({ resolveExecutable })
    const old = discovery.detectOne('codex')
    discovery.invalidate('codex')
    const fresh = await discovery.detectOne('codex', { refresh: true })
    release()
    expect((await old).installed).toBe(false)
    expect(fresh.installed).toBe(true)
    expect(await discovery.detectOne('codex')).toBe(fresh)
    expect(resolveExecutable).toHaveBeenCalledTimes(2)
  })

  it.runIf(process.platform === 'win32')('ignores relative PATH entries and accepts quoted absolute Windows paths', async () => {
    const dir = makeTempDir()
    vi.stubEnv('PATH', `.;bin;"${dir}"`)
    const dirs = await new KernelDiscovery().getSearchDirs()
    expect(dirs[0]).toBe(dir)
    expect(dirs).not.toContain('.')
    expect(dirs).not.toContain('bin')
  })

  it.each([[1, '1.2.3'], [0, '']])('skips auth when --version exits %i with output "%s"', async (code, output) => {
    const dir = makeTempDir()
    const log = join(dir, 'probes')
    const script = fixture(dir, 'stub.mjs', `
      import { appendFileSync } from 'node:fs'
      appendFileSync(process.argv[2], process.argv.slice(3).join(' ') + '\\n')
      console.log(${JSON.stringify(output)})
      process.exitCode = ${code}
    `)
    const discovery = new KernelDiscovery({
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [script, log], displayPath: script }),
    })
    expect(await discovery.detectOne('codex')).toMatchObject({ installed: false, auth: 'missing' })
    expect(readFileSync(log, 'utf8')).toBe('--version\n')
  })

  it.each([
    ['codex', 'login status', 'Not logged in'],
    ['claude', 'auth status', '{"loggedIn": false}'],
    ['agy', 'login --status', 'Error: not signed in'],
  ] as const)('refreshes %s sign-in inside the detection TTL without repeating path or version probes', async (id, status, signedOut) => {
    const dir = makeTempDir()
    vi.stubEnv('CODEX_HOME', dir)
    const state = fixture(dir, 'state', 'Signed in')
    const log = join(dir, 'probes')
    const script = fixture(dir, 'stub.mjs', `
      import { appendFileSync, readFileSync } from 'node:fs'
      const args = process.argv.slice(4).join(' ')
      appendFileSync(process.argv[3], args + '\\n')
      console.log(args === '--version' ? '1.5.31' : readFileSync(process.argv[2], 'utf8'))
    `)
    const resolveExecutable = vi.fn(async () => ({ file: process.execPath, prefixArgs: [script, state, log], displayPath: script }))
    const discovery = new KernelDiscovery({ resolveExecutable })
    expect(await discovery.recheckAuth(id)).toMatchObject({ auth: 'ok', version: '1.5.31' })
    writeFileSync(state, signedOut)
    expect(await discovery.recheckAuth(id)).toMatchObject({ auth: 'missing', authDetail: 'Not signed in' })
    expect((await discovery.detectOne(id)).auth).toBe('missing')
    writeFileSync(state, 'Signed in')
    expect((await discovery.recheckAuth(id)).auth).toBe('ok')
    // A transition from signed in to missing requires one confirmation.
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['--version', status, status, status, status])
    expect(resolveExecutable).toHaveBeenCalledTimes(1)
  })

  it('rediscovers a removed CLI entry and does not cache a cancelled probe', async () => {
    const script = fixture(makeTempDir(), 'stub.mjs', `console.log(process.argv.includes('--version') ? '1.0.0' : 'Signed in')`)
    const resolveExecutable = vi.fn().mockResolvedValueOnce({ file: process.execPath, prefixArgs: [script], displayPath: script })
    const discovery = new KernelDiscovery({ resolveExecutable })
    expect((await discovery.recheckAuth('codex')).auth).toBe('ok')
    await expect(discovery.recheckAuth('codex', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect((await discovery.detectOne('codex')).auth).toBe('ok')
    rmSync(script)
    expect(await discovery.recheckAuth('codex')).toMatchObject({ installed: false, auth: 'missing' })
    expect(resolveExecutable).toHaveBeenCalledTimes(2)
  })

  it.each(['agy', 'codex', 'claude'] as const)('checks %s again after one transient failure and never repeats a prompt', async (id) => {
    const dir = makeTempDir()
    vi.stubEnv('CODEX_HOME', dir)
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
    const log = join(dir, 'calls')
    const script = fixture(dir, 'status.mjs', `
      import { appendFileSync, readFileSync } from 'node:fs'
      const args = process.argv.slice(3).join(' ')
      appendFileSync(process.argv[2], args + '\\n')
      const n = readFileSync(process.argv[2], 'utf8').trim().split('\\n').length
      if (args === '--version') console.log('1.6.3')
      else if (n === 3) { console.error('Error: temporarily unavailable'); process.exitCode = 1 }
      else if (n === 5) { console.error('Not signed in'); process.exitCode = 1 }
      else console.log('Signed in')
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [script, log], displayPath: script }) })
    for (let i = 0; i < 3; i++)
      expect((await discovery.recheckAuth(id)).auth).toBe('ok')
    const command = { agy: 'login --status', codex: 'login status', claude: 'auth status' }[id]
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['--version', ...Array.from({ length: 5 }).fill(command)])
  })

  it('does not infer sign-in from stale credentials when the CLI status check fails', async () => {
    const dir = makeTempDir()
    vi.stubEnv('HOME', dir)
    vi.stubEnv('USERPROFILE', dir)
    fixture(dir, '.claude/.credentials.json', '{"accessToken":"stale"}')
    fixture(dir, '.gemini/antigravity-cli/antigravity-oauth-token', '{"token":"stale"}')
    const script = fixture(dir, 'stub.mjs', `
      if (process.argv.includes('--version')) console.log('1.0.0')
      else setInterval(() => {}, 1000)
    `)
    const discovery = new KernelDiscovery({
      probeTimeoutMs: 1000,
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [script], displayPath: script }),
    })
    const results = await discovery.detect(['claude', 'agy'])
    for (const result of results)
      expect(result).toMatchObject({ installed: true, auth: 'unknown' })
  })

  it('refuses contradictory, ambiguous and nonzero positive agy results', async () => {
    const discovery = new KernelDiscovery()
    for (const [out, err, code] of [['Signed in', 'Not signed in', 0], ['', 'Could not determine if signed out', 1], ['Signed in', '', 1], ['', '', 1]] as const) {
      const script = `console.log(${JSON.stringify(out)}); console.error(${JSON.stringify(err)}); process.exitCode = ${code}`
      const executable = { file: process.execPath, prefixArgs: ['-e', script, '--'], displayPath: 'fake' }
      expect((await discovery.probeAuth('agy', executable)).auth).toBe('unknown')
    }
  })

  it('classifies network errors during auth probes as network failures instead of signed-out', async () => {
    const discovery = new KernelDiscovery()
    const cases = [
      ['agy', '', 'Error: could not verify saved credentials: Post "https://oauth2.googleapis.com/token": EOF', 1],
      ['agy', '', 'Error: unauthenticated: dial tcp 142.250.0.1:443: i/o timeout', 1],
      ['claude', '{"loggedIn": false}', 'Error: fetch failed: connect ECONNREFUSED 127.0.0.1:7890', 1],
      ['codex', '', 'Not logged in: error sending request for url (https://auth.openai.com/oauth/token): connection reset by peer', 1],
    ] as const
    for (const [id, out, err, code] of cases) {
      expect(classifySignIn(out, err)).toBeNull()
      const script = `console.log(${JSON.stringify(out)}); console.error(${JSON.stringify(err)}); process.exitCode = ${code}`
      const executable = { file: process.execPath, prefixArgs: ['-e', script, '--'], displayPath: 'fake' }
      expect(await discovery.probeAuth(id, executable)).toMatchObject({
        auth: 'unknown',
        authError: 'network',
      })
    }
  })

  it('preserves network authError on agy timeout and across inventoryAuth retries', async () => {
    const slow = fixture(makeTempDir(), 'slow-agy.mjs', `
      if (process.argv.includes('--version')) console.log('1.6.3')
      else setInterval(() => {}, 1000)
    `)
    const timeoutDiscovery = new KernelDiscovery({
      probeTimeoutMs: 400,
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [slow], displayPath: slow }),
    })
    expect(await timeoutDiscovery.detectOne('agy')).toMatchObject({
      installed: true,
      auth: 'unknown',
      authError: 'network',
    })

    const eof = fixture(makeTempDir(), 'eof-agy.mjs', `
      if (process.argv.includes('--version')) console.log('1.6.3')
      else {
        setTimeout(() => {
          console.error('Error: could not verify saved credentials: Post "https://oauth2.googleapis.com/token": EOF')
          process.exit(1)
        }, 250)
      }
    `)
    const retryDiscovery = new KernelDiscovery({
      probeTimeoutMs: 450,
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [eof], displayPath: eof }),
    })
    expect(await retryDiscovery.detectOne('agy')).toMatchObject({
      installed: true,
      auth: 'unknown',
      authError: 'network',
    })
  })

  it('does not return a stale positive recheck after a newer sign-out', async () => {
    const script = fixture(makeTempDir(), 'status.mjs', `console.log(process.argv.includes('--version') ? '1.6.3' : 'Signed in')`)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [script], displayPath: script }) })
    expect((await discovery.recheckAuth('agy')).auth).toBe('ok')
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(discovery, 'probeAuth').mockImplementationOnce(async () => {
      await waiting
      return { auth: 'ok' }
    }).mockResolvedValue({ auth: 'missing' })
    const old = discovery.recheckAuth('agy')
    expect((await discovery.recheckAuth('agy')).auth).toBe('missing')
    release()
    expect((await old).auth).toBe('missing')
  })

  it('maps supported desktop platforms to agy release manifest keys', () => {
    expect(agyPlatformKey('win32', 'x64')).toBe('windows_amd64')
    expect(agyPlatformKey('darwin', 'arm64')).toBe('darwin_arm64')
    expect(agyPlatformKey('darwin', 'x64')).toBe('darwin_amd64')
    expect(agyPlatformKey('freebsd', 'x64')).toBeUndefined()
  })

  it('detects version and auth status using stub executables', async () => {
    const dir = makeTempDir()
    const stubScript = join(dir, 'stub-cli.mjs')
    writeFileSync(stubScript, `
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in as user@example.com'); process.exit(0) }
      if (args[0] === 'auth' && args[1] === 'status') { console.error('Not logged in'); process.exit(1) }
      if (args[0] === 'login' && args[1] === '--status') { console.log('Authenticated'); process.exit(0) }
      process.exit(1)
    `)

    const discovery = new KernelDiscovery({
      resolveExecutable: async (id) => {
        if (id === 'codex' || id === 'claude' || id === 'agy')
          return { file: process.execPath, prefixArgs: [stubScript], displayPath: stubScript }
        return undefined
      },
    })

    const results = await discovery.detect(['codex', 'claude', 'agy'], { refresh: true })
    const byId = Object.fromEntries(results.map(r => [r.id, r]))
    expect(byId.codex.installed).toBe(true)
    expect(byId.codex.version).toBe('0.177.4')
    expect(byId.codex.auth).toBe('ok')

    expect(byId.claude.installed).toBe(true)
    expect(byId.claude.auth).toBe('missing')

    expect(byId.agy.installed).toBe(true)
    expect(byId.agy.auth).toBe('ok')
  })

  it('preserves ELECTRON_RUN_AS_NODE only for process.execPath and strips CLAUDECODE', () => {
    const prevElectron = process.env.ELECTRON_RUN_AS_NODE
    const prevClaude = process.env.CLAUDECODE
    process.env.ELECTRON_RUN_AS_NODE = '1'
    process.env.CLAUDECODE = '1'
    try {
      const nodeEnv = envForExecutable(process.execPath)
      expect(nodeEnv.ELECTRON_RUN_AS_NODE).toBe('1')
      expect(nodeEnv.CLAUDECODE).toBeUndefined()

      const nativeEnv = envForExecutable('/usr/local/bin/codex')
      expect(nativeEnv.ELECTRON_RUN_AS_NODE).toBeUndefined()
      expect(nativeEnv.CLAUDECODE).toBeUndefined()
    }
    finally {
      if (prevElectron === undefined)
        delete process.env.ELECTRON_RUN_AS_NODE
      else
        process.env.ELECTRON_RUN_AS_NODE = prevElectron
      if (prevClaude === undefined)
        delete process.env.CLAUDECODE
      else
        process.env.CLAUDECODE = prevClaude
    }
  })
})
