import type { DriverEvent, DriverOpenOptions, DriverTurnRequest, KernelDriverSession } from '../src/host/drivers/types'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeDriver } from '../src/host/drivers/claude'
import { envForExecutable } from '../src/host/utils/process'

const sessions: KernelDriverSession[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(sessions.splice(0).map(session => session.close()))
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function fixture(handler: string, setup = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-tk-claude-'))
  dirs.push(cwd)
  const path = join(cwd, 'cli.mjs')
  const log = join(cwd, 'trace.log')
  writeFileSync(path, `
    import readline from 'node:readline'
    import { appendFileSync } from 'node:fs'
    const trace = value => appendFileSync('trace.log', value + '\\n')
    const args = process.argv.slice(2)
    const arg = key => args.includes(key) ? args[args.indexOf(key) + 1] : undefined
    const send = o => process.stdout.write(JSON.stringify(o) + '\\n')
    const done = (extra = {}) => send({ type: 'result', subtype: 'success', ...extra })
    const ask = (id, name, input) => send({type: 'control_request', request_id: id, request: {subtype: 'can_use_tool', tool_name: name, input}})
    const text = value => send({type: 'assistant', message: {content: [{type:'text',text:value}]}})
    ${setup}
    readline.createInterface({input:process.stdin}).on('line', line => {
      const msg = JSON.parse(line)
      const sub = msg.request?.subtype
      const reply = (response = {}) => send({type:'control_response', response:{subtype:'success', request_id:msg.request_id, response}})
      ${handler}
      if (sub) reply()
    })
  `)
  const executable = { file: process.execPath, displayPath: path, prefixArgs: [path] }
  const abort = new AbortController()
  const request: DriverTurnRequest = {
    cwd,
    permissionMode: 'workspace-write',
    approvalPolicy: 'ask',
    signal: abort.signal,
    blocks: [{ type: 'text', text: 'go' }],
  }
  const trace = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  const open = async (options: Partial<DriverOpenOptions> & { cancelAckTimeoutMs?: number, resultGraceMs?: number, resultFallbackMs?: number } = {}, env?: NodeJS.ProcessEnv) => {
    const session = await claudeDriver.openSession({ ...executable, env }, { ...request, ...options })
    sessions.push(session)
    return session
  }
  return { abort, executable, open, request, trace }
}

describe('claude Code stream-json protocol', () => {
  it('passes the workspace edit mode and revalidates the previous mode after a mismatched acknowledgement', async () => {
    const { open, request, trace } = fixture(`
      if (sub === 'set_permission_mode') {
        trace(msg.request.mode)
        return reply({ permissionMode: msg.request.mode === 'plan' ? 'bypassPermissions' : msg.request.mode })
      }
      if (msg.type === 'user') { trace('prompt'); done() }
    `, `trace(arg('--permission-mode'))`)
    const session = await open()
    await expect(session.runTurn({ ...request, permissionMode: 'read-only' }, () => {})).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODE' })
    await session.runTurn(request, () => {})
    await session.runTurn({ ...request, permissionMode: 'full-access', approvalPolicy: 'never' }, () => {})
    expect(trace()).toEqual(['acceptEdits', 'plan', 'acceptEdits', 'prompt', 'bypassPermissions', 'prompt'])
  })

  it('uses confirmed cwd, preserves long permission evidence and ignores revoked or duplicate answers', async () => {
    const { request, open, trace } = fixture(`
      if (msg.type === 'user') {
        ask('old', 'Read', {})
        send({ type: 'control_cancel_request', request_id: 'old' })
        send({ type: 'system', subtype: 'init', session_id: 'saved', cwd: process.cwd() })
        ask('command', 'Bash', {command: 'x'.repeat(300) + '-end'})
      }
      if (msg.type === 'control_response') {
        const {request_id:id, response} = msg.response
        trace(id + ':' + response.behavior)
        if (id === 'command') ask('next', 'Read', {file_path:'relative.txt'})
        if (id === 'next') done()
      }
    `)
    const session = await open({ resumeId: 'saved' })
    const permissions: Extract<DriverEvent, { type: 'permission' }>[] = []
    await session.runTurn(request, (event) => {
      if (event.type !== 'permission')
        return
      permissions.push(event)
      if (event.id === 'command') {
        permissions[0].reply('allow')
        event.reply('allow')
        event.reply('deny')
      }
      if (event.id === 'next')
        event.reply(null)
    })
    expect(permissions.map(p => p.changes)).toEqual([false, true, false])
    expect(permissions.map(p => JSON.parse(p.detail!).cwd)).toEqual([undefined, request.cwd, undefined])
    expect(JSON.parse(permissions[1].detail!).input.command).toBe(`${'x'.repeat(300)}-end`)
    expect(trace()).toEqual(['command:allow', 'next:deny'])
  })

  it('reconnects only the failed configured MCP once, bypasses loopback proxies and redirects AskUserQuestion', async () => {
    const { open, request, trace } = fixture(`
      if (msg.type === 'user') {
        for (const status of ['pending', 'failed', 'failed'])
          send({ type: 'system', subtype: 'init', mcp_servers: [{ name:'bridge',status }] })
        ask('q', 'AskUserQuestion', {})
      }
      if (sub === 'mcp_reconnect') trace('reconnect:' + msg.request.serverName)
      if (msg.type === 'control_response') {
        trace(msg.response.response.behavior + ':' + msg.response.response.message)
        done()
      }
    `, `trace(process.env.NO_PROXY); trace(arg('--allowedTools'))`)
    const env = envForExecutable(process.execPath)
    delete env.no_proxy
    env.NO_PROXY = 'local.example'
    const session = await open({ mcp: { name: 'bridge', url: 'http://127.0.0.1:5000', bridgePath: '', token: 'fixture' } }, env)
    const events: DriverEvent[] = []
    await session.runTurn(request, e => events.push(e))
    expect(events.some(e => e.type === 'permission')).toBe(false)
    const [proxy, ...rest] = trace()
    expect(proxy.split(',')).toEqual(expect.arrayContaining(['local.example', '127.0.0.1', 'localhost']))
    expect(rest).toEqual(['mcp__bridge', 'reconnect:bridge', expect.stringMatching(/^deny:.*mcp__bridge__ask_user_question/)])
  })

  it('uses only advertised alias links for catalog and runtime windows, even after a live switch', async () => {
    const { open, executable, request, trace } = fixture(`
      if (sub === 'initialize') return reply({models:[
        {value:'fable', resolvedModel:'claude-fable-5-2'},
        {value:'claude-fable-5-2', contextWindow:200000},
        {value:'claude-fable-5-1'},
        {value:'other', resolvedModel:'claude-other', contextWindow:900000}
      ]})
      if (sub === 'set_model') {
        trace(msg.request.model)
        return reply({model:'claude-fable-5-2'})
      }
      if (msg.type === 'user') {
        if (!i++) send({type:'system',subtype:'init',model:'other'})
        done({modelUsage:{'claude-other':{contextWindow:900000}, 'claude-fable-5-2':{contextWindow:200000}}})
      }
    `, 'let i = 0')
    const models = await claudeDriver.listModels(executable, request)
    expect(models.map(m => m.contextWindow)).toEqual([200000, 200000, undefined, 900000])
    expect(trace()).toEqual([])
    const session = await open()
    const events: DriverEvent[] = []
    await session.runTurn(request, e => events.push(e))
    await session.runTurn({ ...request, model: 'fable' }, e => events.push(e))
    await expect(session.runTurn({ ...request, model: 'other' }, () => {})).rejects.toMatchObject({ code: 'LOCAL_AGENT_MODEL' })
    await session.runTurn({ ...request, model: 'fable' }, e => events.push(e))
    expect(events.filter(e => e.type === 'context').map(e => e.size)).toEqual([900000, 200000, 200000])
    expect(trace()).toEqual(['fable', 'other', 'fable'])
  })

  it('does not silently drop a saved conversation on unrelated startup failures', async () => {
    const { open, trace } = fixture('', `
      trace(arg('--resume') || 'fresh')
      if (arg('--resume')) { console.error('login required'); process.exit(1) }
    `)
    await expect(open({ resumeId: 'saved' })).rejects.toThrow(/login required/)
    expect(trace()).toEqual(['saved'])
  })

  it('retries an unsupported fork as fresh without borrowing its parent ID', async () => {
    const { open, trace } = fixture('', `
      trace(arg('--resume') || 'fresh')
      if (args.includes('--fork-session')) { console.error('unknown option --fork-session'); process.exit(1) }
    `)
    const session = await open({ forkFromId: 'parent' })
    expect(session.id).not.toBe('parent')
    expect(session).toMatchObject({ forked: false, resumed: false, idConfirmed: false })
    expect(trace()).toEqual(['parent', 'fresh'])
  })

  it.each(['list', 'open'])('aborting a hanging %s closes the CLI without retrying', async (operation) => {
    const { open, request, abort, trace, executable } = fixture(`
      if (sub === 'initialize') { trace('initializing'); return }
    `)
    const started = operation === 'list' ? claudeDriver.listModels(executable, request) : open({ resumeId: 'saved' })
    await vi.waitFor(() => expect(trace()).toEqual(['initializing']), { timeout: 3000 })
    abort.abort(new Error('stop now'))
    await expect(started).rejects.toThrow('stop now')
    expect(trace()).toEqual(['initializing'])
  })

  it('settles a wedged turn on close and removes long prompts, without accepting another prompt', async () => {
    const { request, open, trace } = fixture(`if (msg.type === 'user') trace('prompt')`, `trace(arg('--append-system-prompt-file'))`)
    const session = await open({ systemPrompt: 'S'.repeat(65_000) })
    const [file] = trace()
    expect(existsSync(file)).toBe(true)
    const running = session.runTurn(request, () => {})
    await expect(session.runTurn(request, () => {})).rejects.toThrow(/already/)
    expect(await session.compact?.(request.signal)).toBe(false)
    const rejected = expect(running).rejects.toMatchObject({ code: 'LOCAL_AGENT_EXIT' })
    await Promise.all([session.close(), rejected])
    expect(existsSync(file)).toBe(false)
  })

  it('interrupts and denies the pending approval once, retiring a process that only acknowledges interrupt', async () => {
    const { open, request, trace, abort } = fixture(`
      if (msg.type === 'user') ask('cmd', 'Bash', {command:'id'})
      if (msg.type === 'control_response') trace(msg.response.response.behavior)
      if (sub === 'interrupt') trace('interrupt')
    `)
    const session = await open({ cancelAckTimeoutMs: 250 })
    await session.runTurn(request, (event) => {
      if (event.type === 'permission') {
        abort.abort()
        session.cancel()
        event.reply('allow')
      }
    })
    expect(trace()).toEqual(['deny', 'interrupt'])
    expect(session.dead).toBe(true)
  })

  it('drains every interrupted steer result before the next turn, ignoring stale output', async () => {
    const { open, request, trace } = fixture(`
      if (msg.type === 'user' && ++i === 3) { text('new'); done() }
      if (sub === 'interrupt') {
        done()
        send({type:'system',subtype:'status',status:'compacting'})
        send({type:'system',subtype:'compact_boundary'})
        setTimeout(() => { trace('last'); text('late'); done() }, 50)
      }
    `, 'let i = 0')
    const session = await open()
    const events: DriverEvent[] = []
    const first = session.runTurn(request, e => events.push(e))
    expect(await session.steer?.(request.blocks)).toBe(true)
    session.cancel()
    expect(await session.steer?.(request.blocks)).toBe(false)
    await first
    expect(trace()).toEqual(['last'])
    expect(session.dead).toBe(false)
    expect(events.map(e => e.type)).toEqual(['accepted'])
    await session.runTurn(request, e => events.push(e))
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['new'])
    expect(events.filter(e => e.type === 'done')).toHaveLength(1)
  })

  it('does not reopen a completed tool on a repeated snapshot and accepts a native steer', async () => {
    const { open, request, trace } = fixture(`
      if (msg.type === 'user') {
        const prompt = msg.message.content[0].text
        trace(prompt)
        if (prompt === 'go') {
          const snapshot = {type:'assistant',message:{id:'m',content:[{type:'tool_use',id:'t',name:'Read'}]}}
          send(snapshot)
          send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t',content:'read'}]}})
          send(snapshot)
          text('ready')
        }
        done()
      }
    `)
    const session = await open()
    const attempts: Promise<boolean>[] = []
    const phases: string[] = []
    await session.runTurn(request, (event) => {
      if (event.type === 'tool') {
        phases.push(event.phase)
        if (event.phase === 'started')
          attempts.push(session.steer!([{ type: 'text', text: 'blocked' }]))
      }
      if (event.type === 'text')
        attempts.push(session.steer!([{ type: 'text', text: 'follow-up' }]))
    })
    expect(phases).toEqual(['started', 'completed'])
    expect(await Promise.all(attempts)).toEqual([false, true])
    expect(trace()).toEqual(['go', 'follow-up'])
  })

  it.each(['result', 'fallback'])('rejects reentrant steer from final usage on %s', async (ending) => {
    const { request, open } = fixture(`
      if (msg.type === 'user') {
        const usage = {input_tokens:5,output_tokens:1}
        send({type:'assistant',message:{usage,stop_reason:'end_turn',content:[{type:'text',text:'ok'}]}})
        if ('${ending}' === 'result') done({usage})
      }
    `)
    const session = await open({ resultGraceMs: 50 })
    let attempt: Promise<boolean> | undefined
    const events: DriverEvent[] = []
    await session.runTurn(request, (event) => {
      events.push(event)
      if (event.type === 'usage')
        attempt ??= session.steer!(request.blocks)
    })
    expect(await attempt).toBe(false)
    expect(events.filter(e => e.type === 'done')).toHaveLength(1)
    expect(session.dead).toBe(ending === 'fallback')
  })

  it('rejects steer on a failed result with a second prompt outstanding and retires the child', async () => {
    const { request, open } = fixture(`
      if (msg.type === 'user' && ++i === 2) {
        done({is_error:true,result:'failed'})
        text('stale')
        done()
      }
    `, 'let i = 0')
    const session = await open()
    const events: DriverEvent[] = []
    let attempt: Promise<boolean> | undefined
    const running = session.runTurn(request, (event) => {
      events.push(event)
      if (event.type === 'error')
        attempt = session.steer!(request.blocks)
    })
    expect(await session.steer!(request.blocks)).toBe(true)
    await running
    expect(await attempt).toBe(false)
    expect(events.map(e => e.type)).toEqual(['accepted', 'error'])
    expect(session.dead).toBe(true)
  })

  it('resets an earlier nonterminal stop reason when the next assistant message omits it', async () => {
    const { request, open } = fixture(`
      if (msg.type === 'user') {
        send({type:'assistant',message:{id:'a',stop_reason:'max_tokens',content:[{type:'text',text:'one'}]}})
        setTimeout(() => send({type:'assistant',message:{id:'b',content:[{type:'text',text:'two'}]}}), 80)
      }
    `)
    const session = await open({ resultFallbackMs: 40, resultGraceMs: 40 })
    const events: DriverEvent[] = []
    await session.runTurn(request, e => events.push(e))
    expect(events.filter(e => e.type === 'text').map(e => e.text)).toEqual(['one', 'two'])
    expect(events.at(-1)?.type).toBe('done')
    expect(session.dead).toBe(true)
  })
})
