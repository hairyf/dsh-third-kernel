// node --import tsx scripts/check-ds-bot.ts /path/to/DS-Bot/ds-bot
// Use a trusted upstream checkout. No copy, rewrite, CLI discovery or model calls.
import type { DriverEvent, DriverTurnRequest, KernelDriverSession } from '../src/host/drivers'
import type { KernelId } from '../src/shared/types'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { driverFor } from '../src/host/drivers'

assert(process.argv[2], 'Pass the ds-bot package directory, not the monorepo root.')
const root = realpathSync(resolve(process.argv[2], 'test/fixtures'))
const cwd = mkdtempSync(join(realpathSync(process.cwd()), '.ds-bot-fixtures-'))
const flags = { permissionMode: 'workspace-write', approvalPolicy: 'ask' } as const
const image = { type: 'image', mediaType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==' } as const
let passed = 0

function pass(kernel: KernelId, scenario: string): void {
  passed++
  process.stdout.write(`PASS ${kernel}: ${scenario}\n`)
}

async function turn(session: KernelDriverSession, prompt: string, options: Partial<DriverTurnRequest> = {}) {
  const events: DriverEvent[] = []
  const signal = AbortSignal.timeout(5000)
  await session.runTurn({ ...flags, cwd, signal, blocks: [{ type: 'text', text: prompt }], ...options }, (event) => {
    events.push(event)
    if (event.type === 'permission')
      event.reply(event.options.find(choice => choice.kind === 'reject_once')?.optionId ?? null)
    if (event.type === 'question')
      event.reply(null)
  })
  signal.throwIfAborted()
  const text = events.flatMap(item => item.type === 'text' ? [item.text] : []).join('')
  const errors = events.filter(item => item.type === 'error')
  const permissions = events.filter(item => item.type === 'permission')
  const tools = events.filter(item => item.type === 'tool')
  assert.equal(events.filter(item => item.type === 'accepted').length, 1, `${prompt}: accepted`)
  const shouldFail = prompt === 'result-success-is-error'
  assert.equal(errors.length, shouldFail ? 1 : 0, `${prompt}: ${errors[0]?.message ?? 'missing error'}`)
  assert.equal(events.filter(item => item.type === 'done').length, shouldFail ? 0 : 1, `${prompt}: done`)
  return { text, events, tools, permissions, errors }
}

async function check(session: KernelDriverSession) {
  const kernel = session.kernelId
  const plain = await turn(session, 'hello')
  assert.match(plain.text, /^ok: hello(?: effort=none)?$/)
  assert(plain.events.some(event => event.type === 'usage'), 'missing usage')
  if (kernel !== 'codex')
    assert(plain.events.some(event => event.type === 'thought' && event.text.includes('hello')), 'missing thought')
  assert(plain.tools.some(tool => tool.phase === 'started' && tool.kind === (kernel === 'codex' ? 'command' : 'read')), 'missing activity')
  pass(kernel, 'first turn, usage and activity')

  const follow = await turn(session, 'image', { blocks: [{ type: 'text', text: 'image' }, image] })
  assert.match(follow.text, /^ok: image.*image\/png/)
  assert(follow.text.includes(image.base64))
  assert.equal(follow.permissions.length, 0)
  pass(kernel, 'second turn with image')

  const prompt = { codex: 'amend-ask', claude: 'ask-claude-perm', agy: 'ask-permission' }[kernel]
  const refusal = await turn(session, prompt)
  assert.equal(refusal.permissions.length, 1, 'permission request count')
  assert.match(refusal.text, { codex: /^decision: "cancel"$/, claude: /"behavior":"deny"/, agy: /^denied$/ }[kernel])
  pass(kernel, 'explicit denial received by the child')

  const signal = AbortSignal.timeout(5000)
  const events: DriverEvent[] = []
  const stall = { agy: 'hang', codex: 'hold', claude: 'hang-tool-use' }[kernel]
  await session.runTurn({ ...flags, cwd, signal, blocks: [{ type: 'text', text: stall }] }, (event) => {
    events.push(event)
    if (event.type === 'accepted')
      session.cancel()
  })
  signal.throwIfAborted()
  assert.equal(events.filter(item => item.type === 'accepted').length, 1)
  assert(!events.some(event => event.type === 'text' || event.type === 'error'))
  assert.match((await turn(session, 'after')).text, /^ok: after(?: effort=none)?$/)
  pass(kernel, 'cancel, suppress late output and reuse session')

  if (kernel === 'codex') {
    const mcp = await turn(session, 'elicit github mcp_tool_call')
    assert.equal(mcp.permissions.length, 1)
    assert.equal(JSON.parse(mcp.text).action, 'decline')
    pass(kernel, 'foreign MCP approval denied (plugin policy)')
    const effort = await turn(session, 'depth', { reasoningEffort: 'high' })
    assert.equal(effort.text, 'ok: depth effort=high')
    pass(kernel, 'effort passed on turn/start')
    assert.equal(await session.compact?.(AbortSignal.timeout(5000)), true)
    assert.match((await turn(session, 'again')).text, /^ok: again/)
    pass(kernel, 'native compaction and next turn')
    // The fixture emits turn/completed for show-thread but leaves thread.turn
    // assigned; --folder-handoff refuses subsequent turns on that worker.
    const config = JSON.parse((await turn(session, 'show-thread')).text)
    assert.equal(config.model, 'gpt-5.1-codex')
    assert.equal(config.cwd, cwd)
    pass(kernel, 'thread configuration and model')
  }
  else if (kernel === 'agy') {
    const noReject = await turn(session, 'ask-permission no-reject')
    assert.equal(noReject.text, 'denied')
    pass(kernel, 'missing reject option does not grant')
    const meta = await turn(session, 'meta-tools')
    assert(!meta.tools.some(item => item.name === 'search_tool'))
    assert.equal(meta.tools.filter(item => item.failed && item.name === 'use_tool').length, 1)
    assert(meta.tools.some(item => item.name === 'scheduler_create' && item.phase === 'completed'))
    pass(kernel, 'hide successful discovery, show failure and real work')
    const state = await turn(session, 'show-state', { reasoningEffort: 'high' })
    assert.equal(state.text, `cwd: ${cwd}; effort: high`)
    pass(kernel, 'working directory and thought level')
  }
  else {
    const meta = await turn(session, 'meta-claude')
    assert.deepEqual(meta.tools.filter(tool => tool.phase === 'started').map(tool => tool.name), ['Read', 'Write'])
    pass(kernel, 'hide discovery without swallowing Read and Write')
    const overloaded = await turn(session, 'result-success-is-error')
    assert.equal(overloaded.errors.length, 1)
    assert.match(overloaded.errors[0]!.message, /529|overloaded/)
    pass(kernel, 'is_error overrides success subtype')
  }
}

async function run(kernel: KernelId) {
  const fixture = realpathSync(join(root, `fake-${kernel === 'agy' ? 'acp' : kernel}.mjs`))
  const driver = driverFor(kernel)
  const executable = {
    file: process.execPath,
    prefixArgs: [fixture, ...{ agy: ['--agy-modes', '--thought-levels'], claude: [], codex: ['--folder-handoff'] }[kernel]],
    displayPath: fixture,
    env: { SystemRoot: process.env.SystemRoot, HOME: cwd, USERPROFILE: cwd },
  }
  const open = { ...flags, cwd, ...(kernel === 'codex' ? { model: 'gpt-5.1-codex' } : {}) }
  const session = await driver.openSession(executable, { ...open, signal: AbortSignal.timeout(5000) })
  try {
    await check(session)
  }
  finally {
    await session.close()
  }
  const resume = { ...open, resumeOnly: true, resumeId: session.id }
  // Claude's fixture always changes the ID even on --resume, so for that
  // driver it exercises only the refusal case below.
  if (kernel !== 'claude') {
    const restored = await driver.openSession(executable, { ...resume, signal: AbortSignal.timeout(5000) })
    try {
      assert.equal(restored.id, session.id)
      assert.equal(restored.resumed, true)
      assert.match((await turn(restored, 'restored')).text, /^ok: restored/)
      pass(kernel, 'resume saved ID in a new worker')
    }
    finally {
      await restored.close()
    }
  }
  const failed = kernel === 'claude' ? executable : { ...executable, prefixArgs: [...executable.prefixArgs, kernel === 'codex' ? '--fail-resume' : '--fail-load'] }
  await assert.rejects(async () => {
    const unexpected = await driver.openSession(failed, { ...resume, signal: AbortSignal.timeout(5000) })
    await unexpected.close()
  }, { code: 'LOCAL_AGENT_SESSION_LOST' })
  pass(kernel, 'maintenance refuses replacement after resume failure')
}

// A broken transport must not hang CI even if it ignores its abort signal.
const deadline = setTimeout(() => {
  process.stderr.write('DS Bot fixture deadline exceeded\n')
  process.exit(1)
}, 45000)
try {
  const results = await Promise.allSettled((['codex', 'claude', 'agy'] as const).map(async (kernel) => {
    try {
      await run(kernel)
    }
    catch (error) {
      process.stderr.write(`FAIL ${kernel}: ${error instanceof Error ? error.stack : String(error)}\n`)
      throw error
    }
  }))
  const failed = results.filter(result => result.status === 'rejected').length
  process.stdout.write(`${passed} checks passed; ${failed} of 3 fixture suites failed.\n`)
  if (failed)
    process.exitCode = 1
}
finally {
  // Don't keep a healthy process alive. If a worker leaks, still enforce the deadline.
  deadline.unref()
  assert.equal(realpathSync(cwd), cwd)
  rmdirSync(cwd)
}
