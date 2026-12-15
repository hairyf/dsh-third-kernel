import type { KernelId } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'
import process from 'node:process'
import { isKernelId, KERNEL_IDS } from '../../shared/constants'
import { managedAgyBinDir, managedNpmPrefixDir, windowsNativeExecutable } from '../discovery'
import { envForExecutable, runBoundedCommand } from './process'

// Keep unexpanded variables and the original registry type, never DSH's private PATH.
const ADD_USER_PATH = String.raw`
$ErrorActionPreference = 'Stop'
$dir = $env:TK_TERMINAL_DIR
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $raw = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
  $kind = if ($null -eq $raw) { 'ExpandString' } else { $key.GetValueKind('Path') }
  if ([string]$kind -notin @('String', 'ExpandString')) { throw 'Unsupported PATH value type' }
  foreach ($entry in ($key.GetValue('Path', '') -split ';')) {
    if ($entry.Trim().Trim('"').TrimEnd('\') -eq $dir) { exit 0 }
  }
  $next = [string]$raw
  if ($next -and !$next.EndsWith(';')) { $next += ';' }
  $next += $dir
  if ($next.Length -ge 32767) { throw 'User PATH is too long' }
  $key.SetValue('Path', $next, $kind)
} finally { $key.Dispose() }
try {
  Add-Type -Namespace ThirdKernel -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hwnd, uint msg, System.IntPtr wp, string lp, uint flags, uint timeout, out System.IntPtr result);'
  $result = [IntPtr]::Zero
  [void][ThirdKernel.Native]::SendMessageTimeout(65535, 26, 0, 'Environment', 2, 1000, [ref]$result)
} catch { }
`

function terminalPaths(id: KernelId): { bin: string, launcher: string, target: string } | undefined {
  const local = process.env.LOCALAPPDATA
  if (process.platform !== 'win32' || !isKernelId(id) || !local || !isAbsolute(local) || /[;%"\r\n]|^\\\\/.test(local))
    return undefined
  const root = join(local, 'dsh-third-kernel')
  const bin = join(root, 'bin')
  if ([root, bin].some(path => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()))
    return undefined
  return { bin, launcher: join(bin, `${id}.cmd`), target: join(root, `${id}-native`) }
}

// Only the user's terminal runs this fixed launcher. A directory junction lets the
// vendor binary find its siblings and keeps even non-ASCII paths out of batch text.
function launcherText(id: KernelId): string {
  return `@rem dsh-third-kernel\r\n@setlocal DisableDelayedExpansion\r\n@"%~dp0..\\${id}-native\\${id}.exe" %*\r\n`
}

function ownedLauncher(file: string, id: KernelId): boolean {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  const text = launcherText(id)
  return Boolean(stat?.isFile() && stat.size === text.length && readFileSync(file, 'utf8') === text)
}

export function canEnableTerminal(id: KernelId, executable: ResolvedExecutable): boolean {
  try {
    if (!terminalPaths(id) || executable.prefixArgs.length || !isAbsolute(executable.file))
      return false
    const file = realpathSync(executable.file)
    if (!statSync(file).isFile() || file.toLowerCase() !== executable.file.toLowerCase())
      return false
    if (id === 'agy')
      return file.toLowerCase() === join(managedAgyBinDir(), 'agy.exe').toLowerCase()
    const roots = [managedNpmPrefixDir(), dirname(process.execPath)]
    if (process.env.APPDATA)
      roots.push(join(process.env.APPDATA, 'npm'))
    if (process.env.DSH_NODE_EXECUTABLE)
      roots.push(dirname(process.env.DSH_NODE_EXECUTABLE))
    return roots.some(root => file.toLowerCase().startsWith(`${root}${sep}`.toLowerCase())
      && windowsNativeExecutable(root, id)?.file === file)
  }
  catch {
    return false
  }
}

/** Check only our entry: the desktop process PATH is not the user's shell PATH. */
export function terminalAvailable(id: KernelId, executable: ResolvedExecutable): boolean {
  if (process.platform !== 'win32')
    return true
  try {
    const paths = terminalPaths(id)
    return Boolean(paths && ownedLauncher(paths.launcher, id)
      && realpathSync(join(paths.target, `${id}.exe`)) === realpathSync(executable.file))
  }
  catch {
    return false
  }
}

export async function enableTerminal(id: KernelId, executable: ResolvedExecutable, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const paths = terminalPaths(id)
  const system = process.env.SystemRoot
  if (!paths || !system || !isAbsolute(system) || !canEnableTerminal(id, executable))
    throw new Error('Unsupported terminal installation.')

  const { bin, launcher, target } = paths
  mkdirSync(bin, { recursive: true })
  for (const file of readdirSync(bin)) {
    if (!KERNEL_IDS.some(key => file === `${key}.cmd` && ownedLauncher(join(bin, file), key)))
      throw new Error('The terminal directory contains an unmanaged file.')
  }
  if (terminalAvailable(id, executable))
    return
  disableTerminal(id)
  symlinkSync(dirname(executable.file), target, 'junction')
  try {
    const powershell = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const result = await runBoundedCommand(powershell, ['-NoProfile', '-NonInteractive', '-Command', ADD_USER_PATH], {
      env: envForExecutable(powershell, { TK_TERMINAL_DIR: bin }),
      signal,
      timeoutMs: 15_000,
    })
    signal.throwIfAborted()
    if (result.code !== 0)
      throw new Error('Could not update the user PATH.')
    writeFileSync(launcher, launcherText(id), { flag: 'wx' })
  }
  catch (error) {
    unlinkSync(target)
    throw error
  }
}

export function disableTerminal(id: KernelId): void {
  const paths = terminalPaths(id)
  if (!paths || !ownedLauncher(paths.launcher, id))
    return
  unlinkSync(paths.launcher)
  if (lstatSync(paths.target, { throwIfNoEntry: false })?.isSymbolicLink())
    unlinkSync(paths.target)
}
