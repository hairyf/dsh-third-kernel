import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { KernelActivityCalls } from '../src/host/activity-calls'
import { kernelActivityTool } from '../src/host/activity-tool'

function exec(): ToolRunContext {
  return { signal: new AbortController().signal } as unknown as ToolRunContext
}

const args = {
  activityId: 'c1',
  kernel: 'codex' as const,
  kind: 'command' as const,
  name: 'commandExecution',
  title: 'echo hi',
  command: 'echo hi',
  cwd: '/work',
}

describe('kernel activity observer tool', () => {
  it('waits for the kernel completion and returns its canonical status/output', async () => {
    const calls = new KernelActivityCalls()
    const tool = kernelActivityTool(calls)
    const handle = calls.open('s1', 'c1')
    const running = tool.execute(args, exec())
    const card = tool.presentCall?.(args)
    expect(card).toMatchObject({ card: 'terminal', title: 'echo hi', cwd: '/work' })

    handle.complete({
      status: 'completed',
      kernel: 'codex',
      kind: 'command',
      name: 'commandExecution',
      title: 'echo hi',
      command: 'echo hi',
      cwd: '/work',
      output: 'hi\n',
      exitCode: 0,
      durationMs: 12,
    })
    const result = await running
    expect(result).toMatchObject({
      status: 'completed',
      output: 'hi\n',
      exitCode: 0,
      durationMs: 12,
    })
    const view = tool.presentResult?.(args, {
      content: [{ type: 'text', text: 'hi\n' }],
      isError: false,
      meta: result as never,
    })
    expect(view).toMatchObject({ card: 'terminal', title: 'echo hi', exitCode: 0 })
    expect(view && 'output' in view ? view.output : '').toContain('completed in 12ms')
  })

  it('rejects a failed kernel tool with its exit code, duration and output', async () => {
    const calls = new KernelActivityCalls()
    const tool = kernelActivityTool(calls)
    const handle = calls.open('s1', 'c2')
    const running = tool.execute({ ...args, activityId: 'c2' }, exec())
    handle.complete({
      status: 'failed',
      kernel: 'codex',
      kind: 'command',
      name: 'commandExecution',
      title: 'echo hi',
      exitCode: 1,
      durationMs: 20,
      output: 'bad',
    })
    await expect(running).rejects.toThrow('Kernel tool failed (exit code 1, 20ms): echo hi\nbad')
  })

  it('fails every waiter of a session when it closes', async () => {
    const calls = new KernelActivityCalls()
    calls.open('s1', 'c3')
    const running = calls.wait('c3')
    calls.failSession('s1', new Error('session closed'))
    await expect(running).rejects.toThrow('session closed')
  })

  it.each([
    [undefined, '内核未提供具体错误原因，请核对文件路径和访问权限。'],
    ['EACCES: permission denied', 'EACCES: permission denied'],
    ['ENOENT: no such file or directory', 'ENOENT: no such file or directory'],
    ['I/O error: password=do-not-log\nsecret file body', 'I/O error: [redacted]'],
  ])('preserves a failed file activity with a safe diagnosis for %s', async (output, expected) => {
    const calls = new KernelActivityCalls()
    const tool = kernelActivityTool(calls)
    const handle = calls.open('s', 'file')
    const input = { activityId: 'file', kernel: 'agy', kind: 'read', name: 'read', title: 'File /C:/example/test.md' } as const
    const running = tool.execute(input, exec())
    handle.complete({ ...input, status: 'failed', durationMs: 10, output })
    await expect(running).rejects.toMatchObject({ message: `Kernel tool failed (10ms): File C:/example/test.md\n${expected}` })
  })
})
