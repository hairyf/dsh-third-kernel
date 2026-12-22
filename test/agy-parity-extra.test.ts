import type { DriverEvent, DriverOpenOptions, DriverTurnRequest } from '../src/host/drivers/types'
import process from 'node:process'
import { describe, expect, it, onTestFinished } from 'vitest'
import { agyDriver } from '../src/host/drivers/agy'

// Each case runs a local newline JSON-RPC peer. Send the notice and the
// delayed reply in one write to make ordering independent of wall time.
async function open(handler: string, extra: Partial<DriverOpenOptions> = {}) {
  const code = `
    const send = (...messages) => process.stdout.write(messages.map(m => JSON.stringify({jsonrpc:'2.0', ...m})).join('\\n') + '\\n')
    const update = (sessionUpdate, fields) => ({method:'session/update', params:{sessionId:'s',update:{sessionUpdate,...fields}}})
    const config = (...configOptions) => update('config_option_update',{configOptions})
    const mode = (currentValue = 'default') => ({id:'mode',currentValue})
    const model = currentValue => ({id:'model',currentValue,options:['a','b','c'].map(value => ({value}))})
    const thought = currentValue => ({id:'thought_level',currentValue,options:[{value:'high'},{value:'low'}]})
    const result = (id, ...configOptions) => ({id,result:{sessionId:'s',configOptions}})
    const done = id => ({id,result:{stopReason:'end_turn'}})
    const log = []
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {method,id,params} = JSON.parse(line)
      if (method === 'initialize') return send({id,result:{protocolVersion:1}})
      if (method === 'session/set_config_option') log.push(params.configId + '=' + params.value)
      const report = () => update('agent_message_chunk',{content:{type:'text',text:log.join(',') || 'none'}})
      ${handler}
      if (method === 'session/new') return send(result(id,mode(),model('a'),thought('low')))
      if (method === 'session/prompt') return send(report(),done(id))
      if (method === 'session/set_config_option') return send({id,result:{}})
      send({id,error:{code:-32601,message:'unsupported ' + method}})
    })`
  const opts: DriverOpenOptions = { cwd: process.cwd(), signal: AbortSignal.timeout(7000), permissionMode: 'read-only', approvalPolicy: 'ask', ...extra }
  const peer = { file: process.execPath, prefixArgs: ['-e', code], displayPath: 'agy-fixture' }
  const session = await agyDriver.openSession(peer, opts)
  onTestFinished(() => session.close())
  async function run(overrides: Partial<DriverTurnRequest> = {}) {
    const events: DriverEvent[] = []
    await session.runTurn({ ...opts, blocks: [{ type: 'text', text: 'go' }], ...overrides }, event => events.push(event))
    return {
      events,
      text: events.filter(event => event.type === 'text').map(event => event.text).join(''),
      models: events.filter(event => event.type === 'models').at(-1)?.models,
    }
  }
  return { session, run }
}

describe('agy ACP notices and concurrent config replies', () => {
  it('joins array text blocks, preserves message IDs and refreshes a tool without duplicate cards', async () => {
    const { run } = await open(`
      const content = [{type:'text',text:'A'},null,{type:'image',text:'omit'},{type:'text',text:1},{type:'text',text:'B'}]
      if (method === 'session/prompt') return send(
        update('agent_thought_chunk',{messageId:'thought',content}),
        update('tool_call',{toolCallId:'t',kind:'execute',status:'in_progress'}),
        update('tool_call_update',{toolCallId:'t',rawOutput:'private output'}),
        update('tool_call_update',{toolCallId:'t',status:'completed'}),
        update('agent_message_chunk',{messageId:'message',content}),done(id),
        update('tool_call_update',{toolCallId:'t',rawOutput:'late'}))`)
    const { events } = await run()
    expect(events.map(e => e.type)).toEqual(['accepted', 'thought', 'tool', 'idle', 'tool', 'text', 'done'])
    expect(events[1]).toMatchObject({ text: 'AB', blockId: 'thought' })
    expect(events[3]).toEqual({ type: 'idle' })
    expect(events[5]).toMatchObject({ text: 'AB', blockId: 'message' })
  })

  it('distinguishes failed compaction from progress even with a normal prompt stop', async () => {
    const { session, run } = await open(`
      if (method === 'session/new') return send(update('available_commands_update',{availableCommands:[{name:'compact'}]}),result(id,mode()))
      if (method === 'session/prompt') return send(...['started','in_progress','failed','unknown'].map(status => update('compaction_update',{status})),done(id))`)
    expect((await run()).events.filter(e => e.type === 'compaction').map(e => e.status)).toEqual(['started', 'started', 'failed', 'failed'])
    expect(await session.compact?.(AbortSignal.timeout(5000))).toBe(false)
  })

  it('never creates a fresh session during resume-only maintenance', async () => {
    const opts = { resumeOnly: true, resumeId: 's' }
    await expect(open('', opts)).rejects.toThrow('unsupported session/resume')
    await expect(open('', { resumeOnly: true })).rejects.toThrow(/saved session id/)
    const { session } = await open(`if (method === 'session/resume') return send(result(id,mode()))`, opts)
    expect(session.resumed).toBe(true)
    expect(session.id).toBe('s')
    const fallback = await open('', { resumeId: 's' })
    expect(fallback.session.resumed).toBe(false)
  })

  it.each([true, false])('a complete notice prevents restoring a selector from an older reply (initial levels: %s)', async (levels) => {
    const { run } = await open(`
      if (method === 'session/new') return send(result(id,mode(),model('a')${levels ? ',thought(\'low\')' : ''}))
      if (method === 'session/set_config_option' && params.configId === 'model') return send(config(model('a'),mode()),result(id,model('a'),thought('high'),mode()))
      if (method === 'session/prompt') return send(config(model('a')),report(),done(id))`)
    const { text, models } = await run({ model: 'a', reasoningEffort: 'high' })
    expect(text).toBe('model=a')
    expect(models?.find(m => m.id === 'a')).not.toHaveProperty('reasoningEfforts')
  })

  it('keeps an explicit empty model tier list against a later shared fallback', async () => {
    const { run } = await open(`if (method === 'session/prompt') return send(config(model('b'),mode()),config(model('c'),thought('high')),done(id))`)
    const { models } = await run()
    expect(models?.map(m => m.reasoningEfforts?.map(e => e.id))).toEqual([['low', 'high'], undefined, ['low', 'high']])
  })

  it('keeps A evidence while a model-only notice moves to tierless B', async () => {
    const { run } = await open(`if (method === 'session/prompt') return send(config(mode()),config(model('a')),config(model('b')),done(id))`)
    const { models } = await run()
    expect(models?.map(m => m.reasoningEfforts?.map(e => e.id))).toEqual([['low', 'high'], undefined, undefined])
  })

  it.each([
    { notices: 'config(thought(\'low\'))', target: 'high' },
    { notices: 'config(model(\'b\'))', target: 'high' },
    { notices: 'config(thought(\'low\')),config(model(\'b\'))', target: 'high' },
    { notices: 'config(model(\'b\')),config(thought(\'low\'))', target: 'low' },
    { notices: 'config(mode(\'default\'))', target: 'high' },
  ])('selects B’s default after $notices and a delayed switch reply', async ({ notices, target }) => {
    const { run } = await open(`
      if (method === 'session/set_config_option' && params.configId === 'model') return send(${notices},result(id,model('b'),thought('high'),mode()))`)
    expect((await run({ model: 'b' })).text).toBe(`model=b,thought_level=${target}`)
  })

  it('does not apply an in-flight anonymous level to a different model', async () => {
    const { run } = await open(`
      if (method === 'session/set_config_option') return send(config(model('c')),result(id,thought('high')))
      if (method === 'session/prompt') return send(config(model('c')),report(),done(id))`)
    const { models } = await run({ reasoningEffort: 'high' })
    expect(models?.find(m => m.id === 'c')).not.toHaveProperty('reasoningEfforts')
  })

  it('keeps a newer mode selector but still guards dispatch against a conflicting wire mode', async () => {
    const { run } = await open(`
      if (method === 'session/set_config_option' && params.configId === 'model') return send(
        config({id:'new-mode',category:'mode',currentValue:'default'}),
        result(id,model('b'),thought('high'),mode('auto')))`)
    expect((await run({ model: 'b' })).text).toBe('model=b,thought_level=high,new-mode=default')
  })

  it('applies the newer full snapshot’s default instead of pinning the stale reply', async () => {
    const { run } = await open(`
      if (method === 'session/set_config_option' && params.configId === 'model') return send(
        config(model('a'),mode(),thought('high')),result(id,model('a'),mode(),thought('low')))`)
    expect((await run({ model: 'a' })).text).toBe('model=a,thought_level=high')
    expect((await run({ model: 'a', reasoningEffort: 'low' })).text).toBe('model=a,thought_level=high,thought_level=low')
  })

  it('does not copy a thought notice for A onto a tierless switch reply for B', async () => {
    const { run } = await open(`
      if (method === 'session/set_config_option' && params.configId === 'model') return send(
        config(thought('high')),config(mode()),result(id,model('b'),mode()))
      if (method === 'session/prompt') return send(config(model('b')),report(),done(id))`)
    const { text, models } = await run({ model: 'b', reasoningEffort: 'high' })
    expect(text).toBe('model=b')
    expect(models?.map(m => m.reasoningEfforts?.map(e => e.id))).toEqual([['low', 'high'], undefined, undefined])
  })
})

describe('agy ACP error attribution', () => {
  it('keeps the load failure when an optional resume RPC is unavailable', async () => {
    await expect(open(`if (method === 'session/load') return send({id,error:{code:-32601,message:'session not found'}})`, { resumeId: 's', resumeOnly: true }))
      .rejects
      .toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST', message: expect.stringContaining('session not found') })
  })

  it('prefers nested provider details over generic errors and preserves safe codes without leaking payloads', async () => {
    const cases = [
      [{ data: { error: { code: 'content_policy_rejected', message: 'Request rejected', detail: 'usage policy', status: 403 } } }, 'content_policy_rejected', 'usage policy', 403],
      [{ data: { error: { type: 'usage_policy_violation', message: 'Request refused' } } }, 'INPUT_CONTENT_BLOCKED', 'Request refused'],
      [{ data: { code: 'invalid_request_error', message: 'Your prompt was rejected due to our content policy.', status: 400 } }, 'INPUT_CONTENT_BLOCKED', 'content policy', 400],
      [{ data: { code: 'invalid_request_error', message: 'Unsupported parameter content_filter', status: 400 } }, 'invalid_request_error', 'Unsupported parameter', 400],
      [{ data: { code: 'content_filter', detail: 'Request refused', status: 403 } }, 'content_filter', 'Request refused', 403],
      [{ data: { code: 'auth_failed', message: 'Login required', status: 401 } }, 'LOCAL_AGENT_SIGNIN', 'Login required', 401],
      [{ code: 'rate_limit_exceeded', data: { code: 'upstream_failure', detail: 'Provider refused' } }, 'upstream_failure', 'Provider refused'],
      [{ data: { code: 'context_length_exceeded', detail: 'Request rejected' } }, 'CONTEXT_WINDOW_EXCEEDED', 'Request rejected'],
      [{ data: { status: 429, error: { detail: 'too many tokens per minute' } } }, 'LOCAL_AGENT_QUOTA', 'tokens per minute', 429],
      [{ data: { code: 'deadline_exceeded', detail: 'Timeout', status: 504 } }, 'deadline_exceeded', 'Timeout', 504],
      [{ code: 'NO_ADAPTER' }, 'LOCAL_AGENT_MISSING', 'Internal error'],
      [{ code: 'auth_failed' }, 'LOCAL_AGENT_SIGNIN', 'agy acp --login'],
      [{ data: { code: 'sk-secret-value', detail: 'redacted' } }, 'LOCAL_AGENT_ERROR', 'redacted'],
      [{ message: { reason: 'stopped', secret: 'private' } }, 'LOCAL_AGENT_ERROR', '"reason":"stopped"'],
      [{ data: { status: 999, code: ' ', detail: 'Failed: Bearer hidden\nprivate', token: 'secret' } }, 'LOCAL_AGENT_ERROR', '(JSON-RPC -32603)'],
    ] as const
    const { run } = await open(`
      if (method === 'session/prompt') {
        const failures = ${JSON.stringify(cases.map(([error]) => error))}
        return send({id,error:{code:-32603,message:'Internal error',...failures[Number(params.prompt[0].text)]}})
      }`)
    for (const [index, [, code, text, status]] of cases.entries()) {
      const error = await run({ blocks: [{ type: 'text', text: String(index) }] }).catch((error: unknown) => error)
      expect(error).toMatchObject({ code, message: expect.stringContaining(text) })
      expect((error as { status?: number }).status).toBe(status)
      expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/hidden|private|secret/)
    }
  })

  it.each([
    ['spinner 10%\r\x1B[31mError: gRPC stream reset (Authorization: Bearer sk-fixture-secret)\x1B[0m', 'LOCAL_AGENT_EXIT', 'gRPC stream reset'],
    ['rpc error: code = Unauthenticated desc = OAuth token has expired', 'LOCAL_AGENT_SIGNIN', 'OAuth token has expired'],
    ['rpc error: code = ResourceExhausted desc = You have exhausted your capacity', 'LOCAL_AGENT_QUOTA', 'exhausted your capacity'],
    ['HTTP 503 Service Unavailable: model server temporarily overloaded', 'LOCAL_AGENT_BUSY', 'temporarily overloaded'],
  ])('classifies an exit without replay: %s', async (stderr, code, detail) => {
    const { run, session } = await open(`if (method === 'session/prompt') return process.stderr.write(${JSON.stringify(stderr)}, () => process.exit(1))`)
    const error = await run().catch((error: unknown) => error)
    expect(error).toMatchObject({ code, message: expect.stringContaining(detail), ...(code === 'LOCAL_AGENT_BUSY' ? { status: 503 } : {}) })
    expect(String(error)).not.toMatch(/spinner|secret/)
    expect(String(error)).not.toContain('\x1B')
    expect(session.dead).toBe(true)
  })

  it('does not misclassify a load crash as a missing session', async () => {
    await expect(open(`if (method === 'session/load') return process.stderr.write('database locked while loading session', () => process.exit(1))`, { resumeId: 's', resumeOnly: true }))
      .rejects
      .toMatchObject({ code: 'LOCAL_AGENT_EXIT', message: expect.stringContaining('database locked') })
  })
})
