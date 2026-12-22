import { basename } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'

// Echo the actual child cwd, negotiated ACP mode and permission reply. Never
// execute the command represented by this permission request.
const sessionId = `cli-${basename(process.cwd())}`
let mode
let promptId

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  }
  else if (method === 'session/new') {
    send({ id, result: { sessionId, configOptions: [] } })
  }
  else if (method === 'session/set_mode') {
    mode = params.modeId
    send({ id, result: {} })
  }
  else if (method === 'session/prompt') {
    promptId = id
    send({
      id: 'run',
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { toolCallId: 'run', title: 'Run', kind: 'execute' },
        options: [
          { kind: 'reject_once', optionId: 'no', name: 'Reject' },
          { kind: 'allow_once', optionId: 'yes', name: 'Allow once' },
        ],
      },
    })
  }
  else if (id === 'run') {
    const text = `${sessionId}:${mode}:${result?.outcome?.optionId}`
    const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
    send({ method: 'session/update', params: { sessionId, update } })
    send({ id: promptId, result: { stopReason: 'end_turn' } })
  }
})
