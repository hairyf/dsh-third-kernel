import type { KernelId } from '../../shared/types'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { windowsNativeExecutable } from '../discovery'

export const NPM_PACKAGES = {
  codex: '@openai/codex',
  claude: '@anthropic-ai/claude-code',
} as const

export type InstallSource = { kind: 'agy', path: string } | { kind: 'npm', prefix: string, global: boolean }

export function agySource(displayPath: string, binDir: string, platform: string): InstallSource | undefined {
  const path = join(binDir, platform.startsWith('windows') ? 'agy.exe' : 'agy')
  if (isAbsolute(displayPath) && relative(path, displayPath) === '' && lstatSync(path, { throwIfNoEntry: false })?.isFile())
    return { kind: 'agy', path }
}

// Only accept the vendor package in a known npm prefix, never an arbitrary
// project node_modules directory inferred from a path on PATH.
export function npmSource(id: Exclude<KernelId, 'agy'>, displayPath: string, prefix: string, global: boolean): InstallSource | undefined {
  if (!isAbsolute(prefix) || !isAbsolute(displayPath))
    return undefined
  const modules = join(prefix, global && process.platform !== 'win32' ? 'lib' : '', 'node_modules')
  const bin = global ? join(prefix, process.platform === 'win32' ? '' : 'bin') : join(modules, '.bin')
  const pkg = join(modules, NPM_PACKAGES[id])
  try {
    if (relative(realpathSync(prefix), realpathSync(pkg)) !== relative(prefix, pkg)
      || JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).name !== NPM_PACKAGES[id]) {
      return undefined
    }
    const target = realpathSync(displayPath)
    const native = windowsNativeExecutable(bin, id)
    if (native && relative(native.file, target) === '')
      return { kind: 'npm', prefix, global }
    if (relative(bin, displayPath) === `${id}.cmd` && lstatSync(displayPath).isFile())
      return { kind: 'npm', prefix, global }
    if (relative(bin, displayPath) === id && target.startsWith(realpathSync(pkg) + sep))
      return { kind: 'npm', prefix, global }
  }
  catch {
    // Missing, invalid or linked outside the known prefix.
  }
}

export function releaseVersion(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  return /^v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\+[\w.-]+)?$/.exec(value.trim())?.[1]
}

export function isNewerVersion(latest: string | undefined, current: string | undefined): boolean {
  const candidate = releaseVersion(latest)
  const installed = releaseVersion(current)
  if (!candidate || !installed)
    return false
  const [a, preA] = candidate.split(/-(.*)/)
  const [b, preB] = installed.split(/-(.*)/)
  const parts = b.split('.')
  for (const [i, value] of a.split('.').entries()) {
    if (+value !== +parts[i])
      return +value > +parts[i]
  }
  if (!preA || !preB)
    return !preA && Boolean(preB)
  const left = preA.split('.')
  const right = preB.split('.')
  for (const [i, value] of left.entries()) {
    const other = right[i]
    if (other === undefined)
      return true
    if (value === other)
      continue
    if (/^\d+$/.test(value))
      return /^\d+$/.test(other) && +value > +other
    return /^\d+$/.test(other) || value > other
  }
  return false
}
