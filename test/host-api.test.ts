import type { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { KernelHostService } from '../src/host/service'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-hostapi-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function writeCodexHostApiStub(dir: string): string {
  const stub = join(dir, 'stub-codex-hostapi.mjs')
  writeFileSync(stub, `
    import readline from 'node:readline'
    const args = process.argv.slice(2)
    if (args.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0) }
    if (args.includes('login') && args.includes('status')) process.exit(0)
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    let turnSeq = 0
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
      } else if (msg.method === 'thread/start') {
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_api' } } })
      } else if (msg.method === 'thread/resume') {
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: msg.params.threadId } } })
      } else if (msg.method === 'thread/compact/start') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} })
        send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'compact', status: 'completed' } } })
      } else if (msg.method === 'turn/start') {
        const turnId = 'turn_' + (++turnSeq)
        send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } })
        send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'ok' } })
        send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } })
      }
    })
  `)
  return stub
}

describe('thirdKernel host API', () => {
  it('answers one-shot requests, notes, compaction and context from the persisted session record', async () => {
    const dir = makeTempDir()
    const stub = writeCodexHostApiStub(dir)
    const ctx = {
      get: () => undefined,
      logger: { warn: () => {}, error: () => {}, info: () => {} },
    } as unknown as Context
    const service = new KernelHostService(ctx, {
      disableStartupProbe: true,
      sessionStorePath: join(dir, 'sessions.json'),
      discovery: {
        resolveExecutable: async kernelId => kernelId === 'codex'
          ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
          : undefined,
      },
    })
    try {
      const api = service.hostApi()
      expect(await api.ask({ kernelId: 'codex', prompt: 'hello', cwd: dir })).toBe('ok')
      expect(await api.note({ sessionId: 'sess_api', kernelId: 'codex', prompt: 'note' })).toBe('ok')
      expect(await api.compact({ sessionId: 'sess_api', kernelId: 'codex' })).toBe(true)
      service.sessionStore.patch('sess_api', 'codex', {
        cliSessionId: 'thr_api',
        cwd: dir,
        context: { used: 10, size: 100 },
        compactions: 2,
      })
      expect(api.context('sess_api')).toMatchObject([{
        kernelId: 'codex',
        cliSessionId: 'thr_api',
        cwd: dir,
        context: { used: 10, size: 100 },
        compactions: 2,
      }])
    }
    finally {
      await service.dispose()
    }
  })
})
