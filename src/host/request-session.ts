import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { kernelIdFromProvider } from '../shared/constants'

// DS Bot can give a parent and its forks the same provider cache key in
// place of sessionId. DSH keeps the turn signal across pre-step, middleware
// re-entry and retries. Never infer the owner from a hash or the focused tab.
export function bindRequestSessions(ctx: Context): {
  resolve: (request: GenerateOptions) => string | undefined
  dispose: () => void
} {
  const owners = new WeakMap<AbortSignal, { agent: Agent, provider: string }>()
  const latest = new WeakMap<Agent, AbortSignal>()
  const dispose = ctx.on('agent/pre-step', ({ agent, signal, modelSelection }, next) => {
    latest.set(agent, signal)
    if (kernelIdFromProvider(modelSelection.provider))
      owners.set(signal, { agent, provider: modelSelection.provider })
    else
      owners.delete(signal)
    return next()
  }, { global: true })

  function resolve({ signal, sessionId, provider }: GenerateOptions): string | undefined {
    const owner = signal && owners.get(signal)
    if (owner) {
      const { agent } = owner
      if (owner.provider !== provider || latest.get(agent) !== signal || signal?.aborted || agent.status !== 'running' || ctx.get('agents')?.get(agent.id) !== agent)
        throw new LlmError('Local kernel request no longer belongs to an active DSH turn.', 'INVALID_REQUEST')
      return agent.id
    }
    // Refuse an unbound cache key instead of operating in the host directory
    // or resuming a CLI session shared with another conversation.
    if (sessionId?.startsWith('h:session:') && !ctx.get('agents')?.get(sessionId))
      throw new LlmError('Local kernel could not identify the DSH session behind a provider cache key. Retry in the original session.', 'INVALID_REQUEST')
    return sessionId || undefined
  }

  return { resolve, dispose }
}
