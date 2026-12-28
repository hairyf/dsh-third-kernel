import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ReactNode } from 'react'
import type { LocalKernelAdapter } from '../src/host/adapter'
import type { ResolvedExecutable } from '../src/host/discovery'
import type { KernelHostHandle } from '../src/host/service/kernel'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KernelAuthManager } from '../src/host/auth'
import { canUseKernel, providerFromKernelId } from '../src/shared/constants'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, disabled }: { children: ReactNode, disabled?: boolean }) => createElement('button', { disabled }, children),
  Input: ({ type }: { type: string }) => createElement('input', { type }),
  Menu: () => null,
  MenuItemButton: () => null,
  Modal: ({ children, footer }: { children: ReactNode, footer: ReactNode }) => [children, footer],
  StateDot: () => null,
  Tag: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}))

const { KernelDiscovery } = await import('../src/host/discovery')
const { kernel } = await import('../src/host/service/kernel')
const { KernelClientStore } = await import('../src/client/store/kernel-store')
const { kernelActions, KernelSettings } = await import('../src/client/components/kernel-settings')
const { KernelModal } = await import('../src/client/components/kernel-modal')

const ISSUE_STATUS = readFileSync(new URL('./fixtures/agy-gateway-status.txt', import.meta.url), 'utf8')
const GATEWAY_LINE = ISSUE_STATUS.trim()
const tempDirs: string[] = []
const handles: KernelHostHandle[] = []

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-tk-agy-gateway-')))
  tempDirs.push(dir)
  return dir
}

function scriptExecutable(source: string): ResolvedExecutable {
  const file = join(makeTempDir(), 'agy.mjs')
  writeFileSync(file, source)
  return { file: process.execPath, prefixArgs: [file], displayPath: file }
}

function statusExecutable(stdout: string, stderr = '', code = 0): ResolvedExecutable {
  const script = `process.stdout.write(${JSON.stringify(stdout)});process.stderr.write(${JSON.stringify(stderr)});process.exitCode=${code}`
  return { file: process.execPath, prefixArgs: ['-e', script, '--'], displayPath: 'fake-agy' }
}

function statefulStatusStub(stateFile: string, logFile: string): ResolvedExecutable {
  return scriptExecutable(`
    import { appendFileSync, readFileSync } from 'node:fs'
    const state = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, 'utf8'))
    const args = process.argv.slice(2)
    appendFileSync(${JSON.stringify(logFile)}, args.join(' ') + '\\n')
    if (args[0] === '--version') { console.log('1.6.4'); process.exit(0) }
    if (args[0] === 'login' && args[1] === '--status') {
      if (state.stdout) process.stdout.write(state.stdout)
      if (state.stderr) process.stderr.write(state.stderr)
      process.exit(state.code ?? 0)
    }
    process.exit(1)
  `)
}

function gatewayStubSource(logFile: string): string {
  return `
    import { appendFileSync } from 'node:fs'
    import readline from 'node:readline'
    const args = process.argv.slice(2)
    appendFileSync(${JSON.stringify(logFile)}, args.join(' ') + '\\n')
    if (args[0] === '--version') { console.log('1.6.4'); process.exit(0) }
    if (args[0] === 'login') {
      if (args[1] === '--status') { process.stdout.write(${JSON.stringify(`${GATEWAY_LINE}\n`)}); process.exit(0) }
      process.exit(2)
    }
    if (args[0] === 'models') { console.log('gemini-4-helium\\tGemini 4 Helium'); process.exit(0) }
    if (args[0] !== 'acp') process.exit(2)
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    const applied = []
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } })
      }
      else if (msg.method === 'session/new') {
        send({ jsonrpc: '2.0', id: msg.id, result: {
          sessionId: 'agy_gateway',
          configOptions: [
            { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Ask' }, { value: 'accept-edits', name: 'Accept Edits' }, { value: 'auto', name: 'Auto' }] },
            { id: 'model', category: 'model', currentValue: 'gemini-4-helium', options: [{ value: 'gemini-4-helium', name: 'Gemini 4 Helium' }] },
            { id: 'thought', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
          ],
        } })
      }
      else if (msg.method === 'session/set_config_option') {
        applied.push(msg.params.configId + '=' + msg.params.value)
        send({ jsonrpc: '2.0', id: msg.id, result: {} })
      }
      else if (msg.method === 'session/prompt') {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy_gateway', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'gateway:' + applied.join(',') } } } })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 3, cachedReadTokens: 0 } } })
      }
    })
  `
}

afterEach(async () => {
  await Promise.all(handles.splice(0).map(handle => handle.dispose()))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('agy gateway sign-in status (#38)', () => {
  it('keeps the exact status output reported in the issue as its fixture', () => {
    // Windows checkouts may convert the fixture's single line ending to CRLF.
    expect(ISSUE_STATUS.replaceAll('\r\n', '\n')).toBe('Signed in via Enterprise LLM Gateway (https://<gateway-host>).\n')
  })

  it.each([
    ['issue fixture', GATEWAY_LINE],
    ['lowercase', 'signed in via enterprise llm gateway (https://gateway.example.com).'],
    ['uppercase', 'SIGNED IN VIA ENTERPRISE LLM GATEWAY (HTTPS://GATEWAY.EXAMPLE.COM).'],
    ['without terminal punctuation', 'Signed in via Enterprise LLM Gateway (https://gateway.example.com)'],
    ['exclamation mark', 'Signed in via Enterprise LLM Gateway (https://gateway.example.com)!'],
    ['parenthesized host with port and path', 'Signed in via Enterprise LLM Gateway (https://gateway.example.com:8443/llm/v1?tenant=team-a&region=us-east-1).'],
    ['parenthesized IPv6 host', 'Signed in via Enterprise LLM Gateway (http://[::1]:8443).'],
    ['CRLF and ANSI colors', '\u001B[32mSigned in via Enterprise LLM Gateway (https://gateway.example.com).\u001B[0m\r\n'],
    ['signed in as an email', 'Signed in as user@example.com.'],
    ['logged in using ChatGPT', 'Logged in using ChatGPT'],
    ['signed in with an API key', 'Signed in with API key'],
    ['authenticated via gateway', 'Authenticated via Enterprise LLM Gateway (https://gateway.example.com).'],
    ['authenticated using SSO', 'Authenticated using corporate SSO.'],
    ['bare authenticated', 'Authenticated'],
  ] as const)('accepts %s only with a completed zero-exit status probe', async (_name, text) => {
    const discovery = new KernelDiscovery()
    const executable = statusExecutable(`${text}\n`)
    for (const raw of [false, true])
      expect(await discovery.probeAuth('agy', executable, undefined, { raw })).toEqual({ auth: 'ok', authDetail: 'Signed in' })
  })

  it('does not publish sign-in for empty, incomplete, error or unrelated zero-exit output', async () => {
    const discovery = new KernelDiscovery()
    const rejected = [
      ['', ''],
      [' \r\n\t', ''],
      ['Signed in via\n', ''],
      ['Error: Signed in via Enterprise LLM Gateway (https://gateway.example.com).\n', ''],
      ['Checking your gateway setup...\n', ''],
      ['Could not determine whether you are signed in.\n', ''],
      ['ok\n', 'warning: cache unavailable\n'],
    ] as const
    for (const [stdout, stderr] of rejected) {
      for (const raw of [false, true]) {
        expect(await discovery.probeAuth('agy', statusExecutable(stdout, stderr), undefined, { raw })).toMatchObject({
          auth: 'unknown',
          authDetail: 'Could not verify sign-in',
        })
      }
    }
  })

  it('keeps explicit signed-out output missing at either exit code and rejects all nonzero positive status', async () => {
    const discovery = new KernelDiscovery()
    for (const [stdout, code] of [['Not signed in\n', 0], ['Error: not signed in\n', 0], ['Signed out\n', 0], ['You are not signed in.\n', 1]] as const) {
      for (const raw of [false, true])
        expect(await discovery.probeAuth('agy', statusExecutable(stdout, '', code), undefined, { raw })).toEqual({ auth: 'missing', authDetail: 'Not signed in' })
    }
    for (const code of [1, 2, 127]) {
      for (const raw of [false, true])
        expect(await discovery.probeAuth('agy', statusExecutable(`${GATEWAY_LINE}\n`, '', code), undefined, { raw })).toEqual({ auth: 'unknown', authDetail: 'Could not verify sign-in' })
    }
  })

  it('refuses contradictory and network-failed gateway probes', async () => {
    const discovery = new KernelDiscovery()
    for (const raw of [false, true]) {
      expect(await discovery.probeAuth('agy', statusExecutable(`${GATEWAY_LINE}\nNot signed in\n`), undefined, { raw })).toEqual({ auth: 'unknown', authDetail: 'Could not verify sign-in' })
      expect(await discovery.probeAuth('agy', statusExecutable(`${GATEWAY_LINE}\n`, 'warning: connection reset by peer\n'), undefined, { raw })).toMatchObject({
        auth: 'unknown',
        authError: 'network',
      })
    }
  })

  it('keeps only the exact legacy non-raw shapes for agy and Claude without trusting empty exit-0 output', async () => {
    const discovery = new KernelDiscovery()
    expect(await discovery.probeAuth('agy', statusExecutable('ok\n'))).toMatchObject({ auth: 'ok' })
    for (const [executable, raw] of [
      [statusExecutable('ok\n'), true],
      [statusExecutable('ok\n', '', 1), false],
      [statusExecutable('ok\n', 'warning: stale\n'), false],
      [statusExecutable(''), false],
      [statusExecutable('', '', 1), false],
    ] as const)
      expect(await discovery.probeAuth('agy', executable, undefined, { raw })).toMatchObject({ auth: 'unknown' })
    expect(await discovery.probeAuth('claude', statusExecutable(''))).toMatchObject({ auth: 'ok' })
    expect(await discovery.probeAuth('claude', statusExecutable(''), undefined, { raw: true })).toMatchObject({ auth: 'unknown' })
    expect(await discovery.probeAuth('codex', statusExecutable(''))).toMatchObject({ auth: 'unknown' })
  })

  it('treats timed-out, overflowed and unlaunchable gateway probes as unknown', async () => {
    const hanging = scriptExecutable(`process.stdout.write(${JSON.stringify(`${GATEWAY_LINE}\n`)}); setInterval(() => {}, 1000)`)
    expect(await new KernelDiscovery({ probeTimeoutMs: 350 }).probeAuth('agy', hanging)).toMatchObject({
      auth: 'unknown',
      authError: 'network',
    })
    const overflow = scriptExecutable(`process.stdout.write(${JSON.stringify(`${GATEWAY_LINE}\n`)} + 'x'.repeat(20000))`)
    expect(await new KernelDiscovery().probeAuth('agy', overflow)).toEqual({ auth: 'unknown', authDetail: 'Could not verify sign-in' })
    const missing = join(makeTempDir(), 'missing-agy.exe')
    expect(await new KernelDiscovery().probeAuth('agy', { file: missing, prefixArgs: [], displayPath: missing })).toEqual({
      auth: 'unknown',
      authDetail: 'Could not verify sign-in',
    })
  })

  it('keeps unknown output safely blocked, then recovers on read-only re-detection without invoking login', async () => {
    const dir = makeTempDir()
    const state = join(dir, 'state.json')
    const log = join(dir, 'calls.log')
    const executable = statefulStatusStub(state, log)
    writeFileSync(state, JSON.stringify({ stdout: 'Checking your setup...\n', stderr: '', code: 0 }))
    const discovery = new KernelDiscovery({ resolveExecutable: async id => id === 'agy' ? executable : undefined })

    const initial = await discovery.detectOne('agy', { refresh: true })
    expect(initial).toMatchObject({ installed: true, version: '1.6.4', auth: 'unknown', authDetail: 'Could not verify sign-in' })
    expect(canUseKernel(initial)).toBe(false)
    expect(await discovery.probeAuth('agy', executable, undefined, { raw: true })).toMatchObject({ auth: 'unknown' })

    writeFileSync(state, JSON.stringify({ stdout: ISSUE_STATUS, stderr: '', code: 0 }))
    const recovered = await discovery.recheckAuth('agy')
    expect(recovered).toMatchObject({ installed: true, version: '1.6.4', auth: 'ok', authDetail: 'Signed in' })
    expect(canUseKernel(recovered)).toBe(true)
    const calls = readFileSync(log, 'utf8').trim().split('\n')
    expect(calls.filter(line => line === '--version')).toHaveLength(1)
    expect(calls.filter(line => line === 'login --status').length).toBeGreaterThanOrEqual(2)
    expect(calls.every(line => line === '--version' || line === 'login --status')).toBe(true)
  })

  it('completes a paste-code login only after the raw gateway status probe succeeds', async () => {
    const dir = makeTempDir()
    const marker = join(dir, 'signed-in')
    const log = join(dir, 'calls.log')
    const stub = scriptExecutable(`
      import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
      import readline from 'node:readline'
      const args = process.argv.slice(2)
      appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n')
      if (args[0] === '--version') { console.log('1.6.4'); process.exit(0) }
      if (args[0] === 'login' && args[1] === '--status') {
        if (existsSync(${JSON.stringify(marker)})) { process.stdout.write(${JSON.stringify(`${GATEWAY_LINE}\n`)}); process.exit(0) }
        console.log('Not signed in')
        process.exit(1)
      }
      if (args[0] === 'login' && args[1] === '--no-browser') {
        console.log('Open: https://accounts.google.com/o/oauth2/auth?client_id=abc')
        readline.createInterface({ input: process.stdin }).once('line', (line) => {
          if (line.trim() === 'GOOD-CODE') {
            writeFileSync(${JSON.stringify(marker)}, 'yes')
            console.log('Signed in')
            process.exit(0)
          }
          console.error('Rejected token ' + line.trim())
          process.exit(1)
        })
      }
    `)
    const discovery = new KernelDiscovery({ resolveExecutable: async id => id === 'agy' ? stub : undefined })
    const auth = new KernelAuthManager({ discovery, openBrowser: () => {} })
    try {
      const flow = await auth.start('agy')
      expect(flow).toMatchObject({ state: 'waiting', method: 'paste-code' })
      expect(flow.url).toBe('https://accounts.google.com/o/oauth2/auth?client_id=abc')
      expect(await auth.submit('agy', flow.loginId!, 'GOOD-CODE')).toMatchObject({ state: 'completed' })
    }
    finally {
      await auth.dispose()
    }
    const calls = readFileSync(log, 'utf8').trim().split('\n')
    expect(calls.filter(line => line === 'login --no-browser')).toHaveLength(1)
    expect(calls.filter(line => line === 'login --status').length).toBeGreaterThanOrEqual(2)
    expect(calls.every(line => line === '--version' || line === 'login --status' || line === 'login --no-browser')).toBe(true)
  })

  it('publishes gateway-authenticated models, streams through the adapter and renders the verified settings state', async () => {
    const log = join(makeTempDir(), 'calls.log')
    const executable = scriptExecutable(gatewayStubSource(log))
    const emit = vi.fn()
    const replace = vi.fn()
    const registerAdapter = vi.fn((_routes: string[], _adapter: LocalKernelAdapter) => Object.assign(vi.fn(), { replace }))
    const ctx = { get: () => undefined, emit, llm: { registerAdapter } } as unknown as Context
    const handle = kernel.create(ctx, {
      disableSessionPersistence: true,
      disableStartupProbe: true,
      discovery: { resolveExecutable: async id => id === 'agy' ? executable : undefined },
    })
    handles.push(handle)

    const status = await handle.refreshKernel('agy', { probeModels: true })
    expect(status).toMatchObject({
      id: 'agy',
      installed: true,
      version: '1.6.4',
      auth: 'ok',
      authDetail: 'Signed in',
      models: [{ id: 'gemini-4-helium', name: 'Gemini 4 Helium' }],
      modelsLoaded: true,
    })
    expect(canUseKernel(status)).toBe(true)
    expect(registerAdapter).toHaveBeenCalledWith(['third-kernel-agy'], expect.anything())
    expect(emit).toHaveBeenCalledWith('llm/models-updated', 'third-kernel-agy')

    const adapter = registerAdapter.mock.calls[0][1]
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      provider: providerFromKernelId('agy'),
      model: 'gemini-4-helium',
      reasoningEffort: 'high',
      sessionId: 'gateway-session',
      messages: [{ role: 'user', id: 'gateway-msg', content: [{ type: 'text', text: 'hello' }] }],
    } as unknown as GenerateOptions))
      chunks.push(chunk)
    const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
    expect(text).toContain('gateway:')
    expect(text).toContain('model=gemini-4-helium')
    expect(text).toContain('thought=high')
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })

    const store = new KernelClientStore()
    store.setLocale('zh-CN')
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/select')
      ? Response.json({ ok: true, provider: 'third-kernel-agy', model: 'gemini-4-helium' })
      : Response.json({ kernels: [status] }))
    vi.stubGlobal('fetch', fetch)
    await store.load()
    const current = store.getSnapshot().kernels[0]
    expect(current).toMatchObject({ id: 'agy', auth: 'ok', models: status.models })
    expect(kernelActions(current)).toMatchObject({ signedIn: true, login: false })

    const settings = renderToStaticMarkup(createElement(KernelSettings, { store, view: 'page' }))
    expect(settings).toContain('aria-label="已登录"')
    expect(settings).toContain('<button>管理</button>')
    expect(settings).not.toContain('未能确认登录状态')
    const modal = renderToStaticMarkup(createElement(KernelModal, { kernel: current, store, activeSessionId: 'gateway-session', onClose: () => {} }))
    expect(modal).toContain('已就绪')
    expect(modal).toContain('1 个模型')
    expect(modal).toContain('切换到此内核')
    expect(modal).toContain('退出登录')
    expect(modal).not.toContain('未能确认登录状态')
    expect(modal).not.toContain('<button>重新检测</button>')
    expect(await store.selectKernel('gateway-session', 'agy')).toBe(true)
    expect(JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string)).toEqual({ sessionId: 'gateway-session', kernelId: 'agy' })
    store.dispose()

    const calls = readFileSync(log, 'utf8').trim().split('\n')
    expect(calls.includes('login --status')).toBe(true)
    expect(calls.filter(line => line.startsWith('login')).every(line => line === 'login --status')).toBe(true)
  }, 30_000)
})
