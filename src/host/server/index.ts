import type { PeerAdmission } from '@deepseek-ai/dsh-client-connection'
import type { H3Event } from 'h3'
import { defineWebServer } from 'dsh-h3'
import { getServerOptions } from 'dsh-h3/utils'
import { defineHandler, HTTPError } from 'h3'
import { API_PREFIX } from '../../shared/constants'
import authPost from './routes/auth.post'
import backendsGet from './routes/backends.get'
import detectPost from './routes/detect.post'
import installPost from './routes/install.post'
import modelsRefreshPost from './routes/models.refresh.post'
import selectPost from './routes/select.post'

interface ServerOptions { admit: (event: H3Event) => PeerAdmission | Promise<PeerAdmission> }

const authorize = defineHandler(async (event) => {
  const options = getServerOptions<ServerOptions>(event)
  event.res.headers.set('cache-control', 'no-store')
  const admission = await options.admit(event)
  if ('rejection' in admission) {
    throw new HTTPError({ status: admission.rejection === 403 ? 403 : 401, message: admission.rejection === 403 ? 'origin_denied' : 'owner_required' })
  }
  if (admission.peer.principal.kind !== 'owner')
    throw new HTTPError({ status: 401, message: 'owner_required' })
})

export const server = defineWebServer<ServerOptions>((app) => {
  app.use(authorize)
  app.get(`${API_PREFIX}/backends`, backendsGet)
  app.post(`${API_PREFIX}/detect`, detectPost)
  app.post(`${API_PREFIX}/models/refresh`, modelsRefreshPost)
  app.post(`${API_PREFIX}/install`, installPost)
  app.post(`${API_PREFIX}/auth`, authPost)
  app.post(`${API_PREFIX}/select`, selectPost)
})
