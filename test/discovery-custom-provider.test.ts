import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KernelAuthManager } from '../src/host/auth'
import { KernelDiscovery } from '../src/host/discovery'
import { codexConfigSkipsOpenAiAuth } from '../src/host/discovery/codex-provider'

const CUSTOM = 'model_provider = "private-gw"\n[model_providers.private-gw]\nname = "Gateway"\nbase_url = "https://example.invalid/v1#fragment"\n'
const roots: string[] = []

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tk-provider-'))
  roots.push(root)
  const home = join(root, 'home')
  const dir = join(root, 'profile')
  mkdirSync(join(home, '.codex'), { recursive: true })
  mkdirSync(dir)
  const env = { HOME: home, USERPROFILE: home, CODEX_HOME: dir, ELECTRON_RUN_AS_NODE: '1' }
  const config = join(dir, 'config.toml')
  return { root, home, config, env }
}

function stub() {
  const { root, config, env } = fixture()
  const script = join(root, 'cli.mjs')
  const state = join(root, 'status.json')
  writeFileSync(config, CUSTOM)
  writeFileSync(script, `
    import { readFileSync, writeFileSync } from 'node:fs'
    const [file, ...args] = process.argv.slice(2)
    const { text, code } = JSON.parse(readFileSync(file, 'utf8'))
    switch (args.join(' ')) {
      case '--version': console.log('codex-cli 1.2.3'); break
      case 'login status': console.error(text); process.exitCode = code; break
      case 'login --device-auth': break // exits 0 without changing the account
      case 'logout':
        if (code !== 0) process.exitCode = 1
        else writeFileSync(file, JSON.stringify({ text: 'Not logged in', code: 1 }))
        break
      default: process.exitCode = 99
    }
  `)
  const status = (text: string, code: number) => writeFileSync(state, JSON.stringify({ text, code }))
  status('Not logged in', 1)
  const executable = { file: process.execPath, prefixArgs: [script, state], displayPath: script, env }
  const discovery = new KernelDiscovery({ resolveExecutable: async () => executable })
  return { config, env, discovery, executable, status }
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})

describe('codex provider-aware inventory (#4080)', () => {
  it('distinguishes an exempt provider from both a verified login and an inconclusive probe within the TTL', { timeout: 15000 }, async () => {
    const { config, env, discovery, executable, status } = stub()
    expect(existsSync(join(env.CODEX_HOME, 'auth.json'))).toBe(false)
    const first = await discovery.detectOne('codex')
    expect(first).toMatchObject({ installed: true, auth: 'unknown', authViaProvider: true })
    expect(first.authDetail).not.toContain('private-gw')
    expect(await discovery.probeAuth('codex', executable, undefined, { raw: true })).toMatchObject({ auth: 'missing' })
    status('Logged in using ChatGPT', 0)
    expect(await discovery.recheckAuth('codex')).toMatchObject({ auth: 'ok' })
    expect(await discovery.detectOne('codex')).not.toHaveProperty('authViaProvider')
    status('{"loggedIn":false}', 0)
    expect((await discovery.recheckAuth('codex')).authViaProvider).toBe(true)
    for (const [message, code] of [['', 0], ['ok', 0], ['Cannot tell if logged in', 0], ['offline', 1], ['Signed in', 1], ['Not logged in'.repeat(2000), 1]] as const) {
      status(message, code)
      const item = await discovery.recheckAuth('codex')
      expect(item.auth).toBe('unknown')
      expect(item).not.toHaveProperty('authViaProvider')
    }
    status('{"signedIn":true}', 0)
    expect((await discovery.recheckAuth('codex')).auth).toBe('ok')
    status('Not logged in', 1)
    expect((await discovery.recheckAuth('codex')).authViaProvider).toBe(true)
    writeFileSync(config, `${CUSTOM}requires_openai_auth = true`)
    const standard = await discovery.recheckAuth('codex')
    expect(standard.auth).toBe('missing')
    expect(standard).not.toHaveProperty('authViaProvider')
  })

  it('uses only the selected profile directory, ignoring relative CODEX_HOME, directories and oversized files', async () => {
    const { env, home, config } = fixture()
    writeFileSync(join(home, '.codex', 'config.toml'), CUSTOM)
    expect(await codexConfigSkipsOpenAiAuth({ ...env, CODEX_HOME: '' })).toBe(true)
    expect(await codexConfigSkipsOpenAiAuth({ ...env, CODEX_HOME: 'relative' })).toBe(false)
    expect(await codexConfigSkipsOpenAiAuth(env)).toBe(false)
    writeFileSync(config, `${CUSTOM}#${'x'.repeat(256 * 1024)}`)
    expect(await codexConfigSkipsOpenAiAuth(env)).toBe(false)
    const directory = fixture()
    mkdirSync(directory.config)
    expect(await codexConfigSkipsOpenAiAuth(directory.env)).toBe(false)
  })

  it('recognizes quoted profile overrides, dotted keys, builtins, nested inline tables and multiline escapes', async () => {
    const { env, config } = fixture()
    for (const text of [
      CUSTOM,
      ...['oss', 'ollama', 'lmstudio'].map(id => `model_provider = "${id}"`),
      '[model_providers.openai]\nrequires_openai_auth = false',
      '\uFEFFprofile = "my.work"\nmodel_provider = "unknown"\n[profiles."my.work"]\nmodel_provider = \'my.gw\'\n[model_providers.\'my.gw\']\nname = "Gateway"',
      'profile = "my.work"\nprofiles."my.work".model_provider = "my.gw"\nmodel_providers."my.gw" = {}',
      'profile = "local"\nprofiles.local = {model_provider = "gw"}\nmodel_providers = {\n gw = { name = "GW", # note\n base_url = "https://example.invalid/#hi", },\n}',
      'model_provider = "gw"\n[model_providers]\ngw = {}',
      'model_provider = "gw"\nmodel_providers.gw = {}',
      'model_provider = "ollama"\nnotes = "a\\eb\\x41c"',
      'model_provider = "ollama"\nnotes = """one \\  \n two"""\n',
      'model_provider = "ollama"\r\nnotes = """one \\\t\r\n two"""\r\n',
      `${CUSTOM}notes = """\nrequires_openai_auth = true\n"""\n# requires_openai_auth = true`,
      `${CUSTOM}list = [1, ["#", 2.5], { requires_openai_auth = true }]`,
    ]) {
      writeFileSync(config, text)
      expect(await codexConfigSkipsOpenAiAuth(env), text).toBe(true)
    }
  })

  it('rejects spoofed, undefined, OpenAI-dependent, malformed and over-nested providers', async () => {
    const { env, config } = fixture()
    for (const text of [
      '',
      'model_provider = "unknown"',
      'model_provider = "ollama"\n[model_providers.ollama]\nrequires_openai_auth = true',
      'model_provider = "gw"\n[model_providers]\ngw = { requires_openai_auth = true }',
      `profile = "cloud"\nprofiles.cloud = {model_provider = "openai"}\n${CUSTOM}`,
      '# model_provider = "ollama"\nmessage = "# [model_providers.openai]"',
      `notes = """\n${CUSTOM}"""\npoem = '''\n${CUSTOM}'''`,
      `model_provider = "private-gw"\nnotes = ["""\n${CUSTOM}""", # [model_providers.private-gw]\n]`,
      `${CUSTOM}requires_openai_auth = "false"`,
      `${CUSTOM}requires_openai_auth = true\nrequires_openai_auth = false`,
      `${CUSTOM}notes = """one\rtwo"""`,
      `${CUSTOM}notes = """one\\\r"""`,
      `${CUSTOM}notes = "\\xZZ"`,
      `${CUSTOM}notes = "\\x4"`,
      `${CUSTOM}notes = "\\uD800"`,
      `${CUSTOM}nested = ${'['.repeat(1000)}${']'.repeat(1000)}`,
      ...['{name = "X"', '{name = "X" requires_openai_auth = true}', '{name "X"}', '{ = "X"}', '{name = }', '{requires_openai_auth = yes}', 'false', '[]'].map(value => `model_provider = "gw"\nmodel_providers.gw = ${value}`),
    ]) {
      writeFileSync(config, text)
      expect(await codexConfigSkipsOpenAiAuth(env), text).toBe(false)
    }
  })

  it('rejects credential-less exit 0, verifies idempotent logout and restores provider status after logout', async () => {
    vi.stubEnv('https_proxy', 'http://proxy.invalid')
    const { discovery, status } = stub()
    const auth = new KernelAuthManager({ discovery, openBrowser: vi.fn() })
    try {
      await auth.start('codex')
      await vi.waitFor(() => expect(auth.status('codex')).toMatchObject({ state: 'failed', error: 'auth-failed' }))
      expect(await discovery.detectOne('codex')).toMatchObject({ auth: 'unknown', authViaProvider: true })
      await auth.logout('codex') // nonzero exit, but the account is already out
      status('Logged in using ChatGPT', 0)
      expect((await discovery.detectOne('codex')).auth).toBe('ok')
      await auth.logout('codex')
      expect(await discovery.detectOne('codex')).toMatchObject({ auth: 'unknown', authViaProvider: true })
      status('offline', 1)
      await expect(auth.logout('codex')).rejects.toThrow('codex logout failed')
    }
    finally {
      await auth.dispose()
    }
  })
})
