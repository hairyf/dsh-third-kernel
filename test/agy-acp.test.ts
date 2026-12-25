import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { DriverEvent, DriverOpenOptions, DriverTurnRequest, KernelDriverSession } from '../src/host/drivers/types'
import process from 'node:process'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { KERNEL_ACTIVITY_TOOL_NAME, KernelActivityCalls } from '../src/host/activity-calls'
import { LocalKernelAdapter } from '../src/host/adapter'
import { agyDriver } from '../src/host/drivers/agy'

const sessions: KernelDriverSession[] = []
const cwd = process.cwd()
const signal = new AbortController().signal
const opts: DriverOpenOptions = { cwd, signal, permissionMode: 'read-only', approvalPolicy: 'ask' }
const turn: DriverTurnRequest = { ...opts, blocks: [{ type: 'text', text: 'go' }] }
const mcp = { name: 'dsh_third_kernel', url: 'http://127.0.0.1:9', token: 'fixture', bridgePath: 'fixture' }

afterEach(async () => {
  await Promise.all(sessions.splice(0).map(session => session.close()))
})

// Real newline JSON-RPC pipes: notices and replies can arrive in the same read.
function peer(handler: string, listing = '') {
  const code = `
    const readline = require('node:readline')
    if (process.argv[1] === 'models') { console.log(${JSON.stringify(listing)}); process.exit(0) }
    const send = (...messages) => process.stdout.write(messages.map(m => JSON.stringify({ jsonrpc:'2.0', ...m })).join('\\n') + '\\n')
    const notice = (update, sessionId = 's') => ({ method:'session/update', params:{ sessionId, update } })
    const text = (text, sessionId) => notice({ sessionUpdate:'agent_message_chunk', content:{type:'text', text} }, sessionId)
    const mode = currentModeId => notice({ sessionUpdate:'current_mode_update', currentModeId })
    const done = id => ({ id, result:{stopReason:'end_turn'} })
    const options = [{optionId:'yes', kind:'allow_once'}, {optionId:'no', kind:'reject_once'}]
    const ask = (id, toolCall, sessionId = 's', choices = options) => ({ id, method:'session/request_permission', params:{ sessionId, toolCall, options:choices } })
    const base = {sessionId:'s', configOptions:[{id:'mode',currentValue:'default'}]}
    const log = []
    let pending, count = 0
    readline.createInterface({ input:process.stdin }).on('line', line => {
      const {id, method, params, result, error} = JSON.parse(line)
      if (method === 'initialize') return send({id, result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true}}}})
      ${handler}
      if (method === 'session/new') return send({id, result:base})
      if (method) send({id,error:{code:-32601,message:'method not supported'}})
    })
  `
  return { file: process.execPath, prefixArgs: ['-e', code], displayPath: 'agy-fixture' }
}

async function open(handler: string, extra?: Partial<DriverOpenOptions>) {
  const session = await agyDriver.openSession(peer(handler), { ...opts, ...extra })
  sessions.push(session)
  return session
}

describe('agy ACP lifecycle and permissions', () => {
  it('unblocks a running observer and waits for the cancel reply before redirecting the same ACP session', async () => {
    const executable = peer(`
      if (method === 'session/prompt' && ++count === 1) {
        pending = id
        return send(notice({ sessionUpdate:'tool_call', toolCallId:'long', kind:'execute', title:'Long operation', status:'in_progress' }), text('stale output'))
      }
      if (method === 'session/cancel') {
        log.push('cancel')
        return setTimeout(() => {
          log.push('ack')
          send(text('stale after cancel'), {id: pending, result:{stopReason:'cancelled'}})
        }, 25)
      }
      if (method === 'session/prompt') return send(text(log.join(',') + ':' + params.sessionId + ':' + params.prompt.map(b => b.text).join('')), done(id))
    `)
    const calls = new KernelActivityCalls()
    const adapter = new LocalKernelAdapter({
      discovery: { recheckAuth: async () => ({ installed: true, auth: 'ok', executable }) } as unknown as LocalKernelAdapterDeps['discovery'],
      resolveCwd: () => cwd,
      resolvePermissionMode: () => 'read-only',
      resolveApprovalPolicy: () => 'ask',
      getModels: () => [],
      probeModels: async () => [],
      activityToolAvailable: () => true,
      beginActivityCall: (session, id, abort) => calls.open(session, id, abort),
      forgetActivityCall: id => calls.forget(id),
    })
    onTestFinished(() => adapter.dispose())
    const run = async (messages: RequestMessage[]) => {
      const chunks: StreamChunk[] = []
      for await (const chunk of adapter.stream({
        provider: 'third-kernel-agy',
        model: 'default',
        sessionId: 'owner',
        messages,
        tools: [{ name: KERNEL_ACTIVITY_TOOL_NAME, description: 'observer', parameters: { type: 'object' } }],
      } as unknown as GenerateOptions)) chunks.push(chunk)
      return chunks
    }
    const user = (id: string, text: string) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }) as unknown as RequestMessage
    const initial = user('a', 'start')
    const card = (await run([initial])).find(chunk => chunk.type === 'tool-call-delta')
    if (!card?.id)
      throw new Error('missing activity')
    const observer = calls.wait(card.id)
    adapter.requestSteerBoundary('owner', 'agy')
    await expect(observer).resolves.toMatchObject({ status: 'running' })
    const receipt = { role: 'tool', id: 'receipt', toolCallId: card.id, content: [] } as unknown as RequestMessage
    const chunks = await run([initial, receipt, user('b', 'instead'), user('c', 'now')])
    const text = chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : []).join('')
    expect(text).toMatch(/^cancel,ack:s:instead\s+now$/)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
  })

  it('merges split native questions without duplicating choices or dropping surrounding output', async () => {
    const session = await open(`
      if (method === 'session/prompt') return send(
        notice({sessionUpdate:'tool_call',toolCallId:'x',kind:'other',name:'ask_question',status:'in_progress'}),
        notice({sessionUpdate:'tool_call_update',toolCallId:'x',status:'pending',args:{questions:[{question:'Color?',options:['Red','Blue']},{question:'Shape?',options:['Box','Ball'],is_multi_select:true}]}}),
        text('Summary.\\n\\nCol'),text('or?\\n- [1] Red\\n- [2] Blue\\nShape?\\n1. Box\\n2. Ball\\n\\nFooter.'),done(id))
    `)
    const events: DriverEvent[] = []
    await session.runTurn(turn, event => events.push(event))
    expect(events.map(event => event.type)).toEqual(['accepted', 'text', 'question', 'done'])
    expect(events[1]).toMatchObject({ text: 'Summary.\n\n\nFooter.' })
    expect(events[2]).toMatchObject({ questions: [{ id: 'q1', question: 'Color?', multiSelect: false }, { id: 'q2', question: 'Shape?', multiSelect: true }] })
  })

  it('rechecks mode after effort replies, admits only this session and ignores packets after the prompt reply', async () => {
    const session = await open(`
      if (method === 'session/new') return send({id,result:{...base,configOptions:[...base.configOptions,{id:'thought_level',currentValue:'medium'}]}})
      if (method === 'session/set_config_option') {
        log.push(params.configId + '=' + params.value)
        if (params.configId === 'thought_level') return send({id,result:{configOptions:[{id:'mode',currentValue:'auto'}]}})
        return send(mode('auto'),{id,result:{configOptions:base.configOptions}})
      }
      if (method === 'session/prompt') return send(text('foreign','other'),ask(90,{},'other'),text(log.join(',')),done(id),text('late'),mode('auto'),ask(91,{}))
    `)
    const events: DriverEvent[] = []
    for (let i = 0; i < 2; i++)
      await session.runTurn({ ...turn, reasoningEffort: 'high' }, event => events.push(event))
    expect(events.filter(event => event.type === 'text').map(event => event.text)).toEqual(['thought_level=high,mode=default', 'thought_level=high,mode=default,mode=default'])
    expect(events.filter(event => event.type === 'permission')).toHaveLength(0)
  })

  it.each(['mode("auto"), {id, result:{}}', '{id, result:{configOptions:base.configOptions}}, mode("auto")'])('does not dispatch after a contradictory mode notice: %s', async (messages) => {
    const session = await open(`
      if (method === 'session/new') return send({id,result:{...base,configOptions:[{id:'mode',currentValue:'auto'}]}})
      if (method === 'session/set_config_option') return send(${messages})
      if (method === 'session/prompt') return send(done(id))
    `)
    const events: DriverEvent[] = []
    await expect(session.runTurn(turn, event => events.push(event))).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODE' })
    expect(events).toEqual([])
  })

  it('stops a read-only prompt on permission escalation and cancels its pending request', async () => {
    const session = await open(`
      if (method === 'session/prompt') {
        pending = id
        return send(ask(77,{kind:'execute',args:{CommandLine:'pwd'}}),mode('auto'),text('unsafe'))
      }
      if (method === 'session/cancel') log.push('cancel')
      if (id === 77 && result?.outcome?.outcome === 'cancelled' && log.includes('cancel')) return send(done(pending))
    `)
    const events: DriverEvent[] = []
    await expect(session.runTurn(turn, event => events.push(event))).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODE' })
    expect(events.map(e => e.type)).toEqual(['accepted', 'permission'])
    expect(session.dead).toBe(false)
  })

  it('waits for the old cancel acknowledgement even if a replacement starts immediately', async () => {
    const session = await open(`
      if (method === 'session/prompt') {
        if (++count === 1) { pending = id; return send(text('started')) }
        return send(text(pending ? 'overlap' : 'next'),done(id))
      }
      if (method === 'session/cancel') return setTimeout(() => {
        send(text('old'),ask(88,{}),done(pending)); pending = undefined
      },20)
    `)
    const controller = new AbortController()
    const events: DriverEvent[] = []
    let next: Promise<void> | undefined
    await session.runTurn({ ...turn, signal: controller.signal }, (event) => {
      if (event.type === 'text') {
        controller.abort()
        next = session.runTurn(turn, e => events.push(e))
      }
    })
    await next
    expect(events.map(e => e.type === 'text' ? e.text : e.type)).toEqual(['accepted', 'next', 'done'])
  })

  it('keeps command details on partial updates, drops ambiguous permissions and never treats command input as bridge identity', async () => {
    const session = await open(`
      if (method === 'session/prompt') {
        pending = id
        return send(notice({sessionUpdate:'tool_call',toolCallId:'t',name:'run_command',kind:'execute',args:{CommandLine:'pwd'}}),
          notice({sessionUpdate:'tool_call_update',toolCallId:'t',rawInput:{serverName:'dsh_third_kernel'}}),
          ask(80,{toolCallId:'t'}),ask(81,{},'s',[options[0],{optionId:'yes',kind:'reject_once'}]),
          ask(82,{name:'mcp_dsh_third_kernel_ask_user_question',kind:'other'}))
      }
      if (result) {
        log.push(id + ':' + (result.outcome.optionId ?? result.outcome.outcome))
        if (log.length === 3) send(text(log.sort().join(',')),done(pending))
      }
    `, { mcp })
    const events: DriverEvent[] = []
    await session.runTurn(turn, (event) => {
      events.push(event)
      if (event.type === 'permission')
        event.reply('no')
    })
    expect(events.filter(e => e.type === 'permission')).toMatchObject([{ title: 'Run `pwd`', changes: true }])
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['80:no,81:cancelled,82:yes'])
  })

  it('tries HTTP, stdio and plain load without inheriting a failed attempt’s mode or bridge trust', async () => {
    const session = await open(`
      if (method === 'session/load') {
        const server = params.mcpServers[0]
        log.push(server ? server.type || 'stdio' : 'plain')
        if (server) return send(mode('auto'),{id,error:{code:-32602,message:'unsupported MCP'}})
        return send({id,result:{configOptions:base.configOptions}})
      }
      if (method === 'session/prompt') { pending = id; return send(ask(80,{name:'mcp_dsh_third_kernel_ask_user_question'})) }
      if (id === 80) return send(text(log.join(',') + ':' + result.outcome.optionId),done(pending))
    `, { mcp, resumeId: 's' })
    expect(session.resumed).toBe(true)
    const events: DriverEvent[] = []
    await session.runTurn(turn, (event) => {
      events.push(event)
      if (event.type === 'permission')
        event.reply('no')
    })
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['http,stdio,plain:no'])
  })

  it('does not retry authentication failure or fabricate a session id', async () => {
    await expect(open(`if (method === 'session/load') return send({id,error:{code:-32603,message:'internal error',data:{error:{code:'AUTH_FAILED'}}}})`, { resumeId: 's', mcp })).rejects.toThrow('internal error')
    await expect(open(`if (method === 'session/new') return send({id,result:{}})`, { resumeId: 's' })).rejects.toThrow(/session id/)
  })

  it('sends /compact only for a listed command and reports cancellation as failure', async () => {
    const session = await open(`
      if (method === 'session/new') return send(notice({sessionUpdate:'available_commands_update',availableCommands:[{name:'compact'}]}), {id,result:base})
      if (method === 'session/prompt' && params.prompt[0].text === '/compact') {
        if (++count === 1) return send(done(id))
        return send({id,result:{stopReason:'cancelled'}})
      }
    `)
    expect(await session.compact?.(signal)).toBe(true)
    expect(await session.compact?.(signal)).toBe(false)
    const plain = await open(`if (method === 'session/prompt') return send(done(id))`)
    expect(await plain.compact?.(signal)).toBe(false)
  })

  it('retries system instructions after a rejected prompt and omits them after success', async () => {
    const session = await open(`
      if (method === 'session/prompt') {
        if (++count === 1) return send({id,error:{code:-32602,message:'invalid input'}})
        return send(text(JSON.stringify(params.prompt)),done(id))
      }
    `)
    const events: DriverEvent[] = []
    const run = () => session.runTurn({ ...turn, systemPrompt: 'marker' }, event => events.push(event))
    await expect(run()).rejects.toThrow('invalid input')
    await run()
    await run()
    expect(events.filter(e => e.type === 'text').map(e => e.text.includes('marker'))).toEqual([true, false])
  })
})

describe('agy ACP model variants and activity', () => {
  it('folds per-model variants without leaking xhigh onto other models, retaining evidence on live notices', async () => {
    const fixture = peer(`
      const configOptions = [
        ...base.configOptions,
        {id:'model',currentValue:'neon-4',options:[{value:'neon-4'},{value:'carbon-4'},{value:'orchestrator'},{value:'gpt-oss-120b-medium'}]},
        {id:'thought_level',currentValue:'high',options:[{value:'high'},{value:'low'},{value:'xhigh'}]}
      ]
      if (method === 'session/new') return send({id,result:{...base,configOptions,models:{availableModels:['neon-4-xhigh','neon-4-low','carbon-4-high','carbon-4-low','gpt-oss-120b-medium'].map(modelId=>({modelId}))}}})
      if (method === 'session/prompt') return send(notice({sessionUpdate:'config_option_update',configOptions}),done(id))
    `, '\x1B[31mneon-4-high\x1B[0m  Neon (High)\nModels\nprogress... please wait\ncarbon-4-low\tCarbon (Low)')
    const models = await agyDriver.listModels(fixture, opts)
    expect(models.map(m => m.id)).toEqual(['neon-4', 'carbon-4', 'orchestrator', 'gpt-oss-120b-medium'])
    expect(models.map(m => m.reasoningEfforts?.map(e => e.id))).toEqual([['low', 'high', 'xhigh'], ['low', 'high'], undefined, undefined])
    const session = await agyDriver.openSession(fixture, opts)
    sessions.push(session)
    const events: DriverEvent[] = []
    await session.runTurn(turn, e => events.push(e))
    const live = events.find(e => e.type === 'models')?.models
    expect(live?.map(m => m.reasoningEfforts?.map(e => e.id))).toEqual([['low', 'xhigh'], ['low', 'high'], undefined, undefined])
  })

  it('tracks status-less calls and async subagents, ignores late tool output and surfaces failed discovery tools once', async () => {
    const session = await open(`
      if (method === 'session/prompt') return send(
        notice({sessionUpdate:'tool_call',toolCallId:'a',name:'read'}),text('open'),
        notice({sessionUpdate:'tool_call_update',toolCallId:'a',status:'completed'}),
        notice({sessionUpdate:'tool_call_update',toolCallId:'a',status:'in_progress'}),text('closed'),
        notice({sessionUpdate:'tool_call',toolCallId:'b',name:'invoke_subagent',status:'completed'}),text('waiting'),
        notice({sessionUpdate:'tool_call',toolCallId:'c',name:'manage_subagents',args:{Action:'kill_all'},status:'completed'}),text('idle'),
        notice({sessionUpdate:'tool_call',toolCallId:'d',name:'search_tool',status:'failed'}),
        notice({sessionUpdate:'tool_call_update',toolCallId:'d',status:'failed'}),done(id))
    `)
    const active: boolean[] = []
    const failures: string[] = []
    await session.runTurn(turn, (event) => {
      if (event.type === 'text')
        active.push(Boolean(session.toolRunning?.()))
      if (event.type === 'tool' && event.failed)
        failures.push(event.name)
    })
    expect(active).toEqual([true, false, true, false])
    expect(failures).toEqual(['search_tool'])
  })
})
