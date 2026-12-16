import { afterEach, describe, expect, it } from 'vitest'
import { LoopbackMcp } from '../src/host/mcp/server'

const servers: LoopbackMcp[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
})

function createServer() {
  const server = new LoopbackMcp({
    tools: () => [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
    onCall: async request => ({ content: [{ type: 'text', text: String(request.arguments.text ?? '') }] }),
  })
  servers.push(server)
  return server
}

async function rpc(server: LoopbackMcp, body: unknown, token = server.token) {
  return await fetch(server.url, {
    method: 'POST',
    headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('loopback MCP bridge', () => {
  it('serves initialization, tool listing, and tool calls over loopback HTTP', async () => {
    const server = createServer()
    await server.listen()
    expect((await fetch(server.url, { method: 'POST', body: '{}' })).status).toBe(401)
    const init = await (await rpc(server, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).json() as { result: { protocolVersion: string } }
    expect(init.result.protocolVersion).toBe('2025-03-26')
    const listed = await (await rpc(server, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json() as { result: { tools: { name: string }[] } }
    expect(listed.result.tools.map(tool => tool.name)).toEqual(['echo'])
    const called = await (await rpc(server, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hello' } } })).json() as { result: { content: { text: string }[] } }
    expect(called.result.content[0]?.text).toBe('hello')
  })
})
