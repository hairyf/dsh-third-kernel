import type { GenerateOptions, RequestMessage, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { LocalKernelAdapterDeps } from '../src/host/adapter'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { KERNEL_ACTIVITY_TOOL_NAME, KernelActivityCalls } from '../src/host/activity-calls'
import { LocalKernelAdapter } from '../src/host/adapter'

interface Prompt {
  sessionId: string
  pid: number
  prompt: { type: string, text: string }[]
}

function harness(shape: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'tk-agy-native-question-'))
  const script = fileURLToPath(new URL('./fixtures/agy-native-question.mjs', import.meta.url))
  const executable = { file: process.execPath, prefixArgs: [script, shape], displayPath: script }
  const activity = new KernelActivityCalls()
  const beginActivityCall = vi.fn(activity.open.bind(activity))
  const adapter = new LocalKernelAdapter({
    discovery: {
      recheckAuth: async () => ({ installed: true, auth: 'ok', executable }),
    } as unknown as LocalKernelAdapterDeps['discovery'],
    getModels: () => [],
    probeModels: async () => [],
    resolveCwd: () => cwd,
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    disableMcpBridge: true,
    activityToolAvailable: () => true,
    beginActivityCall,
    forgetActivityCall: id => activity.forget(id),
  })
  onTestFinished(async () => {
    await adapter.dispose()
    rmSync(cwd, { recursive: true, force: true })
  })

  const messages: RequestMessage[] = [
    { id: 'initial', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我配置运行环境。' }] } as unknown as RequestMessage,
  ]
  async function run() {
    const chunks: StreamChunk[] = []
    const request = {
      provider: 'third-kernel-agy',
      model: 'default',
      sessionId: 'dsh-fixture',
      messages,
      tools: [
        { name: 'ask_user_question', description: 'Ask the user', parameters: { type: 'object', properties: { questions: { type: 'array' }, timeout: { type: 'integer' } } } },
        { name: KERNEL_ACTIVITY_TOOL_NAME, description: 'Observe tools', parameters: { type: 'object' } },
      ],
      signal: AbortSignal.timeout(8000),
    } as unknown as GenerateOptions
    for await (const chunk of adapter.stream(request))
      chunks.push(chunk)
    const calls = chunks.flatMap(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call' ? [chunk.block] : [])
    const text = chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : []).join('')
    return { calls, text, finish: chunks.at(-1) }
  }
  function prompts(): Prompt[] {
    return readFileSync(join(cwd, 'prompts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  }
  return { run, messages, prompts, beginActivityCall }
}

describe.each(['array-pending', 'json-completed'])('agy native ask_question (%s) through the ACP adapter', (shape) => {
  it.each(['answered', 'cancelled'])('shows exactly one native question (card %s)', async (state) => {
    const { run, messages, prompts, beginActivityCall } = harness(shape)
    const first = await run()
    expect(first.calls.map(call => call.name)).toEqual(['ask_user_question'])
    expect(first.finish).toMatchObject({ type: 'finish', reason: { kind: 'tool-calls' } })
    expect(first.text).toBe('')
    expect(beginActivityCall).not.toHaveBeenCalled()
    expect(prompts()).toHaveLength(1)
    const call = first.calls[0]!
    const args = JSON.parse(call.arguments)
    expect(args.questions).toMatchObject([{
      id: expect.any(String),
      question: '选择要启用的平台',
      options: [{ label: 'Windows' }, { label: 'Linux' }, { label: 'macOS' }],
      multi_select: true,
    }])
    expect(args.timeout).toBe(-1)
    const cancelled = state === 'cancelled'
    const answers = [{ id: args.questions[0].id, selected: ['Windows', 'Linux'], custom: '也带上 FreeBSD' }]
    messages.push(
      { id: 'ask', role: 'assistant', content: [call] } as unknown as RequestMessage,
      { id: 'answer', role: 'tool', toolCallId: call.id, isError: cancelled, content: [{ type: 'text', text: cancelled ? 'Cancelled by user' : JSON.stringify({ answers }) }] } as unknown as RequestMessage,
    )
    const second = await run()
    expect(second.calls).toEqual([])
    expect(beginActivityCall).not.toHaveBeenCalled()
    const log = prompts()
    if (cancelled) {
      expect(log).toHaveLength(1)
      expect(second.text).not.toContain('选择要启用的平台')
      expect(second.text).not.toContain('已收到你的选择。')
      return
    }
    expect(log).toHaveLength(2)
    expect(log[1]).toMatchObject({ sessionId: log[0]!.sessionId, pid: log[0]!.pid })
    const followUp = log[1]!.prompt.map(block => block.text).join('')
    for (const choice of ['Windows', 'Linux', '也带上 FreeBSD'])
      expect(followUp).toContain(choice)
    expect(second.text).toBe('已收到你的选择。')
    expect(second.finish).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  }, 20000)
})
