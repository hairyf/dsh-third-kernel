import { getEventListeners } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { JsonRpcTransport } from '../src/host/drivers/jsonrpc'

function transportFor(source: string, onNotification?: (method: string) => void) {
  return new JsonRpcTransport({
    file: process.execPath,
    args: ['-e', source],
    cwd: process.cwd(),
    onNotification,
  })
}

describe('json-rpc request lifecycle', () => {
  it('observes replies before later lines, ignoring mismatched IDs and preserving error details', async () => {
    const events: unknown[] = []
    const transport = transportFor(`
      const rl = require('node:readline').createInterface({ input: process.stdin })
      rl.on('line', line => {
        const { id, method } = JSON.parse(line)
        const reply = method === 'fail' ? { error: { message: 'denied', code: 7, data: 'detail' } } : { result: 42 }
        process.stdout.write([
          { id: [id], result: 'wrong array' },
          { id: String(id), result: 'wrong string' },
          { id, ...reply },
          { method: 'after' },
        ].map(m => JSON.stringify(m)).join('\\n') + '\\n')
      })
    `, method => events.push(method))
    const hooks = {
      onBeforeSend: () => events.push('before'),
      onSent: () => events.push('sent'),
      onReply: (result: unknown, error: unknown) => {
        events.push(error ?? result)
        throw new Error('observer errors do not replace the reply')
      },
    }
    try {
      await expect(transport.request('ping', {}, hooks)).resolves.toBe(42)
      await expect(transport.request('fail', {}, hooks)).rejects.toMatchObject({ code: 7, data: 'detail' })
      await vi.waitFor(() => expect(events).toEqual([
        'before',
        'sent',
        42,
        'after',
        'before',
        'sent',
        { message: 'denied', code: 7, data: 'detail' },
        'after',
      ]))
    }
    finally {
      await transport.close()
    }
  })

  it('does not send after a guard throws or aborts, and settles asynchronous write failures without a timeout', async () => {
    const transport = transportFor('process.stdin.resume()')
    const controller = new AbortController()
    const signal = controller.signal
    const sent = vi.fn()
    const write = vi.spyOn(transport, 'sendRaw').mockImplementation((_payload, callback) => {
      queueMicrotask(() => callback?.(new Error('broken pipe')))
    })
    try {
      const opts = { signal, onSent: sent, timeoutMs: 0 }
      await expect(transport.request('guarded', {}, {
        ...opts,
        onBeforeSend: () => { throw new Error('stale turn') },
      })).rejects.toThrow('stale turn')
      expect(getEventListeners(signal, 'abort')).toHaveLength(0)
      await expect(transport.request('write', {}, opts)).rejects.toThrow('broken pipe')
      expect(getEventListeners(signal, 'abort')).toHaveLength(0)
      const reason = new Error('turn cancelled')
      await expect(transport.request('cancel', {}, {
        ...opts,
        onBeforeSend: () => controller.abort(reason),
      })).rejects.toBe(reason)
      await expect(transport.request('aborted', {}, opts)).rejects.toBe(reason)
      expect(write).toHaveBeenCalledOnce()
      expect(sent).not.toHaveBeenCalled()
    }
    finally {
      await transport.close()
    }
  })

  it('ignores late callbacks for an aborted request without affecting a concurrent request', async () => {
    const transport = transportFor(`
      const rl = require('node:readline').createInterface({ input: process.stdin })
      rl.on('line', line => {
        const { id } = JSON.parse(line)
        console.log(JSON.stringify({ id, result: id }))
      })
    `)
    const controller = new AbortController()
    const stale = vi.fn()
    try {
      const cancelled = transport.request('first', {}, { signal: controller.signal, onSent: stale, onReply: stale })
      const live = transport.request('second')
      controller.abort(new Error('superseded'))
      await expect(cancelled).rejects.toThrow('superseded')
      await expect(live).resolves.toBe(2)
      expect(stale).not.toHaveBeenCalled()
    }
    finally {
      await transport.close()
    }
  })
})
