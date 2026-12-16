import { defineHandler, getQuery } from 'h3'
import { kernel } from '../../service/kernel'

export default defineHandler(async (event) => {
  const refresh = String(getQuery(event).refresh) === '1'
  return { kernels: await kernel.detectAll({ refresh }) }
})
