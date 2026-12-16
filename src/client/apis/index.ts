import type {
  AuthRequest,
  AuthResponse,
  BackendsResponse,
  DetectRequest,
  InstallRequest,
  InstallResponse,
  ModelsRefreshRequest,
  ModelsRefreshResponse,
  SelectKernelRequest,
  SelectKernelResponse,
} from '../../shared/types'
import { API_PREFIX } from '../../shared/constants'

export class ApiRequestError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
  }
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_PREFIX}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  })

  if (!response.ok) {
    let message = response.statusText || 'Request failed'
    try {
      const text = await response.text()
      if (text) {
        try {
          const parsed = JSON.parse(text) as { error?: string, message?: string }
          message = parsed.error || parsed.message || text
        }
        catch {
          message = text
        }
      }
    }
    catch {}
    throw new ApiRequestError(response.status, `(${response.status}) ${message}`)
  }

  return await response.json() as T
}

export function fetchBackends(opts?: { refresh?: boolean, signal?: AbortSignal }): Promise<BackendsResponse> {
  const query = opts?.refresh ? '?refresh=1' : ''
  return requestJson<BackendsResponse>(`/backends${query}`, { method: 'GET', signal: opts?.signal })
}

export function postDetect(body: DetectRequest, signal?: AbortSignal): Promise<BackendsResponse> {
  return requestJson<BackendsResponse>('/detect', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

export function postRefreshModels(body: ModelsRefreshRequest, signal?: AbortSignal): Promise<ModelsRefreshResponse> {
  return requestJson<ModelsRefreshResponse>('/models/refresh', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

export function postInstall(body: InstallRequest, signal?: AbortSignal): Promise<InstallResponse> {
  return requestJson<InstallResponse>('/install', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

export function postAuth(body: AuthRequest, signal?: AbortSignal): Promise<AuthResponse> {
  return requestJson<AuthResponse>('/auth', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

export function postSelectKernel(body: SelectKernelRequest, signal?: AbortSignal): Promise<SelectKernelResponse> {
  return requestJson<SelectKernelResponse>('/select', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}
