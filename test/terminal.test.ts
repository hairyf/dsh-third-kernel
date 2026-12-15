import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runBoundedCommand } from '../src/host/utils/process'
import { canEnableTerminal, disableTerminal, enableTerminal, terminalAvailable } from '../src/host/utils/terminal'

vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<{ default: NodeJS.Process }>()
  return { default: { ...actual.default, platform: 'win32', arch: 'x64' } }
})

vi.mock('../src/host/utils/process', () => ({
  envForExecutable: (_file: string, extra: NodeJS.ProcessEnv) => extra,
  runBoundedCommand: vi.fn(async () => ({ code: 0 })),
}))

let temp: string
let bin: string
const signal = new AbortController().signal

function native(relative: string) {
  const file = join(temp, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'fixture')
  return { file, prefixArgs: [], displayPath: file }
}

beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'tk test-')))
  bin = join(temp, 'dsh-third-kernel', 'bin')
  vi.stubEnv('LOCALAPPDATA', temp)
  vi.stubEnv('SystemRoot', join(temp, 'Windows'))
  vi.stubEnv('DSH_NODE_EXECUTABLE', join(temp, 'Desktop', 'Host.exe'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  rmSync(temp, { recursive: true, force: true })
})

describe('terminal launchers on Windows', () => {
  it.each([
    ['agy', 'agy/bin/agy.exe'],
    ['claude', 'dsh-third-kernel/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'],
    ['codex', 'Desktop/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'],
  ] as const)('publishes only a private entry for %s and removes it without touching the CLI', async (id, path) => {
    const executable = native(path)
    const launcher = join(bin, `${id}.cmd`)
    expect(canEnableTerminal(id, executable)).toBe(true)
    expect(terminalAvailable(id, executable)).toBe(false)
    expect(runBoundedCommand).not.toHaveBeenCalled()
    await enableTerminal(id, executable, signal)
    await enableTerminal(id, executable, signal)
    expect(terminalAvailable(id, executable)).toBe(true)
    expect(runBoundedCommand).toHaveBeenCalledTimes(1)
    const [file, args, options] = vi.mocked(runBoundedCommand).mock.calls[0]
    expect(file).toBe(join(temp, 'Windows/System32/WindowsPowerShell/v1.0/powershell.exe'))
    expect(args[3]).toContain('DoNotExpandEnvironmentNames')
    expect(args[3]).toContain('SetValue(\'Path\', $next, $kind)')
    expect(args[3]).not.toContain(temp)
    expect(options?.env?.TK_TERMINAL_DIR).toBe(bin)
    expect(readFileSync(launcher, 'utf8')).toContain(`%~dp0..\\${id}-native\\${id}.exe`)
    disableTerminal(id)
    expect(existsSync(launcher)).toBe(false)
    expect(existsSync(executable.file)).toBe(true)
  })

  it('rejects unmanaged binaries, JS shims and foreign files', async () => {
    expect(canEnableTerminal('agy', native('third-party/agy.exe'))).toBe(false)
    const executable = native('agy/bin/agy.exe')
    expect(canEnableTerminal('agy', { ...executable, prefixArgs: ['something.js'] })).toBe(false)
    const command = native('dsh-third-kernel/bin/agy.cmd')
    await expect(enableTerminal('agy', executable, signal)).rejects.toThrow('unmanaged')
    disableTerminal('agy')
    expect(readFileSync(command.file, 'utf8')).toBe('fixture')
    expect(runBoundedCommand).not.toHaveBeenCalled()
  })

  it('rejects redirected private directories and cancelled requests', async () => {
    const executable = native('agy/bin/agy.exe')
    await expect(enableTerminal('agy', executable, AbortSignal.abort())).rejects.toThrow()
    symlinkSync(dirname(executable.file), dirname(bin), 'junction')
    expect(canEnableTerminal('agy', executable)).toBe(false)
    expect(runBoundedCommand).not.toHaveBeenCalled()
  })

  it('rolls back the junction if the user PATH update fails', async () => {
    const executable = native('agy/bin/agy.exe')
    vi.mocked(runBoundedCommand).mockRejectedValueOnce(new Error('denied'))
    await expect(enableTerminal('agy', executable, signal)).rejects.toThrow('denied')
    expect(existsSync(join(dirname(bin), 'agy-native'))).toBe(false)
    expect(terminalAvailable('agy', executable)).toBe(false)
  })
})
