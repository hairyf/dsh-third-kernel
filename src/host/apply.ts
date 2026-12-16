import type { Context } from '@deepseek-ai/cordis'
import type { HostConfig } from './service'
import { PLUGIN_ID } from '../shared/constants'
import { registerServerRoutes } from './server'
import { KernelHostService } from './service'

export type { HostConfig as Config } from './service'

export function apply(ctx: Context, config: HostConfig = {}): void {
  ctx.effect(() => {
    const service = new KernelHostService(ctx, config)

    // Register authenticated HTTP routes FIRST and synchronously so the client never sees 404.
    const disposeRoutes = registerServerRoutes(ctx, service)
    const disposeHostApi = typeof (ctx as { provide?: unknown }).provide === 'function'
      ? ctx.provide('thirdKernel', service.hostApi())
      : () => {}

    // Clean up live CLI subprocesses whenever an agent session is disposed.
    const disposeAgentListener = ctx.on('agent/disposed', ({ agent }) => {
      void service.adapter.closeSession(String(agent.id)).catch(() => {})
    }, { global: true })

    // Non-blocking startup detection & model probe in background.
    if (!config.disableStartupProbe) {
      void service.startup().catch((error: unknown) => {
        ctx.logger?.warn?.(`[${PLUGIN_ID}] startup kernel detection failed`, error)
      })
    }

    return async () => {
      disposeAgentListener()
      disposeHostApi()
      disposeRoutes()
      await service.dispose()
    }
  }, `${PLUGIN_ID}: local CLI kernel host`)
}
