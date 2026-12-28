import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelDiscovery } from '../src/host/discovery'
import { providerFromKernelId } from '../src/shared/constants'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-adp-'))
  tempDirs.push(dir)
  return dir
}

function writeAgyPermissionStub(dir: string): string {
  const stub = join(dir, 'stub-agy-perm.mjs')
  writeFileSync(stub, `
    import readline from 'node:readline'
    const args = process.argv.slice(2)
    if (args[0] === '--version') { console.log('1.5.31'); process.exit(0) }
    if (args[0] === 'login' && args[1] === '--status') { console.log('ok'); process.exit(0) }
    const rl = readline.createInterface({ input: process.stdin })
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    let pending = null
    rl.on('line', (line) => {
      const msg = JSON.parse(line)
      if (pending && msg.id === pending.id) {
        pending.resolve(msg.result)
        pending = null
        return
      }
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (msg.method === 'session/new') {
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's2', configOptions: [] } })
      } else if (msg.method === 'session/set_mode' || msg.method === 'session/set_model') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} })
      } else if (msg.method === 'session/prompt') {
        send({ jsonrpc: '2.0', id: 77, method: 'session/request_permission', params: { sessionId: 's2', toolCall: { title: 'Delete file' }, options: [{ optionId: 'allow_1', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny_1', name: 'Deny', kind: 'reject_once' }] } })
        pending = {
          id: 77,
          resolve: (perm) => {
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's2', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'perm=' + perm.outcome.optionId } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          },
        }
      }
    })
  `)
  return stub
}

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

async function collectChunks(iter: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of iter)
    out.push(chunk)
  return out
}

describe('localKernelAdapter (native DSH LlmAdapter)', () => {
  it('lists default + discovered models and resolves reasoning efforts', async () => {
    const discovery = new KernelDiscovery({ resolveExecutable: async () => undefined })
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: id => id === 'agy'
        ? [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1_000_000, reasoningEfforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultReasoningEffort: 'high' }]
        : [],
      probeModels: async () => [],
      resolveCwd: () => process.cwd(),
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
    })

    const provider = providerFromKernelId('agy')
    expect(adapter.providerInfo(provider)).toEqual({ id: provider, name: 'Antigravity' })
    const models = await adapter.listModels(provider)
    expect(models.map(m => m.id)).toEqual(['default', 'gemini-4-neon'])
    expect(models[0].name).toBe('Antigravity Default')
    expect((await adapter.resolveModel(provider, 'default')).name).toBe('Antigravity Default')

    const resolved = await adapter.resolveModel(provider, 'gemini-4-neon')
    // agy's Gemini executor checkpoints at 512,000 even when metadata says 1M.
    expect(resolved.context?.contextWindow).toBe(512_000)
    expect(resolved.reasoning?.efforts.map(e => e.id)).toEqual(['low', 'high'])
    expect(resolved.reasoning?.defaultEffort).toBe('high')
    await adapter.dispose()
  })

  it('handles session-title and compaction locally without spawning CLI', async () => {
    const discovery = new KernelDiscovery({ resolveExecutable: async () => undefined })
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => process.cwd(),
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
    })

    const titleChunks = await collectChunks(adapter.stream({
      provider: providerFromKernelId('codex'),
      model: 'default',
      purpose: 'session-title' as never,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Generate the session title from this JSON array of human messages: ["Refactor local kernel plugin"]' }] }],
    } as unknown as GenerateOptions))
    expect(titleChunks.some(c => c.type === 'text-delta' && c.text === 'Refactor local kernel plugin')).toBe(true)
    expect(titleChunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })

    const compactChunks = await collectChunks(adapter.stream({
      provider: providerFromKernelId('codex'),
      model: 'default',
      purpose: 'compaction' as never,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Fix the 404 bug' }] }],
    } as unknown as GenerateOptions))
    expect(compactChunks.some(c => c.type === 'text-delta' && c.text.includes('Fix the 404 bug'))).toBe(true)
    await adapter.dispose()
  })

  it('streams stub agy ACP turns and replays prior DSH history on fresh CLI session', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-agy-adp.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('1.5.31'); process.exit(0) }
      if (args[0] === 'login' && args[1] === '--status') { console.log('ok'); process.exit(0) }
      const rl = readline.createInterface({ input: process.stdin })
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
        } else if (msg.method === 'session/new') {
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [] } })
        } else if (msg.method === 'session/set_mode' || msg.method === 'session/set_model') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
        } else if (msg.method === 'session/prompt') {
          const text = msg.params.prompt[0].text
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ECHO:' + text } } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        }
      })
    `)

    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'agy'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
    })

    const chunks = await collectChunks(adapter.stream({
      provider: providerFromKernelId('agy'),
      model: 'default',
      sessionId: 'sess_1' as never,
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'earlier question' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }] },
        { role: 'user', content: [{ type: 'text', text: 'follow up' }] },
        { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'Current time: 2026-12-15' }] },
        { role: 'user', source: { kind: 'model-selection' }, content: [{ type: 'text', text: 'Model switched' }] },
      ],
    } as unknown as GenerateOptions))

    const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    expect(text).toContain('earlier question')
    expect(text).toContain('follow up')
    // Fresh replay carries non-DSH-only context/memory snapshots the way
    // DS Bot's renderReplay does; only DSH-internal skill catalogs are dropped.
    expect(text).toContain('Current time: 2026-12-15')
    expect(text).toContain('Model switched')
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    await adapter.dispose()
  })

  it('blocks a cached agy connection after external logout and starts fresh after sign-in', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'agy.mjs')
    const state = join(dir, 'state')
    const log = join(dir, 'calls')
    writeFileSync(state, 'ok')
    writeFileSync(stub, `
      import { appendFileSync, readFileSync } from 'node:fs'
      import readline from 'node:readline'
      const [state, log, ...args] = process.argv.slice(2)
      if (args[0] === '--version') { console.log('1.5.31'); process.exit(0) }
      if (args.join(' ') === 'login --status') {
        const auth = readFileSync(state, 'utf8')
        if (auth === 'ok') { console.log('Signed in'); process.exit(0) }
        if (auth === 'out') console.error('Error: not signed in. Run agy login to sign in.')
        if (auth === 'busy') console.error('Error: temporarily unavailable')
        if (auth === 'network') console.error('Error: could not verify saved credentials: Post "https://oauth2.googleapis.com/token": EOF')
        process.exit(1)
      }
      readline.createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line)
        appendFileSync(log, method + '\\n')
        const result = { protocolVersion: 1, sessionId: 's1', stopReason: 'end_turn' }
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async () => ({ file: process.execPath, prefixArgs: [stub, state, log], displayPath: stub }) })
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
    })
    const send = () => collectChunks(adapter.stream({
      provider: providerFromKernelId('agy'),
      model: 'default',
      sessionId: 'same-session',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    } as unknown as GenerateOptions))
    try {
      await send()
      for (const status of ['busy', 'empty']) {
        writeFileSync(state, status)
        await expect(send()).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
        expect((await discovery.detectOne('agy')).auth).toBe('unknown')
      }
      writeFileSync(state, 'network')
      await expect(send()).rejects.toMatchObject({ code: 'TRANSPORT', message: expect.stringContaining('无需重新登录') })
      expect(await discovery.detectOne('agy')).toMatchObject({ auth: 'unknown', authError: 'network' })
      writeFileSync(state, 'ok')
      await send()
      expect(readFileSync(log, 'utf8').split('\n').filter(method => method === 'session/new')).toHaveLength(1)
      writeFileSync(state, 'out')
      await expect(send()).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL', message: expect.stringContaining('Antigravity 未登录') })
      expect((await discovery.detectOne('agy')).auth).toBe('missing')
      writeFileSync(state, 'ok')
      await send()
      const calls = readFileSync(log, 'utf8').split('\n')
      expect(calls.filter(method => method === 'session/new')).toHaveLength(2)
      expect(calls.filter(method => method === 'session/prompt')).toHaveLength(3)
    }
    finally {
      await adapter.dispose()
    }
  })

  it('omits invalid defaultReasoningEffort and honors requestApproval decline', async () => {
    const dir = makeTempDir()
    const stub = writeAgyPermissionStub(dir)

    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'agy'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [{
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        reasoningEfforts: [{ id: 'low', name: 'Low' }],
        defaultReasoningEffort: 'nonexistent',
      }],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      requestApproval: async () => 'rejected',
    })

    const resolved = await adapter.resolveModel(providerFromKernelId('agy'), 'gemini-4-neon')
    expect(resolved.reasoning?.defaultEffort).toBeUndefined()

    const chunks = await collectChunks(adapter.stream({
      provider: providerFromKernelId('agy'),
      model: 'default',
      sessionId: 'sess_perm' as never,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'delete it' }] }],
    } as unknown as GenerateOptions))

    const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    expect(text).toContain('▸ Declined by user: Delete file')
    expect(text).toContain('perm=deny_1')
    expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Declined by user'))).toBe(false)
    await adapter.dispose()
  })

  it('auto-declines permission requests under approval policy never without consulting DSH approval', async () => {
    const dir = makeTempDir()
    const stub = writeAgyPermissionStub(dir)
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'agy'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    let approvalCalls = 0
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'never',
      requestApproval: async () => {
        approvalCalls++
        return 'allowed-once'
      },
    })

    try {
      const chunks = await collectChunks(adapter.stream({
        provider: providerFromKernelId('agy'),
        model: 'default',
        sessionId: 'sess_never' as never,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'delete it' }] }],
      } as unknown as GenerateOptions))

      const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
      expect(text).toContain('▸ Blocked by approval policy (never): Delete file')
      expect(text).toContain('perm=deny_1')
      expect(approvalCalls).toBe(0)
      expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Blocked by approval policy (never)'))).toBe(false)
    }
    finally {
      await adapter.dispose()
    }
  })

  it('re-reads approval policy when a permission request arrives mid-turn', async () => {
    const dir = makeTempDir()
    const stub = writeAgyPermissionStub(dir)
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'agy'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    let policyReads = 0
    let approvalCalls = 0
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      // The turn starts under ask; the user switches to never before the
      // permission event arrives, so the live read must win over the cache.
      resolveApprovalPolicy: () => {
        policyReads++
        return policyReads === 1 ? 'ask' : 'never'
      },
      requestApproval: async () => {
        approvalCalls++
        return 'allowed-once'
      },
    })

    try {
      const chunks = await collectChunks(adapter.stream({
        provider: providerFromKernelId('agy'),
        model: 'default',
        sessionId: 'sess_switch' as never,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'delete it' }] }],
      } as unknown as GenerateOptions))

      const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
      expect(text).toContain('▸ Blocked by approval policy (never): Delete file')
      expect(text).toContain('perm=deny_1')
      expect(approvalCalls).toBe(0)
      expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Blocked by approval policy (never)'))).toBe(false)
    }
    finally {
      await adapter.dispose()
    }
  })

  it('shows distinct messages for rejected, cancelled, unavailable, and failed approvals', async () => {
    const dir = makeTempDir()
    const stub = writeAgyPermissionStub(dir)
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'agy'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    let outcome: ApprovalOutcome | Error = 'rejected'
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      requestApproval: async () => {
        if (outcome instanceof Error)
          throw outcome
        return outcome
      },
    })
    const run = (): Promise<StreamChunk[]> => collectChunks(adapter.stream({
      provider: providerFromKernelId('agy'),
      model: 'default',
      sessionId: 'sess_outcomes' as never,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'delete it' }] }],
    } as unknown as GenerateOptions))

    try {
      let chunks = await run()
      expect(chunks.some(c => c.type === 'text-delta' && c.text.includes('Declined by user'))).toBe(true)

      outcome = 'cancelled'
      chunks = await run()
      expect(chunks.some(c => c.type === 'text-delta' && c.text.includes('Approval cancelled'))).toBe(true)

      outcome = 'unavailable'
      chunks = await run()
      expect(chunks.some(c => c.type === 'text-delta' && c.text.includes('Approval service unavailable'))).toBe(true)

      outcome = new Error('approval backend exploded')
      chunks = await run()
      const activity = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
      expect(activity).toContain('Approval request failed')
      expect(activity).toContain('approval backend exploded')
    }
    finally {
      await adapter.dispose()
    }
  })
})
