import type { Context } from '@deepseek-ai/cordis'
import type { HostConfig } from './service/kernel.types'
import { PLUGIN_ID } from '../shared/constants'
import { server } from './server'
import { kernel } from './service/kernel'

export type { HostConfig as Config } from './service/kernel.types'

export function apply(ctx: Context, config: HostConfig = {}): void {
  ctx.effect(() => {
    kernel.start(ctx, config)

    const disposeRoutes = server(ctx, {
      admit: event => ctx.connection.admit({ headers: event.req.headers }),
    })
    const disposeHostApi = typeof (ctx as { provide?: unknown }).provide === 'function'
      ? ctx.provide('thirdKernel', kernel.hostApi())
      : () => {}

    const disposeAgentListener = ctx.on('agent/disposed', ({ agent }) => {
      void kernel.closeSession(String(agent.id)).catch(() => {})
    }, { global: true })

    if (!config.disableStartupProbe) {
      void kernel.startup().catch((error: unknown) => {
        ctx.logger?.warn?.(`[${PLUGIN_ID}] startup kernel detection failed`, error)
      })
    }

    return async () => {
      disposeAgentListener()
      disposeHostApi()
      disposeRoutes()
      await kernel.stop()
    }
  }, `${PLUGIN_ID}: local CLI kernel host`)
}
