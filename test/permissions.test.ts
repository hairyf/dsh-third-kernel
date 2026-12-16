import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSessionApprovalPolicy, resolveSessionPermissionMode } from '../src/host/permissions'
import { KernelHostService } from '../src/host/service'
import { providerFromKernelId } from '../src/shared/constants'

interface FakeEvent {
  type: string
  data?: unknown
}

interface FakeSession {
  id: string
  header: { cwd: string }
  events: FakeEvent[]
  snapshotEvents: () => readonly FakeEvent[]
}

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-perm-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeSession(id: string, cwd: string, events: FakeEvent[] = []): FakeSession {
  return {
    id,
    header: { cwd },
    events,
    snapshotEvents: () => events,
  }
}

function makeContext(
  sessions: ReadonlyMap<string, FakeSession>,
  services: Record<string, unknown> = {},
): Context {
  return {
    get: (name: string) => {
      if (name === 'agents') {
        return {
          get: (id: string) => {
            const session = sessions.get(id)
            return session ? { session } : undefined
          },
        }
      }
      return services[name]
    },
    ...(services.logger ? { logger: services.logger } : {}),
  } as unknown as Context
}

describe('session permission and approval resolution', () => {
  it('maps every sandboxPolicy mode to the plugin permission mode', () => {
    const session = makeSession('sess_1', '/tmp/work')
    for (const [dshMode, expected] of [
      ['read-only', 'read-only'],
      ['workspace-write', 'workspace-write'],
      ['danger-full-access', 'full-access'],
    ] as const) {
      const ctx = makeContext(new Map([['sess_1', session]]), {
        sandboxPolicy: { resolve: () => ({ mode: dshMode }) },
      })
      expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe(expected)
    }
  })

  it('falls back to the last sandbox/mode event when sandboxPolicy is absent', () => {
    const events: FakeEvent[] = [
      { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
      { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
      { type: 'sandbox/mode', data: { mode: 'read-only' } },
    ]
    const session = makeSession('sess_1', '/tmp/work', events)
    const ctx = makeContext(new Map([['sess_1', session]]))
    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('read-only')
  })

  it('uses sandboxPolicy.overrideOf when resolve throws or returns no mode', () => {
    const session = makeSession('sess_1', '/tmp/work')
    const ctx = makeContext(new Map([['sess_1', session]]), {
      sandboxPolicy: {
        resolve: () => {
          throw new Error('invalid root')
        },
        overrideOf: () => 'danger-full-access',
      },
    })
    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('full-access')
  })

  it('uses a safe workspace-write default without a session or permission information', () => {
    const empty = makeContext(new Map())
    expect(resolveSessionPermissionMode(empty, 'missing')).toBe('workspace-write')
    expect(resolveSessionPermissionMode(empty, undefined)).toBe('workspace-write')

    const session = makeSession('sess_1', '/tmp/work')
    const ctx = makeContext(new Map([['sess_1', session]]))
    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('workspace-write')
  })

  it('reads the updated mode after a mid-session sandbox switch', () => {
    const events: FakeEvent[] = [{ type: 'sandbox/mode', data: { mode: 'workspace-write' } }]
    const session = makeSession('sess_1', '/tmp/work', events)
    const ctx = makeContext(new Map([['sess_1', session]]))
    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('workspace-write')
    events.push({ type: 'sandbox/mode', data: { mode: 'danger-full-access' } })
    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('full-access')
  })

  it('prefers the approval session override over config and events', () => {
    const events: FakeEvent[] = [{ type: 'approval/policy', data: { policy: 'ask' } }]
    const session = makeSession('sess_1', '/tmp/work', events)
    const ctx = makeContext(new Map([['sess_1', session]]), {
      approval: { overrideOf: () => 'never', config: { policy: 'ask' } },
    })
    expect(resolveSessionApprovalPolicy(ctx, 'sess_1')).toBe('never')
  })

  it('reads approval policy from the last approval/policy event when the service is absent', () => {
    const events: FakeEvent[] = [
      { type: 'approval/policy', data: { policy: 'never' } },
      { type: 'approval/policy', data: { policy: 'ask' } },
    ]
    const session = makeSession('sess_1', '/tmp/work', events)
    const ctx = makeContext(new Map([['sess_1', session]]))
    expect(resolveSessionApprovalPolicy(ctx, 'sess_1')).toBe('ask')
    events.push({ type: 'approval/policy', data: { policy: 'never' } })
    expect(resolveSessionApprovalPolicy(ctx, 'sess_1')).toBe('never')
  })

  it('uses the configured approval policy without a session override and defaults to ask', () => {
    const session = makeSession('sess_1', '/tmp/work')
    const configured = makeContext(new Map([['sess_1', session]]), {
      approval: { overrideOf: () => undefined, config: { policy: 'never' } },
    })
    expect(resolveSessionApprovalPolicy(configured, 'sess_1')).toBe('never')
    expect(resolveSessionApprovalPolicy(configured, 'missing')).toBe('never')

    const bare = makeContext(new Map([['sess_1', session]]))
    expect(resolveSessionApprovalPolicy(bare, 'sess_1')).toBe('ask')
  })

  it('warns once when snapshotEvents is unavailable and permission resolution falls back', () => {
    const logger = { warn: vi.fn() }
    const base = makeSession('sess_1', '/tmp/work')
    const session: FakeSession = {
      ...base,
      snapshotEvents: () => {
        throw new Error('event log unavailable')
      },
    }
    const ctx = makeContext(new Map([['sess_1', session]]), { logger })

    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('workspace-write')
    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('workspace-write')

    const warnings = logger.warn.mock.calls.map(call => String(call[0]))
    expect(warnings.some(text => text.includes('snapshotEvents() failed'))).toBe(true)
    expect(warnings.some(text => text.includes('using workspace-write'))).toBe(true)
    expect(warnings.filter(text => text.includes('snapshotEvents() failed'))).toHaveLength(1)
  })

  it('warns instead of silently swallowing sandboxPolicy and approval override failures', () => {
    const logger = { warn: vi.fn() }
    const session = makeSession('sess_1', '/tmp/work')
    const ctx = makeContext(new Map([['sess_1', session]]), {
      logger,
      sandboxPolicy: {
        resolve: () => {
          throw new Error('sandbox resolve exploded')
        },
        overrideOf: () => 'read-only',
      },
      approval: {
        overrideOf: () => {
          throw new Error('approval override exploded')
        },
      },
    })

    expect(resolveSessionPermissionMode(ctx, 'sess_1')).toBe('read-only')
    expect(resolveSessionApprovalPolicy(ctx, 'sess_1')).toBe('ask')
    const warnings = logger.warn.mock.calls.map(call => String(call[0]))
    expect(warnings.some(text => text.includes('sandboxPolicy.resolve failed'))).toBe(true)
    expect(warnings.some(text => text.includes('approval.overrideOf failed'))).toBe(true)
  })
})

describe('kernel host permission sync', () => {
  it('passes DSH permission and approval changes to the next Codex turn and new sessions', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-codex-perm.mjs')
    const log = join(dir, 'codex-perm.jsonl')
    writeFileSync(stub, `
      import { appendFileSync } from 'node:fs'
      import readline from 'node:readline'
      const [log, ...args] = process.argv.slice(2)
      if (args.includes('--version')) { console.log('codex 0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in'); process.exit(0) }
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let turnSeq = 0
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
        } else if (msg.method === 'thread/start') {
          appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_' + Date.now() } } })
        } else if (msg.method === 'turn/start') {
          appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
          const turnId = 'turn_' + (++turnSeq)
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'ok' } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } })
        }
      })
    `)

    const eventsA: FakeEvent[] = []
    const sessionA = makeSession('sess_a', dir, eventsA)
    const sessionB = makeSession('sess_b', dir, [
      { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
      { type: 'approval/policy', data: { policy: 'never' } },
    ])
    const ctx = makeContext(new Map([['sess_a', sessionA], ['sess_b', sessionB]]))
    const service = new KernelHostService(ctx, {
      disableStartupProbe: true,
      sessionStorePath: join(dir, 'sessions.json'),
      discovery: {
        resolveExecutable: async kernelId => kernelId === 'codex'
          ? { file: process.execPath, prefixArgs: [stub, log], displayPath: stub }
          : undefined,
      },
    })

    const run = async (sessionId: string): Promise<void> => {
      for await (const _chunk of service.adapter.stream({
        provider: providerFromKernelId('codex'),
        model: 'default',
        sessionId,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      } as unknown as GenerateOptions)) {
        // Drain the stream so the turn settles.
      }
    }
    const readLog = (): Array<{ method: string, params: Record<string, unknown> }> =>
      readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))

    try {
      await run('sess_a')
      const first = readLog()
      expect(first.map(entry => entry.method)).toEqual(['thread/start', 'turn/start'])
      expect(first[0].params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write' })
      expect(first[1].params).toMatchObject({
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [dir] },
      })

      // DSH switches both axes mid-session; the next turn must pick them up.
      eventsA.push(
        { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
        { type: 'approval/policy', data: { policy: 'never' } },
      )
      await run('sess_a')
      const second = readLog()
      expect(second.map(entry => entry.method)).toEqual(['thread/start', 'turn/start', 'turn/start'])
      expect(second[2].params).toMatchObject({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'dangerFullAccess' },
      })

      // A fresh session starts directly with the resolved DSH policy.
      await run('sess_b')
      const third = readLog()
      expect(third.map(entry => entry.method)).toEqual(['thread/start', 'turn/start', 'turn/start', 'thread/start', 'turn/start'])
      expect(third[3].params).toMatchObject({ approvalPolicy: 'never', sandbox: 'danger-full-access' })
      expect(third[4].params).toMatchObject({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'dangerFullAccess' },
      })
    }
    finally {
      await service.dispose()
    }
  })
})
