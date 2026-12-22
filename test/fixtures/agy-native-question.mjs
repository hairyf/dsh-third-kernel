import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { createInterface } from 'node:readline'

const sessionId = `fixture-${process.pid}`
const liveShape = process.argv[2] === 'array-pending'
let prompts = 0

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

function update(data) {
  send({ method: 'session/update', params: { sessionId, update: data } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  }
  else if (method === 'session/new') {
    send({ id, result: { sessionId, configOptions: [] } })
  }
  else if (method === 'session/prompt') {
    appendFileSync('prompts.jsonl', `${JSON.stringify({ sessionId: params.sessionId, pid: process.pid, prompt: params.prompt })}\n`)
    if (++prompts === 1) {
      const questions = [{ question: '选择要启用的平台', options: ['Windows', 'Linux', 'macOS'], is_multi_select: true }]
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'native-ask',
        name: 'ask_question',
        title: 'Ask Question',
        kind: 'other',
        status: 'in_progress',
        ...(liveShape ? { args: { questions } } : {}),
        rawInput: { questions: liveShape ? questions : JSON.stringify(questions) },
      })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'native-ask', status: liveShape ? 'pending' : 'completed' })
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '选择要启用的平台：Windows、Linux、macOS。' } })
    }
    else {
      // On the next prompt agy acknowledges the preceding native call.
      if (liveShape) {
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'native-ask',
          name: 'ask_question',
          rawInput: { questions: [{ question: '选择要启用的平台', options: ['Windows', 'Linux', 'macOS'], is_multi_select: true }] },
          status: 'completed',
        })
      }
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已收到你的选择。' } })
    }
    send({ id, result: { stopReason: 'end_turn' } })
  }
  else if (id !== undefined) {
    send({ id, result: {} })
  }
})
