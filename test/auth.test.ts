import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KernelAuthManager } from '../src/host/auth'
import { allowCodexChatGptLogin, codexConfigPath, commentOutForcedLoginMethod } from '../src/host/auth/codex-config'
import { KernelDiscovery } from '../src/host/discovery'
import { browserOpenCommand } from '../src/host/utils/browser'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-auth-'))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  const dir = makeTempDir()
  vi.stubEnv('CODEX_HOME', dir)
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
  vi.stubEnv('https_proxy', 'http://proxy.invalid')
})

afterEach(() => {
  vi.unstubAllEnvs()
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('kernel click-to-login manager', () => {
  it.each(['codex', 'claude', 'agy'] as const)('requires explicit raw status after a zero-exit %s login or logout', async (id) => {
    const stub = join(makeTempDir(), 'zero-exit.mjs')
    writeFileSync(stub, 'console.log("Success")')
    const executable = { file: process.execPath, prefixArgs: [stub], displayPath: stub }
    const discovery = new KernelDiscovery({ resolveExecutable: async () => executable })
    vi.spyOn(discovery, 'recheckAuth').mockResolvedValue({ id, installed: true, executable, auth: 'missing' })
    // A previous positive weak/cached reading must never verify this operation.
    vi.spyOn(discovery, 'detectOne').mockResolvedValue({ id, installed: true, executable, auth: 'ok' })
    const probe = vi.spyOn(discovery, 'probeAuth').mockResolvedValue({ auth: 'unknown' })
    const onAuthChanged = vi.fn()
    const auth = new KernelAuthManager({ discovery, openBrowser: vi.fn(), onAuthChanged })
    try {
      await auth.start(id)
      await vi.waitFor(() => expect(auth.status(id)).toMatchObject({ state: 'failed', error: 'auth-refresh' }))
      expect(probe).toHaveBeenCalledWith(id, executable, expect.any(AbortSignal), { raw: true })
      expect(probe).toHaveBeenCalledBefore(onAuthChanged)
      expect(onAuthChanged).toHaveBeenCalledOnce()
      await expect(auth.logout(id)).rejects.toThrow(`${id} logout failed.`)
      expect(probe.mock.calls.every(call => call[3]?.raw === true)).toBe(true)
    }
    finally {
      await auth.dispose()
    }
  })

  it.each(['codex', 'claude', 'agy'] as const)('does not trust a nonzero %s account operation even when status changes', async (id) => {
    const stub = join(makeTempDir(), 'nonzero.mjs')
    writeFileSync(stub, 'console.log("Success"); process.exitCode = 1')
    const executable = { file: process.execPath, prefixArgs: [stub], displayPath: stub }
    const discovery = new KernelDiscovery({ resolveExecutable: async () => executable })
    vi.spyOn(discovery, 'recheckAuth').mockResolvedValue({ id, installed: true, executable, auth: 'missing' })
    const probe = vi.spyOn(discovery, 'probeAuth').mockResolvedValue({ auth: 'ok' })
    const onAuthChanged = vi.fn()
    const auth = new KernelAuthManager({ discovery, onAuthChanged, openBrowser: vi.fn() })
    try {
      await auth.start(id)
      await vi.waitFor(() => expect(auth.status(id).state).toBe('failed'))
      if (id === 'codex')
        probe.mockResolvedValueOnce({ auth: 'ok' })
      probe.mockResolvedValue({ auth: 'missing' })
      await expect(auth.logout(id)).rejects.toThrow(`${id} logout failed.`)
      expect(onAuthChanged).not.toHaveBeenCalled()
    }
    finally {
      await auth.dispose()
    }
  })

  it('does not let a late successful verification win against cancellation', async () => {
    const stub = join(makeTempDir(), 'verify.mjs')
    writeFileSync(stub, 'console.log("Success")')
    const executable = { file: process.execPath, prefixArgs: [stub], displayPath: stub }
    const discovery = new KernelDiscovery({ resolveExecutable: async () => executable })
    vi.spyOn(discovery, 'recheckAuth').mockResolvedValue({ id: 'agy', installed: true, executable, auth: 'missing' })
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const probe = vi.spyOn(discovery, 'probeAuth').mockImplementation(async () => {
      await pending
      return { auth: 'ok' }
    })
    const auth = new KernelAuthManager({ discovery, openBrowser: vi.fn() })
    try {
      const start = auth.start('agy')
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce(), { timeout: 3000 })
      const cancel = auth.cancel('agy', auth.status('agy').loginId)
      expect(probe.mock.calls[0][2]?.aborted).toBe(true)
      release()
      await start
      expect(await cancel).toMatchObject({ state: 'cancelled' })
      expect(auth.isBusy('agy')).toBe(false)
    }
    finally {
      release()
      await auth.dispose()
    }
  })

  it('reserves a cancellable login before discovery and never launches the cancelled job', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const discovery = new KernelDiscovery({
      resolveExecutable: async () => {
        await blocked
        return undefined
      },
    })
    const openBrowser = vi.fn()
    const auth = new KernelAuthManager({ discovery, openBrowser })
    const login = auth.start('agy')
    const pending = auth.status('agy')
    expect(pending.state).toBe('starting')
    expect(pending.loginId).toBeTruthy()
    expect(await auth.cancel('agy', 'old-login')).toEqual(pending)
    const cancel = auth.cancel('agy', pending.loginId)
    release()
    expect(await cancel).toMatchObject({ state: 'cancelled', loginId: pending.loginId })
    expect((await login).state).toBe('cancelled')
    expect(openBrowser).not.toHaveBeenCalled()
    await auth.dispose()
  })

  it.each(['codex', 'claude', 'agy'] as const)('verifies %s logout and refuses a still signed-in CLI', async (id) => {
    const dir = makeTempDir()
    const mode = join(dir, 'mode')
    const stub = join(dir, 'logout.mjs')
    writeFileSync(mode, 'failed')
    writeFileSync(stub, `
      import { readFileSync, writeFileSync } from 'node:fs'
      const state = readFileSync(process.argv[2], 'utf8')
      if (process.argv.slice(3).join(' ') === '${id === 'claude' ? 'auth logout' : 'logout'}') {
        if (state === 'failed') { console.error('secret-cli-output'); process.exitCode = 1 }
        if (state === 'allow') writeFileSync(process.argv[2], 'out')
      } else console.log(state === 'out' ? 'Not logged in' : 'Signed in')
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub, mode], displayPath: stub }) })
    const onAuthChanged = vi.fn()
    const auth = new KernelAuthManager({ discovery, onAuthChanged })
    try {
      await expect(auth.logout(id)).rejects.toThrow(`${id} logout failed.`)
      writeFileSync(mode, 'still signed in')
      await expect(auth.logout(id)).rejects.toThrow(`${id} logout failed.`)
      expect(onAuthChanged).not.toHaveBeenCalled()
      writeFileSync(mode, 'allow')
      const logout = auth.logout(id)
      await expect(auth.start(id)).rejects.toThrow('Sign-out is still in progress.')
      await Promise.all([logout, auth.logout(id)])
      expect(onAuthChanged).toHaveBeenCalledTimes(1)
    }
    finally {
      await auth.dispose()
    }
  })

  it('does not open a partial agy URL and rejects a login output flood', async () => {
    const stub = join(makeTempDir(), 'agy.mjs')
    writeFileSync(stub, `
      if (process.argv.includes('--version')) console.log('1.5.31')
      else if (process.argv.includes('--status')) console.log('Not signed in')
      else {
        process.stdout.write('https://accounts.google.com')
        setTimeout(() => {
          console.log('.example.test/login')
          console.log('x'.repeat(70 * 1024))
          setInterval(() => {}, 1000)
        }, 50)
      }
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub], displayPath: stub }) })
    const openBrowser = vi.fn()
    const auth = new KernelAuthManager({ discovery, openBrowser })
    try {
      expect(await auth.start('agy')).toMatchObject({ state: 'failed', error: 'auth-output-unsupported' })
      expect(openBrowser).not.toHaveBeenCalled()
    }
    finally {
      await auth.dispose()
    }
  })

  it('comments out top-level forced_login_method in Codex config and enables device-code login', async () => {
    const dir = makeTempDir()
    const configPath = join(dir, 'config.toml')
    writeFileSync(configPath, [
      'model_provider = "custom"',
      'preferred_auth_method = "apikey"',
      'forced_login_method = "api"',
      '',
      '[model_providers.custom]',
      'forced_login_method = "api"',
      '',
    ].join('\r\n'))

    const stub = join(dir, 'codex.mjs')
    writeFileSync(stub, `
      import { existsSync, readFileSync, writeFileSync } from 'node:fs'
      const signedIn = process.argv[1] + '.signed-in'
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') console.log(existsSync(signedIn) ? 'Logged in' : 'Not logged in')
      else if (args[0] === 'login' && args[1] === '--device-auth') {
        const config = readFileSync(process.env.FAKE_CODEX_CONFIG, 'utf8')
        if (/^[ \\t]*forced_login_method[ \\t]*=/m.test(config.split('[model_providers.custom]')[0])) {
          console.error('ChatGPT login is disabled. Use API key login instead.')
          process.exitCode = 1
        } else {
          console.log('Open this link in your browser:')
          console.log('  https://auth.openai.com/codex/device')
          console.log('Enter this one-time code:')
          console.log('  ABCD-12345')
          setTimeout(() => writeFileSync(signedIn, 'yes'), 100)
        }
      } else process.exitCode = 2
    `)
    vi.stubEnv('CODEX_HOME', dir)
    process.env.FAKE_CODEX_CONFIG = configPath
    const opened: string[] = []
    try {
      const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub], displayPath: stub }) })
      const auth = new KernelAuthManager({
        discovery,
        codexConfigPath: () => configPath,
        openBrowser: (url) => {
          opened.push(url)
        },
      })
      try {
        const blocked = await auth.start('codex')
        expect(blocked).toMatchObject({ state: 'failed', error: 'auth-chatgpt-disabled', method: 'device-code' })
        expect(opened).toEqual([])

        const allowed = await auth.allowChatGptLogin('codex')
        expect(allowed.method).toBe('device-code')
        expect(allowed.state).toBe('waiting')
        expect(allowed.code).toBe('ABCD-12345')
        expect(opened).toEqual(['https://auth.openai.com/codex/device'])

        const updated = readFileSync(configPath, 'utf8')
        expect(updated).toContain('# forced_login_method = "api"\r\n')
        expect(updated).toContain('preferred_auth_method = "apikey"\r\n')
        // Nested table entries are untouched.
        expect(updated).toContain('[model_providers.custom]\r\nforced_login_method = "api"\r\n')
        await vi.waitFor(() => expect(auth.status('codex').state).toBe('completed'), { timeout: 3000 })
      }
      finally {
        await auth.dispose()
      }
    }
    finally {
      delete process.env.FAKE_CODEX_CONFIG
    }
  })

  it('resolves Codex config path from CODEX_HOME and only edits root-level keys', () => {
    const customHome = join(tmpdir(), 'custom-codex')
    expect(codexConfigPath({ env: { CODEX_HOME: customHome }, home: '/home/me' })).toBe(join(customHome, 'config.toml'))
    expect(codexConfigPath({ env: {}, home: '/home/me' })).toBe(join('/home/me', '.codex', 'config.toml'))
    expect(codexConfigPath({ env: { CODEX_HOME: '~/codex' }, home: '/home/me' })).toBe(join('/home/me', 'codex', 'config.toml'))

    const source = 'a = 1\n[other]\nforced_login_method = "api"\n'
    expect(commentOutForcedLoginMethod(source)).toEqual({ content: source, changed: false })

    const dir = makeTempDir()
    const configPath = join(dir, 'config.toml')
    const original = 'a = 1\r\nforced_login_method = "api" # keep reason\r\nb = 2\r\n'
    writeFileSync(configPath, original)
    expect(allowCodexChatGptLogin({ path: configPath })).toEqual({ path: configPath, changed: true })
    expect(readFileSync(configPath, 'utf8')).toBe('a = 1\r\n# forced_login_method = "api" # keep reason\r\nb = 2\r\n')
    expect(allowCodexChatGptLogin({ path: configPath }).changed).toBe(false)

    const bom = '\uFEFFforced_login_method = "chatgpt"\n"forced_login_method" = "api"\n[table]\nforced_login_method = "api"\n'
    expect(commentOutForcedLoginMethod(bom)).toEqual({
      content: '\uFEFF# forced_login_method = "chatgpt"\n# "forced_login_method" = "api"\n[table]\nforced_login_method = "api"\n',
      changed: true,
    })
  })

  it('keeps a blocked ChatGPT login separate from explicit stdin-only API key login', async () => {
    const stub = join(makeTempDir(), 'codex.mjs')
    writeFileSync(stub, `
      import { existsSync, writeFileSync } from 'node:fs'
      const signedIn = process.argv[1] + '.signed-in'
      const args = process.argv.slice(2)
      if (args[0] === '--version') console.log('codex-cli 0.177.4')
      else if (args[1] === 'status') console.log(existsSync(signedIn) ? 'Logged in' : 'Not logged in')
      else if (args[1] === '--device-auth') {
        console.error('ChatGPT login is disabled. Use API key login instead.')
        process.exitCode = 1
      } else if (args.join(' ') === 'login --with-api-key') {
        let input = ''
        for await (const chunk of process.stdin) input += chunk
        if (input.trim() !== 'fixture-only') { console.error(input); process.exitCode = 1 }
        else writeFileSync(signedIn, 'yes')
      } else process.exitCode = 2
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub], displayPath: stub }) })
    const auth = new KernelAuthManager({ discovery })
    try {
      const blocked = await auth.start('codex')
      expect(blocked).toMatchObject({ state: 'failed', method: 'device-code', error: 'auth-chatgpt-disabled' })
      expect(blocked.acceptsCode).toBeUndefined()
      await expect(auth.submit('codex', blocked.loginId!, 'fixture-only')).rejects.toThrow()
      const begin = await auth.start('codex', { method: 'api-key' })
      expect(begin).toMatchObject({ state: 'waiting', method: 'api-key', acceptsCode: true })
      expect(begin.url).toBeUndefined()
      expect((await auth.cancel('codex', begin.loginId)).state).toBe('cancelled')
      const next = await auth.start('codex', { method: 'api-key' })
      const failed = await auth.submit('codex', next.loginId!, 'rejected-secret')
      expect(failed.state).toBe('failed')
      expect(JSON.stringify(failed)).not.toContain('rejected-secret')
      const retry = await auth.start('codex', { method: 'api-key' })
      expect((await auth.submit('codex', retry.loginId!, 'fixture-only')).state).toBe('completed')
    }
    finally {
      await auth.dispose()
    }
  })

  it('completes Codex device-code login flow', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-codex.mjs')
    writeFileSync(stub, `
      import { existsSync, writeFileSync } from 'node:fs'
      const signedIn = process.argv[1] + '.signed-in'
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') console.log(existsSync(signedIn) ? 'Logged in' : 'Not logged in')
      if (args[0] === 'login' && args[1] === '--device-auth') {
        console.log('Open this link in your browser:')
        console.log('  https://auth.openai.com/codex/device')
        console.log('Enter this one-time code:')
        console.log('  ABCD-12345')
        setTimeout(() => writeFileSync(signedIn, 'yes'), 150)
      }
    `)

    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    let changed = false
    const opened: string[] = []
    const auth = new KernelAuthManager({
      discovery,
      openBrowser: (url) => {
        opened.push(url)
      },
      onAuthChanged: () => {
        changed = true
      },
    })

    const started = await auth.start('codex')
    expect(started.method).toBe('device-code')
    expect(started.state).toBe('waiting')
    expect(started.url).toBe('https://auth.openai.com/codex/device')
    expect(started.code).toBe('ABCD-12345')
    expect(opened).toEqual(['https://auth.openai.com/codex/device'])

    await vi.waitFor(() => expect(auth.status('codex').state).toBe('completed'), { timeout: 3000 })
    expect(changed).toBe(true)
    await auth.dispose()
  })

  it('uses the platform browser opener for device-code sign-in', () => {
    const url = 'https://auth.openai.com/codex/device'
    expect(browserOpenCommand(url, 'win32')).toEqual({ file: 'explorer.exe', args: [url] })
    expect(browserOpenCommand(url, 'darwin')).toEqual({ file: 'open', args: [url] })
    expect(browserOpenCommand(url, 'linux')).toEqual({ file: 'xdg-open', args: [url] })
  })

  it('reports a blocked Codex device-code request as a network/proxy failure', async () => {
    const stub = join(makeTempDir(), 'codex-403.mjs')
    writeFileSync(stub, `
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') { console.error('Not logged in'); process.exit(1) }
      if (args[0] === 'login' && args[1] === '--device-auth') {
        console.error('Error logging in: device code request failed with status 403 Forbidden')
        process.exitCode = 1
      }
    `)

    const discovery = new KernelDiscovery({
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub], displayPath: stub }),
    })
    const auth = new KernelAuthManager({ discovery })
    try {
      const failed = await auth.start('codex')
      expect(failed).toMatchObject({ state: 'failed', method: 'device-code', error: 'auth-device-blocked' })
      expect(failed.url).toBeUndefined()
      expect(failed.code).toBeUndefined()
    }
    finally {
      await auth.dispose()
    }
  })

  it('opens the validated agy URL once per paste-code login and redacts rejected codes', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-agy.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      import { existsSync, writeFileSync } from 'node:fs'
      const signedIn = process.argv[1] + '.signed-in'
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('1.5.31'); process.exit(0) }
      if (args[0] === 'login' && args[1] === '--status') console.log(existsSync(signedIn) ? 'Logged in' : 'Not logged in')
      if (args[0] === 'login' && args[1] === '--no-browser') {
        console.log('Open: https://accounts.google.com/o/oauth2/auth?client_id=abc')
        const rl = readline.createInterface({ input: process.stdin })
        rl.once('line', (line) => {
          if (line.trim() === 'GOOD-CODE') {
            writeFileSync(signedIn, 'yes')
            console.log('Signed in')
            process.exit(0)
          }
          console.error('Rejected token ' + line.trim())
          process.exit(1)
        })
      }
    `)

    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'agy'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    const opened: string[] = []
    const auth = new KernelAuthManager({
      discovery,
      openBrowser: (url) => {
        opened.push(url)
      },
    })
    try {
      const url = 'https://accounts.google.com/o/oauth2/auth?client_id=abc'
      const flow1 = await auth.start('agy')
      expect(flow1).toMatchObject({ state: 'waiting', method: 'paste-code', acceptsCode: true, url })
      expect((await auth.start('agy')).loginId).toBe(flow1.loginId)
      expect(opened).toEqual([url])
      const failed = await auth.submit('agy', flow1.loginId!, 'SECRET-BAD-999')
      expect(failed.state).toBe('failed')
      expect(JSON.stringify(failed)).not.toContain('SECRET-BAD-999')
      expect(failed.url).toBeUndefined()

      const flow2 = await auth.start('agy')
      expect(opened).toEqual([url, url])
      const ok = await auth.submit('agy', flow2.loginId!, 'GOOD-CODE')
      expect(ok.state).toBe('completed')
    }
    finally {
      await auth.dispose()
    }
  })

  it('shares concurrent sign-ins and reports connection failures without leaking CLI output', async () => {
    const file = join(makeTempDir(), 'codex.mjs')
    writeFileSync(file, `
      if (process.argv.includes('--version')) console.log('codex-cli 0.177.4')
      else if (process.argv.includes('status')) { console.error('Not logged in'); process.exitCode = 1 }
      else { console.error('error sending request to https://example.org/?code=SECRET'); process.exitCode = 1 }
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [file], displayPath: file }) })
    const auth = new KernelAuthManager({ discovery })
    try {
      const [first, second] = await Promise.all([auth.start('codex'), auth.start('codex')])
      expect(first.loginId).toBe(second.loginId)
      expect(first).toMatchObject({ state: 'failed', error: 'auth-network' })
      expect(JSON.stringify(first)).not.toContain('SECRET')
    }
    finally {
      await auth.dispose()
    }
  })

  it('rejects a zero-exit Claude login when status still says signed out', async () => {
    const stub = join(makeTempDir(), 'claude.mjs')
    writeFileSync(stub, `
      if (process.argv.includes('--version')) console.log('1.0.0')
      else if (process.argv.includes('status')) console.log('Not logged in')
      else console.log('Success')
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub], displayPath: stub }) })
    const auth = new KernelAuthManager({ discovery })
    try {
      expect(await auth.start('claude')).toMatchObject({ state: 'failed', error: 'auth-failed' })
    }
    finally {
      await auth.dispose()
    }
  })

  it.each(['claude', 'agy'] as const)('rejects untrusted %s URLs without opening a browser', async (kernelId) => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-untrusted.mjs')
    writeFileSync(stub, `
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('1.0.0'); process.exit(0) }
      if (args[1] === 'status' || args[1] === '--status') { process.exit(1) }
      if (args[1] === 'login' || args[1] === '--no-browser') {
        console.log('https://evil.example.com/phish')
        setTimeout(() => process.exit(0), 5000)
      }
    `)

    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === kernelId
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    const opened: string[] = []
    const auth = new KernelAuthManager({
      discovery,
      openBrowser: (url) => {
        opened.push(url)
      },
    })
    try {
      const result = await auth.start(kernelId)
      // Invalid links are skipped, not fatal: DS Bot keeps waiting for a
      // documented authorization URL to appear.
      expect(result.state).toBe('starting')
      expect(result.error).toBeUndefined()
      expect(result.url).toBeUndefined()
      expect(opened).toEqual([])
    }
    finally {
      await auth.dispose()
    }
  })
})
