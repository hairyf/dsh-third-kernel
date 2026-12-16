import type { AuthRequest } from '../../../shared/types'
import { defineHandler, HTTPError } from 'h3'
import { kernel } from '../../service/kernel'
import { kernelIdOf, readObject } from './input'

export default defineHandler(async (event) => {
  const body = await readObject<Partial<AuthRequest>>(event)
  const kernelId = kernelIdOf(body.kernelId)
  const action = body.action
  if (action !== 'status' && action !== 'login' && action !== 'allow-chatgpt-login' && action !== 'submit' && action !== 'cancel' && action !== 'logout')
    throw new HTTPError({ status: 400, message: 'Unknown authentication action.' })
  if (action === 'allow-chatgpt-login' && kernelId !== 'codex')
    throw new HTTPError({ status: 400, message: 'allow-chatgpt-login is only supported for Codex.' })
  const method = body.method
  if (method !== undefined && (kernelId !== 'codex' || action !== 'login' || (method !== 'device-code' && method !== 'api-key')))
    throw new HTTPError({ status: 400, message: 'Invalid login method for this kernel or action.' })
  return kernel.handleAuth({
    method,
    kernelId,
    action,
    loginId: typeof body.loginId === 'string' ? body.loginId : undefined,
    code: typeof body.code === 'string' ? body.code : undefined,
    force: body.force === true,
  })
})
