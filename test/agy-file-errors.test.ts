import type { DriverEvent, DriverOpenOptions } from '../src/host/drivers/types'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { agyDriver } from '../src/host/drivers/agy'

async function fileEvents(updates: Record<string, unknown>[]) {
  const script = `
    const send = body => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\\n')
    const update = item => send({ method: 'session/update', params: { sessionId: 's', update: item } })
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      if (method === 'session/new') send({ id, result: { sessionId: 's', configOptions: [{ id: 'mode', currentValue: 'default' }] } })
      if (method === 'session/prompt') {
        for (const [index, item] of ${JSON.stringify(updates)}.entries()) {
          const toolCallId = String(index)
          update({ sessionUpdate: 'tool_call', toolCallId, kind: 'read', status: 'in_progress', title: 'File /C:/example/test.md', locations: [{ path: '/C:/example/test.md' }] })
          update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', ...item })
        }
        send({ id, result: { stopReason: 'end_turn' } })
      }
    })
  `
  const opts: DriverOpenOptions = { cwd: process.cwd(), permissionMode: 'read-only', approvalPolicy: 'never', signal: AbortSignal.timeout(5_000) }
  const session = await agyDriver.openSession({ file: process.execPath, prefixArgs: ['-e', script], displayPath: 'fixture' }, opts)
  const events: Extract<DriverEvent, { type: 'tool' }>[] = []
  try {
    await session.runTurn({ ...opts, blocks: [{ type: 'text', text: 'fixture' }] }, (event) => {
      if (event.type === 'tool' && event.phase === 'completed')
        events.push(event)
    })
    return events
  }
  finally {
    await session.close()
  }
}

describe('antigravity file diagnostics', () => {
  it('preserves reported errors from split ACP updates and never invents a missing file', async () => {
    const events = await fileEvents([
      { rawOutput: { error: { code: 'ENOENT', message: 'no such file or directory' }, output: 'private document' } },
      { error: { code: 'EACCES', message: 'permission denied' } },
      { rawOutput: 'EPERM: operation not permitted' },
      { rawOutput: { stderr: 'file is locked', exit_code: 2 } },
      { rawOutput: { errorMessage: 'invalid UTF-8' } },
      { content: [{ type: 'content', content: { type: 'text', text: 'File too large' } }] },
      { rawOutput: { content: [{ type: 'text', text: 'I/O error' }] } },
      {},
    ])
    expect(events.map(event => event.output)).toEqual([
      'ENOENT: no such file or directory',
      'EACCES: permission denied',
      'EPERM: operation not permitted',
      'file is locked',
      'invalid UTF-8',
      'File too large',
      'I/O error',
      undefined,
    ])
    expect(events[3]?.exitCode).toBe(2)
    for (const event of events) {
      expect(event).toMatchObject({ failed: true, title: 'File C:/example/test.md' })
      expect(event.detail).toBeUndefined()
    }
  })

  it('redacts credentials, excludes unrelated payloads and leaves successful reads unchanged', async () => {
    const events = await fileEvents([
      { rawOutput: { error: 'Access refused https://user:pw@host/a?token=secret', content: 'file contents' } },
      { rawOutput: { message: 'Error: Bearer abcdef\nprivate data' } },
      { rawOutput: { error: { code: 'EISDIR', data: 'private data' } } },
      { status: 'completed', rawOutput: { output: 'file contents\nline 2', exit_code: 0 } },
      { status: 'completed', rawOutput: { exitCode: 1, error: 'nonzero' } },
      { title: 'File /tmp/test.md', locations: [{ path: '/tmp/test.md' }] },
    ])
    expect(events[0]?.output).toContain('Access refused')
    expect(JSON.stringify(events.slice(0, 3))).not.toMatch(/user:pw|secret|abcdef|private data|file contents/)
    expect(events[2]?.output).toBe('EISDIR')
    expect(events[3]).toMatchObject({ failed: false, exitCode: 0, output: 'file contents\nline 2' })
    expect(events[4]).toMatchObject({ failed: true, exitCode: 1, output: 'nonzero' })
    expect(events[5]?.title).toBe('File /tmp/test.md')
  })
})
