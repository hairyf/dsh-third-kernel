import type { Context } from '@deepseek-ai/cordis'
import type { HostConfig } from '../src/host/service/kernel.types'
import { Context as CordisContext } from '@deepseek-ai/cordis'
import * as connectionPlugin from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it } from 'vitest'
import * as hostPlugin from '../src'
import { KERNEL_IDS } from '../src/shared/constants'

const contexts: Context[] = []

async function bootHost(options: { owner?: boolean, config?: HostConfig } = {}) {
  const ctx = new CordisContext()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(connectionPlugin, {})
  if (options.owner) {
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    ctx.get('connection:authentication')?.register({ authenticate: () => peer })
  }
  await ctx.plugin(hostPlugin, {
    disableStartupProbe: true,
    disableSessionPersistence: true,
    ...options.config,
  })
  return {
    ctx,
    url: (path: string) => `http://127.0.0.1:${String(ctx.webServer.port)}${path}`,
  }
}

afterEach(async () => {
  while (contexts.length > 0)
    await contexts.pop()!.fiber.dispose().catch(() => {})
})

describe('dSH 0.4 host integration', () => {
  it('mounts the host plugin with real Cordis 4.3, LlmRuntime, WebServer and Connection services', async () => {
    const { ctx, url } = await bootHost({ owner: true })

    expect(ctx.llm.listProviders()).toEqual([])
    expect(ctx.get('thirdKernel')).toMatchObject({
      context: expect.any(Function),
      ask: expect.any(Function),
      note: expect.any(Function),
      compact: expect.any(Function),
    })

    const response = await fetch(url('/api/third-kernel/backends'))
    expect(response.status).toBe(200)
    const payload = await response.json() as { kernels: Array<{ id: string, installed: boolean }> }
    expect(payload.kernels.map(kernel => kernel.id).sort()).toEqual([...KERNEL_IDS].sort())
    expect(payload.kernels.every(kernel => typeof kernel.installed === 'boolean')).toBe(true)
    expect(ctx.get('thirdKernel')?.context('missing-session')).toEqual([])
  }, 30_000)

  it('rejects requests without an authenticated owner through the real Connection service', async () => {
    const { url } = await bootHost()

    const response = await fetch(url('/api/third-kernel/backends'))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ message: 'owner_required' })
  })

  it('rejects an untrusted origin before resolving the kernel service', async () => {
    const { url } = await bootHost({ owner: true })

    const response = await fetch(url('/api/third-kernel/backends'), {
      headers: { origin: 'https://untrusted.example' },
    })
    expect(response.status).toBe(403)
    expect(await response.text()).toBe('forbidden')
  })
})
