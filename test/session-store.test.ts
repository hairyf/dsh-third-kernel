import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KernelSessionStore } from '../src/host/session-store'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function tempStorePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tk-session-store-'))
  dirs.push(dir)
  return join(dir, 'nested', 'sessions.json')
}

describe('kernelSessionStore', () => {
  it('round-trips records per session and kernel, preserving all fields', () => {
    const filePath = tempStorePath()
    const store = new KernelSessionStore({ filePath })
    store.patch('sess-1', 'codex', {
      cliSessionId: 'cli-1',
      cwd: '/tmp/work',
      handedId: 'msg-2',
      promptHash: 'hash',
      model: 'gpt',
      effort: 'high',
      context: { used: 10, size: 100, stale: false },
      compactions: 2,
      pendingContext: [{ id: 'p1', kind: 'runtime-context', text: 'ctx' }],
    })
    store.patch('sess-1', 'claude', { cliSessionId: 'cli-2' })

    expect(store.get('sess-1', 'codex')?.cliSessionId).toBe('cli-1')
    expect(store.get('sess-1', 'claude')?.cliSessionId).toBe('cli-2')
    expect(store.get('sess-1', 'agy')).toBeUndefined()
    expect(store.entriesForSession('sess-1').map(entry => entry.kernelId).sort()).toEqual(['claude', 'codex'])
    expect(store.entriesForSession('sess-2')).toEqual([])
    expect(store.all()).toHaveLength(2)

    const reloaded = new KernelSessionStore({ filePath })
    const record = reloaded.get('sess-1', 'codex')
    expect(record).toMatchObject({
      route: 'codex',
      cliSessionId: 'cli-1',
      cwd: '/tmp/work',
      handedId: 'msg-2',
      promptHash: 'hash',
      model: 'gpt',
      effort: 'high',
      context: { used: 10, size: 100, stale: false },
      compactions: 2,
      pendingContext: [{ id: 'p1', kind: 'runtime-context', text: 'ctx' }],
    })
    expect(record?.updatedAt).toBeTypeOf('number')
    expect(readdirSync(join(filePath, '..')).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toMatchObject({ version: 1 })
  })

  it('drops invalid routes, wrong-key records, and wrongly-typed fields on load', () => {
    const filePath = tempStorePath()
    const invalid = {
      version: 1,
      sessions: {
        'good\0codex': { route: 'codex', cliSessionId: 'cli', cwd: '/w', compactions: 1, context: { used: 1, size: 2 }, pendingContext: [{ id: 'a', text: 'ok' }, { text: 5 }], updatedAt: 7 },
        'mismatch\0codex': { route: 'claude', cliSessionId: 'wrong' },
        'bogus\0bogus': { route: 'bogus', cliSessionId: 'x' },
        'nokey': { route: 'codex', cliSessionId: 'x' },
        'types\0agy': { route: 'agy', cliSessionId: 42, compactions: -1, context: { used: 'many', size: 5, stale: 'yes' }, pendingContext: 'not-an-array', handedId: 5, model: {} },
      },
    }
    mkdirSync(join(filePath, '..'), { recursive: true })
    writeFileSync(filePath, JSON.stringify(invalid))

    const errors: unknown[] = []
    const store = new KernelSessionStore({ filePath, onError: error => errors.push(error) })
    expect(errors).toEqual([])
    expect(store.get('good', 'codex')).toEqual({
      route: 'codex',
      cliSessionId: 'cli',
      cwd: '/w',
      context: { used: 1, size: 2 },
      compactions: 1,
      pendingContext: [{ id: 'a', text: 'ok' }],
      updatedAt: 7,
    })
    expect(store.get('mismatch', 'codex')).toBeUndefined()
    expect(store.get('bogus', 'codex')).toBeUndefined()
    expect(store.entriesForSession('good').map(entry => entry.kernelId)).toEqual(['codex'])
    expect(store.entriesForSession('bogus')).toEqual([])
    const typed = store.get('types', 'agy')
    expect(typed).toEqual({ route: 'agy', context: { size: 5 } })
  })

  it('ignores a non-v1 or malformed file and reports read errors without throwing', () => {
    const filePath = tempStorePath()
    mkdirSync(join(filePath, '..'), { recursive: true })
    writeFileSync(filePath, JSON.stringify({ version: 2, sessions: { 's\0codex': { route: 'codex' } } }))
    expect(new KernelSessionStore({ filePath }).all()).toEqual([])

    writeFileSync(filePath, '{not json')
    const errors: unknown[] = []
    const store = new KernelSessionStore({ filePath, onError: error => errors.push(error) })
    expect(store.all()).toEqual([])
    expect(errors).toHaveLength(1)
  })

  it('deletes one kernel binding or a whole session and persists the deletion', () => {
    const filePath = tempStorePath()
    const store = new KernelSessionStore({ filePath })
    store.patch('s1', 'codex', { cliSessionId: 'a' })
    store.patch('s1', 'claude', { cliSessionId: 'b' })
    store.patch('s2', 'codex', { cliSessionId: 'c' })

    expect(store.delete('s1', 'codex')).toBe(true)
    expect(store.delete('s1', 'codex')).toBe(false)
    expect(store.get('s1', 'codex')).toBeUndefined()
    expect(store.get('s1', 'claude')).toBeDefined()

    expect(store.delete('s1')).toBe(true)
    expect(store.entriesForSession('s1')).toEqual([])
    expect(new KernelSessionStore({ filePath }).all()).toHaveLength(1)
    expect(store.delete('missing')).toBe(false)
  })

  it('prunes bindings whose session is not in the keep set', () => {
    const filePath = tempStorePath()
    const store = new KernelSessionStore({ filePath })
    store.patch('keep', 'codex', { cliSessionId: 'a' })
    store.patch('keep', 'claude', { cliSessionId: 'b' })
    store.patch('drop', 'codex', { cliSessionId: 'c' })

    expect(store.prune(new Set(['keep']))).toBe(1)
    expect(store.entriesForSession('keep')).toHaveLength(2)
    expect(store.get('drop', 'codex')).toBeUndefined()
    expect(new KernelSessionStore({ filePath }).get('keep', 'codex')?.cliSessionId).toBe('a')
    expect(store.prune(new Set(['keep']))).toBe(0)
  })

  it('keeps records in memory without writing when persistence is disabled', () => {
    const filePath = tempStorePath()
    const store = new KernelSessionStore({ filePath, disabled: true })
    store.patch('s1', 'codex', { cliSessionId: 'a' })
    expect(store.get('s1', 'codex')?.cliSessionId).toBe('a')
    expect(existsSync(filePath)).toBe(false)
  })

  it('reports a write failure through onError without throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tk-session-store-'))
    dirs.push(dir)
    const filePath = join(dir, 'blocked')
    writeFileSync(filePath, 'not a directory')
    const onError = vi.fn()
    const store = new KernelSessionStore({ filePath: join(filePath, 'sessions.json'), onError })
    expect(() => store.patch('s1', 'codex', { cliSessionId: 'a' })).not.toThrow()
    expect(onError).toHaveBeenCalled()
    expect(store.get('s1', 'codex')?.cliSessionId).toBe('a')
  })
})
