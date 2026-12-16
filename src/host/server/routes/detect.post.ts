import type { DetectRequest } from '../../../shared/types'
import { defineHandler } from 'h3'
import { kernel } from '../../service/kernel'
import { kernelIdOf, readObject } from './input'

export default defineHandler(async (event) => {
  const body = await readObject<Partial<DetectRequest>>(event)
  const kernelIds = Array.isArray(body.kernelIds) ? body.kernelIds.map(kernelIdOf) : undefined
  return {
    kernels: await kernel.detectAll({
      kernelIds,
      authOnly: body.authOnly === true,
      refresh: body.refresh !== false,
    }),
  }
})
