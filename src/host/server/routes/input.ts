import type { H3Event } from 'h3'
import type { KernelId } from '../../../shared/types'
import { HTTPError, readBody } from 'h3'
import { isKernelId } from '../../../shared/constants'

export async function readObject<T>(event: H3Event): Promise<T> {
  const body = await readBody<unknown>(event)
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new HTTPError({ status: 400, message: 'Request body must be a JSON object.' })
  return body as T
}

export function kernelIdOf(raw: unknown): KernelId {
  if (!isKernelId(raw))
    throw new HTTPError({ status: 400, message: 'kernelId must be one of "codex", "claude", or "agy".' })
  return raw
}
