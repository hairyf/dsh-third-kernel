import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'

export interface CodexConfigUpdate {
  readonly path: string
  readonly changed: boolean
}

export interface CodexConfigOptions {
  env?: NodeJS.ProcessEnv
  home?: string
  /** Override the resolved config path (primarily for tests). */
  path?: string
}

function expandHome(path: string, home: string): string {
  if (path === '~')
    return home
  if (path.startsWith('~/') || path.startsWith('~\\'))
    return join(home, path.slice(2))
  return path
}

/**
 * Resolve the Codex user config path, mirroring the CLI's `CODEX_HOME`
 * override and falling back to `~/.codex/config.toml`.
 */
export function codexConfigPath(options: CodexConfigOptions = {}): string {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const overridden = env.CODEX_HOME?.trim()
  if (overridden) {
    const expanded = expandHome(overridden, home)
    return join(isAbsolute(expanded) ? expanded : resolve(expanded), 'config.toml')
  }
  return join(home, '.codex', 'config.toml')
}

const ROOT_FORCED_LOGIN_RE = /^\uFEFF?[ \t]*(?:forced_login_method|"forced_login_method"|'forced_login_method')[ \t]*=/
const TABLE_HEADER_RE = /^[ \t]*\[/

/**
 * Comment out top-level `forced_login_method` assignments while preserving
 * comments, newlines, BOM and unrelated tables byte-for-byte.
 */
export function commentOutForcedLoginMethod(content: string): { content: string, changed: boolean } {
  const lines = content.split(/(?<=\n)/)
  let inTable = false
  let changed = false
  const output = lines.map((line) => {
    const body = line.replace(/\r?\n$/, '')
    if (TABLE_HEADER_RE.test(body)) {
      inTable = true
      return line
    }
    if (inTable || !ROOT_FORCED_LOGIN_RE.test(body))
      return line
    changed = true
    const bom = body.startsWith('\uFEFF') ? '\uFEFF' : ''
    const rest = body.slice(bom.length)
    const indent = /^[ \t]*/.exec(rest)?.[0] ?? ''
    return `${bom}${indent}# ${rest.slice(indent.length)}${line.slice(body.length)}`
  })
  return { content: output.join(''), changed }
}

/**
 * Remove the local ChatGPT login restriction by commenting out the top-level
 * `forced_login_method` key in the user's Codex `config.toml`.
 */
export function allowCodexChatGptLogin(options: CodexConfigOptions = {}): CodexConfigUpdate {
  const path = options.path ?? codexConfigPath(options)
  if (!existsSync(path))
    return { path, changed: false }
  const original = readFileSync(path, 'utf8')
  const { content, changed } = commentOutForcedLoginMethod(original)
  if (!changed)
    return { path, changed: false }
  writeFileSync(path, content, 'utf8')
  return { path, changed: true }
}
