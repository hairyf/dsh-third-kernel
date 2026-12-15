import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type {
  AuthRequest,
  DetectRequest,
  InstallRequest,
  KernelId,
  ModelsRefreshRequest,
  SelectKernelRequest,
} from '../../shared/types'
import type { KernelHostService } from '../service'
import { API_PREFIX, isKernelId, PLUGIN_ID } from '../../shared/constants'

export class RequestError extends Error {
  readonly status: number

  constructor(message: string, status = 400) {
    super(message)
    this.name = 'RequestError'
    this.status = status
  }
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    const text = await request.text()
    body = text.trim().length > 0 ? JSON.parse(text) : {}
  }
  catch {
    throw new RequestError('Invalid JSON request body.')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new RequestError('Request body must be a JSON object.')
  return body as Record<string, unknown>
}

function requireKernelId(raw: unknown): KernelId {
  if (!isKernelId(raw))
    throw new RequestError('kernelId must be one of "codex", "claude", or "agy".')
  return raw
}

export function registerServerRoutes(ctx: Context, service: KernelHostService): () => void {
  const respond = (handler: (request: Request) => Promise<unknown>): ConnectionFetchRoute['fetch'] => {
    return async (request) => {
      let response: Response
      try {
        const data = await handler(request)
        response = Response.json(data)
      }
      catch (error) {
        if (error instanceof RequestError) {
          response = Response.json({ error: error.message }, { status: error.status })
        }
        else {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger?.warn?.(`[${PLUGIN_ID}] request failed: ${message}`)
          response = Response.json({ error: message || 'Internal bridge error.' }, { status: 500 })
        }
      }
      return request.method === 'HEAD'
        ? new Response(null, { status: response.status, headers: response.headers })
        : response
    }
  }

  const routes: ConnectionFetchRoute[] = [
    {
      path: `${API_PREFIX}/backends`,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: respond(async (request) => {
        const url = new URL(request.url, 'http://127.0.0.1')
        const refresh = url.searchParams.get('refresh') === '1'
        const kernels = await service.detectAll({ refresh })
        return { kernels }
      }),
    },
    {
      path: `${API_PREFIX}/detect`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: respond(async (request) => {
        const body = await readJsonObject(request) as Partial<DetectRequest>
        const kernelIds = Array.isArray(body.kernelIds)
          ? body.kernelIds.map(requireKernelId)
          : undefined
        const kernels = await service.detectAll({
          kernelIds,
          authOnly: body.authOnly === true,
          refresh: body.refresh !== false,
        })
        return { kernels }
      }),
    },
    {
      path: `${API_PREFIX}/models/refresh`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: respond(async (request) => {
        const body = await readJsonObject(request) as Partial<ModelsRefreshRequest>
        const kernelId = requireKernelId(body.kernelId)
        const kernel = await service.refreshKernel(kernelId, { probeModels: true })
        return { kernel }
      }),
    },
    {
      path: `${API_PREFIX}/install`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: respond(async (request) => {
        const body = await readJsonObject(request) as Partial<InstallRequest>
        const kernelId = requireKernelId(body.kernelId)
        const action = body.action
        if (action !== 'start' && action !== 'cancel' && action !== 'status' && action !== 'check'
          && action !== 'upgrade' && action !== 'uninstall') {
          throw new RequestError('Unknown installation action.')
        }
        if (action === 'uninstall' || action === 'upgrade') {
          if (typeof body.expectedPath !== 'string' || !body.expectedPath)
            throw new RequestError('Missing expected installation path.')
          return service.handleInstall({ kernelId, action, expectedPath: body.expectedPath })
        }
        return service.handleInstall({ kernelId, action })
      }),
    },
    {
      path: `${API_PREFIX}/auth`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: respond(async (request) => {
        const body = await readJsonObject(request) as Partial<AuthRequest>
        const kernelId = requireKernelId(body.kernelId)
        const action = body.action
        if (action !== 'status' && action !== 'login' && action !== 'allow-chatgpt-login' && action !== 'submit' && action !== 'cancel' && action !== 'logout')
          throw new RequestError('action must be "status", "login", "allow-chatgpt-login", "submit", "cancel", or "logout".')
        if (action === 'allow-chatgpt-login' && kernelId !== 'codex')
          throw new RequestError('allow-chatgpt-login is only supported for Codex.')
        const method = body.method
        if (method !== undefined && (kernelId !== 'codex' || action !== 'login' || (method !== 'device-code' && method !== 'api-key')))
          throw new RequestError('Invalid login method for this kernel or action.')
        return await service.handleAuth({
          method,
          kernelId,
          action,
          loginId: typeof body.loginId === 'string' ? body.loginId : undefined,
          code: typeof body.code === 'string' ? body.code : undefined,
          force: body.force === true,
        })
      }),
    },
    {
      path: `${API_PREFIX}/select`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: respond(async (request) => {
        const body = await readJsonObject(request) as Partial<SelectKernelRequest>
        const kernelId = body.kernelId === null ? null : requireKernelId(body.kernelId)
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
        if (!sessionId)
          throw new RequestError('sessionId is required.')
        return await service.selectKernelOnSession({
          sessionId,
          kernelId,
          model: typeof body.model === 'string' ? body.model : undefined,
          reasoningEffort: typeof body.reasoningEffort === 'string' ? body.reasoningEffort : undefined,
        })
      }),
    },
  ]

  const disposers = routes.map(route => ctx.connection.fetch.register(route))
  return () => {
    for (const dispose of disposers)
      void Promise.resolve(dispose()).catch(() => {})
  }
}
