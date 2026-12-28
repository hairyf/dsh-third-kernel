// Test-only view of the pinned upstream source module used by the compaction
// engine. The package's public root type declarations omit these internals.
declare module '@deepseek-ai/dsh-compaction-basic/src/config' {
  import type { BasicCompactionConfig, ResolvedCompactSpec, ResolvedConfig, ResolvedTargetPolicy } from '@deepseek-ai/dsh-compaction-basic'
  import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'

  export function resolveConfig(config?: BasicCompactionConfig): ResolvedConfig
  export function resolveTargetPolicy(config: ResolvedConfig, target: Pick<LlmCallConfig, 'provider' | 'model'>): ResolvedTargetPolicy
  export function resolveCompactSpec(policy: ResolvedTargetPolicy, contextWindow: number, reservedCompletionTokens: number): ResolvedCompactSpec
}
