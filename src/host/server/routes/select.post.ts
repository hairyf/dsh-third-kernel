import type { SelectKernelRequest } from '../../../shared/types'
import { defineHandler, HTTPError } from 'h3'
import { kernel } from '../../service/kernel'
import { kernelIdOf, readObject } from './input'

export default defineHandler(async (event) => {
  const body = await readObject<Partial<SelectKernelRequest>>(event)
  const kernelId = body.kernelId === null ? null : kernelIdOf(body.kernelId)
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  if (!sessionId)
    throw new HTTPError({ status: 400, message: 'sessionId is required.' })
  return kernel.selectKernelOnSession({
    sessionId,
    kernelId,
    model: typeof body.model === 'string' ? body.model : undefined,
    reasoningEffort: typeof body.reasoningEffort === 'string' ? body.reasoningEffort : undefined,
  })
})
