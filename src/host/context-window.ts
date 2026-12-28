import type { KernelId } from '../shared/types'
import { isKernelId } from '../shared/constants'

/** Key into the optional contextWindowOverrides map: "<kernelId>/<modelId>". */
export function contextWindowOverrideKey(kernelId: KernelId, model: string): string {
  return `${kernelId}/${model}`
}

/**
 * Validate host-supplied context budget overrides without letting a malformed
 * entry fail plugin startup or leak into model metadata.
 */
export function parseContextWindowOverrides(
  raw: unknown,
  onWarning?: (message: string) => void,
): Map<string, number> {
  const overrides = new Map<string, number>()
  if (raw === undefined)
    return overrides
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    onWarning?.('Ignoring contextWindowOverrides: expected an object keyed by "<kernelId>/<modelId>".')
    return overrides
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const slash = key.indexOf('/')
    const kernelId = slash > 0 ? key.slice(0, slash) : ''
    const model = slash > 0 ? key.slice(slash + 1) : ''
    if (!isKernelId(kernelId) || model === '' || model.trim() !== model || model.startsWith('/')) {
      onWarning?.(`Ignoring contextWindowOverrides entry "${key}": expected "<kernelId>/<modelId>" with kernelId codex, claude, or agy.`)
      continue
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      onWarning?.(`Ignoring contextWindowOverrides entry "${key}": contextWindow must be a positive safe integer.`)
      continue
    }
    overrides.set(contextWindowOverrideKey(kernelId, model), value)
  }
  return overrides
}
