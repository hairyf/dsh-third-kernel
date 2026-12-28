import type { Context } from '@deepseek-ai/cordis'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { ResolvedExecutable } from '../src/host/discovery'
import type { DriverEvent } from '../src/host/drivers/types'
import type { KernelModelOption } from '../src/shared/types'
import process from 'node:process'
import { Context as CordisContext } from '@deepseek-ai/cordis'
import { resolveCompactSpec, resolveConfig, resolveTargetPolicy } from '@deepseek-ai/dsh-compaction-basic/src/config'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalKernelAdapter } from '../src/host/adapter'
import { contextWindowOverrideKey, parseContextWindowOverrides } from '../src/host/context-window'
import { KernelDiscovery } from '../src/host/discovery'
import { agyDriver } from '../src/host/drivers/agy'
import {
  AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW,
  effectiveAgyContextWindow,
  isAgyGeminiModel,
  readContextWindow,
  resolveAgyContextWindow,
} from '../src/host/drivers/agy-context'
import { providerFromKernelId } from '../src/shared/constants'

const adapters: LocalKernelAdapter[] = []
const contexts: Context[] = []
const signal = new AbortController().signal
const cwd = process.cwd()
const provider = providerFromKernelId('agy')

afterEach(async () => {
  while (adapters.length > 0)
    await adapters.pop()!.dispose().catch(() => {})
  while (contexts.length > 0)
    await contexts.pop()!.fiber.dispose().catch(() => {})
})

interface AgyPeerOptions {
  availableModels?: Array<Record<string, unknown>>
  currentModelId?: string
  modelOptions?: Array<Record<string, unknown>>
  modelSelectorValue?: string
  cli?: string
  failAcp?: boolean
  liveAvailableModels?: Array<Record<string, unknown>>
}

// Minimal ACP + CLI peer. Its session/new response follows agy 1.6.x:
// availableModels carry no context metadata, and model option values can be
// display slugs rather than routable ids.
function agyPeer(options: AgyPeerOptions = {}): ResolvedExecutable {
  const configOptions: Array<Record<string, unknown>> = [{
    id: 'mode',
    category: 'mode',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }],
  }]
  if (options.modelOptions) {
    configOptions.push({
      id: 'model',
      category: 'model',
      currentValue: options.modelSelectorValue ?? String(options.modelOptions[0]?.value ?? ''),
      options: options.modelOptions,
    })
  }
  const result = options.failAcp
    ? {}
    : {
        sessionId: 'context-fixture',
        configOptions,
        ...(options.availableModels
          ? {
              models: {
                ...(options.currentModelId ? { currentModelId: options.currentModelId } : {}),
                availableModels: options.availableModels,
              },
            }
          : {}),
      }
  const fixture = {
    cli: options.cli ?? '',
    result,
    failAcp: options.failAcp === true,
    currentModelId: options.currentModelId,
    liveModels: options.liveAvailableModels,
  }
  const script = `
    const readline = require('node:readline')
    const fixture = ${JSON.stringify(fixture)}
    if (process.argv[1] === 'models') {
      process.stdout.write(fixture.cli)
      process.exit(0)
    }
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
    readline.createInterface({ input: process.stdin }).on('line', line => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        return send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      }
      if (message.method === 'session/new') {
        if (fixture.failAcp) return send({ id: message.id, error: { code: -32603, message: 'models unavailable' } })
        return send({ id: message.id, result: fixture.result })
      }
      if (message.method === 'session/prompt') {
        const update = update => send({ method: 'session/update', params: { sessionId: 'context-fixture', update } })
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } })
        if (fixture.liveModels) {
          update({
            sessionUpdate: 'config_option_update',
            configOptions: fixture.result.configOptions,
            models: { ...(fixture.currentModelId ? { currentModelId: fixture.currentModelId } : {}), availableModels: fixture.liveModels },
          })
        }
        return send({ id: message.id, result: { stopReason: 'end_turn' } })
      }
      if (message.method) send({ id: message.id, error: { code: -32601, message: 'method not supported' } })
    })
  `
  return { file: process.execPath, prefixArgs: ['-e', script], displayPath: 'agy-context-fixture' }
}

interface AdapterOptions {
  models?: readonly KernelModelOption[]
  probeModels?: readonly KernelModelOption[]
  overrides?: Readonly<Record<string, number>>
}

function createAdapter(options: AdapterOptions = {}) {
  const state = { probeCalls: 0 }
  let cached = [...(options.models ?? [])]
  const adapter = new LocalKernelAdapter({
    discovery: new KernelDiscovery({ resolveExecutable: async () => undefined }),
    getModels: () => cached,
    probeModels: async () => {
      state.probeCalls++
      const result = options.probeModels ?? options.models ?? []
      if (cached.length === 0 && result.length > 0)
        cached = [...result]
      return result
    },
    resolveCwd: () => cwd,
    resolvePermissionMode: () => 'workspace-write',
    resolveApprovalPolicy: () => 'ask',
    ...(options.overrides ? { contextWindowOverrides: parseContextWindowOverrides(options.overrides) } : {}),
  })
  adapters.push(adapter)
  return { adapter, state }
}

async function listFrom(options: AgyPeerOptions): Promise<KernelModelOption[]> {
  return agyDriver.listModels(agyPeer(options), { cwd, signal })
}

function resolveQuery(model: string, models: readonly KernelModelOption[], overrides: Record<string, number> = {}) {
  return resolveAgyContextWindow({
    model,
    matched: models.find(entry => entry.id === model),
    models,
    overrideFor: id => overrides[id],
  })
}

function thresholdFor(model: string, contextWindow: number): number {
  const policy = resolveTargetPolicy(resolveConfig({}), { provider, model })
  return resolveCompactSpec(policy, contextWindow, 0).thresholdTokens
}

function expectContextWindow(info: LlmResolvedModelInfo, expected: number): number {
  const contextWindow = info.context?.contextWindow
  expect(contextWindow).toBe(expected)
  if (contextWindow === undefined)
    throw new Error(`Missing context window for ${info.id}`)
  return contextWindow
}

describe('agy effective context window', () => {
  it('recognises Gemini chat families and gateway aliases without claiming other models', () => {
    const gemini = [
      'gemini-4-neon',
      'gemini-4-helium',
      'gemini-2.5-flash',
      'gemini-2.5-pro-preview',
      'gemini-3.1-pro-high',
      'gemini-4-helium:max',
      'google/gemini-3-flash-preview',
      'openrouter/google/gemini-2.5-pro',
      'GEMINI-4-HELIUM',
    ]
    for (const id of gemini)
      expect(isAgyGeminiModel(id), id).toBe(true)

    const other = [
      '',
      'default',
      'gpt-oss-120b-medium',
      'gpt-6.3-astra:high',
      'claude-sonnet-4-5',
      'deepseek-v4.1-flash:max',
      'my-custom-model',
      'my-gemini-proxy',
      'geminipro',
      'gemini-embedding-001',
      'google/gemini-embedding-exp:latest',
      'gemini-embed',
    ]
    for (const id of other)
      expect(isAgyGeminiModel(id), id).toBe(false)
  })

  it('reads valid metadata and rejects malformed numbers', () => {
    expect(readContextWindow({ contextWindow: 1_000_000 })).toBe(1_000_000)
    expect(readContextWindow({ context_window: 262_144 })).toBe(262_144)
    expect(readContextWindow({ maxContextTokens: 300_000 })).toBe(300_000)
    expect(readContextWindow({ max_context_tokens: 400_000 })).toBe(400_000)
    expect(readContextWindow({ _meta: { max_context_tokens: 512_000 } })).toBe(512_000)
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1000000', null]) {
      expect(readContextWindow({ contextWindow: bad }), String(bad)).toBeUndefined()
    }
    expect(readContextWindow(undefined)).toBeUndefined()
    expect(readContextWindow([])).toBeUndefined()
  })

  it('caps Gemini at the measured checkpoint budget while respecting lower metadata and explicit overrides', () => {
    expect(AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW).toBe(512_000)
    expect(effectiveAgyContextWindow('gemini-4-helium')).toBe(512_000)
    expect(effectiveAgyContextWindow('gemini-4-helium', undefined, 300_000)).toBe(300_000)
    expect(effectiveAgyContextWindow('gemini-4-helium', 1_048_576)).toBe(512_000)
    expect(effectiveAgyContextWindow('gemini-4-helium', 300_000)).toBe(300_000)
    expect(effectiveAgyContextWindow('gemini-4-helium', 262_144, 400_000)).toBe(400_000)
    expect(effectiveAgyContextWindow('gemini-4-helium', 300_000, 1_000_000)).toBe(512_000)
    expect(effectiveAgyContextWindow('gemini-4-helium', 1_000_000, 0)).toBe(512_000)
    expect(effectiveAgyContextWindow('gpt-oss-120b-medium')).toBeUndefined()
    expect(effectiveAgyContextWindow('gpt-oss-120b-medium', 0)).toBeUndefined()
    expect(effectiveAgyContextWindow('gpt-oss-120b-medium', 1_000_000)).toBe(1_000_000)
    expect(effectiveAgyContextWindow('gpt-oss-120b-medium', undefined, 800_000)).toBe(800_000)
  })

  it('resolves the synthetic default alias from the routed model instead of any Gemini sibling', () => {
    const model = (id: string, extra: Partial<KernelModelOption> = {}): KernelModelOption => ({ id, name: id, ...extra })

    expect(resolveQuery('default', [model('gemini-4-helium', { isDefault: true }), model('gpt-oss-120b-medium')])).toBe(512_000)
    expect(resolveQuery('default', [model('gpt-oss-120b-medium', { isDefault: true }), model('gemini-4-helium')])).toBeUndefined()
    expect(resolveQuery('default', [model('gpt-oss-120b-medium', { isDefault: true, contextWindow: 400_000 }), model('gemini-4-helium')])).toBe(400_000)
    expect(resolveQuery('default', [model('gemini-4-helium', { isDefault: true, contextWindow: 262_144 }), model('gpt-oss-120b-medium')])).toBe(262_144)
    expect(resolveQuery('default', [model('gemini-4-helium', { isDefault: true, contextWindow: 300_000 })], { 'gemini-4-helium': 400_000 })).toBe(400_000)
    expect(resolveQuery('default', [model('gemini-4-helium', { isDefault: true })], { default: 300_000 })).toBe(300_000)
    expect(resolveQuery('default', [model('gemini-4-helium', { isDefault: true })], { default: 1_000_000 })).toBe(512_000)
    expect(resolveQuery('default', [model('gpt-oss-120b-medium', { isDefault: true })], { default: 300_000 })).toBe(300_000)

    // No pending/current marker: only an unambiguous common budget is used.
    expect(resolveQuery('default', [model('gemini-4-neon-high'), model('gemini-4-neon-low')])).toBe(512_000)
    expect(resolveQuery('default', [model('gemini-4-helium', { contextWindow: 262_144 }), model('gemini-4-neon')])).toBe(262_144)
    expect(resolveQuery('default', [model('gemini-4-helium'), model('gpt-oss-120b-medium')])).toBeUndefined()
    expect(resolveQuery('default', [model('gpt-a', { contextWindow: 200_000 }), model('gpt-b', { contextWindow: 200_000 })])).toBe(200_000)
    expect(resolveQuery('default', [model('gpt-a', { contextWindow: 200_000 }), model('gpt-b', { contextWindow: 400_000 })])).toBeUndefined()
    expect(resolveQuery('default', [], { default: 300_000 })).toBe(300_000)
    expect(resolveQuery('default', [])).toBeUndefined()

    // Unknown defaults that might be Gemini cannot be lifted by an alias override.
    expect(resolveQuery('default', [model('gemini-4-helium'), model('gpt-oss-120b-medium')], { default: 1_000_000 })).toBe(512_000)
    expect(resolveQuery('default', [model('gpt-oss-120b-medium')], { default: 600_000 })).toBe(600_000)
    expect(resolveQuery('gemini-4-helium', [])).toBe(512_000)
    expect(resolveQuery('my-custom-model', [])).toBeUndefined()
    expect(resolveQuery('gpt-oss-120b-medium', [model('gpt-oss-120b-medium', { contextWindow: 400_000 })])).toBe(400_000)
  })

  it('validates optional host overrides and ignores malformed entries without throwing', () => {
    const warnings: string[] = []
    const parsed = parseContextWindowOverrides({
      'agy/gemini-4-helium': 300_000,
      'agy/openrouter/google/gemini-4-neon': 450_000,
      'agy/default': 400_000,
      'codex/gpt-5.3-codex': 400_000,
      'claude/claude-sonnet-4-5': 200_000,
    }, message => warnings.push(message))
    expect(warnings).toEqual([])
    expect(parsed.get(contextWindowOverrideKey('agy', 'gemini-4-helium'))).toBe(300_000)
    expect(parsed.get(contextWindowOverrideKey('agy', 'openrouter/google/gemini-4-neon'))).toBe(450_000)
    expect(parsed.get('agy/default')).toBe(400_000)
    expect(parsed.get('codex/gpt-5.3-codex')).toBe(400_000)
    expect(parsed.get('claude/claude-sonnet-4-5')).toBe(200_000)

    expect(parseContextWindowOverrides(undefined, message => warnings.push(message))).toEqual(new Map())
    expect(warnings).toEqual([])
    const invalidRaw = [null, 'agy/gemini-4-helium=300000', [], 42]
    for (const raw of invalidRaw) {
      const before = warnings.length
      expect(parseContextWindowOverrides(raw, message => warnings.push(message))).toEqual(new Map())
      expect(warnings).toHaveLength(before + 1)
    }
    const invalidEntries: Array<[string, unknown]> = [
      ['agy/', 300_000],
      ['agy//gemini', 300_000],
      ['agy/ gemini-4-helium', 300_000],
      ['agy/gemini-4-helium ', 300_000],
      ['unknown/gemini-4-helium', 300_000],
      ['/gemini-4-helium', 300_000],
      ['agy/gemini-4-helium', 0],
      ['agy/gemini-4-helium', -1],
      ['agy/gemini-4-helium', 512_000.5],
      ['agy/gemini-4-helium', Number.NaN],
      ['agy/gemini-4-helium', Number.POSITIVE_INFINITY],
      ['agy/gemini-4-helium', Number.MAX_SAFE_INTEGER + 1],
      ['agy/gemini-4-helium', '512000'],
      ['agy/gemini-4-helium', null],
    ]
    for (const [key, value] of invalidEntries) {
      const before = warnings.length
      expect(parseContextWindowOverrides({ [key]: value }, message => warnings.push(message))).toEqual(new Map())
      expect(warnings).toHaveLength(before + 1)
    }
    const mixed = parseContextWindowOverrides({ 'agy/gemini-4-helium': 300_000, 'agy/': 512_000, 'codex/gpt-5': -1 })
    expect([...mixed]).toEqual([['agy/gemini-4-helium', 300_000]])
  })
})

describe('agy ACP and CLI context discovery', () => {
  it('reports Gemini budgets when ACP and CLI omit fields, including gateway names and variants', async () => {
    const models = await listFrom({
      currentModelId: 'gemini-4-helium',
      modelSelectorValue: 'gemini-4-helium-·-gateway',
      modelOptions: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'gpt-oss-120b-medium', name: 'GPT OSS 120B' },
      ],
      availableModels: [
        { modelId: 'gemini-4-helium' },
        { modelId: 'gemini-4-neon-high' },
        { modelId: 'gemini-4-neon-low' },
        { modelId: 'gpt-oss-120b-medium' },
        { modelId: 'my-custom-model' },
      ],
      cli: '\u001B[31mgemini-4-flash\u001B[0m\tGemini 4 Flash\ngemini-2.5-pro-preview\tGemini 2.5 Pro\nclaude-sonnet-4\tClaude Sonnet 4\n',
    })
    const byId = Object.fromEntries(models.map(model => [model.id, model]))

    expect(byId['gemini-4-helium']?.contextWindow).toBe(512_000)
    expect(byId['gemini-4-helium']?.isDefault).toBe(true)
    expect(models.filter(model => model.isDefault).map(model => model.id)).toEqual(['gemini-4-helium'])
    expect(byId['gemini-4-neon']?.contextWindow).toBe(512_000)
    expect(byId['gemini-4-neon']?.reasoningEfforts?.map(effort => effort.id)).toEqual(['low', 'high'])
    expect(byId['gemini-4-flash']?.contextWindow).toBe(512_000)
    expect(byId['gemini-2.5-pro-preview']?.contextWindow).toBe(512_000)
    expect(byId['gpt-oss-120b-medium']).not.toHaveProperty('contextWindow')
    expect(byId['my-custom-model']).not.toHaveProperty('contextWindow')
    expect(byId['claude-sonnet-4']).not.toHaveProperty('contextWindow')

    const { adapter, state } = createAdapter({ models })
    expect((await adapter.resolveModel(provider, 'default')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gemini-4-helium')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gemini-4-neon')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gemini-4-flash')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gpt-oss-120b-medium')).context?.contextWindow).toBe(200_000)
    expect((await adapter.resolveModel(provider, 'my-custom-model')).context?.contextWindow).toBe(200_000)
    expect(state.probeCalls).toBe(0)
  })

  it('honors valid peer metadata, caps Gemini above 512000, and keeps other models untouched', async () => {
    const models = await listFrom({
      modelOptions: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
      availableModels: [
        { modelId: 'gemini-4-helium', contextWindow: 1_048_576 },
        { modelId: 'gemini-3-flash-preview', context_window: 300_000 },
        { modelId: 'google/gemini-2.5-pro', _meta: { max_context_tokens: 262_144 } },
        { modelId: 'gemini-2.5-flash-lite', contextWindow: '1024' },
        { modelId: 'gemini-4-neon-high', contextWindow: 1_000_000 },
        { modelId: 'gemini-4-neon-low', contextWindow: 262_144 },
        { modelId: 'gpt-oss-120b-medium', contextWindow: 400_000 },
        { modelId: 'my-custom-model' },
        { modelId: 'gemini-embedding-001' },
      ],
      cli: 'gemini-3-flash-preview\tstale CLI duplicate without metadata\n',
    })
    const byId = Object.fromEntries(models.map(model => [model.id, model]))

    expect(byId['gemini-4-helium']?.contextWindow).toBe(512_000)
    expect(byId['gemini-3-flash-preview']?.contextWindow).toBe(300_000)
    expect(byId['google/gemini-2.5-pro']?.contextWindow).toBe(262_144)
    expect(byId['gemini-2.5-flash-lite']?.contextWindow).toBe(512_000)
    // Tiered variants share one base entry; the smallest reported window wins.
    expect(byId['gemini-4-neon']?.contextWindow).toBe(262_144)
    expect(byId['gpt-oss-120b-medium']?.contextWindow).toBe(400_000)
    expect(byId['my-custom-model']).not.toHaveProperty('contextWindow')
    expect(byId['gemini-embedding-001']).not.toHaveProperty('contextWindow')

    const { adapter } = createAdapter({
      models,
      overrides: {
        'agy/gemini-4-helium': 1_000_000,
        'agy/gemini-3-flash-preview': 320_000,
        'agy/gpt-oss-120b-medium': 600_000,
        'agy/default': 300_000,
      },
    })
    expect((await adapter.resolveModel(provider, 'gemini-4-helium')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gemini-3-flash-preview')).context?.contextWindow).toBe(320_000)
    expect((await adapter.resolveModel(provider, 'gpt-oss-120b-medium')).context?.contextWindow).toBe(600_000)
    expect((await adapter.resolveModel(provider, 'default')).context?.contextWindow).toBe(300_000)
  })

  it('still discovers Gemini budgets when ACP session/new fails and only `agy models` answers', async () => {
    const models = await listFrom({
      failAcp: true,
      cli: [
        'Fetching available models...',
        '\u001B[32mgemini-4-neon:high\u001B[0m\tGemini 4 Neon (High)',
        'gemini-4-helium\tGemini 4 Helium',
        'gpt-oss-120b-medium\tGPT OSS 120B',
        'gemini-embedding-001\tGemini Embedding',
        'progress... please wait',
      ].join('\n'),
    })
    const byId = Object.fromEntries(models.map(model => [model.id, model]))
    expect(Object.keys(byId).sort()).toEqual(['gemini-4-helium', 'gemini-4-neon:high', 'gemini-embedding-001', 'gpt-oss-120b-medium'])
    expect(byId['gemini-4-neon:high']?.contextWindow).toBe(512_000)
    expect(byId['gemini-4-helium']?.contextWindow).toBe(512_000)
    expect(byId['gpt-oss-120b-medium']).not.toHaveProperty('contextWindow')
    expect(byId['gemini-embedding-001']).not.toHaveProperty('contextWindow')

    const { adapter } = createAdapter({ models })
    expect((await adapter.resolveModel(provider, 'gemini-4-helium')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gemini-4-neon:high')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gpt-oss-120b-medium')).context?.contextWindow).toBe(200_000)
    // No current-model marker is available through this CLI-only path; a
    // mixed list cannot safely claim that its unknown default is Gemini.
    expect((await adapter.resolveModel(provider, 'default')).context?.contextWindow).toBe(200_000)
  })

  it('resolves an unmarked all-Gemini CLI-only default to the shared effective budget', async () => {
    const models = await listFrom({
      failAcp: true,
      cli: 'gemini-4-flash\tGemini 4 Flash\ngemini-4-helium\tGemini 4 Helium\n',
    })
    expect(models.map(model => model.contextWindow)).toEqual([512_000, 512_000])
    const { adapter } = createAdapter({ models })
    expect((await adapter.resolveModel(provider, 'default')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gemini-4-flash')).context?.contextWindow).toBe(512_000)
  })

  it('does not discard lower metadata when a later ACP update omits context fields', async () => {
    const executable = agyPeer({
      currentModelId: 'gemini-4-helium',
      modelOptions: [
        { value: 'gemini-4-helium', name: 'Gemini 4 Helium' },
        { value: 'gpt-oss-120b-medium', name: 'GPT OSS 120B' },
      ],
      availableModels: [
        { modelId: 'gemini-4-helium', contextWindow: 262_144 },
        { modelId: 'gpt-oss-120b-medium', contextWindow: 300_000 },
      ],
      liveAvailableModels: [
        { modelId: 'gemini-4-helium' },
        { modelId: 'gpt-4o' },
        { modelId: 'gpt-oss-120b-medium' },
      ],
    })
    const session = await agyDriver.openSession(executable, { cwd, permissionMode: 'read-only', approvalPolicy: 'ask', signal })
    try {
      const events: DriverEvent[] = []
      await session.runTurn({
        blocks: [{ type: 'text', text: 'go' }],
        cwd,
        permissionMode: 'read-only',
        approvalPolicy: 'ask',
        signal,
      }, event => events.push(event))
      const live = events.filter(event => event.type === 'models').at(-1)?.models ?? []
      const byId = Object.fromEntries(live.map(model => [model.id, model]))
      expect(byId['gemini-4-helium']?.contextWindow).toBe(262_144)
      expect(byId['gpt-oss-120b-medium']?.contextWindow).toBe(300_000)
      expect(byId['gpt-4o']).not.toHaveProperty('contextWindow')
    }
    finally {
      await session.close()
    }
  })
})

describe('reports the budget through DSH 0.4 runtime and automatic compaction', () => {
  it('reports 512000 through LlmRuntime and moves the real compaction threshold from the old fallback', async () => {
    const models = await listFrom({
      currentModelId: 'gemini-4-helium',
      availableModels: [
        { modelId: 'gemini-4-helium' },
        { modelId: 'gemini-4-neon' },
        { modelId: 'gpt-oss-120b-medium' },
      ],
    })
    const { adapter } = createAdapter({ models })
    const ctx = new CordisContext()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter([provider], adapter)

    const expected = [
      ['gemini-4-helium', 512_000],
      ['default', 512_000],
      ['gemini-4-neon', 512_000],
      ['gpt-oss-120b-medium', 200_000],
    ] as const
    for (const [model, contextWindow] of expected) {
      const info = await ctx.llm.resolveModelInfo(provider, model)
      expectContextWindow(info, contextWindow)
    }

    const resolved = await ctx.llm.resolveModelInfo(provider, 'gemini-4-helium')
    const defaultResolved = await ctx.llm.resolveModelInfo(provider, 'default')
    const unknownResolved = await ctx.llm.resolveModelInfo(provider, 'gpt-oss-120b-medium')
    const resolvedContextWindow = expectContextWindow(resolved, 512_000)
    const defaultContextWindow = expectContextWindow(defaultResolved, 512_000)
    const unknownContextWindow = expectContextWindow(unknownResolved, 200_000)
    const threshold = resolveCompactSpec(
      resolveTargetPolicy(resolveConfig({}), { provider, model: resolved.id }),
      resolvedContextWindow,
      0,
    ).thresholdTokens
    const defaultThreshold = resolveCompactSpec(
      resolveTargetPolicy(resolveConfig({}), { provider, model: defaultResolved.id }),
      defaultContextWindow,
      0,
    ).thresholdTokens
    expect(threshold).toBe(460_800)
    expect(defaultThreshold).toBe(460_800)
    expect(thresholdFor('gemini-4-helium', unknownContextWindow)).toBe(167_232)
    // This is the threshold the same DSH 0.4 engine computed from the old
    // 200,000-token fallback for Gemini; compaction now waits until 460,800.
    expect(thresholdFor('gemini-4-helium', 200_000)).toBe(167_232)
    expect(threshold).toBeGreaterThan(thresholdFor('gemini-4-helium', 200_000))

    const nonAgy = createAdapter({
      models: [{ id: 'gemini-4-helium', name: 'Gemini model behind another kernel', contextWindow: 1_000_000 }],
    })
    expect((await nonAgy.adapter.resolveModel(providerFromKernelId('codex'), 'gemini-4-helium')).context?.contextWindow).toBe(1_000_000)
  })

  it('probes real models when resolving default on an empty cache', async () => {
    const probeModels = await listFrom({
      currentModelId: 'gemini-4-helium',
      availableModels: [{ modelId: 'gemini-4-helium' }, { modelId: 'gpt-oss-120b-medium' }],
    })
    const { adapter, state } = createAdapter({ probeModels })
    expect((await adapter.resolveModel(provider, 'default')).context?.contextWindow).toBe(512_000)
    expect(state.probeCalls).toBe(1)
    expect((await adapter.resolveModel(provider, 'gemini-4-helium')).context?.contextWindow).toBe(512_000)
    expect((await adapter.resolveModel(provider, 'gpt-oss-120b-medium')).context?.contextWindow).toBe(200_000)
    expect(state.probeCalls).toBe(1)
  })
})
