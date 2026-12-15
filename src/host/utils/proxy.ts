import { join } from 'node:path'
import process from 'node:process'
import { runBoundedCommand } from './process'

export function windowsProxy(output: string): NodeJS.ProcessEnv {
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(output))
    return {}
  const server = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(output)?.[1].trim()
  if (!server)
    return {}
  const raw = server.includes('=') ? /(?:^|;)\s*https=([^;]+)/i.exec(server)?.[1] : server
  if (!raw)
    return {}
  const url = raw.includes('://') ? raw : `http://${raw}`
  if (!URL.canParse(url))
    return {}
  const address = new URL(url)
  if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password)
    return {}
  const bypass = /ProxyOverride\s+REG_SZ\s+([^\r\n]+)/i.exec(output)?.[1].trim().split(';') ?? []
  return { HTTPS_PROXY: address.origin, NO_PROXY: bypass.filter(host => host !== '<local>').join(',') }
}

/** Desktop launches may inherit Windows Internet Settings but no shell proxy variables. */
export async function proxyEnv(signal?: AbortSignal): Promise<NodeJS.ProcessEnv> {
  const { https_proxy, HTTPS_PROXY, http_proxy, HTTP_PROXY, no_proxy, NO_PROXY } = process.env
  const proxy = https_proxy || HTTPS_PROXY || http_proxy || HTTP_PROXY
  if (proxy)
    return { HTTPS_PROXY: proxy, NO_PROXY: no_proxy ?? NO_PROXY ?? '' }
  if (process.platform !== 'win32' || !process.env.SystemRoot || process.env.ALL_PROXY || process.env.all_proxy)
    return {}

  const reg = join(process.env.SystemRoot, 'System32', 'reg.exe')
  const result = await runBoundedCommand(reg, ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { signal, timeoutMs: 3000 })
  if (result.code !== 0)
    return {}
  const env = windowsProxy(result.stdout)
  if (env.HTTPS_PROXY)
    env.NO_PROXY = [env.NO_PROXY, no_proxy ?? NO_PROXY, 'localhost,127.0.0.1,::1'].filter(Boolean).join(',')
  return env
}
