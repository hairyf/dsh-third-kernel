import type { DriverEvent, DriverOpenOptions, DriverTurnRequest } from '../src/host/drivers/types'
import process from 'node:process'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { agyDriver } from '../src/host/drivers/agy'
import { JsonRpcTransport } from '../src/host/drivers/jsonrpc'

// Isolated JSON-RPC process: no CLI, login, profile or network is used.
async function start(script: string, extra: Partial<DriverOpenOptions> = {}, native = false) {
  const source = `
    const send = (...items) => process.stdout.write(items.map(m => JSON.stringify({jsonrpc:'2.0', ...m})).join('\\n') + '\\n')
    const update = (sessionUpdate, body) => ({method:'session/update', params:{sessionId:'s',update:{sessionUpdate,...body}}})
    const config = (...configOptions) => update('config_option_update', {configOptions})
    const mode = {id:'mode',currentValue:'default'}
    const model = currentValue => ({id:'model',currentValue,options:[{value:'a'},{value:'b'}]})
    const level = currentValue => ({id:'thought_level',currentValue,options:[{value:'low'},{value:'high'}]})
    const text = text => update('agent_message_chunk',{content:{type:'text',text}})
    const ack = (id, ...configOptions) => ({id,result:{configOptions}})
    const done = id => ({id,result:{stopReason:'end_turn'}})
    const log = []
    let prompt, turns = 0
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {method,id,params,result} = JSON.parse(line)
      if (method === 'initialize') return send({id,result:{protocolVersion:1,...(${native} ? {agentInfo:{name:'Antigravity ACP Server'},agentCapabilities:{loadSession:true}} : {})}})
      if (method === 'session/prompt') { prompt = id; turns++ }
      if (method === 'session/set_config_option') log.push(params.configId + '=' + params.value)
      ${script}
      if (method === 'session/new') return send({id,result:{sessionId:'s',configOptions:[mode,model('a'),level('low')]}})
      if (method === 'session/prompt') return send(text(log.join(',')),done(id))
      if (method === 'session/set_config_option') return send(ack(id))
      send({id,error:{code:-32601,message:'unsupported '+method}})
    })`
  const opts: DriverOpenOptions = { cwd: process.cwd(), permissionMode: 'read-only', approvalPolicy: 'ask', signal: AbortSignal.timeout(7000), ...extra }
  const session = await agyDriver.openSession({ file: process.execPath, prefixArgs: ['-e', source], displayPath: 'stub' }, opts)
  onTestFinished(() => session.close())
  const run = async (options: Partial<DriverTurnRequest> = {}, onEvent?: (event: DriverEvent) => void) => {
    const events: DriverEvent[] = []
    await session.runTurn({ ...opts, blocks: [{ type: 'text', text: 'go' }], ...options }, (event) => {
      events.push(event)
      onEvent?.(event)
    })
    return { events, text: events.flatMap(e => e.type === 'text' ? [e.text] : []).join('') }
  }
  return { session, run }
}

describe('agy recovery and error boundaries', () => {
  it.each([
    [401, 'invalid_token', 'LOCAL_AGENT_SIGNIN'],
    [403, 'permission_denied', 'permission_denied'],
    [429, 'gateway_failed', 'LOCAL_AGENT_QUOTA'],
    [503, 'gateway_failed', 'LOCAL_AGENT_BUSY'],
  ] as const)('does not replace a saved thread when the provider rejects load (%i)', async (status, code, expected) => {
    await expect(start(`
      if (method === 'session/load') return send({id,error:{code:-32603,message:'failed',data:{error:{code:'${code}',status:${status}}}}})
    `, { resumeId: 's' }).then(({ session }) => session.resumed)).rejects.toMatchObject({ code: expected, status })
  })

  it('does not turn a temporary authentication service failure into an instruction to sign in', async () => {
    const { run } = await start(`if (method === 'session/prompt') return send({id,error:{code:-32603,message:'Authentication service unavailable',data:{status:503}}})`)
    await expect(run()).rejects.toMatchObject({ code: 'LOCAL_AGENT_BUSY', status: 503, message: expect.not.stringContaining('--login') })
  })

  it('classifies transport EOF during auth verification as TRANSPORT rather than sign-in required', async () => {
    await expect(start(`
      if (method === 'session/load') return send({id,error:{code:-32000,message:'Authentication failed: Post "https://oauth2.googleapis.com/token": EOF'}})
    `, { resumeId: 's' })).rejects.toMatchObject({ code: 'TRANSPORT', message: expect.not.stringContaining('--login') })
  })

  it('does not silently replace a different session during maintenance', async () => {
    await expect(start(`if (method === 'session/load') return send({id,result:{sessionId:'other'}})`, { resumeId: 's', resumeOnly: true }))
      .rejects
      .toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
  })

  it('keeps an explicit auth reason even when a vendor wraps a numeric status in a string', async () => {
    await expect(start(`if (method === 'session/load') return send({id,error:{code:-32603,message:'failed',data:{error:{code:'gateway_failed',statusCode:'401'}}}})`, { resumeId: 's' }).then(({ session }) => session.resumed))
      .rejects
      .toMatchObject({ code: 'LOCAL_AGENT_SIGNIN', status: 401 })
  })

  it('does not create a replacement session on an explicit database busy error', async () => {
    await expect(start(`if (method === 'session/load') return send({id,error:{code:-32603,message:'database is locked'}})`, { resumeId: 's' }).then(({ session }) => session.resumed))
      .rejects
      .toMatchObject({ code: 'LOCAL_AGENT_BUSY' })
  })

  it('still permits a normal fresh start for an explicitly missing session', async () => {
    const { session } = await start(`if (method === 'session/load') return send({id,error:{code:-32603,message:'session not found'}})`, { resumeId: 's' })
    expect(session.resumed).toBe(false)
  })
})

describe('agy cold model inventory', () => {
  const cold = `if (method === 'session/new') return send({id,result:{sessionId:'s',configOptions:[mode]}})`
  function observe() {
    const rpc = vi.spyOn(JsonRpcTransport.prototype, 'request')
    onTestFinished(() => {
      rpc.mockRestore()
    })
    return () => rpc.mock.calls.filter(([m]) => m !== 'initialize').map(([m, p]) => [m, (p as { sessionId?: string }).sessionId])
  }

  it('loads the same id in a fresh worker before the first prompt, retaining the new-thread history contract', async () => {
    const trace = observe()
    const { run, session } = await start(`${cold}
      if (method === 'session/load') return send(ack(id,mode,model('a'),level('high')))
    `, {}, true)
    expect(session.resumed).toBe(false)
    expect(session.id).toBe('s')
    await run()
    expect(trace()).toEqual([['session/new', undefined], ['session/load', 's'], ['session/prompt', 's']])
  })

  it('bounds retries on an existing thread without creating another thread or sending input', async () => {
    const trace = observe()
    await expect(start(`if (method === 'session/load') return send(ack(id,mode))`, { resumeId: 's' }, true)).rejects.toMatchObject({ code: 'LOCAL_AGENT_BUSY' })
    expect(trace()).toEqual(Array.from({ length: 3 }, () => ['session/load', 's']))
  })

  it('stops on wrong-id recovery without dispatch or replacement', async () => {
    const trace = observe()
    await expect(start(`${cold}
      if (method === 'session/load') return send({id,result:{sessionId:'other',configOptions:[mode,model('a')]}})
    `, {}, true)).rejects.toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
    expect(trace()).toEqual([['session/new', undefined], ['session/load', 's']])
  })

  it('honors cancellation before reopening the cold worker', async () => {
    const trace = observe()
    const controller = new AbortController()
    const close = JsonRpcTransport.prototype.close
    const hook = vi.spyOn(JsonRpcTransport.prototype, 'close').mockImplementationOnce(async function (this: JsonRpcTransport) {
      controller.abort()
      await close.call(this)
    })
    onTestFinished(() => {
      hook.mockRestore()
    })
    await expect(start(cold, { signal: controller.signal }, true)).rejects.toMatchObject({ name: 'AbortError' })
    expect(trace()).toEqual([['session/new', undefined]])
  })
})

describe('agy model wire ids', () => {
  const neon = 'gemini-4-neon'
  const catalog = `
    const neon = 'gemini-4-neon'
    const models = {currentModelId:neon+'-high',availableModels:['gemini-4-carbon-high',neon+'-low',neon+'-high'].map(modelId=>({modelId}))}
    const refuse = value => send({id,error:{code:-32602,message:'Unknown model ID: '+value}})
  `

  it('uses the actual ids on a legacy resume, including later effort-only changes and reset', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/load') return send({id,result:{models,configOptions:[mode]}})
      if (method === 'session/set_model') {
        if (!models.availableModels.some(m=>m.modelId===params.modelId)) return refuse(params.modelId)
        log.push(params.modelId);return send(ack(id))
      }
    `, { resumeId: 's' })
    expect((await run({ model: neon, reasoningEffort: 'low' })).text).toBe(`${neon}-low`)
    expect((await run({ model: neon })).text).toBe(`${neon}-low,${neon}-high`)
  })

  it('recovers a rejected base before prompt and accepts a normalized model plus level', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/new') return send({id,result:{sessionId:'s',models,configOptions:[mode,model('other'),level('high')]}})
      if (method === 'session/set_config_option') {
        if (params.value===neon) return refuse(neon)
        if (params.value===neon+'-low') return send(ack(id,model(neon),level('low'),mode))
      }
      if (method === 'session/prompt') return send(text(turns+':'+log.join(',')),done(id))
    `)
    expect((await run({ model: neon, reasoningEffort: 'low' })).text).toBe(`1:model=${neon},model=${neon}-low`)
  })

  it('accepts a saved concrete id echoed back as a base plus a separate level', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/new') return send({id,result:{sessionId:'s',models,configOptions:[mode,{id:'model',currentValue:'other',options:[{value:neon}]},level('high')]}})
      if (method === 'session/set_config_option' && params.configId==='model') return send(ack(id,mode,model(neon),level(params.value.endsWith('-low')?'low':'high')))
    `)
    expect((await run({ model: `${neon}-low` })).text).toMatch(/-low|thought_level=low/)
  })

  it('does not silently substitute another level or family for an unavailable model', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/new') return send({id,result:{sessionId:'s',models,configOptions:[mode]}})
      if (method === 'session/set_model') return refuse(params.modelId)
    `)
    await expect(run({ model: neon, reasoningEffort: 'xhigh' })).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
    await expect(run({ model: 'gemini-4-removed' })).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
  })

  it('never replays a rejected prompt as a model-switch retry', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/prompt' && turns===1) return refuse(neon)
      if (method === 'session/prompt') return send(text(String(turns)),done(id))
    `)
    await expect(run()).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL', rpcCode: -32602 })
    expect((await run()).text).toBe('2')
  })

  it('skips a redundant base setter when the active concrete id already confirms the selection', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/new') return send({id,result:{sessionId:'s',models,configOptions:[mode,model(neon),level('high')]}})
      if (method === 'session/set_config_option') return refuse(params.value)
      if (method === 'session/prompt') return send(text(String(log.length)),done(id))
    `)
    expect((await run({ model: neon })).text).toBe('0')
  })

  it('ignores the previous setter echo arriving after the next switch starts', async () => {
    const { run } = await start(`
      if (method === 'session/set_config_option' && params.configId === 'model') return send(ack(id,mode,model('b'),level('high')))
      if (method === 'session/set_config_option' && params.configId === 'thought_level') return send(config(mode,model('b'),level('high')),ack(id,mode,model('b'),level('low')))
    `)
    await run({ model: 'b', reasoningEffort: 'low' })
    expect((await run({ model: 'b', reasoningEffort: 'low' })).text).toBe('model=b,thought_level=low')
  })

  it('stops if the concrete selector confirms another level', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/new') return send({id,result:{sessionId:'s',models,configOptions:[mode,model('b'),level('high')]}})
      if (method === 'session/set_config_option' && params.value===neon) return refuse(neon)
      if (method === 'session/set_config_option') return send(ack(id,mode,model(neon),level('high')))
    `)
    const events: DriverEvent[] = []
    await expect(run({ model: neon, reasoningEffort: 'low' }, e => events.push(e))).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
    expect(events.some(e => e.type === 'accepted')).toBe(false)
  })

  it('does not choose an arbitrary level when the base has several variants but no known default', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/new') return send({id,result:{sessionId:'s',models:{...models,currentModelId:'gemini-4-carbon-high'},configOptions:[mode]}})
      if (method === 'session/set_model') return params.modelId===neon ? refuse(neon) : send(ack(id))
    `)
    await expect(run({ model: neon })).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
  })

  it('does not silently run high when an advertised low setting was refused', async () => {
    const { run } = await start(`${catalog}
      if (method === 'session/new') return send({id,result:{sessionId:'s',models,configOptions:[mode,model(neon),level('high')]}})
      if (method === 'session/set_config_option') return send(ack(id,mode,model(neon),level('high')))
    `)
    await expect(run({ model: neon, reasoningEffort: 'low' })).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
  })
})

describe('agy live model and permission changes', () => {
  it('scopes thought and current-value notices without erasing the model selector or changing other defaults', async () => {
    const { run } = await start(`
      if (method === 'session/prompt') return send(config(level('high')),config({id:'model',currentValue:'b'}),config(model('b'),mode,level('low')),done(id))
    `)
    const notices = (await run()).events.filter(e => e.type === 'models')
    expect(notices).toHaveLength(3)
    expect(notices[0]).toMatchObject({ partial: true, modelId: 'a' })
    expect(notices[0].models.find(m => m.id === 'b')).not.toHaveProperty('defaultReasoningEffort')
    expect(notices[1]).toMatchObject({ partial: true, modelId: 'b' })
    expect(notices[1].models.map(m => m.id)).toEqual(['a', 'b'])
    expect(notices[2].partial).not.toBe(true)
  })

  it('reapplies the requested level after the peer resets it between turns', async () => {
    const { run } = await start(`if (method === 'session/prompt' && turns === 1) return send(config(level('low')),done(id))`)
    await run({ reasoningEffort: 'high' })
    expect((await run({ reasoningEffort: 'high' })).text).toBe('thought_level=high,thought_level=high')
  })

  it('refuses a drift to another model while the level is being set, before dispatch', async () => {
    const { run } = await start(`if (method === 'session/set_config_option' && params.configId === 'thought_level') return send(config(model('b')),ack(id))`)
    const events: DriverEvent[] = []
    await expect(run({ model: 'a', reasoningEffort: 'high' }, e => events.push(e))).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
    expect(events.some(e => e.type === 'accepted')).toBe(false)
  })

  it('never grants a late permission answer after the call has ended', async () => {
    const { run } = await start(`
      if (method === 'session/prompt') return send(
        {method:'session/request_permission',id:91,params:{sessionId:'s',toolCall:{toolCallId:'work',kind:'edit'},options:[{optionId:'yes',kind:'allow_once'}]}},
        update('tool_call_update',{toolCallId:'work',kind:'edit',status:'cancelled'}))
      if (id === 91) return send(text(result.outcome.outcome),done(prompt))
    `)
    let respond: ((key: string) => void) | undefined
    const result = await run({}, (e) => {
      if (e.type === 'permission')
        respond = e.reply
      if (e.type === 'tool' && e.phase === 'completed')
        respond?.('yes')
    })
    expect(result.text).toBe('cancelled')
  })

  it('does not turn a command or conflicting server metadata into permission for a host MCP call', async () => {
    const { run } = await start(`
      if (method === 'session/prompt') {
        const ask = (id,toolCall) => ({method:'session/request_permission',id,params:{sessionId:'s',toolCall,options:[{optionId:'yes',kind:'allow_once'},{optionId:'no',kind:'reject_once'}]}})
        return send(
          ask(91,{kind:'other',_meta:{serverName:'bridge'},args:{CommandLine:'sample'}}),
          ask(92,{kind:'other',_meta:{serverName:'foreign'},name:'mcp__bridge__ask_user_question'}),
          ask(93,{kind:'other',name:'call_mcp_tool',args:{ServerName:'bridge'},rawInput:{serverName:'foreign'}}),
          ask(94,{kind:'other',name:'mcp__bridge__ask_user_question'}))
      }
      if (result) {
        log.push(id + '=' + result.outcome.optionId)
        if (log.length === 4) return send(text(log.sort().join(',')),done(prompt))
        return
      }
    `, { mcp: { name: 'bridge', url: 'http://127.0.0.1', bridgePath: 'unused', token: 'fake' } })
    const result = await run({}, (e) => {
      if (e.type === 'permission')
        e.reply('no')
    })
    expect(result.text).toBe('91=no,92=no,93=no,94=yes')
  })

  it('cancels stale requests whose own snapshot already reports a terminal action', async () => {
    const { run } = await start(`
      if (method === 'session/prompt') return send({method:'session/request_permission',id:91,params:{sessionId:'s',toolCall:{toolCallId:'ended',status:'completed'},options:[{optionId:'yes',kind:'allow_once'}]}})
      if (id === 91) return send(text(result.outcome.outcome),done(prompt))
    `)
    const result = await run({}, (e) => {
      if (e.type === 'permission')
        e.reply('yes')
    })
    expect(result.text).toBe('cancelled')
    expect(result.events.some(e => e.type === 'permission')).toBe(false)
  })
})
