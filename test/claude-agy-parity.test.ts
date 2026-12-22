import type { DriverEvent } from '../src/host/drivers'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { agyDriver } from '../src/host/drivers/agy'
import { claudeDriver } from '../src/host/drivers/claude'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-parity-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs)
      throw new Error('waitFor timed out')
    await delay(10)
  }
}

function makeStub(dir: string, name: string, source: string) {
  const stub = join(dir, name)
  writeFileSync(stub, source)
  return { file: process.execPath, prefixArgs: [stub], displayPath: stub }
}

function turnRequest(overrides: Partial<Parameters<typeof claudeDriver.openSession>[1] & Record<string, unknown>> = {}) {
  return {
    blocks: [{ type: 'text' as const, text: 'hello' }],
    cwd: process.cwd(),
    permissionMode: 'workspace-write' as const,
    approvalPolicy: 'ask' as const,
    signal: new AbortController().signal,
    ...overrides,
  }
}

// Standard ACP stub boilerplate: initialize, session/new, a mutable config
// option list, and the small request kinds each test needs. Tests append their
// own prompt/notification logic through the hooks.
function acpStubSource(options: {
  sessionConfig?: string
  onPrompt?: string
  onSetConfig?: string
  onSetMode?: string
  extra?: string
} = {}): string {
  return [
    'import readline from \'node:readline\'',
    'import { appendFileSync } from \'node:fs\'',
    'const rl = readline.createInterface({ input: process.stdin })',
    'const send = obj => process.stdout.write(JSON.stringify(obj) + \'\\n\')',
    `let sessionConfig = ${options.sessionConfig ?? '[]'}`,
    'const applied = []',
    `rl.on('line', (line) => {`,
    '  const msg = JSON.parse(line)',
    '  if (msg.method === undefined && msg.id !== undefined) return',
    '  const id = msg.id',
    '  const params = msg.params ?? {}',
    '  if (msg.method === \'initialize\') {',
    '    send({ jsonrpc: \'2.0\', id, result: { protocolVersion: 1, agentCapabilities: {}, sessionCapabilities: { resume: {} } } })',
    '    return',
    '  }',
    '  if (msg.method === \'session/new\' || msg.method === \'session/load\' || msg.method === \'session/resume\') {',
    '    send({ jsonrpc: \'2.0\', id, result: { sessionId: \'s1\', configOptions: sessionConfig } })',
    '    return',
    '  }',
    '  if (msg.method === \'session/set_config_option\') {',
    '    applied.push(params.configId + "=" + params.value)',
    options.onSetConfig !== undefined ? options.onSetConfig : '    send({ jsonrpc: \'2.0\', id, result: {} })',
    '    return',
    '  }',
    '  if (msg.method === \'session/set_mode\') {',
    '    applied.push("mode=" + params.modeId)',
    options.onSetMode !== undefined ? options.onSetMode : '    send({ jsonrpc: \'2.0\', id, result: {} })',
    '    return',
    '  }',
    '  if (msg.method === \'session/set_model\') {',
    '    if (process.argv[2]) appendFileSync(process.argv[2], \'set_model=\' + params.modelId + \'\\n\')',
    '    send({ jsonrpc: \'2.0\', id, result: {} })',
    '    return',
    '  }',
    '  if (msg.method === "session/prompt") {',
    options.onPrompt ?? '    send({ jsonrpc: \'2.0\', id, result: { stopReason: \'end_turn\' } })',
    '    return',
    '  }',
    '  if (msg.id !== undefined && msg.method !== undefined) return',
    options.extra ?? '',
    '})',
  ].join('\n')
}

describe('claude driver parity', () => {
  it('completes a turn without result after the grace window and retires the child', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-grace.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else if (sub === 'set_permission_mode' || sub === 'set_model' || sub === 'apply_flag_settings') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        send({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 10 } } } })
        send({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
        send({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'answer' } } })
        send({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
        send({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } } })
        send({ type: 'stream_event', event: { type: 'message_stop' } })
        send({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'answer' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2 } } })
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
      resultGraceMs: 40,
      resultFallbackMs: 200,
    } as never)
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.filter(e => e.type === 'text').map(e => e.text).join('')).toBe('answer')
    expect(events.some(e => e.type === 'error')).toBe(false)
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    expect((events.find(e => e.type === 'usage') as { usage: { inputTokens: number, outputTokens: number } }).usage).toMatchObject({ inputTokens: 10, outputTokens: 2 })
    expect(session.dead).toBe(true)
    await session.close()
  })

  it('completes a result-less turn when the child exits 0 after a complete answer', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-exit0.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        send({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'exit answer' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2 } } })
        setTimeout(() => process.exit(0), 20)
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
      resultGraceMs: 5000,
      resultFallbackMs: 5000,
    } as never)
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.some(e => e.type === 'text' && e.text === 'exit answer')).toBe(true)
    expect(events.some(e => e.type === 'error')).toBe(false)
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('falls back to complete assistant frames and dedupes streamed text/thinking', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-assistant.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        send({ type: 'assistant', message: { id: 'a1', content: [{ type: 'thinking', thinking: 'assistant-only thought' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi' } }, { type: 'text', text: 'assistant-only text' }], stop_reason: 'tool_use' } })
        send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'hi' }] } })
        send({ type: 'assistant', message: { id: 'b2', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn', usage: { input_tokens: 4, output_tokens: 1 } } })
        send({ type: 'stream_event', event: { type: 'message_start', message: { id: 'c1' } } })
        send({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
        send({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } } })
        send({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } } })
        send({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
        send({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: '' } } })
        send({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: 'hm' } } })
        send({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } })
        send({ type: 'stream_event', event: { type: 'message_stop' } })
        send({ type: 'assistant', message: { id: 'c1', content: [{ type: 'text', text: 'Hello' }, { type: 'thinking', thinking: 'hm' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } } })
        send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 14, output_tokens: 6 } })
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.filter(e => e.type === 'thought').map(e => e.text)).toEqual(['assistant-only thought', 'hm'])
    const claudeTools = events.filter((e): e is Extract<DriverEvent, { type: 'tool' }> => e.type === 'tool')
    expect(claudeTools.filter(e => e.phase === 'started').map(e => e.title)).toEqual(['Bash `echo hi`'])
    expect(claudeTools.find(e => e.phase === 'completed')).toMatchObject({ id: 'toolu_1', output: 'hi', failed: false })
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['assistant-only text', 'done', 'Hel', 'lo'])
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('returns false from steer while a tool result is pending and does not wedge the turn', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-steer.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let prompts = 0
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        prompts += 1
        if (prompts === 1) {
          send({ type: 'assistant', message: { id: 't1', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 1' } }], stop_reason: 'tool_use' } })
          setTimeout(() => {
            send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'done' }] } })
            send({ type: 'assistant', message: { id: 't2', content: [{ type: 'text', text: 'after tool' }], stop_reason: 'end_turn' } })
            send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 3, output_tokens: 1 } })
          }, 120)
          return
        }
        const text = msg.message.content.filter(b => b.type === 'text').map(b => b.text).join('')
        send({ type: 'assistant', message: { id: 't3', content: [{ type: 'text', text: 'echo:' + text }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 1 } } })
        send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 3, output_tokens: 1 } })
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    const firstRun = session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    await waitFor(() => events.some(e => e.type === 'tool' && e.phase === 'started' && e.title.includes('sleep 1')))
    expect(await session.steer!([{ type: 'text', text: 'follow up' }])).toBe(false)
    await firstRun
    expect(events.filter(e => e.type === 'text').map(e => e.text).join('')).toBe('after tool')
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })

    const second: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'follow up' }] }), ev => second.push(ev))
    expect(second.filter(e => e.type === 'text').map(e => e.text).join('')).toBe('echo:follow up')
    expect(second.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('fails the turn when set_permission_mode or set_model is refused', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-mode-error.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else if (sub === 'set_permission_mode') send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'mode refused' } })
          else if (sub === 'set_model') send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'model refused' } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type === 'user') send({ type: 'result', subtype: 'success', is_error: false })
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await expect(session.runTurn(turnRequest({ cwd: dir, permissionMode: 'full-access' }), ev => events.push(ev)))
      .rejects
      .toMatchObject({ code: 'LOCAL_AGENT_MODE' })
    expect(events.some(e => e.type === 'accepted')).toBe(false)
    await expect(session.runTurn(turnRequest({ cwd: dir, model: 'claude-x' }), ev => events.push(ev)))
      .rejects
      .toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
    await session.close()
  })

  it.each([
    { model: 'claude-fable-5-2', maxTokens: 1_000_000, expected: 1_000_000 },
    { model: 'claude-fable-5-2', maxTokens: 200_000, expected: 200_000 },
    { model: 'claude-opus-5-5', maxTokens: 1_000_000, expected: undefined },
    { model: 'claude-fable-5-2', maxTokens: -1, expected: undefined },
  ])('reads the Fable window from the disposable probe only ($model, $maxTokens)', async ({ model, maxTokens, expected }) => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-window.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      let selected
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        const reply = response => process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } }) + '\\n')
        if (msg.request.subtype === 'initialize') return reply({ models: [
          { value: 'opus', resolvedModel: 'claude-opus-5-5' },
          { value: 'fable', resolvedModel: 'claude-fable-5-2' },
          { value: 'claude-fable-5-1', contextWindow: 350000 },
          { value: 'legacy', contextWindow: 0 },
        ] })
        if (msg.request.subtype === 'set_model') {
          selected = msg.request.model
          return reply({ model: 'claude-fable-5-2' })
        }
        if (msg.request.subtype === 'get_context_usage' && selected === 'fable')
          return reply(${JSON.stringify({ model, maxTokens, autoCompactThreshold: 167_000 })})
        reply({})
      })
    `)
    const models = await claudeDriver.listModels(stub, turnRequest({ cwd: dir }))
    expect(models.map(m => [m.id, m.contextWindow])).toEqual([
      ['opus', undefined],
      ['fable', expected],
      ['claude-fable-5-1', 350_000],
      ['legacy', undefined],
    ])
  })

  it('accepts only the requested model or its session-advertised resolvedModel', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-model-alias.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      const models = [
        { value: 'fable', resolvedModel: 'claude-fable-5-2' },
        { value: 'opus', resolvedModel: 'claude-opus-5-5' },
        { value: 'legacy' },
      ]
      const switches = []
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const reply = response => send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } })
          if (msg.request.subtype === 'initialize') return reply({ models })
          if (msg.request.subtype === 'set_model') {
            switches.push(msg.request.model)
            return reply({ model: msg.request.model === 'legacy' ? 'legacy' : 'claude-fable-5-2' })
          }
          return reply({})
        }
        if (msg.type === 'user') {
          send({ type: 'assistant', message: { content: [{ type: 'text', text: switches.join(',') }], stop_reason: 'end_turn' } })
          send({ type: 'result', subtype: 'success', is_error: false })
        }
      })
    `)
    const session = await claudeDriver.openSession(stub, turnRequest({ cwd: dir }))
    try {
      const events: DriverEvent[] = []
      const run = (model: string) => session.runTurn(turnRequest({ cwd: dir, model }), ev => events.push(ev))
      await run('legacy')
      await run('fable')
      await run('fable')
      expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['legacy', 'legacy,fable', 'legacy,fable'])
      await expect(run('opus')).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
      await expect(run('claude-fable-5-1')).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
    }
    finally {
      await session.close()
    }
  })

  it('denies AskUserQuestion directly instead of raising an approval card', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-ask.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let reply = null
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_response') {
          reply?.(msg.response?.response)
          return
        }
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        send({ type: 'control_request', request_id: 'cr-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [] } } })
        reply = (response) => {
          send({ type: 'assistant', message: { id: 'a1', content: [{ type: 'text', text: 'reply=' + JSON.stringify(response) }], stop_reason: 'end_turn' } })
          send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 1, output_tokens: 1 } })
        }
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.some(e => e.type === 'permission')).toBe(false)
    const text = events.filter(e => e.type === 'text').map(e => e.text).join('')
    expect(text).toContain('reply=')
    expect(text).toContain('behavior":"deny"')
    expect(text).toContain('headless')
    await session.close()
  })

  it('uses per-message context.used and the current model window, keeping final usage', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-usage.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        send({ type: 'system', subtype: 'init', session_id: 'sess-usage', model: 'claude-a' })
        send({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 } } })
        send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 }, modelUsage: { 'claude-b': { contextWindow: 9000 }, 'claude-a': { contextWindow: 1000 } } })
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.some(e => e.type === 'context' && e.used === 20)).toBe(true)
    expect(events.some(e => e.type === 'context' && e.size === 1000)).toBe(true)
    expect(events.some(e => e.type === 'context' && e.size === 9000)).toBe(false)
    const usage = events.find(e => e.type === 'usage')
    expect(usage?.type === 'usage' ? usage.usage : undefined).toMatchObject({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2 })
    await session.close()
  })

  it('keeps the current model and effort when compacting', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-compact.mjs', `
      import readline from 'node:readline'
      import { appendFileSync } from 'node:fs'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else if (sub === 'set_model') {
            appendFileSync(process.argv[2], String(msg.request.model) + '\\n')
            send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          }
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type === 'user') {
          const text = msg.message.content.filter(b => b.type === 'text').map(b => b.text).join('')
          if (text !== '/compact') send({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' } })
          send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 1, output_tokens: 1 } })
        }
      })
    `)
    const log = join(dir, 'models.log')
    const exec = { file: stub.file, prefixArgs: [...stub.prefixArgs, log], displayPath: stub.displayPath }
    const session = await claudeDriver.openSession(exec, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    await session.runTurn(turnRequest({ cwd: dir, model: 'claude-sonnet-4-6', reasoningEffort: 'high' }), () => {})
    expect(await session.compact!(new AbortController().signal)).toBe(true)
    const models = readFileSync(log, 'utf8').trim().split('\n')
    expect(models).toEqual(['claude-sonnet-4-6'])
    await session.close()
  })

  it('retries without --include-partial-messages when an older CLI rejects the flag', async () => {
    const dir = makeTempDir()
    const log = join(dir, 'args.log')
    const stub = makeStub(dir, 'stub-claude-old-flags.mjs', `
      import { appendFileSync } from 'node:fs'
      const log = process.argv[2]
      const args = process.argv.slice(3)
      appendFileSync(log, (args.includes('--include-partial-messages') ? 'with-partial' : 'without-partial') + '\\n')
      if (args.includes('--include-partial-messages')) {
        process.stderr.write("error: unknown option '--include-partial-messages'\\n")
        process.exit(1)
      }
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type === 'user') {
          send({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'fallback answer' }], stop_reason: 'end_turn' } })
          send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 1, output_tokens: 1 } })
        }
      })
    `)
    const exec = { file: stub.file, prefixArgs: [...stub.prefixArgs, log], displayPath: stub.displayPath }
    const session = await claudeDriver.openSession(exec, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['fallback answer'])
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['with-partial', 'without-partial'])
    await session.close()
  })
})

describe('agy ACP driver parity', () => {
  it('fails the turn when the mode reply does not confirm the requested mode', async () => {
    const dir = makeTempDir()
    const modeOption = { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }] }
    const stub = makeStub(dir, 'stub-agy-mode.mjs', acpStubSource({
      sessionConfig: JSON.stringify([
        modeOption,
        { id: 'model', category: 'model', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }] },
      ]),
      onSetConfig: `    send({ jsonrpc: '2.0', id, result: { configOptions: [{ id: 'mode', category: 'mode', currentValue: 'default', options: [] }] } })`,
      onPrompt: `    process.stdout.write('PROMPT_SENT\\n'); send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })`,
    }))
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await expect(session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODE' })
    expect(events.some(e => e.type === 'accepted')).toBe(false)
    await session.close()
  })

  it('re-applies the required mode after a current_mode_update notification', async () => {
    const dir = makeTempDir()
    const log = join(dir, 'applied.jsonl')
    const baseConfig = [
      { id: 'mode', category: 'mode', currentValue: 'accept-edits', options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }] },
      { id: 'model', category: 'model', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }] },
      { id: 'thought', category: 'thought_level', currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }] },
    ]
    const stub = makeStub(dir, 'stub-agy-mode-update.mjs', [
      'import readline from \'node:readline\'',
      'import { appendFileSync } from \'node:fs\'',
      'const rl = readline.createInterface({ input: process.stdin })',
      'const send = obj => process.stdout.write(JSON.stringify(obj) + \'\\n\')',
      `const config = ${JSON.stringify(baseConfig)}`,
      'let turned = 0',
      'rl.on(\'line\', (line) => {',
      '  const msg = JSON.parse(line)',
      '  const id = msg.id, params = msg.params ?? {}',
      '  if (msg.method === \'initialize\') { send({ jsonrpc: \'2.0\', id, result: { protocolVersion: 1, agentCapabilities: {} } }); return }',
      '  if (msg.method === \'session/new\') { send({ jsonrpc: \'2.0\', id, result: { sessionId: \'s1\', configOptions: config } }); return }',
      '  if (msg.method === \'session/set_config_option\') { appendFileSync(process.argv[2], params.configId + \'=\' + params.value + \'\\n\'); send({ jsonrpc: \'2.0\', id, result: {} }); return }',
      '  if (msg.method === \'session/prompt\') {',
      '    turned += 1',
      '    if (turned === 1) send({ jsonrpc: \'2.0\', method: \'session/update\', params: { sessionId: \'s1\', update: { sessionUpdate: \'current_mode_update\', currentModeId: \'default\' } } })',
      '    send({ jsonrpc: \'2.0\', method: \'session/update\', params: { sessionId: \'s1\', update: { sessionUpdate: \'agent_message_chunk\', content: { type: \'text\', text: \'ok\' + turned } } } })',
      '    send({ jsonrpc: \'2.0\', id, result: { stopReason: \'end_turn\' } })',
      '    return',
      '  }',
      '})',
    ].join('\n'))
    const exec = { file: stub.file, prefixArgs: [...stub.prefixArgs, log], displayPath: stub.displayPath }
    const session = await agyDriver.openSession(exec, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    await session.runTurn(turnRequest({ cwd: dir }), () => {})
    expect(existsSync(log)).toBe(false)
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'again' }] }), () => {})
    expect(readFileSync(log, 'utf8').trim().split('\n')).toContain('mode=accept-edits')
    await session.close()
  })

  it('isolates late updates after cancel and lets the next turn run cleanly', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-cancel.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let pendingPrompt = null
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        const id = msg.id, params = msg.params ?? {}
        if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: {} } }); return }
        if (msg.method === 'session/new') { send({ jsonrpc: '2.0', id, result: { sessionId: 's1', configOptions: [] } }); return }
        if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option' || msg.method === 'session/set_model') { send({ jsonrpc: '2.0', id, result: {} }); return }
        if (msg.method === 'session/cancel') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late-old' } } } })
          if (pendingPrompt !== null) {
            const old = pendingPrompt
            pendingPrompt = null
            setTimeout(() => send({ jsonrpc: '2.0', id: old, result: { stopReason: 'cancelled' } }), 25)
          }
          return
        }
        if (msg.method === 'session/prompt') {
          const text = params.prompt.map(p => p.text).join('')
          if (text === 'hang') {
            pendingPrompt = id
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old-before-cancel' } } } })
          } else {
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new-answer' } } } })
            send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
          }
        }
      })
    `)
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
      cancelAckTimeoutMs: 500,
    } as never)
    const first: DriverEvent[] = []
    const control = new AbortController()
    const firstRun = session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'hang' }], signal: control.signal }), ev => first.push(ev))
    await waitFor(() => first.some(e => e.type === 'text' && e.text === 'old-before-cancel'))
    control.abort()
    await firstRun
    expect(first.some(e => e.type === 'text' && e.text === 'late-old')).toBe(false)
    expect(first.some(e => e.type === 'done')).toBe(false)

    const second: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'next' }] }), ev => second.push(ev))
    expect(second.filter(e => e.type === 'text').map(e => e.text)).toEqual(['new-answer'])
    expect(second.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('marks the session dead when cancel is never acknowledged', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-cancel-timeout.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        const id = msg.id
        if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: {} } }); return }
        if (msg.method === 'session/new') { send({ jsonrpc: '2.0', id, result: { sessionId: 's1', configOptions: [] } }); return }
        if (msg.method === 'session/set_mode') { send({ jsonrpc: '2.0', id, result: {} }); return }
        if (msg.method === 'session/prompt') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hanging' } } } })
        }
      })
    `)
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
      cancelAckTimeoutMs: 40,
    } as never)
    const events: DriverEvent[] = []
    const control = new AbortController()
    const run = session.runTurn(turnRequest({ cwd: dir, signal: control.signal }), ev => events.push(ev))
    await waitFor(() => events.some(e => e.type === 'text'))
    control.abort()
    await expect(run).rejects.toThrow(/acknowledge cancel/)
    expect(session.dead).toBe(true)
    await session.close()
  })

  it('merges a partial config_option_update instead of dropping model and thought options', async () => {
    const dir = makeTempDir()
    const log = join(dir, 'config.jsonl')
    const baseConfig = [
      { id: 'mode', category: 'mode', currentValue: 'accept-edits', options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }] },
      { id: 'model', category: 'model', currentValue: 'model-a', options: [{ value: 'model-a', name: 'A' }, { value: 'model-b', name: 'B' }] },
      { id: 'thought', category: 'thought_level', currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
    ]
    const stub = makeStub(dir, 'stub-agy-config-merge.mjs', acpStubSource({
      sessionConfig: JSON.stringify(baseConfig),
      onPrompt: `    const text = params.prompt.map(p => p.text).join('')
    if (text === 'first') send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }] }] } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok:' + text } } } })
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })`,
      onSetConfig: `    appendFileSync(process.argv[2], params.configId + '=' + params.value + '\\n')
    send({ jsonrpc: '2.0', id, result: {} })`,
    }))
    const exec = { file: stub.file, prefixArgs: [...stub.prefixArgs, log], displayPath: stub.displayPath }
    const session = await agyDriver.openSession(exec, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'first' }] }), () => {})
    const second: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'second' }], model: 'model-b', reasoningEffort: 'high' }), ev => second.push(ev))
    const lines = readFileSync(log, 'utf8').trim().split('\n')
    expect(lines).toEqual(['mode=accept-edits', 'model=model-b', 'thought=high'])
    expect(second.filter(e => e.type === 'text').map(e => e.text)).toEqual(['ok:second'])
    expect(second.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('restores the default effort when cleared and re-applies effort after a model switch', async () => {
    const dir = makeTempDir()
    const log = join(dir, 'effort.jsonl')
    const baseConfig = [
      { id: 'mode', category: 'mode', currentValue: 'accept-edits', options: [{ value: 'accept-edits', name: 'Accept edits' }] },
      { id: 'model', category: 'model', currentValue: 'model-a', options: [{ value: 'model-a', name: 'A' }, { value: 'model-b', name: 'B' }] },
      { id: 'thought', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
    ]
    const stub = makeStub(dir, 'stub-agy-effort.mjs', acpStubSource({
      sessionConfig: JSON.stringify(baseConfig),
      onSetConfig: `    appendFileSync(process.argv[2], params.configId + '=' + params.value + '\\n')
    if (params.configId === 'thought_level') send({ jsonrpc: '2.0', id, result: { configOptions: [{ id: 'thought', category: 'thought_level', currentValue: params.value, options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] } })
    else if (params.configId === 'model') send({ jsonrpc: '2.0', id, result: { configOptions: [{ id: 'model', category: 'model', currentValue: params.value, options: [{ value: 'model-a', name: 'A' }, { value: 'model-b', name: 'B' }] }, { id: 'thought', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] } })
    else send({ jsonrpc: '2.0', id, result: {} })`,
    }))
    const exec = { file: stub.file, prefixArgs: [...stub.prefixArgs, log], displayPath: stub.displayPath }
    const session = await agyDriver.openSession(exec, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'one' }], reasoningEffort: 'high' }), () => {})
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'two' }] }), () => {})
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'three' }], model: 'model-b', reasoningEffort: 'high' }), () => {})
    await session.runTurn(turnRequest({ cwd: dir, blocks: [{ type: 'text', text: 'four' }], model: 'model-b' }), () => {})
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['thought=high', 'thought=medium', 'model=model-b', 'thought=high', 'thought=low'])
    await session.close()
  })

  it('maps plan updates to thought lines and reports concise tool activity once', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-plan-tool.mjs', acpStubSource({
      onPrompt: `    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'plan', entries: [{ content: 'Inspect' }, { content: 'Patch' }, { title: 'Verify' }, { content: 'Test' }, { content: 'Commit' }, { content: 'Report' }] } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm test' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't2', title: 'search_tool', name: 'search_tool', status: 'in_progress' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'went' } } } })
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })`,
    }))
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.filter(e => e.type === 'thought').map(e => e.text)).toEqual(['- Inspect\n- Patch\n- Verify\n- Test\n- Commit\n- Report'])
    const agyTools = events.filter((e): e is Extract<DriverEvent, { type: 'tool' }> => e.type === 'tool' && e.phase === 'started')
    expect(agyTools.map(e => e.title)).toEqual(['Run `npm test`'])
    await session.close()
  })

  it('resolves permission titles/changes from the cached call and auto-allows only allow_once for its own MCP tool', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-permission.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let nextServerId = 100
      const pending = new Map()
      const askPermission = params => new Promise((resolve) => {
        const id = nextServerId++
        pending.set(id, resolve)
        send({ jsonrpc: '2.0', id, method: 'session/request_permission', params })
      })
      const update = update => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === undefined && msg.id !== undefined) {
          const resolve = pending.get(msg.id)
          if (resolve) { pending.delete(msg.id); resolve(msg.result ?? { error: msg.error }) }
          return
        }
        const id = msg.id, params = msg.params ?? {}
        if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: {} } }); return }
        if (msg.method === 'session/new') { send({ jsonrpc: '2.0', id, result: { sessionId: 's1', configOptions: [] } }); return }
        if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option' || msg.method === 'session/set_model') { send({ jsonrpc: '2.0', id, result: {} }); return }
        if (msg.method === 'session/prompt') {
          void (async () => {
            const outcomes = []
            update({ sessionUpdate: 'tool_call', toolCallId: 'p1', title: 'Read file', kind: 'read', status: 'in_progress', locations: [{ path: 'src/a.js' }] })
            const a = await askPermission({ sessionId: 's1', toolCall: { toolCallId: 'p1' }, options: [{ optionId: 'allow_1', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_1', name: 'Reject', kind: 'reject_once' }] })
            outcomes.push(a)
            update({ sessionUpdate: 'tool_call', toolCallId: 'p2', title: 'Write file', kind: 'edit', status: 'in_progress', _meta: { serverName: 'dsh_third_kernel' } })
            const b = await askPermission({ sessionId: 's1', toolCall: { toolCallId: 'p2' }, options: [{ optionId: 'always_1', name: 'Always', kind: 'allow_always' }, { optionId: 'reject_2', name: 'Reject', kind: 'reject_once' }] })
            outcomes.push(b)
            update({ sessionUpdate: 'tool_call', toolCallId: 'p3', title: 'Ask user', kind: 'other', status: 'in_progress', _meta: { serverName: 'dsh_third_kernel' } })
            const c = await askPermission({ sessionId: 's1', toolCall: { toolCallId: 'p3' }, options: [{ optionId: 'auto_1', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_3', name: 'Reject', kind: 'reject_once' }] })
            outcomes.push(c)
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'outcomes=' + JSON.stringify(outcomes.map(o => o?.outcome?.optionId ?? o?.error ?? 'none')) } })
            send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
          })()
        }
      })
    `)
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
      mcp: { name: 'dsh_third_kernel', url: 'http://127.0.0.1:9', token: 't', bridgePath: 'x' },
    })
    const events: DriverEvent[] = []
    const permissions: Array<Extract<DriverEvent, { type: 'permission' }>> = []
    await session.runTurn(turnRequest({ cwd: dir }), (ev) => {
      events.push(ev)
      if (ev.type !== 'permission')
        return
      permissions.push(ev)
      ev.reply(permissions.length === 1 ? 'allow_1' : 'always_1')
    })
    expect(permissions).toHaveLength(2)
    expect(permissions[0].title).toBe('Read src/a.js')
    expect(permissions[0].changes).toBe(false)
    expect(permissions[1].title).toBe('Write file')
    expect(permissions[1].changes).toBe(true)
    const text = events.filter(e => e.type === 'text').map(e => e.text).join('')
    expect(text).toBe('outcomes=["allow_1","always_1","auto_1"]')
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('filters subagent usage updates and keeps reasoning token usage', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-usage.mjs', acpStubSource({
      onPrompt: `    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 5, size: 100 } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 99, size: 100, _meta: { 'cognition.ai/subagent_context': { parentAgentId: 'root' } } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } })
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2, thoughtTokens: 4 } } })`,
    }))
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), ev => events.push(ev))
    expect(events.filter(e => e.type === 'context').map(e => (e.type === 'context' ? e.used : undefined))).toEqual([5])
    const usage = events.find(e => e.type === 'usage')
    expect(usage?.type === 'usage' ? usage.usage : undefined).toMatchObject({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, reasoningTokens: 4 })
    await session.close()
  })
})

describe('claude event fidelity', () => {
  it('keeps message/block identity and reports failed tool results with output', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-blocks.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          if (msg.request.subtype === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        send({ type: 'assistant', message: { id: 'a1', content: [{ type: 'text', text: 'first reply' }], stop_reason: 'end_turn' } })
        send({ type: 'assistant', message: { id: 'a2', content: [{ type: 'text', text: 'second reply' }, { type: 'tool_use', id: 'tool_fail', name: 'Bash', input: { command: 'false' } }], stop_reason: 'tool_use' } })
        send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool_fail', is_error: true, content: [{ type: 'text', text: 'exit 1' }] }] } })
        send({ type: 'assistant', message: { id: 'a3', content: [{ type: 'text', text: 'third reply' }], stop_reason: 'end_turn', usage: { input_tokens: 4, output_tokens: 1 } } })
        send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 6, output_tokens: 2 } })
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), event => events.push(event))
    expect(events.filter(e => e.type === 'text').map(e => [e.blockId, e.text])).toEqual([
      ['a1:0', 'first reply'],
      ['a2:0', 'second reply'],
      ['a3:0', 'third reply'],
    ])
    const tools = events.filter((e): e is Extract<DriverEvent, { type: 'tool' }> => e.type === 'tool')
    expect(tools.find(e => e.phase === 'started')).toMatchObject({
      id: 'tool_fail',
      kind: 'command',
      name: 'Bash',
      title: 'Bash `false`',
      command: 'false',
    })
    expect(tools.find(e => e.phase === 'completed')).toMatchObject({
      id: 'tool_fail',
      kind: 'command',
      output: 'exit 1',
      failed: true,
    })
    await session.close()
  })
})

describe('agy event fidelity', () => {
  it('uses the ACP messageId as block identity and reports tool output, exit code and duration', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-blocks.mjs', acpStubSource({
      onPrompt: `    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: 'first reply' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't1', name: 'run_command', args: { CommandLine: 'echo hi' }, status: 'in_progress', kind: 'execute', title: 'echo hi', rawInput: { CommandLine: 'echo hi' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { output: 'hi', exit_code: 0 } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'step-2', content: { type: 'text', text: 'second reply' } } } })
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })`,
    }))
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), event => events.push(event))
    expect(events.filter(e => e.type === 'text').map(e => [e.blockId, e.text])).toEqual([
      ['step-1', 'first reply'],
      ['step-2', 'second reply'],
    ])
    const tools = events.filter((e): e is Extract<DriverEvent, { type: 'tool' }> => e.type === 'tool')
    expect(tools.find(e => e.phase === 'started')).toMatchObject({
      id: 't1',
      kind: 'command',
      name: 'run_command',
      title: 'Run `echo hi`',
      command: 'echo hi',
    })
    const completed = tools.find(e => e.phase === 'completed')
    expect(completed).toMatchObject({ id: 't1', kind: 'command', output: 'hi', exitCode: 0, failed: false })
    expect(typeof completed?.durationMs).toBe('number')
    await session.close()
  })
})

describe('claude anonymous-message fidelity', () => {
  it('gives id-less assistant messages distinct block identities', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-claude-idless.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          if (msg.request.subtype === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: [] } } })
          else send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          return
        }
        if (msg.type !== 'user') return
        send({ type: 'assistant', message: { content: [{ type: 'text', text: 'one' }], stop_reason: 'end_turn' } })
        send({ type: 'assistant', message: { content: [{ type: 'text', text: 'two' }], stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 1 } } })
        send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 3, output_tokens: 2 } })
      })
    `)
    const session = await claudeDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), event => events.push(event))
    const text = events.filter(e => e.type === 'text')
    expect(text.map(e => e.text)).toEqual(['one', 'two'])
    expect(text[0]?.blockId).toBeTruthy()
    expect(text[1]?.blockId).toBeTruthy()
    expect(text[0]?.blockId).not.toBe(text[1]?.blockId)
    await session.close()
  })
})

describe('agy turn scoping', () => {
  it('renders a reused toolCallId again on the next turn', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-reused-tool.mjs', acpStubSource({
      onPrompt: `    globalThis.__pc = (globalThis.__pc ?? 0) + 1
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'same-id', name: 'run_command', rawInput: { CommandLine: 'echo hi' }, status: 'in_progress', kind: 'execute', title: 'echo hi' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'same-id', status: 'completed', rawOutput: { output: 'out-' + globalThis.__pc, exit_code: 0 } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'step-' + globalThis.__pc, content: { type: 'text', text: 'turn ' + globalThis.__pc } } } })
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })`,
    }))
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const first: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), event => first.push(event))
    const second: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir }), event => second.push(event))
    for (const events of [first, second]) {
      const tools = events.filter((e): e is Extract<DriverEvent, { type: 'tool' }> => e.type === 'tool')
      expect(tools.map(e => e.phase)).toEqual(['started', 'completed'])
      expect(tools[1]?.output).toMatch(/^out-\d+$/)
    }
    expect(first.filter(e => e.type === 'tool')[1]?.type === 'tool' ? (first.filter(e => e.type === 'tool')[1] as Extract<DriverEvent, { type: 'tool' }>).output : undefined).not.toBe(
      second.filter(e => e.type === 'tool')[1]?.type === 'tool' ? (second.filter(e => e.type === 'tool')[1] as Extract<DriverEvent, { type: 'tool' }>).output : undefined,
    )
    await session.close()
  })

  it('applies session/load replay updates instead of dropping them before the session exists', async () => {
    const dir = makeTempDir()
    const stub = makeStub(dir, 'stub-agy-load-replay.mjs', `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let setCalls = 0
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
        } else if (msg.method === 'session/load') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess_old', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }] }] } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_old', configOptions: [{ id: 'mode', category: 'mode', currentValue: 'accept-edits', options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }] }] } })
        } else if (msg.method === 'session/set_config_option' || msg.method === 'session/set_mode' || msg.method === 'session/set_model') {
          setCalls += 1
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
        } else if (msg.method === 'session/prompt') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess_old', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'setCalls=' + setCalls } } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        }
      })
    `)
    const session = await agyDriver.openSession(stub, {
      cwd: dir,
      resumeId: 'sess_old',
      permissionMode: 'read-only',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    await session.runTurn(turnRequest({ cwd: dir, permissionMode: 'read-only' }), event => events.push(event))
    expect(events.filter(e => e.type === 'text').map(e => e.text).join('')).toBe('setCalls=0')
    await session.close()
  })
})
