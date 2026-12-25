import type { DriverEvent, DriverOpenOptions } from '../src/host/drivers/types'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { describe, expect, it, onTestFinished } from 'vitest'
import { codexDriver } from '../src/host/drivers/codex'

// Real JSON-RPC transport, synthetic peer only. No CLI, login or model calls.
function peer(body: string) {
  const root = realpathSync(tmpdir())
  const cwd = mkdtempSync(join(root, 'tk-codex-stability-'))
  const script = `
    import { createInterface } from 'node:readline'
    import { appendFileSync } from 'node:fs'
    const threadId = 'saved'
    let turnId, n = 0
    const send = message => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message}) + '\\n')
    const notice = (method, params = {}) => send({method,params:{threadId,turnId,...params}})
    const done = (extra = {}) => notice('turn/completed',{turn:{id:turnId,status:'completed',...extra}})
    createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params,result} = JSON.parse(line)
      appendFileSync('wire',JSON.stringify({method,result}) + '\\n')
      const reply = result => send({id,result})
      const fail = (message,data,code=-32603) => send({id,error:{message,data,code}})
      if (method === 'initialize') return reply({})
      if (method === 'initialized') return
      if (method === 'turn/start') turnId = 'turn-' + (++n)
      ${body}
      if (method === 'thread/start') reply({threadId:'fresh'})
      if (method === 'thread/resume') reply({threadId})
    })
  `
  const opts: DriverOpenOptions = { cwd, permissionMode: 'read-only', approvalPolicy: 'never', signal: AbortSignal.timeout(8000) }
  const executable = { file: process.execPath, displayPath: 'peer', prefixArgs: ['--input-type=module', '-e', script, '--'] }
  const open = async (extra: Partial<DriverOpenOptions> = { resumeId: 'saved' }) => {
    const session = await codexDriver.openSession(executable, { ...opts, ...extra })
    onTestFinished(() => session.close())
    return session
  }
  const wire = () => readFileSync(join(cwd, 'wire'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const methods = () => wire().map(msg => msg.method).slice(2)
  onTestFinished(() => {
    if (dirname(cwd) === root && basename(cwd).startsWith('tk-codex-stability-') && realpathSync(cwd) === cwd)
      rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
  })
  return { open, methods, wire, request: { ...opts, blocks: [{ type: 'text' as const, text: 'test' }] } }
}

describe('codex: refuse unsafe fallback and preserve typed errors', () => {
  it.each([
    ['resume', { resumeId: 'saved' }],
    ['resume', { resumeId: 'saved', resumeOnly: true }],
    ['fork', { forkFromId: 'saved' }],
    ['inject_items', { resumeId: 'saved', systemPrompt: 'rule', systemPromptChanged: true }],
  ] as const)('does not replace a thread after thread/%s auth failure (%j)', async (method, extra) => {
    const { open, methods } = peer(`if (method === 'thread/${method}') return fail('authentication failed: Bearer hidden', {error:{codexErrorInfo:{httpConnectionFailed:{httpStatusCode:401}}}})`)
    const result = await open(extra).catch((error: unknown) => error)
    expect(methods()).not.toContain('thread/start')
    expect(result).toBeInstanceOf(Error)
    expect(result).toMatchObject({ code: 'LOCAL_AGENT_SIGNIN', status: 401 })
    expect(JSON.stringify(result)).not.toContain('hidden')
    expect(String(result)).not.toContain('hidden')
  })

  it('classifies a transport failure during Codex auth verification as TRANSPORT rather than sign-in required', async () => {
    const { open, methods } = peer(`if (method === 'thread/resume') return fail('authentication failed: error sending request for url (https://auth.openai.com/oauth/token): connection reset by peer')`)
    const result = await open().catch((error: unknown) => error)
    expect(methods()).toEqual(['thread/resume'])
    expect(result).toMatchObject({ code: 'TRANSPORT' })
  })

  it.each([
    ['thread not found', { status: 503 }, 'LOCAL_AGENT_BUSY'],
    ['permission denied', {}, 'LOCAL_AGENT_ERROR'],
    ['model not found', {}, 'LOCAL_AGENT_ERROR'],
    ['busy', { error: { code: 'rate_limit_exceeded' } }, 'LOCAL_AGENT_QUOTA'],
  ] as const)('does not interpret %s as a lost conversation', async (message, data, code) => {
    const { open, methods } = peer(`if (method === 'thread/resume') return fail(${JSON.stringify(message)},${JSON.stringify(data)})`)
    const result = await open().catch((error: unknown) => error)
    expect(methods()).toEqual(['thread/resume'])
    expect(result).toMatchObject({ code })
  })

  it.each([{}, { threadId: 'wrong' }])('requires positive evidence of the resumed ID: %j', async (result) => {
    const { open, methods } = peer(`if (method === 'thread/resume') return reply(${JSON.stringify(result)})`)
    const failure = await open().catch((error: unknown) => error)
    expect(methods()).toEqual(['thread/resume'])
    expect(failure).toMatchObject({ code: 'LOCAL_AGENT_SESSION_LOST' })
  })

  it('allows explicit loss on normal open but does not replay a prompt', async () => {
    const { open, methods } = peer(`if (method === 'thread/resume') return fail('no rollout found for thread id saved')`)
    expect(await open()).toMatchObject({ id: 'fresh', resumed: false })
    expect(methods()).toEqual(['thread/resume', 'thread/start'])
  })

  it('distinguishes a rejected start from an accepted turn and retains structured login errors', async () => {
    const { open, request, methods } = peer(`if (method === 'turn/start') return fail('request rejected', {code:'invalid_api_key',status:403})`)
    const session = await open()
    const events: DriverEvent[] = []
    await expect(session.runTurn(request, e => events.push(e))).rejects.toMatchObject({ code: 'LOCAL_AGENT_SIGNIN', status: 403 })
    expect(events).toEqual([])
    expect(methods()).toEqual(['thread/resume', 'turn/start'])
  })

  it('reports retry progress without resending and only uses a same-turn fallback for an empty failure', async () => {
    const { open, request, methods } = peer(`
      if (method === 'turn/start') {
        reply({turnId})
        notice('error',{turnId:'stale',willRetry:true,error:{message:'unauthorized'}})
        if (n <= 2) notice('error',{willRetry:true,error:{message:'HTTP 429: Bearer hidden'}})
        if (n === 1) done({status:'failed'})
        if (n === 2) done()
        if (n === 3) done({status:'failed'})
        if (n === 4) notice('error',{willRetry:false,error:{message:'Invalid credentials: Bearer hidden',codexErrorInfo:'unauthorized'}})
        if (n === 5) done({status:'failed', error:{message:'Overloaded',codexErrorInfo:'serverOverloaded'}})
      }
    `)
    const session = await open()
    const events: DriverEvent[] = []
    for (let i = 0; i < 5; i++)
      await session.runTurn(request, e => events.push(e))
    expect(events.filter(e => e.type === 'status')).toMatchObject([{ turnId: 'turn-1' }, { turnId: 'turn-2' }])
    expect(events.filter(e => e.type === 'error' || e.type === 'done')).toMatchObject([
      { code: 'LOCAL_AGENT_QUOTA', status: 429 },
      { type: 'done', stopReason: 'stop' },
      { code: 'LOCAL_AGENT_ERROR' },
      { code: 'LOCAL_AGENT_SIGNIN' },
      { code: 'LOCAL_AGENT_BUSY' },
    ])
    expect(JSON.stringify(events)).not.toContain('hidden')
    expect(methods().filter(m => m === 'turn/start')).toHaveLength(5)
  })

  it('steers on turn/started after an early tool even when the start reply and steer ACK arrive late', async () => {
    const { open, request, methods } = peer(`
      if (method === 'turn/start') {
        globalThis.startId = id
        notice('item/started', {item:{type:'commandExecution',id:'early',command:'run'}})
        notice('turn/started', {turn:{id:turnId}})
      }
      if (method === 'turn/steer') {
        send({id:globalThis.startId,result:{turnId}})
        done()
        if (params.expectedTurnId !== turnId || params.threadId !== threadId) return fail('wrong turn')
        reply({turnId})
      }
    `)
    const session = await open()
    let steer!: (result: Promise<boolean>) => void
    const delivery = new Promise<boolean>((resolve) => {
      steer = resolve
    })
    const run = session.runTurn(request, (event) => {
      if (event.type === 'tool' && event.phase === 'started')
        steer(session.steer!(request.blocks))
    })
    run.catch(() => {})
    await expect(delivery).resolves.toBe(true)
    await run
    expect(methods()).toEqual(['thread/resume', 'turn/start', 'turn/steer'])
  })

  it('does not send a waiting steer after cancellation or a terminal start snapshot', async () => {
    const { open, request, methods } = peer(`
      if (method === 'turn/start') {
        notice('item/started', {item:{type:'commandExecution',id:'early',command:'run'}})
        reply({turn:{id:turnId,status:n === 1 ? 'inProgress' : 'completed'}})
      }
      if (method === 'turn/interrupt') {
        reply({})
        done({status:'interrupted'})
      }
      if (method === 'turn/steer') reply({turnId})
    `)
    const session = await open()
    for (const cancel of [true, false]) {
      let delivery: Promise<boolean> | undefined
      await session.runTurn(request, (event) => {
        if (event.type === 'tool' && event.phase === 'started') {
          delivery = session.steer!(request.blocks)
          if (cancel)
            void session.cancel()
        }
      })
      await expect(delivery).resolves.toBe(false)
    }
    expect(methods()).toEqual(['thread/resume', 'turn/start', 'turn/interrupt', 'turn/start'])
  })

  it('rejects an unrelated steer ACK without authorizing a resend', async () => {
    const { open, request, methods } = peer(`
      if (method === 'turn/start') reply({turnId})
      if (method === 'turn/steer') {
        reply({turnId:'another-turn'})
        done()
      }
    `)
    const session = await open()
    let delivery: Promise<boolean> | undefined
    await session.runTurn(request, (event) => {
      if (event.type === 'accepted') {
        delivery = session.steer!(request.blocks)
        delivery.catch(() => {})
      }
    })
    await expect(delivery).rejects.toThrow(/different turn/)
    expect(methods()).toEqual(['thread/resume', 'turn/start', 'turn/steer'])
  })

  it('does not treat uncertain steering as a request to resend', async () => {
    const { open, request, methods } = peer(`
      if (method === 'turn/start') reply({turnId})
      if (method === 'turn/steer') {
        if (params.input[0].text === 'unsupported') return fail('not implemented', {}, -32601)
        fail('stream disconnected', {status:502})
        done()
      }
    `)
    const session = await open()
    let ready!: () => void
    const accepted = new Promise<void>((resolve) => {
      ready = resolve
    })
    const run = session.runTurn(request, (event) => {
      if (event.type === 'accepted')
        ready()
    })
    await Promise.race([accepted, run])
    await expect(session.steer!([{ type: 'text', text: 'unsupported' }])).resolves.toBe(false)
    await expect(session.steer!(request.blocks)).rejects.toMatchObject({ status: 502 })
    await run
    expect(methods()).toEqual(['thread/resume', 'turn/start', 'turn/steer', 'turn/steer'])
  })

  it('revokes an approval if cancellation wins before its RPC response', async () => {
    const { open, request, wire } = peer(`
      if (method === 'turn/start') {
        reply({turnId})
        send({id:91, method:'item/commandExecution/requestApproval',params:{threadId,turnId,command:'example'}})
      }
      if (method === 'turn/interrupt') reply({})
      if (id === 91) done({status:'interrupted'})
    `)
    const session = await open()
    await session.runTurn(request, (event) => {
      if (event.type === 'permission') {
        event.reply('accept')
        void session.cancel()
      }
    })
    expect(wire().find(msg => msg.result)?.result).toEqual({ decision: 'decline' })
  })

  it('closes a failed turn/start snapshot before processing subsequent approvals', async () => {
    const { open, request, wire } = peer(`
      if (method === 'turn/start') {
        reply({turn:{id:turnId,status:'failed',error:{message:'login required',status:401}}})
        send({id:99, method:'item/fileChange/requestApproval',params:{threadId,turnId}})
      }
      if (id === 99) done()
    `)
    const session = await open()
    const events: DriverEvent[] = []
    await session.runTurn(request, (event) => {
      events.push(event)
      if (event.type === 'permission')
        event.reply('accept')
    })
    await expect.poll(() => wire().find(msg => msg.result)?.result).toEqual({ decision: 'decline' })
    expect(events.filter(e => e.type !== 'accepted')).toMatchObject([{ type: 'error', code: 'LOCAL_AGENT_SIGNIN', status: 401 }])
  })
})
