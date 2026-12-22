import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSessionApprovalPolicy, resolveSessionPermissionMode } from '../src/host/permissions'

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

  it('keeps CLI approvals enabled for Auto review even when its file sandbox is unrestricted', () => {
    const session = makeSession('sess_1', '/tmp/work')
    let preset = 'auto'
    const ctx = makeContext(new Map([[session.id, session]]), {
      sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
      permissionPresets: {
        current: () => preset,
        resolve: (name: string) => ({ approval: name === 'review' ? 'ask' : 'never' }),
      },
    })
    expect(resolveSessionPermissionMode(ctx, session.id)).toBe('workspace-write')
    preset = 'review'
    expect(resolveSessionPermissionMode(ctx, session.id)).toBe('workspace-write')
    preset = 'danger-full-access'
    expect(resolveSessionPermissionMode(ctx, session.id)).toBe('full-access')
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
