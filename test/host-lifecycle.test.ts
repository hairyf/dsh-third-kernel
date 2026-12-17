import type { Context } from '@deepseek-ai/cordis'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { kernel, recordCompaction } from '../src/host/service/kernel'
import { KernelSessionStore } from '../src/host/session-store'

const dirs: string[] = []
const handles: Array<{ dispose: () => Promise<void> }> = []

afterEach(async () => {
  await Promise.all(handles.splice(0).map(handle => handle.dispose().catch(() => {})))
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function makeContext(): Context {
  return {
    logger: { warn: () => {} },
    get: () => undefined,
    emit: () => {},
  } as unknown as Context
}

function options(sessionStorePath?: string) {
  return {
    disableStartupProbe: true,
    disableSessionPersistence: sessionStorePath === undefined,
    ...(sessionStorePath === undefined ? {} : { sessionStorePath }),
  }
}

function seedStore(cliSessionId: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'tk-host-lifecycle-'))
  dirs.push(dir)
  const filePath = join(dir, 'sessions.json')
  mkdirSync(join(dir), { recursive: true })
  writeFileSync(filePath, JSON.stringify({
    version: 1,
    sessions: {
      [`sess\0codex`]: { route: 'codex', cliSessionId },
    },
  }))
  return filePath
}

function track<T extends { dispose: () => Promise<void> }>(handle: T): T {
  handles.push(handle)
  return handle
}

describe('kernel host ownership', () => {
  it('keeps separate instances per context and disposes only the caller-owned one', async () => {
    const ctxA = makeContext()
    const ctxB = makeContext()
    const a = track(kernel.create(ctxA, options()))
    const b = track(kernel.create(ctxB, options()))

    expect(a.isDisposed()).toBe(false)
    expect(b.isDisposed()).toBe(false)
    expect(a.ctx).toBe(ctxA)
    expect(b.ctx).toBe(ctxB)

    await a.dispose()
    expect(a.isDisposed()).toBe(true)
    expect(b.isDisposed()).toBe(false)
    // The route-facing dispatcher still reaches the surviving instance.
    expect(kernel.hostApi().context('sess')).toEqual([])

    b.dispose()
    expect(b.isDisposed()).toBe(true)
    expect(() => kernel.hostApi()).toThrow('third-kernel service is not active')
  })

  it('disposes the previous owner when the same context is configured again', async () => {
    const ctx = makeContext()
    const first = track(kernel.create(ctx, options()))
    const second = track(kernel.create(ctx, options()))

    expect(first.isDisposed()).toBe(true)
    expect(second.isDisposed()).toBe(false)

    // The old effect's cleanup runs after the replacement started and must not
    // tear down the new instance.
    await first.dispose()
    expect(second.isDisposed()).toBe(false)
    expect(kernel.hostApi().context('sess')).toEqual([])
  })

  it('binds each host API to its own session store rather than whichever runtime is newest', async () => {
    const ctxA = makeContext()
    const ctxB = makeContext()
    const a = track(kernel.create(ctxA, options(seedStore('cli-A'))))
    const b = track(kernel.create(ctxB, options(seedStore('cli-B'))))

    expect(a.hostApi().context('sess').map(record => record.cliSessionId)).toEqual(['cli-A'])
    expect(b.hostApi().context('sess').map(record => record.cliSessionId)).toEqual(['cli-B'])
    // Routes have no Context argument; they resolve the most recently started
    // live instance (the pre-existing single-host behaviour).
    expect(kernel.hostApi().context('sess').map(record => record.cliSessionId)).toEqual(['cli-B'])

    await b.dispose()
    expect(kernel.hostApi().context('sess').map(record => record.cliSessionId)).toEqual(['cli-A'])
  })

  it('records a completed CLI compaction as stale usage plus one compaction', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tk-compact-record-'))
    dirs.push(dir)
    const store = new KernelSessionStore({ filePath: join(dir, 'sessions.json') })
    store.patch('sess', 'codex', { context: { used: 10, size: 100 }, compactions: 1 })
    recordCompaction(store, 'sess', 'codex')
    expect(store.get('sess', 'codex')).toMatchObject({
      context: { used: 10, size: 100, stale: true },
      compactions: 2,
    })
    expect(store.get('sess', 'claude')).toBeUndefined()
  })
})
