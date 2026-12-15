import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { KernelDiscovery } from '../src/host/discovery'
import { isRetryableDownloadFailure, KernelInstaller } from '../src/host/installer'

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
        discovery: new KernelDiscovery(),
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
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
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
})
