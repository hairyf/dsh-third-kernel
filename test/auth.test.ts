import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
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

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('kernel click-to-login manager', () => {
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
      import { readFileSync } from 'node:fs'
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') { console.error('Not logged in'); process.exitCode = 1 }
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
          setTimeout(() => process.exit(0), 100)
        }
      } else process.exitCode = 2
    `)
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
        await new Promise(resolve => setTimeout(resolve, 250))
        expect(auth.status('codex').state).toBe('completed')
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
      const args = process.argv.slice(2)
      if (args[0] === '--version') console.log('codex-cli 0.177.4')
      else if (args[1] === 'status') { console.error('Not logged in'); process.exitCode = 1 }
      else if (args[1] === '--device-auth') {
        console.error('ChatGPT login is disabled. Use API key login instead.')
        process.exitCode = 1
      } else if (args.join(' ') === 'login --with-api-key') {
        let input = ''
        for await (const chunk of process.stdin) input += chunk
        if (input.trim() !== 'fixture-only') { console.error(input); process.exitCode = 1 }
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
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') { console.log('Not logged in'); process.exit(1) }
      if (args[0] === 'login' && args[1] === '--device-auth') {
        console.log('Open this link in your browser:')
        console.log('  https://auth.openai.com/codex/device')
        console.log('Enter this one-time code:')
        console.log('  ABCD-12345')
        setTimeout(() => process.exit(0), 150)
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

    await new Promise(resolve => setTimeout(resolve, 300))
    expect(auth.status('codex').state).toBe('completed')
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
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('1.5.31'); process.exit(0) }
      if (args[0] === 'login' && args[1] === '--status') { process.exit(1) }
      if (args[0] === 'login' && args[1] === '--no-browser') {
        console.log('Open: https://accounts.google.com/o/oauth2/auth?client_id=abc')
        const rl = readline.createInterface({ input: process.stdin })
        rl.once('line', (line) => {
          if (line.trim() === 'GOOD-CODE') {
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
