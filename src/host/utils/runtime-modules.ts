import type { ToolRegistry } from '@deepseek-ai/dsh-tools'
import type { z } from 'zod'
import type { PlatformLoader, RuntimeModules } from '../types'

/** Official native root tool registry constructor, selected in a bridged agent scope. */
export interface NativeToolRegistryClass {
  new (label?: string): ToolRegistry
}

/**
 * DSH 0.2.3 replaced executor selection with root tool registries:
 * `ctx.tools.setRoot(registry)` installs the root a scope's model steps route
 * to, and a native root offers the scope's registrations as model-direct
 * entries. Bridged sessions need that native presentation because the kernel's
 * calls are model-direct, which a PTC root would reject as `UNKNOWN_TOOL`.
 */
export async function loadNativeToolRegistry(loader: PlatformLoader): Promise<NativeToolRegistryClass> {
  const module = await loader.import('@deepseek-ai/dsh-tools/pipeline')
  const resolved = (module as typeof import('@deepseek-ai/dsh-tools/pipeline'))?.NativeToolRegistry ? module : loader.unwrapExports(module)
  const pipeline = resolved as typeof import('@deepseek-ai/dsh-tools/pipeline')
  if (typeof pipeline?.NativeToolRegistry !== 'function')
    throw new TypeError('BRIDGE_RUNTIME_EXPORT_MISSING: @deepseek-ai/dsh-tools/pipeline.NativeToolRegistry')
  return pipeline.NativeToolRegistry as NativeToolRegistryClass
}

export async function loadRuntimeZod(loader: PlatformLoader): Promise<typeof z> {
  const value = await loader.import('zod')
  const direct = (value as { z?: typeof z } | null)?.z
  const resolved = direct ?? (loader.unwrapExports(value) as { z?: typeof z } | null)?.z
  if (typeof resolved?.object !== 'function' || typeof resolved.string !== 'function' || typeof resolved.enum !== 'function' || typeof resolved.number !== 'function' || typeof resolved.array !== 'function')
    throw new TypeError('BRIDGE_RUNTIME_EXPORT_MISSING: zod.z')
  return resolved
}

/**
 * The runtime exports this plugin contracts on. Every one of them is part of
 * the pinned core line, so a missing export is a hard `BRIDGE_CORE_UNAVAILABLE`
 * — never a silent degraded mode on an older core.
 */
export async function loadRuntimeModules(loader: PlatformLoader): Promise<Required<RuntimeModules>> {
  const [llm, session] = await Promise.all([loader.import('@deepseek-ai/dsh-llm'), loader.import('@deepseek-ai/dsh-session')])
  return {
    ToolCallId: resolveExport(loader, llm, 'ToolCallId'),
    LlmAdapter: resolveExport(loader, llm, 'LlmAdapter'),
    isAgentLoopRequest: resolveExport(loader, llm, 'isAgentLoopRequest'),
    appendPluginRecord: resolveExport(loader, session, 'appendPluginRecord'),
    pluginRecordOf: resolveExport(loader, session, 'pluginRecordOf'),
  }
}

function optionalExport<K extends keyof RuntimeModules>(loader: PlatformLoader, value: unknown, key: K): RuntimeModules[K] | undefined {
  const direct = (value as Partial<RuntimeModules> | null)?.[key]
  if (typeof direct === 'function')
    return direct as RuntimeModules[K]
  const fallback = (loader.unwrapExports(value) as Partial<RuntimeModules> | null)?.[key]
  return typeof fallback === 'function' ? fallback as RuntimeModules[K] : undefined
}

function resolveExport<K extends keyof RuntimeModules>(loader: PlatformLoader, value: unknown, key: K): NonNullable<RuntimeModules[K]> {
  const value_ = optionalExport(loader, value, key)
  if (value_ === undefined)
    throw new TypeError(`BRIDGE_RUNTIME_EXPORT_MISSING: ${key}`)
  return value_ as NonNullable<RuntimeModules[K]>
}
