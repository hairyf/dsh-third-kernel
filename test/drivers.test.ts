import type { DriverEvent } from '../src/host/drivers'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { agyDriver } from '../src/host/drivers/agy'
import { claudeDriver } from '../src/host/drivers/claude'
import { codexDriver } from '../src/host/drivers/codex'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-drv-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('kernel drivers over real stub child processes', () => {
  it('codex driver lists models, streams text/thought/tools/usage, handles approvals, and switches model/effort', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-codex.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let pendingReqId = 100
      let waitingApproval = null
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (waitingApproval && msg.id === waitingApproval.id) {
          waitingApproval.resolve(msg.result)
          waitingApproval = null
          return
        }
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
        } else if (msg.method === 'model/list') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              data: [
                { model: 'gpt-5.4', displayName: 'GPT-5.4', inputModalities: ['text', 'image'], supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'medium' },
                { model: 'o3-mini', displayName: 'o3-mini', inputModalities: ['text'] },
              ],
            },
          })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_1' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_1' } } })
          send({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { delta: 'thinking...' } })
          send({ jsonrpc: '2.0', method: 'item/started', params: { item: { type: 'commandExecution', command: 'echo hi' } } })
          const reqId = pendingReqId++
          send({ jsonrpc: '2.0', id: reqId, method: 'item/commandExecution/requestApproval', params: { command: 'echo hi' } })
          waitingApproval = {
            id: reqId,
            resolve: (decision) => {
              send({ jsonrpc: '2.0', method: 'item/completed', params: { item: { type: 'commandExecution', command: 'echo hi', exitCode: 0 } } })
              send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'model=' + msg.params.model + ',effort=' + msg.params.effort + ',dec=' + decision.decision + ',sb=' + msg.params.sandboxPolicy.type + ',roots=' + (msg.params.sandboxPolicy.writableRoots?.length ?? 0) + ',input=' + JSON.stringify(msg.params.input) } })
              send({ jsonrpc: '2.0', method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { inputTokens: 120, cachedInputTokens: 20, outputTokens: 30, totalTokens: 150 } } } })
              send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'turn_1', status: 'completed' } } })
            },
          }
        }
      })
    `)

    const exec = { file: process.execPath, prefixArgs: [stub], displayPath: stub }
    const models = await codexDriver.listModels(exec, { cwd: dir, signal: new AbortController().signal })
    expect(models.map(m => m.id)).toEqual(['gpt-5.4', 'o3-mini'])
    expect(models[0].reasoningEfforts?.map(e => e.id)).toEqual(['medium', 'high'])
    expect(models[0].inputModalities).toEqual(['text', 'image'])
    expect(models[1].inputModalities).toEqual(['text'])

    const session = await codexDriver.openSession(exec, { cwd: dir, permissionMode: 'workspace-write', approvalPolicy: 'ask', signal: new AbortController().signal })
    const events: DriverEvent[] = []
    await session.runTurn({
      blocks: [
        { type: 'text', text: 'hello' },
        { type: 'image', mediaType: 'image/png', base64: 'QUJD' },
        { type: 'text', text: 'after image' },
      ],
      model: 'gpt-5.4',
      reasoningEffort: 'high',
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    }, (ev) => {
      events.push(ev)
      if (ev.type === 'permission')
        ev.reply('accept')
    })

    expect(events.some(e => e.type === 'thought' && e.text === 'thinking...')).toBe(true)
    expect(events.some(e => e.type === 'activity' && e.text.includes('echo hi'))).toBe(true)
    expect(events.some(e => e.type === 'text' && e.text.startsWith('model=gpt-5.4,effort=high,dec=accept,sb=workspaceWrite,roots=1,input='))).toBe(true)
    const echoedEvent = events.find(e => e.type === 'text' && e.text.startsWith('model='))
    const echoed = echoedEvent?.type === 'text' ? echoedEvent.text : ''
    const input = JSON.parse(echoed.slice(echoed.indexOf('input=') + 'input='.length)) as Array<Record<string, unknown>>
    expect(input).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'image', url: 'data:image/png;base64,QUJD' },
      { type: 'text', text: 'after image' },
    ])
    const usageEv = events.find(e => e.type === 'usage')
    expect(usageEv?.type === 'usage' ? usageEv.usage.inputTokens : -1).toBe(100)
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('codex driver handles MCP elicitations, user input, permissions, dynamic tools, and unsupported server requests', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-codex-requests.mjs')
    const log = join(dir, 'codex-requests.jsonl')
    writeFileSync(stub, `
      import { appendFileSync } from 'node:fs'
      import readline from 'node:readline'
      const [log] = process.argv.slice(2)
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      const requests = [
        ['item/commandExecution/requestApproval', { command: 'echo hi', cwd: '/tmp/work', threadId: 'thr_1', turnId: 'turn_1', itemId: 'item-0', startedAtMs: 1 }],
        ['execCommandApproval', { callId: 'call-1', conversationId: 'thr_1', command: ['echo', 'legacy'], cwd: '/tmp/work', parsedCmd: [] }],
        ['mcpServer/elicitation/request', { serverName: 'approve_srv', threadId: 'thr_1', turnId: 'turn_1', mode: 'form', message: 'Approve MCP tool?', requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call' } }],
        ['mcpServer/elicitation/request', { serverName: 'decline_srv', threadId: 'thr_1', turnId: 'turn_1', mode: 'form', message: 'Approve MCP tool?', requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call' } }],
        ['mcpServer/elicitation/request', { serverName: 'form_srv', threadId: 'thr_1', turnId: 'turn_1', mode: 'form', message: 'Fill form', requestedSchema: { type: 'object', properties: {} } }],
        ['item/tool/requestUserInput', { threadId: 'thr_1', turnId: 'turn_1', itemId: 'item-1', isBlocking: true, questions: [{ id: 'q1', header: 'H', question: 'Q?' }] }],
        ['item/permissions/requestApproval', { cwd: '/tmp/work', itemId: 'item-2', permissions: {}, startedAtMs: 1, threadId: 'thr_1', turnId: 'turn_1' }],
        ['item/tool/call', { callId: 'call-2', threadId: 'thr_1', turnId: 'turn_1', tool: 'dyn', arguments: {} }],
        ['account/chatgptAuthTokens/refresh', { reason: 'unauthorized' }],
        ['future/unknown', {}],
      ]
      const pending = new Map()
      const responses = []
      let remaining = 0
      let turnParams = null
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === undefined && pending.has(msg.id)) {
          responses.push({ id: msg.id, method: pending.get(msg.id), ...(msg.error ? { error: msg.error } : { result: msg.result }) })
          pending.delete(msg.id)
          remaining--
          if (remaining === 0) {
            appendFileSync(log, JSON.stringify({ turnParams, responses }) + '\\n')
            send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'turn_1', status: 'completed' } } })
          }
          return
        }
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_1' } } })
        } else if (msg.method === 'turn/start') {
          turnParams = msg.params
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_1' } } })
          remaining = requests.length
          requests.forEach(([method, params], index) => {
            const id = 500 + index
            pending.set(id, method)
            send({ jsonrpc: '2.0', id, method, params })
          })
        }
      })
    `)

    const exec = { file: process.execPath, prefixArgs: [stub, log], displayPath: stub }
    const session = await codexDriver.openSession(exec, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    })
    const events: DriverEvent[] = []
    try {
      await session.runTurn({
        blocks: [{ type: 'text', text: 'check server requests' }],
        cwd: dir,
        permissionMode: 'workspace-write',
        approvalPolicy: 'ask',
        signal: new AbortController().signal,
      }, (ev) => {
        events.push(ev)
        if (ev.type !== 'permission')
          return
        ev.reply(ev.title.includes('decline_srv') ? 'decline' : 'accept')
      })
    }
    finally {
      await session.close()
    }

    const permissionTitles = events.filter(e => e.type === 'permission').map(e => e.title)
    expect(permissionTitles).toEqual([
      'Run command: echo hi',
      'Run command: echo legacy',
      'MCP tool call from approve_srv',
      'MCP tool call from decline_srv',
    ])
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })

    const { turnParams, responses } = JSON.parse(readFileSync(log, 'utf8').trim().split('\n')[0]) as {
      turnParams: Record<string, unknown>
      responses: Array<{ id: number, method: string, result?: unknown, error?: { code?: number, message?: string } }>
    }
    expect(turnParams).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite' } })
    const byId = new Map(responses.map(entry => [entry.id, entry]))
    expect([...byId.keys()].sort((a, b) => a - b)).toEqual([500, 501, 502, 503, 504, 505, 506, 507, 508, 509])
    expect(byId.get(500)?.result).toEqual({ decision: 'accept' })
    expect(byId.get(501)?.result).toEqual({ decision: 'approved' })
    expect(byId.get(502)?.result).toEqual({ action: 'accept', content: null, _meta: null })
    expect(byId.get(503)?.result).toEqual({ action: 'decline', content: null })
    expect(byId.get(504)?.result).toEqual({ action: 'decline', content: null })
    expect(byId.get(505)?.result).toEqual({ answers: {} })
    expect(byId.get(506)?.result).toEqual({ permissions: {} })
    expect(byId.get(507)?.result).toMatchObject({ success: false, errorMessage: expect.stringContaining('Dynamic tool calls') })
    expect(byId.get(508)?.error?.code).toBe(-32601)
    expect(byId.get(509)?.error?.code).toBe(-32601)
  })

  it('claude driver lists models, switches model/effort gracefully, and streams text/thinking/tools', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-claude.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      let selectedModel = 'default'
      const modeSwitches = []
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const sub = msg.request.subtype
          if (sub === 'initialize') {
            send({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: {
                  models: [
                    { value: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6', supportedEffortLevels: ['low', 'medium', 'high'] },
                  ],
                },
              },
            })
          } else if (sub === 'set_model') {
            selectedModel = msg.request.model ?? 'default'
            send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          } else if (sub === 'set_permission_mode') {
            modeSwitches.push(msg.request.mode)
            send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
          } else if (sub === 'apply_flag_settings') {
            // Simulate unsupported effort flag error; driver must NOT kill the subprocess!
            send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'unsupported flag' } })
          }
        } else if (msg.type === 'user') {
          const blocks = Array.isArray(msg.message.content) ? msg.message.content : []
          const image = blocks.find(block => block.type === 'image')
          send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'plan' } } })
          send({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } } })
          send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'claude:' + selectedModel + (modeSwitches.length ? ';modes=' + modeSwitches.join('|') : '') + (image ? ';img=' + image.source.data : '') } } })
          send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 50, output_tokens: 15, cache_read_input_tokens: 10 } })
        }
      })
    `)

    const exec = { file: process.execPath, prefixArgs: [stub], displayPath: stub }
    const models = await claudeDriver.listModels(exec, { cwd: dir, signal: new AbortController().signal })
    expect(models).toHaveLength(1)
    expect(models[0].id).toBe('claude-sonnet-4-6')

    const session = await claudeDriver.openSession(exec, { cwd: dir, permissionMode: 'workspace-write', approvalPolicy: 'ask', signal: new AbortController().signal })
    const events: DriverEvent[] = []
    await session.runTurn({
      blocks: [
        { type: 'text', text: 'hi' },
        { type: 'image', mediaType: 'image/png', base64: 'QUJD' },
      ],
      model: 'claude-sonnet-4-6',
      reasoningEffort: 'high',
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    }, ev => events.push(ev))

    expect(events.some(e => e.type === 'thought' && e.text === 'plan')).toBe(true)
    expect(events.some(e => e.type === 'activity' && e.text === '▸ Read')).toBe(true)
    expect(events.some(e => e.type === 'text' && e.text === 'claude:claude-sonnet-4-6;img=QUJD')).toBe(true)
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })

    const switchedEvents: DriverEvent[] = []
    await session.runTurn({
      blocks: [{ type: 'text', text: 'switch permission mode' }],
      model: 'claude-sonnet-4-6',
      reasoningEffort: 'high',
      cwd: dir,
      permissionMode: 'full-access',
      approvalPolicy: 'never',
      signal: new AbortController().signal,
    }, ev => switchedEvents.push(ev))
    expect(switchedEvents.some(e => e.type === 'text' && e.text === 'claude:claude-sonnet-4-6;modes=bypassPermissions')).toBe(true)
    expect(switchedEvents.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('agy ACP driver unions models with `agy models`, switches configOptions in order, streams updates and handles permissions', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-agy.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      const args = process.argv.slice(2)
      if (args[0] === 'models') {
        console.log('gemini-4-neon\\tGemini 4 Neon')
        console.log('gemini-4-flash\\tGemini 4 Flash')
        process.exit(0)
      }
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      const applied = []
      let pendingPerm = null
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (pendingPerm && msg.id === pendingPerm.id) {
          pendingPerm.resolve(msg.result)
          pendingPerm = null
          return
        }
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { resume: {} } } } })
        } else if (msg.method === 'session/new') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: 'agy_1',
              configOptions: [
                { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Ask' }, { value: 'accept-edits', name: 'Accept Edits' }, { value: 'auto', name: 'Auto' }] },
                { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
                { id: 'thought', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
              ],
            },
          })
        } else if (msg.method === 'session/set_config_option') {
          applied.push(msg.params.configId + '=' + msg.params.value)
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
        } else if (msg.method === 'session/prompt') {
          const images = msg.params.prompt.filter(part => part.type === 'image')
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy_1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'reasoning' } } } })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy_1', update: { sessionUpdate: 'tool_call', name: 'update_steps', rawInput: { steps: [{ title: 'Build', status: 'completed' }] } } } })
          send({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId: 'agy_1', toolCall: { title: 'Write file' }, options: [{ optionId: 'allow_1', name: 'Allow', kind: 'allow_once' }] } })
          pendingPerm = {
            id: 99,
            resolve: (permRes) => {
              send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: applied.join(',') + '|' + permRes.outcome.optionId + images.map(part => '|' + part.mimeType + ':' + part.data).join('') } } } })
              send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 20, cachedReadTokens: 15 } } })
            },
          }
        }
      })
    `)

    const exec = { file: process.execPath, prefixArgs: [stub], displayPath: stub }
    const models = await agyDriver.listModels(exec, { cwd: dir, signal: new AbortController().signal })
    expect(models.map(m => m.id)).toEqual(['gemini-4-neon', 'gemini-4-flash'])
    expect(models[0].reasoningEfforts?.map(e => e.id)).toEqual(['low', 'high'])
    expect(models[0].inputModalities).toEqual(['text', 'image'])

    const session = await agyDriver.openSession(exec, { cwd: dir, permissionMode: 'workspace-write', approvalPolicy: 'ask', signal: new AbortController().signal })
    expect(session.supportsImages).toBe(true)
    const events: DriverEvent[] = []
    await session.runTurn({
      blocks: [
        { type: 'text', text: 'go' },
        { type: 'image', mediaType: 'image/png', base64: 'QUJD' },
      ],
      model: 'gemini-4-neon',
      reasoningEffort: 'high',
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal: new AbortController().signal,
    }, (ev) => {
      events.push(ev)
      if (ev.type === 'permission')
        ev.reply('allow_1')
    })

    expect(events.some(e => e.type === 'thought' && e.text === 'reasoning')).toBe(true)
    expect(events.some(e => e.type === 'activity' && e.text.includes('[x] Build'))).toBe(true)
    expect(events.some(e => e.type === 'text' && e.text === 'mode=accept-edits,model=gemini-4-neon,thought=high|allow_1|image/png:QUJD')).toBe(true)
    const usageEv = events.find(e => e.type === 'usage')
    expect(usageEv?.type === 'usage' ? usageEv.usage.cacheReadTokens : -1).toBe(15)
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'stop' })
    await session.close()
  })

  it('agy driver reports text-only models when ACP declares no image input', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-agy-noimg.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      const args = process.argv.slice(2)
      if (args[0] === 'models') process.exit(0)
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } } })
        } else if (msg.method === 'session/new') {
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's', configOptions: [{ id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }] } })
        }
      })
    `)
    const exec = { file: process.execPath, prefixArgs: [stub], displayPath: stub }
    const models = await agyDriver.listModels(exec, { cwd: dir, signal: new AbortController().signal })
    expect(models).toHaveLength(1)
    expect(models[0].inputModalities).toEqual(['text'])
    const session = await agyDriver.openSession(exec, { cwd: dir, permissionMode: 'workspace-write', approvalPolicy: 'ask', signal: new AbortController().signal })
    expect(session.supportsImages).toBe(false)
    await session.close()
  })

  it('claude driver carries system prompt and MCP config, resumes or forks, and captures the CLI session id', async () => {
    const dir = makeTempDir()
    const log = join(dir, 'claude-args.jsonl')
    const stub = join(dir, 'stub-claude-session.mjs')
    writeFileSync(stub, `
      import { appendFileSync } from 'node:fs'
      import readline from 'node:readline'
      const [log, ...args] = process.argv.slice(2)
      appendFileSync(log, JSON.stringify({ args }) + '\\n')
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.type === 'control_request') {
          const response = msg.request.subtype === 'initialize' ? { models: [] } : {}
          send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } })
        } else if (msg.type === 'user') {
          send({ type: 'system', subtype: 'init', session_id: 'cli_session_abc' })
          send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 1, output_tokens: 1 } })
        }
      })
    `)
    const exec = { file: process.execPath, prefixArgs: [stub, log], displayPath: stub }
    const signal = new AbortController().signal
    const mcp = {
      name: 'dsh_third_kernel',
      url: 'http://127.0.0.1:4567/mcp',
      token: 'tok',
      bridgePath: '/tmp/mcp-stdio.js',
    }
    const session = await claudeDriver.openSession(exec, {
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal,
      systemPrompt: 'Be precise',
      mcp,
    })
    const events: DriverEvent[] = []
    await session.runTurn({
      blocks: [{ type: 'text', text: 'hi' }],
      cwd: dir,
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal,
    }, event => events.push(event))
    expect(session.id).toBe('cli_session_abc')
    expect(events.some(event => event.type === 'session-id' && event.id === 'cli_session_abc')).toBe(true)
    await session.close()

    const resumed = await claudeDriver.openSession(exec, {
      cwd: dir,
      resumeId: 'cli_session_abc',
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal,
    })
    expect(resumed.resumed).toBe(true)
    await resumed.close()
    const forked = await claudeDriver.openSession(exec, {
      cwd: dir,
      forkFromId: 'cli_session_abc',
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal,
    })
    expect(forked.forked).toBe(true)
    await forked.close()

    const argsEntries = readFileSync(log, 'utf8').trim().split('\n').map(line => (JSON.parse(line) as { args: string[] }).args)
    expect(argsEntries[0]).toContain('--append-system-prompt')
    expect(argsEntries[0]).toContain('Be precise')
    expect(argsEntries[0]).toContain('--mcp-config')
    expect(argsEntries[0]).toContain('--allowedTools')
    expect(argsEntries[0]).toContain('mcp__dsh_third_kernel')
    expect(argsEntries[0]).toContain('--disallowedTools')
    expect(argsEntries[0]).toContain('AskUserQuestion')
    expect(argsEntries[1]).toEqual(expect.arrayContaining(['--resume', 'cli_session_abc']))
    expect(argsEntries[1]).not.toContain('--fork-session')
    expect(argsEntries[2]).toEqual(expect.arrayContaining(['--resume', 'cli_session_abc', '--fork-session']))
  })

  it('agy ACP driver loads a saved session with MCP servers and falls back to session/new', async () => {
    const dir = makeTempDir()
    const log = join(dir, 'agy-session.jsonl')
    const stub = join(dir, 'stub-agy-session.mjs')
    writeFileSync(stub, `
      import { appendFileSync } from 'node:fs'
      import readline from 'node:readline'
      const [log] = process.argv.slice(2)
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {
            promptCapabilities: { image: true },
            sessionCapabilities: { resume: {} },
            mcpCapabilities: { http: true },
          } } })
          return
        }
        appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
        if (msg.method === 'session/load') {
          if (msg.params.sessionId === 'sess_ok') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_ok', configOptions: [] } })
          else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'missing session' } })
        } else if (msg.method === 'session/resume') {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unsupported' } })
        } else if (msg.method === 'session/new') {
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'new_sess', configOptions: [] } })
        }
      })
    `)
    const exec = { file: process.execPath, prefixArgs: [stub, log], displayPath: stub }
    const signal = new AbortController().signal
    const mcp = {
      name: 'dsh_third_kernel',
      url: 'http://127.0.0.1:4567/mcp',
      token: 'tok',
      bridgePath: '/tmp/mcp-stdio.js',
    }
    const loaded = await agyDriver.openSession(exec, {
      cwd: dir,
      resumeId: 'sess_ok',
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal,
      mcp,
    })
    expect(loaded.resumed).toBe(true)
    expect(loaded.id).toBe('sess_ok')
    await loaded.close()

    const fresh = await agyDriver.openSession(exec, {
      cwd: dir,
      resumeId: 'sess_missing',
      permissionMode: 'workspace-write',
      approvalPolicy: 'ask',
      signal,
      mcp,
    })
    expect(fresh.resumed).toBe(false)
    expect(fresh.id).toBe('new_sess')
    await fresh.close()

    const entries = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string, params: Record<string, unknown> })
    const load = entries.find(entry => entry.method === 'session/load')
    expect(load?.params.sessionId).toBe('sess_ok')
    expect(load?.params.mcpServers).toEqual([{
      type: 'http',
      name: 'dsh_third_kernel',
      url: 'http://127.0.0.1:4567/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer tok' }],
    }])
    expect(entries.some(entry => entry.method === 'session/new')).toBe(true)
  })
})
