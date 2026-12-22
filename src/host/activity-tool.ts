import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { ToolCallKind, ToolCallView, ToolDefinition, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { KernelId } from '../shared/types'
import type { KernelActivityCalls, KernelActivityResult } from './activity-calls'
import type { DriverToolKind } from './drivers'
import { KERNEL_ACTIVITY_TOOL_NAME } from './activity-calls'
import { activityDiagnostic } from './utils/activity-diagnostic'

interface ActivityToolArgs {
  readonly activityId: string
  readonly kernel: KernelId
  readonly kind: DriverToolKind
  readonly name: string
  readonly title: string
  readonly detail?: string
  readonly command?: string
  readonly cwd?: string
}

const TOOL_KINDS: readonly DriverToolKind[] = ['command', 'edit', 'read', 'search', 'mcp', 'web', 'other']
const KERNELS: readonly KernelId[] = ['codex', 'claude', 'agy']

function toolCallKind(kind: DriverToolKind): ToolCallKind {
  if (kind === 'command')
    return 'execute'
  if (kind === 'edit')
    return 'edit'
  if (kind === 'read')
    return 'read'
  if (kind === 'search')
    return 'search'
  if (kind === 'web')
    return 'fetch'
  return 'other'
}

function resultText(result: KernelActivityResult): string {
  const tail = result.durationMs !== undefined ? `\n\n[completed in ${result.durationMs}ms]` : ''
  const output = result.output ?? ''
  return output === '' ? (tail.trim() || result.title) : `${output}${tail}`
}

/**
 * Inert DSH tool that renders a local kernel's already-executed tool call.
 * Its body only waits for the kernel's terminal event; it never runs the
 * command, edits a file, or calls an MCP server.
 */
export function kernelActivityTool(calls: KernelActivityCalls): ToolDefinition {
  return {
    name: KERNEL_ACTIVITY_TOOL_NAME,
    description: 'Display card for a tool that a local CLI kernel has already executed. The adapter emits it to show pending, completed, and failed kernel operations; do not call it yourself.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        activityId: { type: 'string', description: 'Adapter-issued identity correlating this card with the kernel event.' },
        kernel: { type: 'string', enum: [...KERNELS] },
        kind: { type: 'string', enum: [...TOOL_KINDS] },
        name: { type: 'string', description: 'Original tool name reported by the kernel.' },
        title: { type: 'string', description: 'Display title for the operation.' },
        detail: { type: 'string' },
        command: { type: 'string' },
        cwd: { type: 'string' },
      },
      required: ['activityId', 'kernel', 'kind', 'name', 'title'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['completed', 'failed'] },
          kernel: { type: 'string', enum: [...KERNELS] },
          kind: { type: 'string', enum: [...TOOL_KINDS] },
          name: { type: 'string' },
          title: { type: 'string' },
          detail: { type: 'string' },
          command: { type: 'string' },
          cwd: { type: 'string' },
          output: { type: 'string' },
          exitCode: { type: 'number' },
          durationMs: { type: 'number' },
        },
        required: ['status', 'kernel', 'kind', 'name', 'title'],
      },
      render: (_args, value) => {
        const result = value as unknown as KernelActivityResult
        return [{ type: 'text', text: resultText(result) }]
      },
      presentationMeta: (_args, value) => value,
    },
    host: 'independent',
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = args as ActivityToolArgs
      if (typeof input?.activityId !== 'string' || input.activityId === '')
        throw new Error('Missing kernel activity identity.')
      const result = await calls.wait(input.activityId, exec.signal)
      if (result.status === 'failed') {
        const facts = [
          ...(result.exitCode !== undefined ? [`exit code ${result.exitCode}`] : []),
          ...(result.durationMs !== undefined ? [`${result.durationMs}ms`] : []),
        ]
        const title = activityDiagnostic(result.title)
        const reason = activityDiagnostic(result.output ?? '')
        const file = result.kind === 'read' || result.kind === 'edit' || /^file\s/i.test(title)
        const fallback = file ? '内核未提供具体错误原因，请核对文件路径和访问权限。' : '内核未提供具体错误原因。'
        const tail = reason && reason !== title ? reason : fallback
        throw new Error(`Kernel tool failed${facts.length > 0 ? ` (${facts.join(', ')})` : ''}: ${title}\n${tail}`)
      }
      return result
    },
    presentCall(args): ToolCallView | undefined {
      const input = args as ActivityToolArgs
      if (typeof input?.title !== 'string')
        return undefined
      if (input.kind === 'command') {
        return {
          card: 'terminal',
          title: input.command ?? input.title,
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.detail ? { description: input.detail.split('\n')[0]!.slice(0, 240) } : {}),
        }
      }
      return {
        card: 'generic',
        title: input.title,
        kind: toolCallKind(input.kind),
        ...(input.detail ? { rawInput: input.detail } : input.command ? { rawInput: input.command } : {}),
      }
    },
    presentResult(_args, result): ToolResultView | undefined {
      if (result.isError)
        return undefined
      const value = result.meta as KernelActivityResult | undefined
      if (value === undefined || typeof value !== 'object')
        return undefined
      const tail = value.durationMs !== undefined ? `\n\n[completed in ${value.durationMs}ms]` : ''
      if (value.kind === 'command') {
        return {
          card: 'terminal',
          title: value.command ?? value.title,
          ...(value.output !== undefined ? { output: `${value.output}${tail}` } : tail !== '' ? { output: tail.trim() } : {}),
          ...(value.exitCode !== undefined ? { exitCode: value.exitCode } : {}),
        }
      }
      const content: ContentBlock[] = [{ type: 'text', text: resultText(value) }]
      return { card: 'generic', title: value.title, content }
    },
  }
}
