import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelDiscovery } from '../src/host/discovery'
import { KernelSessionStore } from '../src/host/session-store'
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

function writeCodexImageStub(dir: string, fileName: string): string {
  const stub = join(dir, fileName)
  writeFileSync(stub, `
    import readline from 'node:readline'
    const args = process.argv.slice(2)
    if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0) }
    if (args[0] === 'login' && args[1] === 'status') process.exit(0)
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
      } else if (msg.method === 'thread/start') {
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_img' } } })
      } else if (msg.method === 'turn/start') {
        send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_img' } } })
        send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: JSON.stringify(msg.params.input) } })
        send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'turn_img', status: 'completed' } } })
      }
    })
  `)
  return stub
}

function parseCodexInput(chunks: readonly StreamChunk[]): Array<Record<string, unknown>> {
  const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
  return JSON.parse(text) as Array<Record<string, unknown>>
}

function writeCodexSessionStub(dir: string, fileName: string): { stub: string, log: string } {
  const stub = join(dir, fileName)
  const log = join(dir, `${fileName}.log`)
  writeFileSync(stub, `
    import { appendFileSync } from 'node:fs'
    import readline from 'node:readline'
    const args = process.argv.slice(2)
    if (args.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0) }
    if (args.includes('login') && args.includes('status')) process.exit(0)
    const [log, failResume] = args
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    let turnSeq = 0
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
      } else if (msg.method === 'thread/start') {
        appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_persist_' + Date.now() } } })
      } else if (msg.method === 'thread/resume') {
        appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
        if (failResume === 'fail') send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'resume unsupported' } })
        else send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: msg.params.threadId } } })
      } else if (msg.method === 'thread/fork') {
        appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_fork_' + Date.now() } } })
      } else if (msg.method === 'turn/start') {
        appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
        const turnId = 'turn_' + (++turnSeq)
        send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } })
        send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'ok_' + turnSeq } })
        send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } })
      }
    })
  `)
  return { stub, log }
}

function writeCodexMcpStub(dir: string, fileName: string): string {
  const stub = join(dir, fileName)
  writeFileSync(stub, `
    import readline from 'node:readline'
    const args = process.argv.slice(2)
    if (args.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0) }
    if (args.includes('login') && args.includes('status')) process.exit(0)
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    const readSse = async (response) => {
      const text = await response.text()
      const lines = text.split(/\\r?\\n/).filter(line => line.startsWith('data:'))
      const last = lines.at(-1)
      return last ? JSON.parse(last.slice(5).trim()) : undefined
    }
    const mcpRequest = async (mcp, body) => {
      const response = await fetch(mcp.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + mcp.token },
        body: JSON.stringify(body),
      })
      const type = response.headers.get('content-type') || ''
      return type.includes('text/event-stream') ? await readSse(response) : await response.json()
    }
    let mcp
    let called = false
    let turnSeq = 0
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
      } else if (msg.method === 'thread/start') {
        const servers = msg.params?.config?.mcp_servers || {}
        const entry = Object.values(servers)[0]
        if (entry) mcp = { url: entry.env.THIRD_KERNEL_MCP_URL, token: entry.env.THIRD_KERNEL_MCP_TOKEN }
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_mcp' } } })
      } else if (msg.method === 'turn/start') {
        const turnId = 'turn_' + (++turnSeq)
        send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } })
        if (!mcp) {
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'no-mcp' } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } })
          return
        }
        if (!called) {
          called = true
          ;(async () => {
            const listed = await mcpRequest(mcp, { jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} })
            const names = (listed?.result?.tools || []).map(tool => tool.name).join(',')
            const calledTool = await mcpRequest(mcp, {
              jsonrpc: '2.0',
              id: 11,
              method: 'tools/call',
              params: { name: 'ask_user_question', arguments: { question: 'Pick one?' } },
            })
            const answer = calledTool?.result?.content?.[0]?.text || 'no-result'
            send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'names=' + names + ';answer=' + answer } })
            send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } })
          })().catch((error) => {
            send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'failed', error: { message: String(error) } } } })
          })
        }
      }
    })
  `)
  return stub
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
    expect(models[0].inputModalities).toEqual(['text', 'image'])
    expect((await adapter.resolveModel(provider, 'default')).name).toBe('Antigravity Default')

    const resolved = await adapter.resolveModel(provider, 'gemini-4-neon')
    expect(resolved.inputModalities).toEqual(['text', 'image'])
    expect(resolved.context?.contextWindow).toBe(1_000_000)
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

  it('respects model-declared text-only input modalities', async () => {
    const discovery = new KernelDiscovery({ resolveExecutable: async () => undefined })
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: id => id === 'agy' ? [{ id: 'text-only', name: 'Text Only', inputModalities: ['text'] }] : [],
      probeModels: async () => [],
      resolveCwd: () => process.cwd(),
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
    })
    const provider = providerFromKernelId('agy')
    const models = await adapter.listModels(provider)
    expect(models.find(model => model.id === 'text-only')?.inputModalities).toEqual(['text'])
    expect((await adapter.resolveModel(provider, 'default')).inputModalities).toEqual(['text'])
    await adapter.dispose()
  })

  it('passes codex user images through the adapter and advertises image input', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-codex-images.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === 'status') process.exit(0)
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
        } else if (msg.method === 'thread/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_img' } } })
        } else if (msg.method === 'turn/start') {
          send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_img' } } })
          send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: JSON.stringify(msg.params.input) } })
          send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'turn_img', status: 'completed' } } })
        }
      })
    `)
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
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
      readImage: async (ref) => {
        if (ref.attachmentId === 'sha256:bad')
          throw new Error('image missing')
        return { mediaType: ref.mediaType, data: new Uint8Array([1, 2, 3]) }
      },
    })
    const provider = providerFromKernelId('codex')
    const png = { type: 'image', attachment: { attachmentId: 'sha256:img', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }
    const jpg = { type: 'image', attachment: { attachmentId: 'sha256:jpg', mediaType: 'image/jpeg', bytes: 3, width: 1, height: 1 } }
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'describe this' }, png] }]
    try {
      expect((await adapter.listModels(provider))[0].inputModalities).toEqual(['text', 'image'])
      expect((await adapter.resolveModel(provider, 'default')).inputModalities).toEqual(['text', 'image'])
      const first = await collectChunks(adapter.stream({
        provider,
        model: 'default',
        sessionId: 'img-session',
        messages,
      } as unknown as GenerateOptions))
      const firstText = first.filter(c => c.type === 'text-delta').map(c => c.text).join('')
      expect(firstText).toContain('"type":"text","text":"describe this"')
      expect(firstText).toContain('"type":"image","url":"data:image/png;base64,AQID"')
      const second = await collectChunks(adapter.stream({
        provider,
        model: 'default',
        sessionId: 'img-session',
        messages: [...messages, { role: 'user', content: [jpg] }],
      } as unknown as GenerateOptions))
      const secondText = second.filter(c => c.type === 'text-delta').map(c => c.text).join('')
      expect(secondText).toContain('"type":"image","url":"data:image/jpeg;base64,AQID"')
      expect(secondText).not.toContain('describe this')
      const bad = { type: 'image', attachment: { attachmentId: 'sha256:bad', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }
      const third = await collectChunks(adapter.stream({
        provider,
        model: 'default',
        sessionId: 'img-session',
        messages: [...messages, { role: 'user', content: [{ type: 'text', text: 'broken' }, bad] }],
      } as unknown as GenerateOptions))
      const thirdText = third.filter(c => c.type === 'text-delta').map(c => c.text).join('')
      expect(thirdText).toContain('"type":"text","text":"broken\\n\\n[image omitted because this model accepts text only; attachment sha256:bad]"')
      expect(thirdText).not.toContain('"type":"image"')
      const fourth = await collectChunks(adapter.stream({
        provider,
        model: 'default',
        sessionId: 'img-session',
        messages: [...messages, { role: 'user', content: [{ type: 'image' }] }],
      } as unknown as GenerateOptions))
      const fourthText = fourth.filter(c => c.type === 'text-delta').map(c => c.text).join('')
      expect(fourthText).toContain('[image unavailable]')
      expect(fourthText).not.toContain('"type":"image"')
    }
    finally {
      await adapter.dispose()
    }
  })

  it('replays recent history images on a fresh CLI session and preserves block order', async () => {
    const dir = makeTempDir()
    const stub = writeCodexImageStub(dir, 'stub-codex-replay-images.mjs')
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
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
      readImage: async ref => ({ mediaType: ref.mediaType, data: new Uint8Array([7, 8, 9]) }),
    })
    const historyImage = { type: 'image', attachment: { attachmentId: 'sha256:history', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'what does the panel show?' }, historyImage] },
      { role: 'assistant', content: [{ type: 'text', text: 'It shows three tabs.' }] },
      { role: 'user', content: [{ type: 'text', text: 'and the leftmost one?' }] },
    ]
    try {
      const chunks = await collectChunks(adapter.stream({
        provider: providerFromKernelId('codex'),
        model: 'default',
        sessionId: 'replay-images',
        messages,
      } as unknown as GenerateOptions))
      const input = parseCodexInput(chunks)
      const imageIndex = input.findIndex(item => item.type === 'image')
      const historyTextIndex = input.findIndex(item => item.type === 'text' && String(item.text).includes('what does the panel show?'))
      const answerTextIndex = input.findIndex(item => item.type === 'text' && String(item.text).includes('It shows three tabs.'))
      expect(historyTextIndex).toBeGreaterThanOrEqual(0)
      expect(imageIndex).toBeGreaterThan(historyTextIndex)
      expect(answerTextIndex).toBeGreaterThan(imageIndex)
      expect(input[imageIndex]).toEqual({ type: 'image', url: 'data:image/png;base64,BwgJ' })
      const text = input.filter(item => item.type === 'text').map(item => String(item.text)).join('\n')
      expect(text).toContain('[Previous conversation context]')
      expect(text).toContain('and the leftmost one?')
    }
    finally {
      await adapter.dispose()
    }
  })

  it('drops images outside the replay window without reading their attachments', async () => {
    const dir = makeTempDir()
    const stub = writeCodexImageStub(dir, 'stub-codex-replay-window.mjs')
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    const readIds: string[] = []
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      readImage: async (ref) => {
        readIds.push(String(ref.attachmentId))
        return { mediaType: ref.mediaType, data: new Uint8Array([1, 2, 3]) }
      },
    })
    const oldImage = { type: 'image', attachment: { attachmentId: 'sha256:old', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }
    const recentImage = { type: 'image', attachment: { attachmentId: 'sha256:recent', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'ancient image' }, oldImage] },
      ...Array.from({ length: 13 }, (_, index) => ({ role: 'user', content: [{ type: 'text', text: `turn ${index + 1}` }] })),
      { role: 'assistant', content: [{ type: 'text', text: 'Earlier requests completed.' }] },
      { role: 'user', content: [{ type: 'text', text: 'latest image' }, recentImage] },
    ]
    try {
      const chunks = await collectChunks(adapter.stream({
        provider: providerFromKernelId('codex'),
        model: 'default',
        sessionId: 'replay-window',
        messages,
      } as unknown as GenerateOptions))
      expect(readIds).toEqual(['sha256:recent'])
      expect(JSON.stringify(parseCodexInput(chunks))).toContain('data:image/png;base64,AQID')
    }
    finally {
      await adapter.dispose()
    }
  })

  it('formats offloaded history and current images without reading them', async () => {
    const dir = makeTempDir()
    const stub = writeCodexImageStub(dir, 'stub-codex-offloaded.mjs')
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [stub], displayPath: stub }
        : undefined,
    })
    let reads = 0
    const adapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      readImage: async () => {
        reads += 1
        throw new Error('readImage must not run for offloaded blocks')
      },
      resolveImagePath: (ref) => {
        if (ref.attachmentId === 'sha256:off')
          return '/guest/normalized/panel.png'
        if (ref.attachmentId === 'sha256:now')
          return '/guest/normalized/now.png'
        return undefined
      },
    })
    const offloaded = {
      type: 'image',
      attachment: { attachmentId: 'sha256:off', mediaType: 'image/png', bytes: 4, width: 2, height: 2, name: 'panel.png' },
      offloaded: true,
    }
    const now = {
      type: 'image',
      attachment: { attachmentId: 'sha256:now', mediaType: 'image/png', bytes: 4, width: 1, height: 1, name: 'now.png' },
      offloaded: true,
    }
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'what does the panel show?' }, offloaded] },
      { role: 'assistant', content: [{ type: 'text', text: 'It shows three tabs.' }] },
      { role: 'user', content: [{ type: 'text', text: 'inspect this right now' }, now] },
    ]
    try {
      const chunks = await collectChunks(adapter.stream({
        provider: providerFromKernelId('codex'),
        model: 'default',
        sessionId: 'offloaded-images',
        messages,
      } as unknown as GenerateOptions))
      expect(reads).toBe(0)
      const text = parseCodexInput(chunks).filter(item => item.type === 'text').map(item => String(item.text)).join('\n')
      expect(text).toContain('"panel.png" (sha256:off) was delivered to you as an image on its original turn')
      expect(text).toContain('"/guest/normalized/panel.png" (2x2px, image/png)')
      expect(text).toContain('read that copy with your file or image reading tools')
      expect(text).toContain('"now.png" (sha256:now) is not included in this request: it was removed to fit request image limits')
      expect(text).not.toContain('omitted')
    }
    finally {
      await adapter.dispose()
    }
  })

  it('updates ACP inputModalities after a text-only turn and includes the normalized image path', async () => {
    const dir = makeTempDir()
    const stub = join(dir, 'stub-agy-noimg-adapter.mjs')
    writeFileSync(stub, `
      import readline from 'node:readline'
      const args = process.argv.slice(2)
      if (args[0] === '--version') { console.log('1.5.31'); process.exit(0) }
      if (args[0] === 'login' && args[1] === '--status') process.exit(0)
      const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } } })
        } else if (msg.method === 'session/new') {
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-noimg', configOptions: [] } })
        } else if (msg.method === 'session/set_mode' || msg.method === 'session/set_model') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} })
        } else if (msg.method === 'session/prompt') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-noimg', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(msg.params.prompt) } } } })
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
      readImage: async ref => ({ mediaType: ref.mediaType, data: new Uint8Array([1]) }),
      resolveImagePath: ref => ref.attachmentId === 'sha256:noimg' ? '/guest/shot.png' : undefined,
    })
    const provider = providerFromKernelId('agy')
    const image = { type: 'image', attachment: { attachmentId: 'sha256:noimg', mediaType: 'image/png', bytes: 3, width: 10, height: 20, name: 'shot.png' } }
    try {
      expect((await adapter.resolveModel(provider, 'default')).inputModalities).toEqual(['text', 'image'])
      const chunks = await collectChunks(adapter.stream({
        provider,
        model: 'default',
        sessionId: 'sess-noimg',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'what is this?' }, image] }],
      } as unknown as GenerateOptions))
      const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
      expect(text).toContain('[image omitted because this model accepts text only; attachment sha256:noimg] (file: /guest/shot.png)')
      expect(text).not.toContain('"type":"image"')
      expect((await adapter.resolveModel(provider, 'default')).inputModalities).toEqual(['text'])
    }
    finally {
      await adapter.dispose()
    }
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
          const prompt = msg.params.prompt
          const text = prompt[0].text
          const images = prompt.filter(part => part.type === 'image').length
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ECHO:' + text + '|images=' + images } } } })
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
        { role: 'user', content: [{ type: 'text', text: 'follow up' }, { type: 'image', attachment: { attachmentId: 'sha256:test', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }] },
        { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'Current time: 2026-12-15' }] },
        { role: 'user', source: { kind: 'model-selection' }, content: [{ type: 'text', text: 'Model switched' }] },
      ],
    } as unknown as GenerateOptions))

    const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    expect(text).toContain('earlier question')
    expect(text).toContain('follow up')
    expect(text).toContain('[image omitted because this model accepts text only; attachment sha256:test]')
    expect(text).toContain('|images=0')
    expect(text).not.toContain('Current time: 2026-12-15')
    expect(text).not.toContain('Model switched')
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
      if (args.join(' ') === 'login --status') process.exit(readFileSync(state, 'utf8') === 'ok' ? 0 : 1)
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
      writeFileSync(state, 'out')
      await expect(send()).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL', message: expect.stringContaining('Antigravity 未登录') })
      expect((await discovery.detectOne('agy')).auth).toBe('missing')
      writeFileSync(state, 'ok')
      await send()
      const calls = readFileSync(log, 'utf8').split('\n')
      expect(calls.filter(method => method === 'session/new')).toHaveLength(2)
      expect(calls.filter(method => method === 'session/prompt')).toHaveLength(2)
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
    expect(text).toBe('perm=deny_1')
    expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Declined by user'))).toBe(true)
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
      expect(text).toBe('perm=deny_1')
      expect(approvalCalls).toBe(0)
      expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Blocked by approval policy (never)'))).toBe(true)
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
      expect(text).toBe('perm=deny_1')
      expect(approvalCalls).toBe(0)
      expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Blocked by approval policy (never)'))).toBe(true)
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
      expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Declined by user'))).toBe(true)

      outcome = 'cancelled'
      chunks = await run()
      expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Approval cancelled'))).toBe(true)

      outcome = 'unavailable'
      chunks = await run()
      expect(chunks.some(c => c.type === 'reasoning-delta' && c.text.includes('Approval service unavailable'))).toBe(true)

      outcome = new Error('approval backend exploded')
      chunks = await run()
      const activity = chunks.filter(c => c.type === 'reasoning-delta').map(c => c.text).join('')
      expect(activity).toContain('Approval request failed')
      expect(activity).toContain('approval backend exploded')
    }
    finally {
      await adapter.dispose()
    }
  })

  it('bridges allowlisted DSH tools through loopback MCP and resumes the same CLI turn after the tool result', async () => {
    const dir = makeTempDir()
    const stub = writeCodexMcpStub(dir, 'stub-codex-mcp.mjs')
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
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
      resolveMcpTools: () => [
        { name: 'ask_user_question', description: 'Ask the user', inputSchema: { type: 'object', properties: { question: { type: 'string' } } } },
        { name: 'bash', description: 'Bash', inputSchema: { type: 'object', properties: {} } },
      ],
      resolveMcpBridgePath: () => join(dir, 'mcp-stdio.js'),
    })
    const provider = providerFromKernelId('codex')
    try {
      const first = await collectChunks(adapter.stream({
        provider,
        model: 'default',
        sessionId: 'mcp-session',
        messages: [{ role: 'user', id: 'u1', content: [{ type: 'text', text: 'ask the user' }] }],
      } as unknown as GenerateOptions))
      expect(first.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
      const blockEnd = first.find(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')
      if (!blockEnd || blockEnd.type !== 'block-end' || blockEnd.block.type !== 'tool-call')
        throw new Error('expected a tool-call block')
      const callId = blockEnd.block.id
      const second = await collectChunks(adapter.stream({
        provider,
        model: 'default',
        sessionId: 'mcp-session',
        messages: [
          { role: 'user', id: 'u1', content: [{ type: 'text', text: 'ask the user' }] },
          {
            role: 'tool',
            id: 't1',
            toolCallId: callId,
            isError: false,
            source: { kind: 'tool', callId },
            content: [{ type: 'text', text: 'blue' }],
          },
        ],
      } as unknown as GenerateOptions))
      const text = second.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
      expect(text).toBe('names=ask_user_question;answer=blue')
      expect(second.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    }
    finally {
      await adapter.dispose()
    }
  })

  it('persists CLI session ids and sends only the new turn after a successful resume', async () => {
    const dir = makeTempDir()
    const { stub, log } = writeCodexSessionStub(dir, 'stub-codex-persist.mjs')
    const storeFile = join(dir, 'sessions.json')
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [stub, log, 'ok'], displayPath: stub }
        : undefined,
    })
    const makeAdapter = (): LocalKernelAdapter => new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      disableMcpBridge: true,
      sessionStore: new KernelSessionStore({ filePath: storeFile }),
    })
    const provider = providerFromKernelId('codex')
    const firstAdapter = makeAdapter()
    try {
      await collectChunks(firstAdapter.stream({
        provider,
        model: 'default',
        sessionId: 'persist-session',
        messages: [
          { role: 'system', id: 's1', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'DSH instructions' }] },
          { role: 'user', id: 'u1', content: [{ type: 'text', text: 'first question' }] },
        ],
      } as unknown as GenerateOptions))
    }
    finally {
      await firstAdapter.dispose()
    }
    const stored = new KernelSessionStore({ filePath: storeFile }).get('persist-session', 'codex')
    expect(stored?.cliSessionId).toBeTruthy()
    const secondAdapter = makeAdapter()
    try {
      const chunks = await collectChunks(secondAdapter.stream({
        provider,
        model: 'default',
        sessionId: 'persist-session',
        messages: [
          { role: 'system', id: 's1', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'DSH instructions' }] },
          { role: 'user', id: 'u1', content: [{ type: 'text', text: 'first question' }] },
          { role: 'assistant', id: 'a1', source: { kind: 'model', provider, model: 'default' }, content: [{ type: 'text', text: 'ok_1' }] },
          { role: 'user', id: 'u2', content: [{ type: 'text', text: 'second question' }] },
        ],
      } as unknown as GenerateOptions))
      expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    }
    finally {
      await secondAdapter.dispose()
    }
    const entries = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string, params: Record<string, unknown> })
    expect(entries.map(entry => entry.method)).toEqual(['thread/start', 'turn/start', 'thread/resume', 'turn/start'])
    expect(entries[0].params.developerInstructions).toBe('DSH instructions')
    expect(JSON.stringify(entries[1].params.input)).not.toContain('DSH instructions')
    expect(JSON.stringify(entries[3].params.input)).toContain('second question')
    expect(JSON.stringify(entries[3].params.input)).not.toContain('first question')
  })

  it('falls back to a fresh CLI session with replay when resume fails', async () => {
    const dir = makeTempDir()
    const first = writeCodexSessionStub(dir, 'stub-codex-fallback-first.mjs')
    const storeFile = join(dir, 'sessions.json')
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [first.stub, first.log, 'ok'], displayPath: first.stub }
        : undefined,
    })
    const provider = providerFromKernelId('codex')
    const adapter1 = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      disableMcpBridge: true,
      sessionStore: new KernelSessionStore({ filePath: storeFile }),
    })
    try {
      await collectChunks(adapter1.stream({
        provider,
        model: 'default',
        sessionId: 'fallback-session',
        messages: [
          { role: 'system', id: 's1', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'DSH instructions' }] },
          { role: 'user', id: 'u1', content: [{ type: 'text', text: 'first question' }] },
        ],
      } as unknown as GenerateOptions))
    }
    finally {
      await adapter1.dispose()
    }

    const second = writeCodexSessionStub(dir, 'stub-codex-fallback-second.mjs')
    const discovery2 = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [second.stub, second.log, 'fail'], displayPath: second.stub }
        : undefined,
    })
    const adapter2 = new LocalKernelAdapter({
      discovery: discovery2,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      disableMcpBridge: true,
      sessionStore: new KernelSessionStore({ filePath: storeFile }),
    })
    try {
      await collectChunks(adapter2.stream({
        provider,
        model: 'default',
        sessionId: 'fallback-session',
        messages: [
          { role: 'system', id: 's1', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'DSH instructions' }] },
          { role: 'user', id: 'u1', content: [{ type: 'text', text: 'first question' }] },
          { role: 'assistant', id: 'a1', source: { kind: 'model', provider, model: 'default' }, content: [{ type: 'text', text: 'ok_1' }] },
          { role: 'user', id: 'u2', content: [{ type: 'text', text: 'second question' }] },
        ],
      } as unknown as GenerateOptions))
    }
    finally {
      await adapter2.dispose()
    }
    const entries = readFileSync(second.log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string, params: Record<string, unknown> })
    expect(entries.map(entry => entry.method)).toEqual(['thread/resume', 'thread/start', 'turn/start'])
    expect(entries[1].params.developerInstructions).toBe('DSH instructions')
    const input = JSON.stringify(entries[2].params.input)
    expect(input).toContain('first question')
    expect(input).toContain('second question')
  })

  it('forks the parent CLI session for a new child session and sends only the child turn', async () => {
    const dir = makeTempDir()
    const parent = writeCodexSessionStub(dir, 'stub-codex-fork-parent.mjs')
    const storeFile = join(dir, 'sessions.json')
    const provider = providerFromKernelId('codex')
    const discovery = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [parent.stub, parent.log, 'ok'], displayPath: parent.stub }
        : undefined,
    })
    const parentAdapter = new LocalKernelAdapter({
      discovery,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      disableMcpBridge: true,
      sessionStore: new KernelSessionStore({ filePath: storeFile }),
    })
    try {
      await collectChunks(parentAdapter.stream({
        provider,
        model: 'default',
        sessionId: 'fork-parent',
        messages: [{ role: 'user', id: 'p1', content: [{ type: 'text', text: 'parent question' }] }],
      } as unknown as GenerateOptions))
    }
    finally {
      await parentAdapter.dispose()
    }
    const parentRecord = new KernelSessionStore({ filePath: storeFile }).get('fork-parent', 'codex')
    expect(parentRecord?.cliSessionId).toBeTruthy()

    const child = writeCodexSessionStub(dir, 'stub-codex-fork-child.mjs')
    const discovery2 = new KernelDiscovery({
      resolveExecutable: async id => id === 'codex'
        ? { file: process.execPath, prefixArgs: [child.stub, child.log, 'ok'], displayPath: child.stub }
        : undefined,
    })
    const store2 = new KernelSessionStore({ filePath: storeFile })
    const childAdapter = new LocalKernelAdapter({
      discovery: discovery2,
      getModels: () => [],
      probeModels: async () => [],
      resolveCwd: () => dir,
      resolvePermissionMode: () => 'workspace-write',
      resolveApprovalPolicy: () => 'ask',
      disableMcpBridge: true,
      sessionStore: store2,
    })
    try {
      await collectChunks(childAdapter.stream({
        provider,
        model: 'default',
        sessionId: 'fork-child',
        messages: [
          { role: 'user', id: 'p1', content: [{ type: 'text', text: 'parent question' }] },
          { role: 'assistant', id: 'a1', source: { kind: 'model', provider, model: 'default' }, content: [{ type: 'text', text: 'ok_1' }] },
          { role: 'user', id: 'c1', content: [{ type: 'text', text: 'child question' }] },
        ],
      } as unknown as GenerateOptions))
    }
    finally {
      await childAdapter.dispose()
    }
    const entries = readFileSync(child.log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string, params: Record<string, unknown> })
    expect(entries.map(entry => entry.method)).toEqual(['thread/fork', 'turn/start'])
    expect(entries[0].params.threadId).toBe(parentRecord?.cliSessionId)
    expect(JSON.stringify(entries[1].params.input)).toContain('child question')
    const childRecord = store2.get('fork-child', 'codex')
    expect(childRecord?.cliSessionId).toBeTruthy()
    expect(childRecord?.cliSessionId).not.toBe(parentRecord?.cliSessionId)
  })
})
