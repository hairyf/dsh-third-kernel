import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverEvent, DriverOpenOptions, DriverTurnRequest, PermissionMode } from '../src/host/drivers/types'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { claudeDriver } from '../src/host/drivers/claude'
import { LoopbackMcp } from '../src/host/mcp/server'
import { KernelSessionStore } from '../src/host/session-store'
import { envForExecutable } from '../src/host/utils/process'

const ask = { name: 'ask_user_question', description: 'Ask', parameters: { type: 'object', properties: { questions: { type: 'array' } } } }
const mcp = { name: 'bridge', url: 'http://127.0.0.1:9', token: 'fixture', bridgePath: '' }
const user = (id: string, text: string) => ({ role: 'user', id, content: [{ type: 'text', text }] })

// A child speaking the wire protocol, not an in-process driver or adapter mock.
function fixture(handler: string, setup = '', env = envForExecutable(process.execPath)) {
  const cwd = mkdtempSync(join(tmpdir(), 'tk-claude-wire-'))
  const cleanup: Array<() => Promise<void>> = []
  onTestFinished(async () => {
    await Promise.all(cleanup.map(fn => fn()))
    rmSync(cwd, { recursive: true, force: true })
  })
  const source = `
    import { createInterface } from 'node:readline'
    import { appendFileSync } from 'node:fs'
    const args = process.argv.slice(1)
    const arg = key => args.includes(key) ? args[args.indexOf(key) + 1] : undefined
    const trace = value => appendFileSync('wire.log', JSON.stringify(value) + '\\n')
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n')
    const done = (extra = {}) => send({type:'result',subtype:'success',...extra})
    const init = (extra = {}) => send({type:'system',subtype:'init',session_id:'real-id',...extra})
    const stream = event => send({type:'stream_event',event})
    const assistant = (content,extra = {}) => send({type:'assistant',message:{content,...extra}})
    const text = value => assistant([{type:'text',text:value}])
    const tool = (id,name) => assistant([{type:'tool_use',name,id,input:{}}])
    const result = tool_use_id => send({type:'user',message:{content:[{type:'tool_result',tool_use_id}]}})
    const request = (request_id,tool_name,input) => send({type:'control_request',request_id,request:{subtype:'can_use_tool',tool_name,input}})
    ${setup}
    createInterface({input: process.stdin}).on('line', async line => {
      const msg = JSON.parse(line)
      const sub = msg.request?.subtype
      const reply = (extra = {}) => send({type:'control_response',response:{subtype:'success',request_id:msg.request_id,...extra}})
      ${handler}
      if (sub) reply()
    })
  `
  const executable = { file: process.execPath, displayPath: process.execPath, prefixArgs: ['--input-type=module', '-e', source, '--'], env }
  const request: DriverTurnRequest = { cwd, permissionMode: 'workspace-write', approvalPolicy: 'ask', signal: AbortSignal.timeout(10_000), blocks: [{ type: 'text', text: 'go' }] }
  const trace = () => readFileSync(join(cwd, 'wire.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const open = async (options: Partial<DriverOpenOptions> & { mcpReconnectTimeoutMs?: number, resultGraceMs?: number } = {}) => {
    const session = await claudeDriver.openSession(executable, { ...request, ...options })
    cleanup.push(() => session.close())
    return session
  }
  const store = new KernelSessionStore({ disabled: true })
  function host(mode: PermissionMode = 'workspace-write', bridge = true) {
    const requestApproval = vi.fn<NonNullable<LocalKernelAdapterDeps['requestApproval']>>(async req => req.title.includes('Bash') ? 'allowed-once' : 'rejected')
    const adapter = new LocalKernelAdapter({
      discovery: { recheckAuth: async () => ({ installed: true, executable, auth: 'ok' }) } as unknown as LocalKernelAdapterDeps['discovery'],
      resolveCwd: () => cwd,
      resolvePermissionMode: () => mode,
      resolveApprovalPolicy: () => 'ask',
      requestApproval,
      getModels: () => [],
      probeModels: async () => [],
      sessionStore: store,
      resolveMcpTools: () => bridge ? [{ name: ask.name, description: ask.description, inputSchema: ask.parameters }] : [],
      resolveMcpBridgePath: () => 'unused',
    })
    cleanup.push(() => adapter.dispose())
    const run = async (...messages: object[]) => {
      const chunks: StreamChunk[] = []
      for await (const chunk of adapter.stream({ sessionId: 's', provider: 'third-kernel-claude', model: 'default', messages, tools: bridge ? [ask] : [], signal: request.signal } as unknown as GenerateOptions))
        chunks.push(chunk)
      return { calls: chunks.filter(c => c.type === 'tool-call-delta'), text: chunks.flatMap(c => c.type === 'text-delta' ? [c.text] : []).join(''), finish: chunks.at(-1) }
    }
    return { run, requestApproval, adapter }
  }
  return { open, request, host, trace, store, cwd }
}

describe('claude headless questions and approval boundaries (#3315)', () => {
  it.each(['workspace-write', 'full-access'] as const)('redirects the native request to one real loopback card under %s', async (mode) => {
    const { host, trace } = fixture(`
      if (msg.type === 'user') {
        if (waiting) { trace('dropped'); return }
        if (answered) { text('next:' + msg.message.content.map(b => b.text).join('')); done(); return }
        init()
        tool('builtin', 'AskUserQuestion')
        request('native', 'AskUserQuestion', {questions:[{question:'Color?'}]})
      }
      if (msg.type === 'control_response') {
        trace(msg.response)
        result('builtin')
        const [name, config] = Object.entries(JSON.parse(arg('--mcp-config')).mcpServers)[0]
        const rpc = async (id,method,params) => {
          const response = await fetch(config.url, {method:'POST',headers:{...config.headers,'Content-Type':'application/json'},body:JSON.stringify({id,jsonrpc:'2.0',method,params})})
          const payload = await response.text()
          const body = JSON.parse(method === 'tools/call' ? payload.split('\\n').findLast(line => line.startsWith('data: ')).slice(6) : payload)
          trace([method,response.status,!!body.result])
          return body.result
        }
        await rpc(1,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'wire',version:'0'}})
        const [first] = (await rpc(2,'tools/list',{})).tools
        tool('bridge', 'mcp__' + name + '__' + first.name)
        waiting = true
        const answer = await rpc(3,'tools/call',{name:first.name,arguments:{questions:[{id:'q',question:'Color?'}]}})
        waiting = false
        answered = true
        result('bridge')
        text('answer:' + answer.content[0].text)
        done()
      }
    `, `
      trace([arg('--disallowedTools'),arg('--permission-prompt-tool'),arg('--allowedTools'),arg('--permission-mode')])
      if (arg('--disallowedTools')) { console.error('unknown option --disallowedTools'); process.exit(1) }
      let waiting = false, answered = false
    `)
    const { run, requestApproval } = host(mode)
    const first = user('1', 'choose')
    const step = await run(first)
    expect(step.finish).toMatchObject({ reason: { kind: 'tool-calls' } })
    expect(step.calls.map(c => c.name)).toEqual([ask.name])
    expect(JSON.parse(step.calls[0]!.argumentsDelta)).toEqual({ questions: [{ id: 'q', question: 'Color?' }] })
    const answer = JSON.stringify({ answers: [{ id: 'q', selected: ['blue'] }] })
    const tool = { role: 'tool', id: '2', toolCallId: step.calls[0]!.id, content: [{ type: 'text', text: answer }] }
    const output = await run(first, tool, user('3', 'also green'))
    expect(output.finish).toMatchObject({ reason: { kind: 'stop' } })
    expect(requestApproval).not.toHaveBeenCalled()
    const permissionMode = mode === 'full-access' ? 'bypassPermissions' : 'acceptEdits'
    expect(trace()).toEqual([
      ['AskUserQuestion', 'stdio', 'mcp__dsh_third_kernel', permissionMode],
      [null, 'stdio', 'mcp__dsh_third_kernel', permissionMode],
      { request_id: 'native', subtype: 'success', response: { behavior: 'deny', message: expect.stringContaining('mcp__dsh_third_kernel__ask_user_question') } },
      ['initialize', 200, true],
      ['tools/list', 200, true],
      ['tools/call', 200, true],
    ])
    expect(output.text).toBe(`answer:${answer}next:also green`)
  })

  it('permits only the exact host question in read-only mode when the CLI asks again', async () => {
    const { host, trace } = fixture(`
      if (msg.type === 'user') {
        init()
        request('q', 'mcp__dsh_third_kernel__ask_user_question', { questions: [] })
      }
      if (msg.type === 'control_response') {
        const id = msg.response.request_id
        trace([id, msg.response.response.behavior])
        if (id === 'q') request('spoof', 'mcp__other__ask_user_question', {})
        if (id === 'spoof') request('write', 'mcp__dsh_third_kernel__ask_user_question_write', {})
        if (id === 'write') done()
      }
    `)
    const { run, requestApproval } = host('read-only')
    expect((await run(user('1', 'choose'))).finish).toMatchObject({ reason: { kind: 'stop' } })
    expect(trace()).toEqual([['q', 'allow'], ['spoof', 'deny'], ['write', 'deny']])
    expect(requestApproval).not.toHaveBeenCalled()
  })

  it('hides built-in tool activity without MCP and keeps normal permission responses intact', async () => {
    const { host, trace } = fixture(`
      if (msg.type === 'user') {
        init()
        tool('q', 'AskUserQuestion')
        request('q', 'AskUserQuestion', {})
      }
      if (msg.type === 'control_response') {
        const id = msg.response.request_id
        trace([id,msg.response.response])
        if (id === 'q') { result('q'); request('b','Bash',{command:'echo hello'}) }
        if (id === 'b') request('e','Edit',{file_path:'README.md'})
        if (id === 'e') done()
      }
    `, `trace([arg('--disallowedTools'),args.includes('--allowedTools'),args.includes('--mcp-config')])`)
    const { run, requestApproval } = host('workspace-write', false)
    const output = await run(user('1', 'go'))
    expect(output.calls).toEqual([])
    expect(output.finish).toMatchObject({ reason: { kind: 'stop' } })
    expect(requestApproval.mock.calls.map(([req]) => req.title)).toEqual(['Claude tool: Bash', 'Claude tool: Edit'])
    expect(trace()).toEqual([
      ['AskUserQuestion', false, false],
      ['q', { behavior: 'deny', message: 'AskUserQuestion is unavailable in headless mode. Ask the user directly in plain text.' }],
      ['b', { behavior: 'allow', updatedInput: { command: 'echo hello' } }],
      ['e', { behavior: 'deny', message: 'The user denied this action.' }],
    ])
  })

  it('removes unsupported flags one at a time and stops on a repeated rejection', async () => {
    const { open, trace } = fixture('', `
      const flags = ['--include-partial-messages','--include-hook-events','--disallowedTools'].filter(flag => args.includes(flag))
      trace(flags)
      console.error('unknown option ' + (flags[0] ?? '--disallowedTools'))
      process.exit(1)
    `)
    await expect(open()).rejects.toMatchObject({ code: 'LOCAL_AGENT_EXIT' })
    expect(trace().map(flags => flags.length)).toEqual([3, 2, 1, 0])
  })
})

describe('claude MCP diagnostics (#3347)', () => {
  it.each(['success', 'error', 'timeout'])('only consumes the correlated verdict once (%s)', async (verdict) => {
    const { open, request, trace } = fixture(`
      if (msg.type === 'user') {
        const failed = {mcp_servers:[{name:'bridge',status:'failed'}]}
        init(failed); init(failed); init({mcp_servers:[]})
      }
      if (sub === 'mcp_reconnect') {
        trace([msg.request.serverName, !!msg.request_id])
        reply({request_id:'unrelated'})
        if ('${verdict}' === 'success') reply()
        if ('${verdict}' === 'error') reply({subtype:'error',error:'ECONNREFUSED Bearer SECRET'})
        setTimeout(() => { reply(); done() }, 180)
        return
      }
    `)
    const session = await open({ mcp, mcpReconnectTimeoutMs: 100 })
    const events: DriverEvent[] = []
    await session.runTurn(request, event => events.push(event))
    expect(trace()).toEqual([['bridge', true]])
    expect(events.at(-1)?.type).toBe('done')
    const warnings = events.filter(e => e.type === 'status').map(e => e.text)
    expect(warnings).toEqual(verdict === 'success' ? [] : [expect.stringContaining(verdict === 'error' ? 'ECONNREFUSED' : 'timed out')])
    expect(JSON.stringify(events)).not.toContain('SECRET')
  })

  it('does not reconnect healthy, lazy or unknown lists and queues one missing-server diagnostic before prompt', async () => {
    const { open, request, trace } = fixture(`
      if (sub === 'mcp_reconnect') trace('unexpected')
      if (msg.type === 'user') done()
    `, `
      trace('start')
      init(); init({mcp_servers:[{name:'bridge',status:'connected'}]}); init({mcp_servers:[{name:'bridge',status:'pending'}]})
      init({mcp_servers:[]}); init({mcp_servers:[]})
    `)
    for (const configured of [true, false]) {
      const session = await open(configured ? { mcp } : {})
      const events: DriverEvent[] = []
      for (let i = 0; i < 2; i++)
        await session.runTurn(request, event => events.push(event))
      expect(events.filter(e => e.type === 'status').map(e => e.text)).toEqual(configured ? [expect.stringContaining('missing')] : [])
    }
    expect(trace()).toEqual(['start', 'start'])
  })

  it.runIf(process.allowedNodeEnvironmentFlags.has('--use-env-proxy'))('protects loopback MCP from a rejecting proxy without granting a global bypass', async () => {
    const proxyHits: string[] = []
    const proxy = createServer((req, res) => {
      proxyHits.push(req.url ?? '')
      res.writeHead(502).end()
    })
    proxy.on('connect', (req, socket) => {
      proxyHits.push(req.url ?? '')
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    })
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
    const server = new LoopbackMcp({ tools: () => [{ name: ask.name, description: ask.description, inputSchema: ask.parameters }], onCall: async () => ({ content: [] }) })
    onTestFinished(async () => {
      proxy.closeAllConnections()
      proxy.close()
      await server.close()
    })
    await server.listen()
    const address = proxy.address()
    if (!address || typeof address !== 'object')
      throw new Error('Missing proxy address')
    const env = envForExecutable(process.execPath)
    for (const key of Object.keys(env)) {
      if (/^(?:https?|all|no)_proxy$/i.test(key))
        delete env[key]
    }
    env.NODE_USE_ENV_PROXY = '1'
    env.HTTP_PROXY = `http://127.0.0.1:${address.port}`
    env.no_proxy = 'lan.example'
    const { open, request, trace } = fixture(`
      if (msg.type === 'user') {
        const config = JSON.parse(arg('--mcp-config') || '{}').mcpServers?.bridge
        const rejected = url => fetch(url).then(res => res.status, () => 'CONNECT refused')
        if (!config) trace(await rejected('${server.url}'))
        else {
          for (const [id,method] of ['initialize','tools/list'].entries()) {
            const res = await fetch(config.url,{method:'POST',headers:{...config.headers,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params:{}})})
            const data = await res.json()
            trace([method,res.status,!!data.result,data.result?.tools?.length])
          }
          trace(await rejected('http://nonexistent.invalid/proxy-check'))
        }
        done()
      }
    `, `trace(process.env.no_proxy)`, env)
    const control = await open()
    await control.runTurn(request, () => {})
    const session = await open({ mcp: { ...mcp, url: server.url, token: server.token } })
    await session.runTurn(request, () => {})
    const blocked = expect.toBeOneOf([502, 'CONNECT refused'])
    expect(trace()).toEqual(['lan.example', blocked, 'lan.example,127.0.0.1,localhost,::1,[::1]', ['initialize', 200, true, null], ['tools/list', 200, true, 1], blocked])
    expect(proxyHits).toEqual([expect.stringContaining(new URL(server.url).host), expect.stringContaining('nonexistent.invalid')])
  })
})

describe('claude resume and turn framing', () => {
  it('keeps anonymous Read and Write activity distinct without exposing discovery or built-in questions', async () => {
    const { open, request } = fixture(`
      if (msg.type === 'user') {
        assistant(['search_tool','use_tool','Read','Write','AskUserQuestion'].map(name => ({type:'tool_use',name})))
        done()
      }
    `)
    const session = await open()
    const events: DriverEvent[] = []
    await session.runTurn(request, e => events.push(e))
    const tools = events.filter(e => e.type === 'tool')
    expect(tools.map(e => e.name)).toEqual(['Read', 'Write'])
    expect(new Set(tools.map(e => e.id)).size).toBe(2)
    expect(session.toolRunning?.()).toBe(false)
  })

  it('accepts legacy proactive init without control replies and stores the ID across adapters', async () => {
    const { host, store, trace } = fixture(`
      if (sub) return
      if (msg.type === 'user') { text('ok'); done() }
    `, `trace(arg('--resume') ?? 'fresh'); init()`)
    const first = host()
    expect((await first.run(user('1', 'first'))).text).toBe('ok')
    expect(store.get('s', 'claude')?.cliSessionId).toBe('real-id')
    await first.adapter.dispose()
    expect((await host().run(user('1', 'first'), user('2', 'second'))).text).toBe('ok')
    expect(trace()).toEqual(['fresh', 'real-id'])
  })

  it('only replays history on a definite zero-turn missing conversation and not on login failure or visible work', async () => {
    const { host, store, cwd, trace } = fixture(`
      if (msg.type === 'user') {
        const id = arg('--resume')
        trace([id ?? 'fresh',msg.message.content.map(b => b.text).join('')])
        if (id) {
          if (id === 'worked') text('already ran')
          done({is_error:true,num_turns:0,errors:[id === 'login' ? 'Login required' : 'No conversation found with session ID: '+id]})
        } else { init(); text('restored'); done() }
      }
    `)
    for (const id of ['login', 'worked', 'gone']) {
      const adapter = host()
      store.patch('s', 'claude', { cwd, cliSessionId: id, handedId: '1' })
      const output = await adapter.run(user('1', 'first'), user('2', 'second'))
      if (id === 'gone') {
        expect(output.text).toBe('restored')
        expect(store.get('s', 'claude')).toMatchObject({ cliSessionId: 'real-id', handedId: '2' })
      }
      else {
        expect(output.finish).toMatchObject({ reason: { kind: 'error' } })
        expect(store.get('s', 'claude')?.cliSessionId).toBe(id)
      }
      await adapter.adapter.dispose()
    }
    expect(trace().map(([id]) => id)).toEqual(['login', 'worked', 'gone', 'fresh'])
    expect(trace().at(-1)[1]).toMatch(/first[\s\S]*second/)
  })

  it('does not silently open a new child for resumeOnly', async () => {
    const { open, trace } = fixture('', `
      trace(arg('--resume') ?? 'fresh')
      if (arg('--resume') === 'wrong') init()
      if (arg('--resume') === 'gone') { console.error('No conversation found'); process.exit(1) }
    `)
    await expect(open({ resumeOnly: true, resumeId: 'gone' })).rejects.toThrow(/No conversation found/)
    expect(trace()).toEqual(['gone'])
    expect((await open({ resumeId: 'gone' })).resumed).toBe(false)
    expect(trace()).toEqual(['gone', 'gone', 'fresh'])
    await expect(open({ resumeOnly: true, resumeId: 'wrong' })).rejects.toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
  })

  it('reports a typed failure for a large prompt on a closing stdin', async () => {
    const { open, request } = fixture(`
      if (sub === 'initialize') { reply(); process.stdin.destroy(); setTimeout(() => process.exit(1), 150); return }
    `)
    const session = await open()
    await expect(session.runTurn({ ...request, blocks: [{ type: 'text', text: 'x'.repeat(2_000_000) }] }, () => {})).rejects.toMatchObject({ code: 'LOCAL_AGENT_EXIT' })
  })

  it('restores idle only after the final tool or top-level retry clears (#2556)', async () => {
    const { open, request } = fixture(`
      if (msg.type === 'user') {
        tool('a','search_tool'); tool('b','use_tool'); result('a'); result('b'); result('b')
        send({type:'system',subtype:'api_retry'})
        send({type:'stream_event',parent_tool_use_id:'nested',event:{type:'message_start'}})
        stream({type:'message_start'})
        send({type:'system',subtype:'api_retry'})
        tool('c','Read'); result('c')
        send({type:'system',subtype:'api_retry'}); assistant([])
        done()
      }
    `)
    const session = await open()
    const events: string[] = []
    await session.runTurn(request, e => events.push(e.type === 'tool' ? `${e.name}:${e.phase}` : e.type))
    expect(events).toEqual(['accepted', 'idle', 'idle', 'Read:started', 'Read:completed', 'idle', 'idle', 'done'])
  })

  it('holds result fallback during Stop hooks, auto-continuation and compaction, then retires (#2382)', async () => {
    const { open, request } = fixture(`
      if (msg.type === 'user') {
        const wait = () => new Promise(resolve => setTimeout(resolve, 100))
        const message = (id,stop_reason) => {
          stream({type:'message_start',message:{id,usage:{input_tokens:12}}})
          assistant([{type:'text',text:id}], {id})
          stream({type:'message_delta',delta:{stop_reason},usage:{output_tokens:7}})
        }
        message('draft','end_turn')
        if (args.includes('--include-hook-events')) send({type:'system',subtype:'hook_started',hook_id:'stop'})
        await wait()
        send({type:'system',subtype:'hook_response',hook_id:'stop'})
        message('part','max_tokens'); stream({type:'message_stop'})
        await wait()
        message('end','end_turn')
        send({type:'system',subtype:'status',status:'compacting'})
        await wait()
        send({type:'system',subtype:'compact_boundary'})
      }
    `)
    const session = await open({ resultGraceMs: 35 })
    const events: DriverEvent[] = []
    await session.runTurn(request, e => events.push(e))
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['draft', 'part', 'end'])
    expect(events.filter(e => e.type === 'compaction').map(e => e.status)).toEqual(['started', 'completed'])
    expect(events.find(e => e.type === 'usage')).toMatchObject({ usage: { inputTokens: 12, outputTokens: 7 } })
    expect(events.at(-1)?.type).toBe('done')
    expect(session.dead).toBe(true)
  })

  it('passes images in both initial and steered prompts, waiting for a delayed error despite success subtype (#2555)', async () => {
    const { open, request, trace } = fixture(`
      if (msg.type === 'user') {
        trace(msg.message.content)
        assistant([{type:'text',text:'reply'+i}],{id:'id'+i,stop_reason:'end_turn'})
        if (i++ === 0) done({usage:{input_tokens:3,output_tokens:1}})
        else setTimeout(() => done({is_error:true,result:'API Error: 529 overloaded_error'}), 70)
      }
    `, 'let i = 0')
    const session = await open({ resultGraceMs: 500 })
    const image = { type: 'image' as const, mediaType: 'image/png', base64: 'iVBORw==' }
    const wire = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.base64 } }
    const events: DriverEvent[] = []
    const running = session.runTurn({ ...request, blocks: [...request.blocks, image] }, e => events.push(e))
    expect(await session.steer?.([image])).toBe(true)
    await running
    expect(trace()).toEqual([[...request.blocks, wire], [wire]])
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['reply0', 'reply1'])
    expect(events.filter(e => e.type === 'error' || e.type === 'done')).toEqual([{ type: 'error', message: 'API Error: 529 overloaded_error', code: 'LOCAL_AGENT_BUSY', status: 529 }])
  })
})

describe('claude terminal API errors', () => {
  it.each([
    { status: 401, code: 'LOCAL_AGENT_SIGNIN', text: 'API Error: 401 authentication_error', flag: { error: 'authentication_failed' } },
    { status: 403, code: 'LOCAL_AGENT_SIGNIN', text: 'API Error: OAuth request failed HTTP 403 forbidden Request not allowed', flag: { isApiErrorMessage: true } },
    { status: 429, code: 'LOCAL_AGENT_QUOTA', text: 'Too many requests', flag: { error: { status: 429 } } },
    { status: 529, code: 'LOCAL_AGENT_BUSY', text: 'API Error: 529 overloaded_error', flag: { error: 'overloaded' } },
  ])('reports $status once, never as ordinary assistant output', async ({ status, code, text, flag }) => {
    const { host } = fixture(`
      if (msg.type === 'user') {
        init()
        send({type:'assistant',...${JSON.stringify(flag)},message:{content:[{type:'text',text:${JSON.stringify(text)}}]}})
        done({is_error:true,result:${JSON.stringify(status === 429 ? '' : text)}})
      }
    `)
    const output = await host().run(user('1', 'go'))
    expect(output.text).toBe('')
    expect(output.finish).toMatchObject({ reason: { kind: 'error', failure: { code, status, message: text } } })
  })

  it('preserves legitimate answers about API errors and clears a recovered diagnostic', async () => {
    const { host } = fixture(`
      if (msg.type === 'user') {
        init()
        send({type:'assistant',error:'rate_limit',message:{content:[{type:'text',text:'API Error: 429 retrying'}]}})
        send({type:'system',subtype:'api_retry'})
        text('API Error: HTTP 403 means forbidden.')
        done()
      }
    `)
    const output = await host().run(user('1', 'explain HTTP 403'))
    expect(output.text).toBe('API Error: HTTP 403 means forbidden.')
    expect(output.finish).toMatchObject({ reason: { kind: 'stop' } })
  })
})
