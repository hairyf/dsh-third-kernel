import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverEvent, DriverOpenOptions } from '../src/host/drivers/types'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it, onTestFinished } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { codexDriver } from '../src/host/drivers/codex'
import { KernelSessionStore } from '../src/host/session-store'

// Only the peer is simulated. JSON-RPC responses, including those sent by
// the driver for server-initiated calls, are recorded by the other process.
function fixture(body: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'tk-codex-wire-'))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }))
  const script = join(cwd, 'peer.mjs')
  const log = join(cwd, 'trace.jsonl')
  writeFileSync(script, `
    import { appendFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'
    const send = msg => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...msg}) + '\\n')
    const threadId = 'saved'
    let turnId, n = 0
    const notice = (method, params = {}) => send({ method, params: { threadId, turnId, ...params } })
    const done = (props = {}) => notice('turn/completed', { turn: { id: turnId, status: 'completed', ...props } })
    createInterface({ input: process.stdin }).on('line', line => {
      appendFileSync('trace.jsonl', line + '\\n')
      const {method, id, params, result} = JSON.parse(line)
      const reply = result => send({ id, result })
      if (method === 'initialize') return reply({})
      if (method === 'initialized') return
      if (method === 'thread/start') return reply({ thread: {id:threadId} })
      if (method === 'turn/start') {
        turnId = 'turn-' + (++n)
        reply({ turn: { id:turnId } })
      }
      ${body}
    })
  `)
  const executable = { file: process.execPath, displayPath: script, prefixArgs: [script] }
  const opts: DriverOpenOptions = { cwd, permissionMode: 'workspace-write', approvalPolicy: 'ask', signal: AbortSignal.timeout(8000) }
  const request = { ...opts, blocks: [{ type: 'text' as const, text: 'test' }] }
  const trace = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  async function open(overrides?: Partial<DriverOpenOptions>) {
    const session = await codexDriver.openSession(executable, { ...opts, ...overrides })
    onTestFinished(() => session.close())
    return session
  }
  function adapterStream(overrides?: Partial<LocalKernelAdapterDeps>) {
    const adapter = new LocalKernelAdapter({
      discovery: { recheckAuth: async () => ({ installed: true, executable, auth: 'ok' }) } as unknown as LocalKernelAdapterDeps['discovery'],
      resolveCwd: () => cwd,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      getModels: () => [],
      probeModels: async () => [],
      ...overrides,
    })
    onTestFinished(() => adapter.dispose())
    return async (messages: unknown[]) => {
      const chunks: StreamChunk[] = []
      for await (const chunk of adapter.stream({
        sessionId: 's',
        provider: 'third-kernel-codex',
        model: 'custom-model',
        messages,
        signal: opts.signal,
        tools: [{ name: 'ask_user_question', description: 'Ask', parameters: { type: 'object', properties: { questions: { type: 'array' } } } }],
      } as unknown as GenerateOptions)) chunks.push(chunk)
      return chunks
    }
  }
  return { cwd, executable, opts, request, trace, open, adapterStream }
}

const user = { role: 'user', id: 'u', content: [{ type: 'text', text: 'hello' }] }

describe('codex app-server wire parity', () => {
  it('bridges native user input through a DSH card and returns the exact RPC answer map once', async () => {
    const { adapterStream, trace } = fixture(`
      if (method === 'turn/start') {
        send({ method:'item/tool/requestUserInput', id:'ask', params:{threadId, turnId, itemId:'q', questions:[
          { id:'__proto__', header:'Select', question:'Which?', options:[{label:'Blue',description:'Sky'}] },
          { id:'more', question:'Why?', isOther:true }, { id:'skip', question:'Anything else?' }
        ]}})
      } else if (id === 'ask') {
        notice('item/completed', {item:{type:'agentMessage', id:'message', text:'thanks'}})
        done()
      }
    `)
    const run = adapterStream()
    const first = await run([user])
    const call = first.find(chunk => chunk.type === 'tool-call-delta')
    expect(call?.name).toBe('ask_user_question')
    expect(JSON.parse(call!.argumentsDelta).questions).toEqual([
      { id: '__proto__', header: 'Select', question: 'Which?', options: [{ label: 'Blue', description: 'Sky' }] },
      { id: 'more', question: 'Why?' },
      { id: 'skip', question: 'Anything else?' },
    ])
    expect(trace().some(msg => msg.id === 'ask')).toBe(false)
    const answers = [{ id: 'more', selected: [], custom: ' answer ' }, { id: 'skip', selected: [] }, { id: '__proto__', selected: ['Blue'] }]
    const second = await run([user, { id: 'r', role: 'tool', toolCallId: call!.id, content: [{ type: 'text', text: JSON.stringify({ answers }) }] }])
    expect(second.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')).toBe('thanks')
    expect(trace().filter(msg => msg.id === 'ask').map(msg => msg.result)).toEqual([
      { answers: { ['__proto__']: { answers: ['Blue'] }, more: { answers: ['answer'] }, skip: { answers: [] } } },
    ])
    expect(trace().filter(msg => msg.method === 'thread/start')).toMatchObject([{ params: { model: 'custom-model' } }])
    expect(trace().filter(msg => msg.method?.startsWith('turn/'))).toMatchObject([{ method: 'turn/start', params: { model: 'custom-model' } }])
  })

  it('never exposes a secret question and never grants a policy amendment in read-only mode', async () => {
    const { adapterStream, trace } = fixture(`
      if (method === 'turn/start') {
        send({ id:81, method:'item/tool/requestUserInput', params:{threadId, turnId, questions:[{id:'secret', isSecret:true, question:'private prompt'}]} })
      } else if (id === 81) {
        send({ id:82, method:'item/commandExecution/requestApproval', params:{threadId, turnId, availableDecisions:[{acceptWithExecpolicyAmendment:{}},'accept','cancel']} })
      } else if (id === 82) done()
    `)
    const chunks = await adapterStream({ resolvePermissionMode: () => 'read-only' })([user])
    expect(chunks.some(chunk => chunk.type === 'tool-call-delta')).toBe(false)
    expect(JSON.stringify(chunks)).not.toContain('private prompt')
    expect(trace().filter(msg => !msg.method).map(msg => msg.result)).toEqual([{ answers: { secret: { answers: [] } } }, { decision: 'cancel' }])
  })

  it('uses the selected model and native fields on start, resume and fork without overriding CLI defaults', async () => {
    const { cwd, open, trace } = fixture(`
      if (method === 'thread/resume') reply({threadId})
      if (method === 'thread/fork') reply({threadId:'child'})
    `)
    const base = { model: 'custom', systemPrompt: 'Use $& and $$100.', mcp: { name: 'own', url: 'http://127.0.0.1:1/mcp', token: 'fake', bridgePath: 'bridge.mjs' } }
    await (await open(base)).close()
    await (await open({ ...base, resumeId: 'saved', permissionMode: 'read-only' })).close()
    await (await open({ ...base, forkFromId: 'saved', ephemeral: true, permissionMode: 'full-access' })).close()
    await (await open({ model: 'default', ephemeral: true })).close()
    const calls = trace().filter(msg => msg.method?.startsWith('thread/'))
    expect(calls).toMatchObject([
      { method: 'thread/start', params: { cwd, model: 'custom', developerInstructions: base.systemPrompt, sandbox: 'workspace-write', approvalPolicy: 'on-request' } },
      { method: 'thread/resume', params: { cwd, model: 'custom', threadId: 'saved', sandbox: 'read-only', approvalPolicy: 'on-request' } },
      { method: 'thread/fork', params: { cwd, model: 'custom', developerInstructions: base.systemPrompt, ephemeral: true, sandbox: 'danger-full-access', approvalPolicy: 'never' } },
      { method: 'thread/start', params: { ephemeral: true } },
    ])
    for (const { params } of calls.slice(0, 3)) {
      expect(params.config.mcp_servers.own).toMatchObject({
        command: process.execPath,
        args: ['bridge.mjs', '--no-notification-stream'],
        tools: { ask_user_question: { approval_mode: 'approve' } },
        env: { THIRD_KERNEL_MCP_TOKEN: 'fake', THIRD_KERNEL_MCP_URL: base.mcp.url, NO_PROXY: expect.stringContaining('127.0.0.1'), no_proxy: expect.stringContaining('127.0.0.1') },
      })
      expect(Object.keys(params.config.mcp_servers.own.tools)).toEqual(['ask_user_question'])
      expect(params.config.mcp_servers.own).not.toHaveProperty('default_tools_approval_mode')
      expect(params).not.toHaveProperty('mcp_servers')
    }
    expect(calls[1].params).not.toHaveProperty('developerInstructions')
    expect(calls[3].params).not.toHaveProperty('model')
  })

  it('does not start a replacement thread for maintenance, but replays native instructions after a normal failed resume', async () => {
    const { opts, executable, trace, open } = fixture(`
      if (method === 'thread/resume') send({id,error:{code:-32603,message:'missing'}})
    `)
    const resume = { ...opts, resumeId: 'lost', systemPrompt: 'Rule.' }
    await expect(codexDriver.openSession(executable, { ...resume, resumeOnly: true })).rejects.toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
    expect(trace().filter(msg => msg.method === 'thread/start')).toEqual([])
    const session = await open(resume)
    expect(session.resumed).toBe(false)
    expect(trace().filter(msg => msg.method === 'thread/start')).toMatchObject([{ params: { developerInstructions: 'Rule.' } }])
  })

  it('handles anonymous snapshots and suppresses duplicate deltas, restoring idle only after the last parallel tool', async () => {
    const { open, request } = fixture(`
      if (method !== 'turn/start') return
      const start = item => notice('item/started', {item})
      const complete = item => notice('item/completed', {item})
      start({type:'developerMessage',text:'internal'})
      start({type:'userMessage',text:'hidden'})
      start({type:'reasoning',content:[]})
      complete({type:'reasoning',content:['why']})
      start({id:'1',type:'commandExecution',command:'/bin/zsh -lc pwd'})
      start({id:'2',type:'mcpToolCall',server:'other',tool:'search_tool'})
      complete({id:'1'})
      complete({id:'2'})
      complete({type:'agentMessage',text:'done'})
      notice('item/agentMessage/delta',{delta:'tw'})
      complete({type:'agent_message',text:'twice'})
      done({items:[{type:'agentMessage',text:'done'},{type:'agentMessage',text:'twice'}]})
    `)
    const session = await open()
    const events: DriverEvent[] = []
    const running: boolean[] = []
    await session.runTurn(request, (event) => {
      events.push(event)
      if (event.type === 'tool' || event.type === 'idle')
        running.push(session.toolRunning!())
    })
    expect(running).toEqual([true, true, false])
    expect(events.filter(e => e.type === 'tool').map(e => e.title)).toEqual(['pwd', 'pwd'])
    expect(events.filter(e => e.type === 'status')).toMatchObject([{ text: 'Working…' }])
    expect(events.filter(e => e.type === 'thought').map(e => e.text)).toEqual(['why'])
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['done', 'tw', 'ice'])
  })

  it('preserves clear refusal codes and HTTP status through the adapter without misclassifying other failures', async () => {
    const rejection = 'Your prompt was rejected due to our content policy.'
    const errors = [
      { codexErrorInfo: 'usagePolicyViolation' },
      { codexErrorInfo: { usagePolicyViolation: {} } },
      { codexErrorInfo: 'misalignmentPolicyViolation' },
      { error: { code: 'usage_policy_violation' } },
      { additionalDetails: rejection },
      { codexErrorInfo: 'policyCapacityUnavailable' },
      { message: rejection, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } } },
      { message: rejection, httpStatusCode: 500 },
    ]
    const { adapterStream } = fixture(`
      if (method === 'turn/start') {
        const i = Number(params.input.at(-1).text.slice(-1))
        done({status:'failed',error:{message:'Request declined',...${JSON.stringify(errors)}[i]}})
      }
    `)
    const run = adapterStream()
    for (const i of errors.keys()) {
      const chunks = await run([{ ...user, id: `m${i}`, content: [{ type: 'text', text: `case ${i}` }] }])
      const failure = { code: i < 5 ? 'INPUT_CONTENT_BLOCKED' : 'LOCAL_AGENT_ERROR', message: i < 6 ? 'Request declined' : rejection, ...(i >= 6 ? { status: i === 6 ? 403 : 500 } : {}) }
      expect(chunks.at(-1), `case ${i}`).toMatchObject({ type: 'finish', reason: { kind: 'error', failure } })
    }
  })

  it('classifies a spawn failure as a local exit without starting on an already aborted signal', async () => {
    const { opts, executable, cwd } = fixture('')
    const missing = { ...executable, file: join(cwd, 'missing-peer') }
    await expect(codexDriver.listModels(missing, opts)).rejects.toMatchObject({ code: 'LOCAL_AGENT_EXIT' })
    await expect(codexDriver.openSession(missing, { ...opts, signal: AbortSignal.abort(new Error('stopped')) })).rejects.toThrow('stopped')
  })

  it('steers the live turn after stale completion without touching a concurrent session using the same tool id', async () => {
    const { request, trace, open } = fixture(`
      if (method === 'turn/start') {
        notice('item/started', {item:{type:'commandExecution',id:'same',command:'hold'}})
        notice('turn/completed', {turn:{id:'stale',status:'completed'}})
        notice('item/agentMessage/delta',{itemId:'message',delta:'ready'})
      } else if (method === 'turn/steer') {
        reply({})
        done()
      }
    `)
    const a = await open()
    const b = await open()
    const running = [a, b].map((session) => {
      let resolve!: () => void
      let reject!: (reason: unknown) => void
      const ready = new Promise<void>((ok, fail) => {
        resolve = ok
        reject = fail
      })
      const run = session.runTurn(request, (event) => {
        if (event.type === 'text')
          resolve()
      })
      run.catch(reject)
      return { run, ready }
    })
    await Promise.all(running.map(entry => entry.ready))
    expect([a.toolRunning!(), b.toolRunning!()]).toEqual([true, true])
    expect(await a.steer!(request.blocks)).toBe(true)
    await running[0].run
    expect([a.toolRunning!(), b.toolRunning!()]).toEqual([false, true])
    expect(await a.steer!(request.blocks)).toBe(false)
    expect(await b.steer!(request.blocks)).toBe(true)
    await running[1].run
    expect(b.toolRunning!()).toBe(false)
    expect(trace().filter(msg => msg.method === 'turn/steer').map(msg => msg.params.expectedTurnId)).toEqual(['turn-1', 'turn-1'])
  })

  it('replays a dropped thread, loads only in-window images, and preserves answered vs pending offload wording', async () => {
    const { adapterStream, trace, cwd } = fixture(`
      if (method === 'thread/resume') send({id,error:{code:-32603,message:'lost'}})
      if (method === 'turn/start') done()
    `)
    const sessionStore = new KernelSessionStore({ disabled: true })
    sessionStore.patch('s', 'codex', { cwd, cliSessionId: 'lost', handedId: 'old' })
    const reads: string[] = []
    const run = adapterStream({
      sessionStore,
      readImage: async (ref) => {
        reads.push(ref.attachmentId)
        if (ref.attachmentId === 'broken')
          throw new Error('unreadable')
        return { mediaType: ref.mediaType, data: Uint8Array.of(1, 2) }
      },
      resolveImagePath: ref => ref.attachmentId === 'seen' ? '/guest/image.png' : undefined,
    })
    const image = (id: string, offloaded = false) => ({
      id,
      role: 'user',
      content: [{ type: 'image', attachment: { attachmentId: id, mediaType: 'image/png', width: 2, height: 2, bytes: 2 }, offloaded }],
    })
    const history = [
      { id: 'sys', role: 'system', content: [{ type: 'text', text: 'Act precisely.' }] },
      image('old'),
      ...Array.from({ length: 13 }, (_, i) => ({ ...user, id: `u${i}` })),
      image('seen', true),
      { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'Earlier reply.' }] },
      image('broken'),
      image('recent'),
    ]
    await run(history)
    await run([...history, image('delta')])
    await run([...history, image('delta'), image('pending', true)])
    const calls = trace()
    expect(calls.filter(msg => msg.method?.startsWith('thread/'))).toMatchObject([
      { method: 'thread/resume', params: { threadId: 'lost' } },
      { method: 'thread/start', params: { developerInstructions: 'Act precisely.' } },
    ])
    expect(reads).toEqual(['broken', 'recent', 'delta'])
    const [first, delta, pending] = calls.filter(msg => msg.method === 'turn/start').map(msg => msg.params.input)
    expect(JSON.stringify(first)).toContain('Earlier reply.')
    expect(JSON.stringify(first)).toContain('was delivered to you as an image')
    expect(JSON.stringify(first)).toContain('/guest/image.png')
    expect(first).toContainEqual({ type: 'image', url: 'data:image/png;base64,AQI=' })
    expect(delta).toEqual([{ type: 'image', url: 'data:image/png;base64,AQI=' }])
    expect(JSON.stringify(pending)).toContain('is not included in this request')
    expect(JSON.stringify(pending)).toContain('attach the image again')
    expect(sessionStore.get('s', 'codex')).toMatchObject({ handedId: 'pending', cliSessionId: 'saved' })
  })

  it('permits only the explicit custom-provider exemption on unknown account status and does not override provider config', async () => {
    const { adapterStream, executable, trace } = fixture(`
      if (method === 'turn/start') done()
    `)
    let exempt = false
    const run = adapterStream({
      discovery: {
        recheckAuth: async () => ({ id: 'codex', installed: true, executable, auth: 'unknown', authViaProvider: exempt }),
      } as unknown as LocalKernelAdapterDeps['discovery'],
    })
    await expect(run([user])).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
    exempt = true
    expect((await run([user])).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(trace().filter(msg => msg.method === 'thread/start')).toHaveLength(1)
    for (const msg of trace().filter(msg => ['thread/start', 'turn/start'].includes(msg.method))) {
      expect(msg.params).not.toHaveProperty('modelProvider')
      expect(msg.params).not.toHaveProperty('config')
    }
  })
})
