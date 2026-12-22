import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { LocalKernelAdapter } from '../src/host/adapter'
import { KernelDiscovery } from '../src/host/discovery'

// Opt-in: use the installed vendor executable, never its normal profile or model.
const id = process.argv[2]
assert(id === 'codex' || id === 'claude', 'Choose codex or claude')
const executable = await new KernelDiscovery().resolveExecutable(id)
assert(executable, 'CLI not installed')
const root = realpathSync(tmpdir())
const home = mkdtempSync(join(root, 'tk-cli-'))
const cwd = join(home, 'empty')
mkdirSync(cwd)
const name = 'ask_user_question'
const args = { questions: [{ id: 'color', question: 'Color?', options: [{ label: 'Red' }, { label: 'Blue' }] }] }
const parameters = { type: 'object', required: ['questions'], properties: { questions: { type: 'array', items: { type: 'object' } } } }
const tool = { name, description: 'Ask a question', parameters }
let rounds = 0
let returned = false
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || !/^\/v1\/(?:responses|messages)(?:\?|$)/.test(req.url ?? '')) {
    res.writeHead(404).end()
    return
  }
  let body = ''
  for await (const part of req)
    body += part
  const data = JSON.parse(body)
  const names = (data.tools ?? []).map((item: { name?: string }) => item.name).filter(Boolean) as string[]
  const namespace = names.includes('mcp__dsh_third_kernel') && body.includes(name) ? 'mcp__dsh_third_kernel' : undefined
  const ask = namespace ? name : body.includes(`mcp__dsh_third_kernel__${name}`) ? `mcp__dsh_third_kernel__${name}` : undefined
  rounds++
  const result = (data.input ?? data.messages ?? []).find((item: { type?: string, role?: string, call_id?: string }) => (item.call_id === 'call_q' && item.type === 'function_call_output') || (item.role === 'user' && JSON.stringify(item).includes('tool_result')))
  returned ||= !!result && JSON.stringify(result).includes('Blue')
  if (result && !returned)
    console.log('Tool result category:', JSON.stringify(result).match(/\b(?:permission|denied|rejected|plan|mode|blocked|error|found|tool|not|allowed|invalid|schema|unknown|unavailable|refused|needs|approval|execute|access|requires|failed|use|validation|cancelled|input|timeout|is_error|true|false)\b/gi))
  console.log({ id, rounds, advertised: !!ask, receivedAnswer: returned })
  const call = rounds === 1 && ask
  const text = returned ? 'Blue' : 'MISSING'
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const send = (type: string, item: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...item })}\n\n`)
  if (id === 'codex') {
    const response = { id: `resp_${rounds}`, object: 'response', model: data.model, created_at: 1 }
    send('response.created', { response: { ...response, status: 'in_progress', output: [] } })
    const item = call
      ? { type: 'function_call', id: 'fc_q', call_id: 'call_q', namespace, name: ask, arguments: JSON.stringify(args), status: 'completed' }
      : { type: 'message', role: 'assistant', id: 'msg_a', content: [{ type: 'output_text', text, annotations: [] }], status: 'completed' }
    send('response.output_item.added', { output_index: 0, item: call ? { ...item, arguments: '' } : { ...item, content: [] } })
    if (!call)
      send('response.output_text.delta', { output_index: 0, item_id: 'msg_a', content_index: 0, delta: text })
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response: { ...response, status: 'completed', output: [item] } })
  }
  else {
    const usage = { input_tokens: 10, output_tokens: 1 }
    send('message_start', { message: { type: 'message', id: `msg_${rounds}`, role: 'assistant', model: data.model, content: [], stop_reason: null, stop_sequence: null, usage } })
    send('content_block_start', { index: 0, content_block: call ? { type: 'tool_use', id: 'call_q', name: ask, input: {} } : { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(args) } : { type: 'text_delta', text } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage })
    send('message_stop', {})
  }
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  ComSpec: process.env.ComSpec,
  PATHEXT: process.env.PATHEXT,
  HOME: home,
  USERPROFILE: home,
  APPDATA: home,
  LOCALAPPDATA: home,
  TMP: home,
  TEMP: home,
  TMPDIR: home,
  CODEX_HOME: home,
  CLAUDE_CONFIG_DIR: home,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ENABLE_TOOL_SEARCH: 'false',
  ANTHROPIC_BASE_URL: base,
  ANTHROPIC_API_KEY: 'local-only',
  NO_PROXY: 'localhost,127.0.0.1',
}
writeFileSync(join(home, 'config.toml'), [
  'model = "gpt-5.4"',
  'model_provider = "local_test"',
  '[model_providers.local_test]',
  'name = "Loopback"',
  `base_url = "${base}/v1"`,
  'wire_api = "responses"',
  'requires_openai_auth = false',
  'supports_websockets = false',
].join('\n'))
const adapter = new LocalKernelAdapter({
  discovery: { recheckAuth: async () => ({ id, installed: true, auth: 'ok', executable: { ...executable, env } }) } as unknown as KernelDiscovery,
  resolveCwd: () => cwd,
  resolvePermissionMode: () => 'read-only',
  resolveApprovalPolicy: () => 'never',
  resolveMcpTools: () => [{ name, description: tool.description, inputSchema: parameters }],
  resolveMcpBridgePath: () => resolve('dist/mcp-stdio.js'),
  getModels: () => [],
  probeModels: async () => [],
})
const signal = AbortSignal.timeout(40_000)
const messages: object[] = [{ role: 'user', id: 'u', source: { kind: 'user' }, content: [{ type: 'text', text: 'Ask color via the question tool, then reply with the selected color.' }] }]
async function run() {
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream({ provider: `third-kernel-${id}`, model: 'default', sessionId: 'loopback', messages, signal, tools: [tool] } as unknown as GenerateOptions))
    chunks.push(chunk)
  const finish = chunks.at(-1)
  const calls = chunks.filter(chunk => chunk.type === 'tool-call-delta')
  console.log({ id, finish: finish?.type === 'finish' && finish.reason.kind, calls: calls.length })
  return { calls, text: chunks.flatMap(c => c.type === 'text-delta' ? [c.text] : []).join(''), finish }
}
try {
  const first = await run()
  assert.equal(first.calls.length, 1)
  const call = first.calls[0]
  assert.equal(call.name, name)
  assert.deepEqual(JSON.parse(call.argumentsDelta), args)
  messages.push({ role: 'assistant', id: 'a', content: [{ type: 'tool-call', name, id: call.id, arguments: call.argumentsDelta }] })
  messages.push({ role: 'tool', id: 't', toolCallId: call.id, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'color', selected: ['Blue'] }] }) }] })
  const last = await run()
  assert.equal(last.calls.length, 0)
  assert(last.finish?.type === 'finish' && last.finish.reason.kind === 'stop')
  assert.equal(last.text.trim(), 'Blue')
  assert(returned)
}
finally {
  await adapter.dispose()
  server.close()
  server.closeAllConnections()
  assert(dirname(home) === root && basename(home).startsWith('tk-cli-') && realpathSync(home) === home)
  for (const file of readdirSync(home)) {
    const path = join(home, file)
    assert(realpathSync(path) === path)
    await rm(path, { recursive: true, force: true, maxRetries: 5 })
  }
  // Codex can retain the Windows home directory handle after child exit.
  await rm(home, { recursive: true, maxRetries: 28 })
}
