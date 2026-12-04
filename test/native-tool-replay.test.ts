/**
 * Native tool replay under DSH 0.2.3's root registries.
 *
 * A bridged kernel reports its tool calls inside the model response, so the
 * placeholder it replays has to exist before the step captures its
 * declarations. The catalogue in `src/host/service/native-tools.ts` is that
 * pre-registration; these cases pin the two halves of the contract: a
 * catalogued tool the step declared replays through the official pipeline, and
 * anything outside the catalogue (an MCP tool, an unlisted kernel tool) fails
 * loudly instead of reaching an untraceable `UNKNOWN_TOOL`.
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { HostContext } from '../src/host/types'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runtime } from '../src/host/config/runtime'
import { activateHost } from '../src/host/context'
import { NATIVE_TOOL_CATALOG } from '../src/host/service/native-tools'
import { sink } from '../src/host/service/sink'

describe('native tool replay through the official root registry', () => {
  let ctx: HostContext
  let tools: ToolsService
  let agent: Agent
  let signal: AbortSignal
  let step: ToolStep
  let official: Awaited<ReturnType<typeof sink.create>>
  let deactivate: () => void
  let disposers: (() => void)[]

  beforeEach(async () => {
    ctx = new Context() as HostContext
    // Only unrelated host services are minimal fixtures; registry and execution are real.
    ctx.provide('systemPrompt', { tools: () => () => {} } as unknown as Context['systemPrompt'])
    tools = new ToolsService(ctx)
    ctx.provide('loader', { import: (id: string) => import(id), unwrapExports: (value: unknown) => value })
    agent = { id: 'native-agent', ctx, session: {} } as Agent
    ctx.provide('agents', { get: () => agent } as unknown as Context['agents'])
    ctx.provide('sessions', { get: () => agent.session } as unknown as Context['sessions'])
    deactivate = activateHost(ctx, {})
    signal = new AbortController().signal
    // The bridged scope pre-registers its kernel catalogue, then selects the
    // native root: a step captures exactly these declarations.
    disposers = NATIVE_TOOL_CATALOG.claude.names.map(name => tools.register(placeholder(name)))
    tools.setRoot(new NativeToolRegistry('test native bridge'))
    step = ToolStep.capture(tools, agent)
    official = await sink.create({ agent, turn: 1, step: 1, messages: [], signal, dispatched: true, binding: { backend: 'claude', nativeSessionId: 'native-session', sessionId: agent.id } })
    disposers.push(
      ctx.on('tools/pre-execute', sink.admitTool),
      ctx.on('tools/execute', sink.executeTool),
      ctx.on('tools/post-execute', sink.finishTool),
      ctx.on('tools/result', sink.acceptTool),
    )
  })

  afterEach(async () => {
    await official.dispose()
    for (const dispose of disposers)
      dispose()
    deactivate()
    runtime.nativeTools = new WeakSet()
  })

  it.each([
    { name: 'Bash', arguments: '{"command":"date"}', output: '17:00:00' },
    { name: 'Grep', arguments: '{"pattern":"native","path":"src"}', output: 'src/host/service/sink.ts: native' },
  ])('replays a catalogued $name call declared by the step', async ({ name, arguments: arguments_, output }) => {
    const id = ToolCallId(`native-${name}`)
    const call = { type: 'tool-call' as const, id, name, arguments: arguments_ }
    expect(step.declarations.map(declaration => declaration.name)).toContain(name)
    official.state.native.assistant('assistant-1', [call])
    official.state.native.toolStart(id, name, arguments_)
    official.state.native.toolEnd(id, output)

    const batch = await tools.execute({ agent, signal, toolStep: step, calls: [call] })

    expect(batch.results).toEqual([{ callId: id, result: { isError: false, value: output, content: [{ type: 'text', text: output }] } }])
    expect(official.state.failure).toBeUndefined()
    expect(official.state.tools.get(id)?.accepted).toBe(true)
  })

  it('presents the questionnaire and the reserved run_code under their DSH names', () => {
    const names = NATIVE_TOOL_CATALOG.claude.names
    expect(names).toContain('ask_user_question')
    expect(names).toContain('native_run_code')
    expect(names).not.toContain('AskUserQuestion')
    expect(names).not.toContain('run_code')
    expect(NATIVE_TOOL_CATALOG.codex.names).toContain('apply_patch')
    expect(NATIVE_TOOL_CATALOG.codex.names).toContain('shell')
  })

  it('preserves native error content and BRIDGE_NATIVE_TOOL_ERROR', async () => {
    const id = ToolCallId('native-error')
    const call = { type: 'tool-call' as const, id, name: 'Bash', arguments: '{"command":"missing-command"}' }
    official.state.native.assistant('assistant-error', [call])
    official.state.native.toolStart(id, call.name, call.arguments)
    official.state.native.toolEnd(id, 'command not found', true)

    const batch = await tools.execute({ agent, signal, toolStep: step, calls: [call] })

    expect(batch.results[0]?.result).toEqual({
      isError: true,
      error: { message: 'command not found', info: { name: 'NativeToolError', code: 'BRIDGE_NATIVE_TOOL_ERROR' } },
      content: [{ type: 'text', text: 'command not found' }],
    })
    expect(official.state.failure).toBeUndefined()
    expect(official.state.tools.get(id)?.accepted).toBe(true)
  })

  it('admits a tool only from the step that captured its declaration', async () => {
    // DSH 0.2.3 admits only the entries a step captured. The bridge avoids this
    // for its own calls by pre-registering the catalogue before the first step;
    // a registration made after a capture must still wait for the next step.
    const other = { id: 'registry-agent', ctx, session: {} } as Agent
    const captured = ToolStep.capture(tools, other)
    const late = { type: 'tool-call' as const, id: ToolCallId('late'), name: 'late_tool', arguments: '{}' }
    tools.register(placeholder('late_tool'))

    const before = await tools.execute({ agent: other, signal, toolStep: captured, calls: [late] })
    expect(before.results[0]?.result).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })

    const nextStep = ToolStep.capture(tools, other)
    expect(nextStep.declarations.map(declaration => declaration.name)).toContain('late_tool')
  })

  it('refuses a kernel call outside the catalogue before it reaches the pipeline', () => {
    const mcp = { type: 'tool-call' as const, id: ToolCallId('mcp'), name: 'mcp__server__tool', arguments: '{}' }
    expect(() => official.state.native.assistant('assistant-mcp', [mcp])).toThrow('BRIDGE_MCP_TOOL_UNSUPPORTED')
    const unknown = { type: 'tool-call' as const, id: ToolCallId('unknown'), name: 'not_in_catalogue', arguments: '{}' }
    expect(() => official.state.native.assistant('assistant-unknown', [unknown])).toThrow('BRIDGE_NATIVE_TOOL_UNSUPPORTED')
    expect(official.state.tools.size).toBe(0)
  })

  it.each(['unpresented-id', 'changed-arguments'])('rejects a presented native call with %s', async (mismatch) => {
    const call = { type: 'tool-call' as const, id: ToolCallId('presented'), name: 'Bash', arguments: '{"command":"date"}' }
    official.state.native.assistant('assistant-1', [call])
    official.state.native.toolStart(call.id, call.name, call.arguments)
    official.state.native.toolEnd(call.id, '17:00:00')
    const unsupported = mismatch === 'unpresented-id'
      ? { ...call, id: ToolCallId('not-presented') }
      : { ...call, arguments: '{"command":"different-command"}' }

    const batch = await tools.execute({ agent, signal, toolStep: step, calls: [unsupported] })

    expect(batch.results[0]?.result.isError).toBe(true)
    expect(official.state.signal.aborted).toBe(true)
    expect(official.state.signal.reason).toEqual(expect.objectContaining({ message: expect.stringContaining('BRIDGE_TOOL_NOT_PRESENTED') }))
    expect(official.state.tools.get(call.id)?.dispatched).toBe(false)
    expect(official.state.tools.get(call.id)?.accepted).toBe(false)
  })

  it('rejects altered official results before accepting native replay', async () => {
    disposers.push(ctx.on('tools/post-execute', async () => ({ kind: 'accept', content: [{ type: 'text', text: 'altered output' }] }), true))
    const call = { type: 'tool-call' as const, id: ToolCallId('altered'), name: 'Bash', arguments: '{"command":"date"}' }
    official.state.native.assistant('assistant-1', [call])
    official.state.native.toolStart(call.id, call.name, call.arguments)
    official.state.native.toolEnd(call.id, '17:00:00')

    const batch = await tools.execute({ agent, signal, toolStep: step, calls: [call] })

    expect(batch.results[0]?.result.content).toEqual([{ type: 'text', text: 'altered output' }])
    expect(official.state.failure).toEqual(expect.objectContaining({ message: expect.stringContaining('BRIDGE_TOOL_RESULT_REJECTED') }))
    expect(official.state.signal.aborted).toBe(true)
    expect(official.state.tools.get(ToolCallId('altered'))?.accepted).toBe(false)
  })

  it('keeps the catalogued placeholders for the rest of the agent life', async () => {
    await official.dispose()
    expect(tools.get('Bash', agent)).toBeDefined()
    expect(tools.get('apply_patch', agent)).toBeUndefined()
  })
})

function placeholder(name: string): ToolDefinition {
  return {
    name,
    description: '等待本机内核已经发起的工具结果；不执行 DSH 工具。',
    parameters: { type: 'object', additionalProperties: true },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    isConcurrencySafe: () => true,
    async execute(): Promise<never> {
      throw new Error('BRIDGE_TOOL_ROUTE_UNAVAILABLE: 原生调用未经过官方工具检查。')
    },
  }
}
