import type { ModelsRefreshRequest } from '../../../shared/types'
import { defineHandler } from 'h3'
import { kernel } from '../../service/kernel'
import { kernelIdOf, readObject } from './input'

export default defineHandler(async (event) => {
  const body = await readObject<Partial<ModelsRefreshRequest>>(event)
  return { kernel: await kernel.refreshKernel(kernelIdOf(body.kernelId), { probeModels: true }) }
})
