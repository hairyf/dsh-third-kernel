import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KernelDiscovery } from '../src/host/discovery'
import { isRetryableDownloadFailure, KernelInstaller } from '../src/host/installer'
import { isNewerVersion, releaseVersion } from '../src/host/installer/source'

import { windowsProxy } from '../src/host/utils/proxy'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-inst-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('kernel installer', () => {
  it.each(['install', 'upgrade', 'uninstall', 'cancel'] as const)('preserves an external agy replacement or cancellation at commit time: %s', async (scenario) => {
    const bin = makeTempDir()
    const file = join(bin, 'agy.exe')
    const payload = Buffer.from('test binary')
    const server = createServer((req, res) => {
      if (req.url === '/payload.exe') {
        res.writeHead(200).end(payload)
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        version: '2.0.0',
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/payload.exe`,
        sha512: createHash('sha512').update(payload).digest('hex'),
      }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const discovery = new KernelDiscovery({ resolveExecutable: async () => undefined, searchDirs: async () => [] })
    if (scenario !== 'install') {
      writeFileSync(file, 'original')
      vi.spyOn(discovery, 'detectOne').mockResolvedValue({ id: 'agy', installed: true, version: '1.0.0', auth: 'ok', executable: { file, prefixArgs: [], displayPath: file } })
    }
    const onInstalled = vi.fn()
    const onChangeFailed = vi.fn()
    const installer = new KernelInstaller({
      discovery,
      agyBinDir: bin,
      agyPlatform: 'windows_amd64',
      agyManifestBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      onBeforeChange: async () => {
        if (scenario === 'cancel')
          void installer.cancel('agy')
        else
          writeFileSync(file, 'externally installed')
      },
      onInstalled,
      onChangeFailed,
    })
    try {
      installer.start('agy', scenario === 'cancel' ? 'upgrade' : scenario)
      const result = await installer.wait('agy')
      expect(result.stage).toBe(scenario === 'cancel' ? 'cancelled' : 'failed')
      expect(readFileSync(file, 'utf8')).toBe(scenario === 'cancel' ? 'original' : 'externally installed')
      expect(readdirSync(bin)).toEqual(['agy.exe'])
      expect(onInstalled).not.toHaveBeenCalled()
      expect(onChangeFailed).toHaveBeenCalledExactlyOnceWith('agy')
    }
    finally {
      await installer.dispose()
      server.close()
    }
  })

  it.each(['codex', 'claude'] as const)('refreshes but does not enable %s after a zero-exit installation with no CLI', async (id) => {
    const discovery = new KernelDiscovery({ resolveExecutable: async () => undefined })
    const onInstalled = vi.fn()
    const onChangeFailed = vi.fn(() => {
      throw new Error('secondary refresh failure')
    })
    const installer = new KernelInstaller({ discovery, runNpm: async () => ({ code: 0, output: 'ok' }), onInstalled, onChangeFailed })
    installer.start(id)
    expect(await installer.wait(id)).toMatchObject({ stage: 'failed', error: expect.stringContaining('was not found') })
    expect(onInstalled).not.toHaveBeenCalled()
    expect(onChangeFailed).toHaveBeenCalledExactlyOnceWith(id)
  })

  it.each(['path', 'version'] as const)('does not report an upgrade for a mismatched %s after replacement', async (scenario) => {
    const prefix = makeTempDir()
    const pkg = join(prefix, 'node_modules', '@anthropic-ai', 'claude-code')
    const file = join(pkg, 'bin', 'claude.exe')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'fixture', { mode: 0o755 })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code' }))
    const discovery = new KernelDiscovery({ resolveExecutable: async () => undefined })
    const before = { id: 'claude', installed: true, version: '1.0.0', executable: { file, displayPath: file, prefixArgs: [] }, auth: 'unknown' } as const
    const after = scenario === 'path'
      ? { ...before, version: '2.0.0', executable: { ...before.executable, displayPath: join(prefix, 'other', 'claude.exe') } }
      : { ...before, version: '1.5.0' }
    vi.spyOn(discovery, 'detectOne').mockResolvedValueOnce(before).mockResolvedValueOnce(after)
    const onInstalled = vi.fn()
    const onChangeFailed = vi.fn()
    const installer = new KernelInstaller({
      discovery,
      npmPrefixDir: prefix,
      runNpm: async args => ({ code: 0, output: args[0] === 'view' ? '2.0.0' : 'ok' }),
      onInstalled,
      onChangeFailed,
    })
    installer.start('claude', 'upgrade', file)
    expect(await installer.wait('claude')).toMatchObject({ stage: 'failed', error: expect.stringContaining(scenario) })
    expect(onInstalled).not.toHaveBeenCalled()
    expect(onChangeFailed).toHaveBeenCalledExactlyOnceWith('claude')
  })

  it('rejects a stale verification after cancellation and waits for failure refresh before releasing the slot', async () => {
    const discovery = new KernelDiscovery({ resolveExecutable: async () => undefined })
    let resolveVerification!: () => void
    let resolveRefresh!: () => void
    const verification = new Promise<void>((resolve) => {
      resolveVerification = resolve
    })
    const refresh = new Promise<void>((resolve) => {
      resolveRefresh = resolve
    })
    const detect = vi.spyOn(discovery, 'detectOne')
      .mockResolvedValueOnce({ id: 'codex', installed: false, auth: 'missing' })
      .mockImplementationOnce(async () => {
        await verification
        return { id: 'codex', installed: true, auth: 'ok', version: '2.0.0' }
      })
    const onInstalled = vi.fn()
    const onChangeFailed = vi.fn(async () => refresh)
    const runNpm = vi.fn(async () => ({ code: 0, output: 'ok' }))
    const installer = new KernelInstaller({ discovery, onInstalled, onChangeFailed, runNpm })
    installer.start('codex')
    try {
      await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(2))
      const cancelled = installer.cancel('codex')
      resolveVerification()
      await vi.waitFor(() => expect(onChangeFailed).toHaveBeenCalledOnce())
      expect(installer.start('codex', 'uninstall')).toMatchObject({ stage: 'verifying', operation: 'install' })
      resolveRefresh()
      expect(await cancelled).toMatchObject({ stage: 'cancelled' })
      expect(onInstalled).not.toHaveBeenCalled()
      expect(runNpm).toHaveBeenCalledOnce()
    }
    finally {
      resolveVerification()
      resolveRefresh()
      await installer.dispose()
    }
  })

  it('respects disabled, static and protocol-specific Windows proxies', () => {
    const enabled = 'ProxyEnable REG_DWORD 0x1\r\nProxyServer REG_SZ '
    expect(windowsProxy('ProxyEnable REG_DWORD 0x0\r\nProxyServer REG_SZ localhost:8000')).toEqual({})
    expect(windowsProxy(`${enabled}localhost:8888`).HTTPS_PROXY).toBe('http://localhost:8888')
    expect(windowsProxy(`${enabled}http=localhost:8888;https=localhost:8889\r\nProxyOverride REG_SZ localhost;*.local`))
      .toEqual({ HTTPS_PROXY: 'http://localhost:8889', NO_PROXY: 'localhost,*.local' })
    expect(windowsProxy(`${enabled}unusable proxy`)).toEqual({})
  })

  it('retries a transient manifest error and reports its stage, host and HTTP status', async () => {
    let attempts = 0
    const server = createServer((_req, res) => {
      attempts++
      res.writeHead(503).end('untrusted body')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const installer = new KernelInstaller({
        discovery: new KernelDiscovery({ resolveExecutable: async () => undefined }),
        agyManifestBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/manifests`,
        agyPlatform: 'windows_amd64',
        agyBinDir: makeTempDir(),
      })
      installer.start('agy')
      expect(await installer.wait('agy')).toMatchObject({ stage: 'failed', error: 'Manifest: 127.0.0.1 (HTTP 503)' })
      expect(attempts).toBe(2)
    }
    finally {
      server.close()
    }
  })

  it('classifies retryable download errors vs lifecycle script errors', () => {
    expect(isRetryableDownloadFailure('npm error code ETIMEDOUT')).toBe(true)
    expect(isRetryableDownloadFailure('fetch failed ECONNRESET')).toBe(true)
    expect(isRetryableDownloadFailure('npm error postinstall lifecycle command failed ETIMEDOUT')).toBe(false)
  })

  it('installs agy from release manifest with SHA-512 verification and rejects checksum mismatches', async () => {
    const payload = Buffer.from(`console.log('1.5.31')`)
    const validSha512 = createHash('sha512').update(payload).digest('hex')
    let corruptChecksum = false

    const server = createServer((req, res) => {
      if (req.url === '/manifests/windows_amd64.json') {
        const port = (server.address() as AddressInfo).port
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          version: '1.5.31',
          url: `http://127.0.0.1:${port}/bin/cli_windows_x64.exe`,
          sha512: corruptChecksum ? '0'.repeat(128) : validSha512,
        }))
        return
      }
      if (req.url === '/bin/cli_windows_x64.exe') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(payload.length) })
        res.end(payload)
        return
      }
      res.writeHead(404)
      res.end('not found')
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port

    try {
      const binDir = makeTempDir()
      let detectedInstalled = false
      const discovery = new KernelDiscovery({
        resolveExecutable: async (id) => {
          if (id === 'agy' && existsSync(join(binDir, 'agy.exe'))) {
            detectedInstalled = true
            return { file: process.execPath, prefixArgs: ['-e', `console.log('1.5.31')`, '--'], displayPath: join(binDir, 'agy.exe') }
          }
          return undefined
        },
      })

      // 1. Mismatched checksum must fail and NOT write agy.exe
      corruptChecksum = true
      const badInstaller = new KernelInstaller({
        discovery,
        agyManifestBaseUrl: `http://127.0.0.1:${port}/manifests`,
        agyPlatform: 'windows_amd64',
        agyBinDir: binDir,
      })
      badInstaller.start('agy')
      const badResult = await badInstaller.wait('agy')
      expect(badResult.stage).toBe('failed')
      expect(badResult.error).toMatch(/SHA-512/i)
      expect(existsSync(join(binDir, 'agy.exe'))).toBe(false)

      // 2. Valid checksum installs atomically and verifies
      corruptChecksum = false
      let onInstalledCalled = false
      const goodInstaller = new KernelInstaller({
        discovery,
        agyManifestBaseUrl: `http://127.0.0.1:${port}/manifests`,
        agyPlatform: 'windows_amd64',
        agyBinDir: binDir,
        onInstalled: () => {
          onInstalledCalled = true
        },
      })
      goodInstaller.start('agy')
      const goodResult = await goodInstaller.wait('agy')
      expect(goodResult.stage).toBe('complete')
      expect(detectedInstalled).toBe(true)
      expect(onInstalledCalled).toBe(true)
      expect(readFileSync(join(binDir, 'agy.exe')).equals(payload)).toBe(true)

      expect(await goodInstaller.checkUpdate('agy', new AbortController().signal)).toEqual({
        latestVersion: '1.5.31',
        updateAvailable: false,
        manageable: true,
      })
      goodInstaller.start('agy', 'upgrade')
      expect(await goodInstaller.wait('agy')).toMatchObject({ operation: 'upgrade', stage: 'failed' })
      onInstalledCalled = false
      goodInstaller.start('agy', 'uninstall')
      expect(await goodInstaller.wait('agy')).toMatchObject({ operation: 'uninstall', stage: 'complete' })
      expect(onInstalledCalled).toBe(true)
      expect(existsSync(join(binDir, 'agy.exe'))).toBe(false)
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('compares release numbers and prerelease identifiers, ignoring build metadata', () => {
    expect(isNewerVersion(releaseVersion('v1.10.0+build.1'), '1.9.9')).toBe(true)
    expect(isNewerVersion('1.5.30', '1.5.31')).toBe(false)
    expect(isNewerVersion('1.5.31-rc.10', '1.5.31-rc.9')).toBe(true)
    expect(isNewerVersion('1.5.31-rc.1', '1.5.31')).toBe(false)
    expect(isNewerVersion('1.5.31', '1.5.31-rc.1')).toBe(true)
    expect(releaseVersion('not a version')).toBeUndefined()
  })

  it('targets the managed npm prefix, pins upgrades and retains other installations', async () => {
    const prefix = makeTempDir()
    const pkg = join(prefix, 'node_modules', '@anthropic-ai', 'claude-code')
    const file = join(pkg, 'bin', 'claude.exe')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'fixture', { mode: 0o755 })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code' }))
    let version = '1.9.0'
    let displayPath = file
    const discovery = new KernelDiscovery({
      resolveExecutable: async () => ({ file: process.execPath, prefixArgs: ['-e', `console.log('${version}')`, '--'], displayPath }),
    })
    const writes: string[][] = []
    let changes = 0
    const installer = new KernelInstaller({
      discovery,
      npmPrefixDir: prefix,
      onBeforeChange: async () => {
        changes++
      },
      runNpm: async (args) => {
        if (args[0] === 'view')
          return { code: 0, output: '1.10.0' }
        if (args[0] === 'prefix')
          return { code: 0, output: 'untrusted' }
        writes.push([...args])
        if (args[0] === 'install')
          version = '1.10.0'
        else
          displayPath = join(prefix, 'external', 'claude.exe')
        return { code: 0, output: '' }
      },
    })
    const signal = new AbortController().signal
    expect(await installer.checkUpdate('claude', signal)).toEqual({ latestVersion: '1.10.0', updateAvailable: true, manageable: true })
    installer.start('claude', 'uninstall', 'stale-path')
    expect(await installer.wait('claude')).toMatchObject({ stage: 'failed', error: expect.stringMatching(/path changed/) })
    expect(changes).toBe(0)
    installer.start('claude', 'upgrade', file)
    expect(await installer.wait('claude')).toMatchObject({ stage: 'complete', operation: 'upgrade' })
    expect(writes[0]).toContain('@anthropic-ai/claude-code@1.10.0')
    expect(writes[0].slice(0, 3)).toEqual(['install', '--prefix', prefix])
    installer.start('claude', 'uninstall')
    expect(await installer.wait('claude')).toMatchObject({ stage: 'complete', operation: 'uninstall' })
    expect(writes[1].slice(0, 3)).toEqual(['uninstall', '--prefix', prefix])
    expect(writes[1].at(-1)).toBe('@anthropic-ai/claude-code')
    expect(await installer.checkUpdate('claude', signal)).toMatchObject({ manageable: false })
    installer.start('claude', 'uninstall')
    expect(await installer.wait('claude')).toMatchObject({ stage: 'failed', error: expect.stringMatching(/original package manager/) })
    expect(writes).toHaveLength(2)
    expect(changes).toBe(2)
  })

  it.runIf(process.platform === 'win32' && ['x64', 'arm64'].includes(process.arch))('keeps a global native Codex installation removable offline', async () => {
    const prefix = makeTempDir()
    const pkg = join(prefix, 'node_modules', '@openai', 'codex')
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
    const file = join(pkg, 'node_modules', '@openai', `codex-win32-${process.arch}`, 'vendor', `${arch}-pc-windows-msvc`, 'bin', 'codex.exe')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'fixture')
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@openai/codex' }))
    let removed = false
    const discovery = new KernelDiscovery({
      resolveExecutable: async () => removed ? undefined : { file: process.execPath, prefixArgs: ['-e', `console.log('1.0.0')`, '--'], displayPath: file },
    })
    const installer = new KernelInstaller({
      discovery,
      runNpm: async (args) => {
        if (args[0] === 'prefix')
          return { code: 0, output: prefix }
        if (args[0] === 'view')
          return { code: 1, output: 'offline' }
        expect(args.slice(0, 4)).toEqual(['uninstall', '--global', '--prefix', prefix])
        expect(args.at(-1)).toBe('@openai/codex')
        removed = true
        return { code: 0, output: '' }
      },
    })
    expect(await installer.checkUpdate('codex', new AbortController().signal)).toMatchObject({ manageable: true, updateAvailable: false })
    installer.start('codex', 'uninstall', file)
    expect(await installer.wait('codex')).toMatchObject({ stage: 'complete' })
    expect(removed).toBe(true)
  })

  it('retries npm install with npmmirror only when public registry fails with download error', async () => {
    const calls: string[][] = []
    let installed = false
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => installed && id === 'codex'
        ? { file: process.execPath, prefixArgs: ['-e', `console.log('0.177.4')`, '--'], displayPath: 'codex' }
        : undefined,
    })

    const installer = new KernelInstaller({
      discovery,
      runNpm: async (args) => {
        calls.push([...args])
        if (args[0] === 'config' && args[1] === 'get') {
          return { code: 0, output: args[2] === 'registry' ? 'https://registry.npmjs.org/' : 'undefined' }
        }
        if (args.includes('https://registry.npmmirror.com/')) {
          installed = true
          return { code: 0, output: 'added 1 package' }
        }
        return { code: 1, output: 'npm error code ETIMEDOUT' }
      },
    })

    installer.start('codex')
    const result = await installer.wait('codex')
    expect(result.stage).toBe('complete')
    expect(calls.some(call => call.includes('--registry') && call.includes('https://registry.npmmirror.com/'))).toBe(true)
  })

  it('includes a redacted and bounded npm failure summary in the install error', async () => {
    const secret = 'npm-secret-token'
    const installer = new KernelInstaller({
      discovery: new KernelDiscovery({ resolveExecutable: async () => undefined }),
      runNpm: async () => ({
        code: 1,
        output: [
          '\u001B[31mnpm error code E404\u001B[0m',
          `npm error 404 Not Found - GET https://user:${secret}@registry.npmjs.org/@openai%2fcodex?token=${secret}#authorization_code=${secret}`,
          'npm error 404',
          'npm error 404 \'@openai/codex@latest\' is not in this registry.',
          'npm error A complete log of this run can be found in: C:\\Users\\test\\_logs\\debug.log',
          'npm error     at async install (/tmp/npm.js:1:1)',
          `npm error huge ${'x'.repeat(2000)}`,
        ].join('\n'),
      }),
    })

    installer.start('codex')
    const result = await installer.wait('codex')
    expect(result.stage).toBe('failed')
    expect(result.error).toMatch(/^npm exited with code 1:\n/)
    expect(result.error).toContain('npm error code E404')
    expect(result.error).toContain('npm error 404 \'@openai/codex@latest\' is not in this registry.')
    expect(result.error).toContain('?token=[redacted]')
    expect(result.error).toContain('https://[redacted]@registry.npmjs.org/')
    expect(result.error).toContain('#authorization_code=[redacted]')
    expect(result.error).not.toContain(secret)
    expect(result.error).not.toContain('A complete log of this run')
    expect(result.error).not.toContain('at async install')
    expect(result.error!.length).toBeLessThanOrEqual(1224)
  })

  it.each([
    ['https://registry.npmjs.org.example.test/', 'undefined', 0],
    ['https://registry.npmjs.org/', 'https://corp.example.test/registry.npmjs.org/', 0],
    ['https://registry.npmjs.org/', 'undefined', 1],
    ['', 'undefined', 0],
  ] as const)('does not switch registries for ambiguous npm config (%s, %s, exit %i)', async (base, scoped, code) => {
    let installs = 0
    const installer = new KernelInstaller({
      discovery: new KernelDiscovery({ resolveExecutable: async () => undefined }),
      runNpm: async (args) => {
        if (args[0] === 'config')
          return { code, output: args[2] === 'registry' ? base : scoped }
        installs++
        return { code: 1, output: 'npm error code ECONNRESET' }
      },
    })
    installer.start('claude')
    expect((await installer.wait('claude')).stage).toBe('failed')
    expect(installs).toBe(1)
  })

  it('uses the managed prefix after EACCES and preserves it on public mirror retry', async () => {
    const prefix = makeTempDir()
    const installs: string[][] = []
    const installer = new KernelInstaller({
      npmPrefixDir: prefix,
      discovery: new KernelDiscovery({ resolveExecutable: async () => undefined }),
      runNpm: async (args) => {
        if (args[0] === 'config')
          return { code: 0, output: args[2] === 'registry' ? 'https://registry.npmjs.org/' : 'undefined' }
        installs.push([...args])
        return { code: 1, output: args.includes('--global') ? 'EACCES' : 'ETIMEDOUT' }
      },
    })
    installer.start('claude')
    expect((await installer.wait('claude')).stage).toBe('failed')
    expect(installs).toHaveLength(3)
    expect(installs[1].slice(0, 3)).toEqual(['install', '--prefix', prefix])
    expect(installs[2]).toEqual([...installs[1], '--registry', 'https://registry.npmmirror.com/'])
  })

  it('surfaces npm install timeouts without retrying or hiding the detail', async () => {
    let calls = 0
    const installer = new KernelInstaller({
      discovery: new KernelDiscovery({ resolveExecutable: async () => undefined }),
      runNpm: async () => {
        calls++
        return {
          code: null,
          output: 'npm error code E404\nnpm error registry returned 404',
          timedOut: true,
        }
      },
    })

    installer.start('codex')
    const result = await installer.wait('codex')
    expect(result.stage).toBe('failed')
    expect(result.error).toMatch(/^npm install timed out \(exit code null\):\n/)
    expect(result.error).toContain('npm error code E404')
    expect(calls).toBe(1)
  })

  it('keeps npm install cancellation as cancelled', async () => {
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const installer = new KernelInstaller({
      discovery: new KernelDiscovery({ resolveExecutable: async () => undefined }),
      runNpm: async (_args, { signal }) => {
        const pending = new Promise<{ code: null, output: string }>((resolve) => {
          signal.addEventListener('abort', () => resolve({ code: null, output: 'npm error aborted' }), { once: true })
        })
        markStarted()
        return await pending
      },
    })

    installer.start('codex')
    await started
    const result = await installer.cancel('codex')
    expect(result.stage).toBe('cancelled')
    expect(result.error).toBe('Installation cancelled.')
  })
})
