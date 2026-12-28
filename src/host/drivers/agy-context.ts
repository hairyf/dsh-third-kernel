import type { DriverContextWindowQuery } from './types'
import { DEFAULT_MODEL_ID } from '../../shared/constants'

/**
 * agy advertises Gemini's nominal 1 MiB window, but its ACP executor
 * checkpoints at 512,000 tokens. Report the effective budget so DSH
 * compaction runs before agy silently rewrites the conversation.
 */
export const AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW = 512_000

const GEMINI_MODEL_ID = /^(?:\w[\w.-]*\/)*gemini(?:$|[-._:])/i
// Embedding endpoints are not chat models and do not share the Gemini
// conversational context budget.
const NON_CHAT_GEMINI_MODEL_ID = /(?:^|\/)gemini[-._:](?:embedding|embed)(?:[-._:]|$)/i

const CONTEXT_WINDOW_KEYS = ['contextWindow', 'context_window', 'maxContextTokens', 'max_context_tokens'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Only positive safe integers are valid for DSH model context metadata. */
export function validContextWindow(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** Recognise Gemini chat model ids, including custom gateway aliases such as gemini-4-helium. */
export function isAgyGeminiModel(modelId: string): boolean {
  const id = modelId.trim()
  return id !== '' && GEMINI_MODEL_ID.test(id) && !NON_CHAT_GEMINI_MODEL_ID.test(id)
}

/** Read context metadata from an ACP model entry, CLI row, or option when a peer does provide it. */
export function readContextWindow(source: unknown): number | undefined {
  if (!isRecord(source))
    return undefined
  for (const key of CONTEXT_WINDOW_KEYS) {
    const value = validContextWindow(source[key])
    if (value !== undefined)
      return value
  }
  if (isRecord(source._meta)) {
    for (const key of CONTEXT_WINDOW_KEYS) {
      const value = validContextWindow(source._meta[key])
      if (value !== undefined)
        return value
    }
  }
  return undefined
}

/**
 * Resolve the agy budget for one concrete model. Explicit user overrides win
 * over peer metadata, while agy Gemini models never exceed the measured cap.
 */
export function effectiveAgyContextWindow(modelId: string, reported?: unknown, override?: unknown): number | undefined {
  const gemini = isAgyGeminiModel(modelId)
  const explicit = validContextWindow(override)
  if (explicit !== undefined)
    return gemini ? Math.min(explicit, AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW) : explicit
  const metadata = validContextWindow(reported)
  if (gemini)
    return metadata === undefined ? AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW : Math.min(metadata, AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW)
  return metadata
}

function defaultModelWindow(query: DriverContextWindowQuery): number | undefined {
  const overrideFor = query.overrideFor
  const aliasOverride = validContextWindow(overrideFor?.(DEFAULT_MODEL_ID))
  const defaultModel = query.models.find(model => model.isDefault === true)
  if (defaultModel) {
    if (aliasOverride !== undefined)
      return effectiveAgyContextWindow(defaultModel.id, undefined, aliasOverride)
    return effectiveAgyContextWindow(defaultModel.id, defaultModel.contextWindow, overrideFor?.(defaultModel.id))
  }
  if (query.models.length === 0)
    return aliasOverride
  const windows = query.models.map(model => effectiveAgyContextWindow(model.id, model.contextWindow, overrideFor?.(model.id)))
  if (aliasOverride !== undefined) {
    // Without a known default, any Gemini in the list could be the routed
    // model, so an alias-level override must not lift it above agy's cap.
    return query.models.some(model => isAgyGeminiModel(model.id))
      ? Math.min(aliasOverride, AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW)
      : aliasOverride
  }
  const first = windows[0]
  if (first !== undefined && windows.every(window => window === first))
    return first
  // If the CLI only returned Gemini models, the unknown default must be one
  // of them; the smallest reported window is the safe fallback.
  if (query.models.every(model => isAgyGeminiModel(model.id)))
    return Math.min(...windows.filter((window): window is number => window !== undefined))
  return undefined
}

/** Resolve model metadata for LocalKernelAdapter, including the synthetic default alias. */
export function resolveAgyContextWindow(query: DriverContextWindowQuery): number | undefined {
  if (query.model === DEFAULT_MODEL_ID)
    return defaultModelWindow(query)
  return effectiveAgyContextWindow(query.model, query.matched?.contextWindow, query.overrideFor?.(query.model))
}
