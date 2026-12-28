import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import type { ResolvedExecutable } from '../src/host/discovery'
import type { KernelId, KernelModelOption } from '../src/shared/types'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelSessionStore } from '../src/host/session-store'
import { KERNEL_IDS, providerFromKernelId } from '../src/shared/constants'

const CWD = process.cwd()
const MODEL: KernelModelOption = {
  id: 'runtime-model',
  name: 'Runtime Model',
  description: 'Model supplied by the CLI fixture',
  contextWindow: 128_000,
  reasoningEfforts: [
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
  ],
  defaultReasoningEffort: 'high',
  inputModalities: ['text'],
}

const cleanup: Array<() => Promise<void>> = []
const tempDirs: string[] = []

afterEach(async () => {
  while (cleanup.length > 0)
    await cleanup.pop()!().catch(() => {})
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function userMessage(id: string, text: string): RequestMessage {
  return {
    id,
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  } as unknown as RequestMessage
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream)
    chunks.push(chunk)
  return chunks
}

function writeStub(name: string, source: string): ResolvedExecutable {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tk-runtime-'))
  tempDirs.push(dir)
  const file = join(dir, name)
  writeFileSync(file, source)
  return { file: process.execPath, prefixArgs: [file], displayPath: file }
}

const CODEX_STUB = `
import readline from 'node:readline'
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
let turnParams
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === 700 && msg.method === undefined) {
    send({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'codex:' + turnParams.model + ':' + turnParams.effort + ':' + turnParams.approvalPolicy + ':' + turnParams.sandboxPolicy.type + ':' + msg.result.decision } })
    send({ jsonrpc: '2.0', method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { inputTokens: 120, cachedInputTokens: 20, outputTokens: 30, totalTokens: 150 } } } })
    send({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'turn_runtime', status: 'completed' } } })
  } else if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'codex', version: '0.177.4' } } })
  } else if (msg.method === 'thread/start') {
    send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_runtime' } } })
  } else if (msg.method === 'turn/start') {
    turnParams = msg.params
    send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_runtime' } } })
    send({ jsonrpc: '2.0', id: 700, method: 'item/commandExecution/requestApproval', params: { command: 'echo approval', threadId: 'thr_runtime', turnId: 'turn_runtime', itemId: 'item-approval', startedAtMs: 1 } })
  }
})
`

const CLAUDE_STUB = `
import readline from 'node:readline'
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
let selectedModel = 'default'
const args = process.argv.slice(2)
const initialMode = args.includes('--permission-mode') ? args[args.indexOf('--permission-mode') + 1] : undefined
const modes = initialMode ? [initialMode] : []
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.type === 'control_request') {
    const sub = msg.request.subtype
    if (sub === 'set_model') selectedModel = msg.request.model ?? 'default'
    if (sub === 'set_permission_mode') modes.push(msg.request.mode)
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: msg.request_id,
        response: sub === 'initialize'
          ? { models: [{ value: 'runtime-model', displayName: 'Runtime Model', supportedEffortLevels: ['low', 'high'] }] }
          : {},
      },
    })
  } else if (msg.type === 'user') {
    send({ type: 'control_request', request_id: 'approval-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo approval' } } })
  } else if (msg.type === 'control_response' && msg.response.request_id === 'approval-1') {
    send({ type: 'assistant', message: { id: 'msg_runtime', content: [{ type: 'text', text: 'claude:' + selectedModel + ':' + modes.join('|') + ':' + msg.response.response.behavior }] } })
    send({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 50, output_tokens: 15, cache_read_input_tokens: 10 } })
  }
})
`

const AGY_STUB = `
import readline from 'node:readline'
const args = process.argv.slice(2)
if (args[0] === 'models') {
  console.log('runtime-model\\tRuntime Model')
  process.exit(0)
}
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
const applied = []
let pendingPrompt
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === 99 && msg.method === undefined) {
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy_runtime', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'agy:' + applied.join(',') + ':' + msg.result.outcome.optionId } } } })
    send({ jsonrpc: '2.0', id: pendingPrompt, result: { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 20, cachedReadTokens: 15 } } })
  } else if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } })
  } else if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'agy_runtime',
        configOptions: [
          { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Ask' }, { value: 'accept-edits', name: 'Accept Edits' }, { value: 'auto', name: 'Auto' }] },
          { id: 'model', category: 'model', currentValue: 'runtime-model', options: [{ value: 'runtime-model', name: 'Runtime Model' }] },
          { id: 'thought', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
        ],
      },
    })
  } else if (msg.method === 'session/set_config_option') {
    applied.push(msg.params.configId + '=' + msg.params.value)
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  } else if (msg.method === 'session/prompt') {
    pendingPrompt = msg.id
    send({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId: 'agy_runtime', toolCall: { title: 'Run approval command' }, options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }] } })
  }
})
`

const STUBS: Record<KernelId, { name: string, source: string, expected: RegExp }> = {
  codex: { name: 'codex.mjs', source: CODEX_STUB, expected: /^codex:runtime-model:high:on-request:workspaceWrite:accept$/ },
  claude: { name: 'claude.mjs', source: CLAUDE_STUB, expected: /^claude:runtime-model:acceptEdits:allow$/ },
  agy: { name: 'agy.mjs', source: AGY_STUB, expected: /^agy:.*model=runtime-model.*thought=high.*:allow_once$/ },
}

async function bootAdapter(kernelId: KernelId, executable: ResolvedExecutable) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  const approvals: Array<{ sessionId: string, title: string }> = []
  const adapter = new LocalKernelAdapter({
    discovery: {
      recheckAuth: async () => ({
        installed: true,
        auth: 'ok',
        id: kernelId,
        executable,
      }),
    } as unknown as LocalKernelAdapterDeps['discovery'],
    getModels: () => [MODEL],
    probeModels: async () => [MODEL],
    resolveCwd: () => CWD,
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    requestApproval: async (request) => {
      approvals.push({ sessionId: request.sessionId, title: request.title })
      return 'allowed-once'
    },
    sessionStore: new KernelSessionStore({ disabled: true }),
  })
  cleanup.push(async () => {
    await adapter.dispose()
    await ctx.fiber.dispose()
  })
  const provider = providerFromKernelId(kernelId)
  const registration = ctx.llm.registerAdapter([provider], adapter)
  return { ctx, provider, registration, approvals }
}

describe('llmRuntime integration with real local kernel drivers on DSH 0.4', () => {
  it.each(KERNEL_IDS)('registers the %s provider, resolves models and streams through its real CLI protocol', async (kernelId) => {
    const stub = STUBS[kernelId]
    const executable = writeStub(stub.name, stub.source)
    const { ctx, provider, registration, approvals } = await bootAdapter(kernelId, executable)

    expect(ctx.llm.listProviders()).toEqual([expect.objectContaining({ id: provider })])

    const models = await ctx.llm.listModels(provider)
    expect(models.map(model => model.id)).toEqual(['default', 'runtime-model'])

    const resolved = await ctx.llm.resolveModelInfo(provider, 'runtime-model')
    expect(resolved).toMatchObject({
      provider,
      id: 'runtime-model',
      name: 'Runtime Model',
      context: { contextWindow: 128_000 },
      reasoning: {
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
        ],
        defaultEffort: 'high',
      },
    })

    const request = {
      provider,
      model: 'runtime-model',
      reasoningEffort: 'high',
      sessionId: `runtime-session-${kernelId}`,
      messages: [userMessage(`msg-${kernelId}`, `hello ${kernelId}`)],
    } as unknown as GenerateOptions
    const chunks = await collect(ctx.llm.stream(request))

    const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
    expect(text).toMatch(stub.expected)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    const usage = chunks.find(chunk => chunk.type === 'usage')
    expect(usage?.type === 'usage' ? usage.usage : undefined).toMatchObject({
      inputTokens: expect.any(Number),
      outputTokens: expect.any(Number),
    })
    expect(usage?.type === 'usage' ? usage.usage.outputTokens : 0).toBeGreaterThan(0)
    expect(approvals).toEqual([{ sessionId: `runtime-session-${kernelId}`, title: expect.any(String) }])

    registration()
    expect(ctx.llm.listProviders()).toEqual([])
  }, 30_000)
})
