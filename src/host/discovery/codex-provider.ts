import { Buffer } from 'node:buffer'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import process from 'node:process'

const MAX_CONFIG_BYTES = 256 * 1024
const MAX_DEPTH = 48
const BUILTINS = new Set(['oss', 'ollama', 'lmstudio'])
const ESCAPES = new Map(Object.entries({ 'b': '\b', 't': '\t', 'n': '\n', 'f': '\f', 'r': '\r', 'e': '\x1B', '"': '"', '\\': '\\' }))
const NUMBER = /^(?:[+-]?(?:(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|inf|nan)|0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/u

function invalid(): never {
  throw new SyntaxError('Unsupported Codex configuration')
}

// Values we do not need (arrays and numbers) still occupy their keys. Maps
// keep quoted ids such as "my.work" and "__proto__" literal, never JS paths.
type Value = string | boolean | null | Table
class Table extends Map<string, Value> {
  constructor(public kind: 'implicit' | 'dotted' | 'explicit' | 'inline' | 'array') {
    super()
  }

  child(name: string): Table | undefined {
    const value = this.get(name)
    if (value === undefined)
      return undefined
    if (!(value instanceof Table) || value.kind === 'array')
      invalid()
    return value
  }

  name(key: string): string | undefined {
    const value = this.get(key)
    if (value !== undefined && typeof value !== 'string')
      invalid()
    return value?.trim() ? value : undefined
  }
}

/**
 * A read-only TOML subset for #4080. Consume the entire document, including
 * unrelated arrays/strings, before trusting a provider. Never echo its text.
 */
function parseConfig(text: string): Table {
  text = text.replace(/\r\n/g, '\n')
  for (const ch of text) {
    if ((ch < ' ' && ch !== '\n' && ch !== '\t') || ch === '\x7F')
      invalid()
  }
  let i = 0
  function consume(token: string): boolean {
    if (!text.startsWith(token, i))
      return false
    i += token.length
    return true
  }
  function spaces(): void {
    while (text[i] === ' ' || text[i] === '\t')
      i++
  }
  function trivia(): void {
    do {
      spaces()
      if (consume('#')) {
        while (i < text.length && text[i] !== '\n')
          i++
      }
    } while (consume('\n'))
  }

  function quoted(key: boolean): string {
    const quote = text[i++]
    const multiline = !key && consume(quote.repeat(2))
    if (multiline)
      consume('\n')
    let result = ''
    while (i < text.length) {
      const ch = text[i++]
      if (ch === quote) {
        if (!multiline)
          return result
        if (consume(quote.repeat(2))) {
          for (let n = 0; n < 2 && consume(quote); n++)
            result += quote
          return result
        }
      }
      if (!multiline && ch === '\n')
        invalid()
      if (quote !== '"' || ch !== '\\') {
        result += ch
        continue
      }
      if (multiline && [' ', '\t', '\n'].includes(text[i])) {
        spaces()
        if (!consume('\n'))
          invalid()
        do {
          spaces()
        } while (consume('\n'))
        continue
      }
      const escape = text[i++]
      const length = escape === 'x' ? 2 : escape === 'u' ? 4 : escape === 'U' ? 8 : 0
      if (!length) {
        result += ESCAPES.get(escape) ?? invalid()
        continue
      }
      const hex = text.slice(i, i + length)
      const point = Number.parseInt(hex, 16)
      if (hex.length !== length || !/^[\da-f]+$/iu.test(hex) || point > 0x10FFFF || (point >= 0xD800 && point <= 0xDFFF))
        invalid()
      result += String.fromCodePoint(point)
      i += length
    }
    return invalid()
  }

  // Dotted assignments and [headers] share key tokenization; only headers
  // may traverse an explicitly opened child table or the latest [[item]].
  function key(table: Table, header: boolean): [Table, string] {
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      spaces()
      let name: string
      if (text[i] === '"' || text[i] === '\'') {
        name = quoted(true)
      }
      else {
        const start = i
        while (i < text.length && /[\w-]/u.test(text[i]))
          i++
        if (i === start)
          invalid()
        name = text.slice(start, i)
      }
      spaces()
      if (!consume('.'))
        return [table, name]
      const child = table.get(name)
      if (child === undefined) {
        const next = new Table(header ? 'implicit' : 'dotted')
        table.set(name, next)
        table = next
      }
      else {
        if (!(child instanceof Table) || child.kind === 'inline' || (!header && ['array', 'explicit'].includes(child.kind)))
          invalid()
        if (!header)
          child.kind = 'dotted'
        table = child
      }
    }
    return invalid()
  }

  function assign(parent: Table, depth: number): void {
    const [target, name] = key(parent, false)
    if (target.has(name) || !consume('='))
      invalid()
    spaces()
    target.set(name, value(depth))
  }

  function value(depth: number): Value {
    if (depth > MAX_DEPTH)
      invalid()
    if (text[i] === '"' || text[i] === '\'')
      return quoted(false)
    if (text[i] === '{' || text[i] === '[') {
      const table = text[i++] === '{' ? new Table('inline') : null
      const close = table ? '}' : ']'
      trivia()
      while (!consume(close)) {
        if (table)
          assign(table, depth + 1)
        else
          value(depth + 1)
        trivia()
        if (consume(close))
          break
        if (!consume(','))
          invalid()
        trivia()
      }
      return table
    }
    const start = i
    while (i < text.length && !' \t\n,#}]'.includes(text[i]))
      i++
    const token = text.slice(start, i)
    if (token === 'true' || token === 'false')
      return token === 'true'
    if (!NUMBER.test(token))
      invalid()
    return null
  }

  const root = new Table('explicit')
  let current = root
  trivia()
  while (i < text.length) {
    if (consume('[')) {
      const array = consume('[')
      const [parent, name] = key(root, true)
      const previous = parent.get(name)
      if (!consume(array ? ']]' : ']'))
        invalid()
      if (previous !== undefined && (!(previous instanceof Table) || previous.kind !== (array ? 'array' : 'implicit')))
        invalid()
      current = previous instanceof Table && !array ? previous : new Table(array ? 'array' : 'explicit')
      if (!array)
        current.kind = 'explicit'
      parent.set(name, current)
    }
    else {
      assign(current, 0)
    }
    spaces()
    if (i < text.length && text[i] !== '#' && text[i] !== '\n')
      invalid()
    trivia()
  }
  return root
}

function skipsOpenAiAuth(root: Table): boolean {
  const profile = root.name('profile')
  const selected = profile ? root.child('profiles')?.child(profile) : undefined
  const provider = selected?.name('model_provider') ?? root.name('model_provider') ?? 'openai'
  const config = root.child('model_providers')?.child(provider)
  const requires = config?.get('requires_openai_auth')
  if (requires !== undefined && typeof requires !== 'boolean')
    return false
  if (provider === 'openai')
    return requires === false
  return requires !== true && (BUILTINS.has(provider) || config !== undefined)
}

/**
 * A provider choice changes what a negative account status means. It never
 * proves successful authentication, and auth.json is not a signal here.
 */
export async function codexConfigSkipsOpenAiAuth(env: NodeJS.ProcessEnv): Promise<boolean> {
  const variable = (name: string): string => {
    const key = process.platform === 'win32' ? Object.keys(env).find(k => k.toUpperCase() === name) : name
    return key ? env[key]?.trim() ?? '' : ''
  }
  const configured = variable('CODEX_HOME')
  const dir = configured || join(variable(process.platform === 'win32' ? 'USERPROFILE' : 'HOME') || homedir(), '.codex')
  if (!isAbsolute(dir))
    return false
  try {
    const file = await open(join(dir, 'config.toml'), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || !stat.size || stat.size > MAX_CONFIG_BYTES)
        return false
      // A concurrent rewrite must not turn the size check into an unbounded read.
      const bytes = Buffer.alloc(stat.size + 1)
      const { bytesRead } = await file.read(bytes)
      if (bytesRead !== stat.size)
        return false
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))
      return skipsOpenAiAuth(parseConfig(text))
    }
    finally {
      await file.close()
    }
  }
  catch {
    return false
  }
}
