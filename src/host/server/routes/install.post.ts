import type { InstallRequest } from '../../../shared/types'
import { defineHandler, HTTPError } from 'h3'
import { kernel } from '../../service/kernel'
import { kernelIdOf, readObject } from './input'

export default defineHandler(async (event) => {
  const body = await readObject<Partial<InstallRequest>>(event)
  const kernelId = kernelIdOf(body.kernelId)
  const action = body.action
  if (action !== 'start' && action !== 'cancel' && action !== 'status' && action !== 'check'
    && action !== 'upgrade' && action !== 'uninstall') {
    throw new HTTPError({ status: 400, message: 'Unknown installation action.' })
  }
  if (action === 'uninstall' || action === 'upgrade') {
    if (typeof body.expectedPath !== 'string' || !body.expectedPath)
      throw new HTTPError({ status: 400, message: 'Missing expected installation path.' })
    return kernel.handleInstall({ kernelId, action, expectedPath: body.expectedPath })
  }
  return kernel.handleInstall({ kernelId, action })
})
