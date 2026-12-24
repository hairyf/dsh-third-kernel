import type { DriverEvent, DriverOpenOptions, DriverTurnRequest } from '../src/host/drivers/types'
import process from 'node:process'
import { describe, expect, it, onTestFinished } from 'vitest'
import { claudeDriver } from '../src/host/drivers/claude'

// A local Node peer speaks stream-json. No vendor process, account or network.
async function fixture(handler: string, options: Partial<DriverOpenOptions> = {}) {
  const source = `
    import { createInterface } from 'node:readline'
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    const done = (data = {}) => send({type:'result',subtype:'success',...data})
    const text = (value, extra = {}) => send({type:'assistant',message:{content:[{type:'text',text:value}]},...extra})
    const ask = (id, name) => send({type:'control_request',request_id:id,request:{subtype:'can_use_tool',tool_name:name,input:{}}})
    let n = 0
    createInterface({input:process.stdin}).on('line', line => {
      const msg = JSON.parse(line)
      if (msg.type === 'control_request') {
        send({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{}}})
        return
      }
      if (msg.type === 'user') n++
      ${handler}
    })
  `
  const request: DriverTurnRequest = {
    blocks: [{ type: 'text', text: 'test' }],
    cwd: process.cwd(),
    permissionMode: 'read-only',
    approvalPolicy: 'never',
    signal: AbortSignal.timeout(8000),
  }
  const session = await claudeDriver.openSession({ file: process.execPath, displayPath: process.execPath, prefixArgs: ['--input-type=module', '-e', source, '--'] }, { ...request, ...options })
  onTestFinished(() => session.close())
  const run = async () => {
    const events: DriverEvent[] = []
    await session.runTurn(request, (event) => {
      events.push(event)
      if (event.type === 'permission')
        event.reply(null)
    })
    return events.filter(event => event.type !== 'accepted' && event.type !== 'idle')
  }
  return { run, session, request }
}

describe('claude API status is not a local login probe', () => {
  it.each([
    { status: 403, detail: 'API Error: HTTP 403: model is not enabled for this organization', code: 'LOCAL_AGENT_ERROR' },
    { status: 403, detail: 'API Error: OAuth token refresh failed HTTP 403 forbidden', code: 'LOCAL_AGENT_SIGNIN' },
    { status: 401, detail: 'API Error: HTTP 401 invalid credentials', code: 'LOCAL_AGENT_SIGNIN' },
  ])('preserves the provider verdict for $detail', async ({ status, detail, code }) => {
    const { run } = await fixture(`
      if (n === 1) {
        text(${JSON.stringify(detail)}, {isApiErrorMessage:true})
        done({is_error:true,result:'Claude request failed.'})
      } else { text('recovered'); done() }
    `)
    expect(await run()).toEqual([{ type: 'error', status, code, message: detail }])
    expect(await run()).toMatchObject([{ type: 'text', text: 'recovered' }, { type: 'done' }])
  })

  it('preserves nested permission errors without exposing their authorization header', async () => {
    const { run } = await fixture(`
      done({is_error:true,error:{type:'permission_error',statusCode:403,message:'Access refused. Authorization: Bearer fixture-only'}})
    `)
    const events = await run()
    expect(events).toMatchObject([{ type: 'error', status: 403, code: 'LOCAL_AGENT_ERROR', message: expect.stringContaining('Access refused') }])
    expect(JSON.stringify(events)).not.toContain('fixture-only')
  })

  it('does not classify a network failure during OAuth refresh as sign-in required', async () => {
    const { run } = await fixture(`
      done({is_error:true,result:'OAuth token refresh failed: fetch failed (ECONNRESET)'})
    `)
    await expect(run()).resolves.toMatchObject([{ type: 'error', code: 'TRANSPORT' }])
  })

  it('keeps a marked OAuth diagnostic on unexpected exit without result', async () => {
    const { run } = await fixture(`
      text('API Error: OAuth request failed HTTP 403: not allowed', {error:'authentication_failed'})
      process.stdin.destroy()
      process.exitCode = 1
    `)
    await expect(run()).resolves.toMatchObject([{ type: 'error', status: 403, code: 'LOCAL_AGENT_SIGNIN' }])
  })

  it('clears a recovered API failure on the next successful streamed message', async () => {
    const { run } = await fixture(`
      text('API Error: HTTP 429 retrying', {error:'rate_limit'})
      send({type:'system',subtype:'api_retry'})
      const stream = event => send({type:'stream_event',event})
      stream({type:'message_start',message:{id:'good'}})
      stream({type:'content_block_delta',delta:{type:'text_delta',text:'done'}})
      stream({type:'message_stop'})
      done()
    `)
    expect(await run()).toMatchObject([{ type: 'text', text: 'done' }, { type: 'done' }])
  })
})

describe('claude resume and permission isolation', () => {
  it.each([
    { label: 'missing turn count', data: { result: 'No conversation found' } },
    { label: 'unrelated session', data: { num_turns: 0, result: 'No conversation found with session ID: other' } },
    { label: 'API failure mentioning a session', data: { num_turns: 0, result: 'API Error: HTTP 403 session not found' } },
    { label: 'work already billed', data: { num_turns: 0, result: 'No conversation found', usage: { input_tokens: 10 } } },
    { label: 'per-model accounting', data: { num_turns: 0, result: 'No conversation found', modelUsage: { model: { inputTokens: 4 } } } },
    { label: 'tool permission denial', data: { num_turns: 0, result: 'No conversation found', permission_denials: [{ tool_name: 'Edit' }] } },
    { label: 'mixed diagnostics', data: { num_turns: 0, result: 'No conversation found', errors: [{ type: 'permission_error' }] } },
  ])('does not signal replay on $label', async ({ data }) => {
    const { run } = await fixture(`done({is_error:true,...${JSON.stringify(data)}})`, { resumeId: 'saved' })
    await expect(run()).resolves.toContainEqual(expect.objectContaining({ type: 'error', message: data.result }))
  })

  it('never turns unrelated stderr into evidence of an undelivered prompt', async () => {
    const { run } = await fixture(`
      console.error('Warning: helper session not found')
      process.stdin.destroy()
      process.exitCode = 1
    `, { resumeId: 'saved' })
    await expect(run()).rejects.toMatchObject({ code: 'LOCAL_AGENT_EXIT' })
  })

  it('does not accept a wrong main session on regular resume or authorize replacement work', async () => {
    const { run, session } = await fixture(`
      send({type:'system',subtype:'init',session_id:'different'})
      text('wrong thread')
      done()
    `, { resumeId: 'saved' })
    await expect(run()).rejects.toMatchObject({ code: 'LOCAL_AGENT_ERROR' })
    expect(session.id).toBe('saved')
    expect(session.dead).toBe(true)
  })

  it('does not let child messages settle or rebind the main conversation', async () => {
    const { run, session } = await fixture(`
      const child = {parent_tool_use_id:'agent'}
      send({type:'system',subtype:'init',session_id:'foreign',...child})
      text('private child output',child)
      done({...child,is_error:true,result:'API Error: HTTP 403'})
      text('main answer')
      done()
    `, { resumeId: 'saved' })
    expect(await run()).toMatchObject([{ type: 'text', text: 'main answer' }, { type: 'done' }])
    expect(session.id).toBe('saved')
  })

  it('fails closed if a read-only prompt announces a permissions bypass', async () => {
    const { run, session } = await fixture(`
      send({type:'system',subtype:'init',session_id:'test',permissionMode:'bypassPermissions'})
      done()
    `)
    await expect(run()).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODE' })
    expect(session.dead).toBe(true)
  })

  it('does not allow a whitespace-padded tool identity through the exact host-question exception', async () => {
    const { run } = await fixture(`
      if (msg.type === 'user') ask('id', ' mcp__bridge__ask_user_question ')
      else if (msg.type === 'control_response') { text(msg.response.response.behavior); done() }
    `, { mcp: { name: 'bridge', url: 'http://127.0.0.1:9/', token: 'fixture', bridgePath: '' } })
    expect(await run()).toMatchObject([{ type: 'text', text: 'deny' }, { type: 'done' }])
  })
})
