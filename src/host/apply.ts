import type { Context } from '@deepseek-ai/cordis'
import type { HostConfig } from './service/kernel.types'
import { PLUGIN_ID } from '../shared/constants'
import { bindRequestSessions } from './request-session'
import { server } from './server'
import { kernel } from './service/kernel'

export type { HostConfig as Config } from './service/kernel.types'

export function apply(ctx: Context, config: HostConfig = {}): void {
  ctx.effect(() => {
    const sessions = bindRequestSessions(ctx)
    const service = kernel.create(ctx, config, sessions.resolve)

    const disposeRoutes = server(ctx, {
      admit: event => ctx.connection.admit({ headers: event.req.headers }),
    })
    const disposeHostApi = typeof (ctx as { provide?: unknown }).provide === 'function'
      ? ctx.provide('thirdKernel', service.hostApi())
      : () => {}

    const disposeAgentListener = ctx.on('agent/disposed', ({ agent }) => {
      service.releaseAgent(agent)
      void service.closeSession(String(agent.id)).catch(() => {})
    }, { global: true })
    const disposeAgentStatusListener = ctx.on('agent/status', ({ agent }) => {
      service.syncActivityTools(agent)
    }, { global: true })
    const disposeInboxListener = ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      // Wake the host only. The next admitted request, not this notification,
      // owns delivery (including edits, removals and pre-step filtering).
      if (message.source?.kind === 'user' && agent.inbox?.nextStep?.some(item => item.id === message.id))
        service.requestSteerBoundary(agent)
    }, { global: true })
    service.syncActivityTools()

    if (!config.disableStartupProbe) {
      void service.startup().catch((error: unknown) => {
        ctx.logger?.warn?.(`[${PLUGIN_ID}] startup kernel detection failed`, error)
      })
    }

    return async () => {
      sessions.dispose()
      disposeAgentListener()
      disposeAgentStatusListener()
      disposeInboxListener()
      disposeHostApi()
      disposeRoutes()
      await service.dispose()
    }
  }, `${PLUGIN_ID}: local CLI kernel host`)
}
