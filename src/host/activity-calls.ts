import type { KernelId } from '../shared/types'
import type { DriverToolKind } from './drivers'

export const KERNEL_ACTIVITY_TOOL_NAME = 'third_kernel_activity'

/** Canonical value returned by the inert observer tool for one kernel tool call. */
export interface KernelActivityResult {
  readonly status: 'completed' | 'failed'
  readonly kernel: KernelId
  readonly kind: DriverToolKind
  readonly name: string
  readonly title: string
  readonly detail?: string
  readonly command?: string
  readonly cwd?: string
  readonly output?: string
  readonly exitCode?: number
  readonly durationMs?: number
}

export interface KernelActivityHandle {
  complete: (result: KernelActivityResult) => void
  fail: (error: Error) => void
}

interface ActivityEntry {
  readonly sessionId: string
  settled: boolean
  waiters: number
  onAbort?: () => void
  onAbortFired: boolean
  readonly promise: Promise<KernelActivityResult>
  resolve: (result: KernelActivityResult) => void
  reject: (error: Error) => void
}

/**
 * Instance-scoped join between an adapter tool-call card and the tool body
 * DSH executes for it. The card is created before the kernel reports the tool
 * result; the body settles only when that result arrives, so DSH shows the
 * real pending/completed/failed state without executing anything itself.
 */
export class KernelActivityCalls {
  private readonly entries = new Map<string, ActivityEntry>()

  open(sessionId: string, callId: string, onAbort?: () => void): KernelActivityHandle {
    let resolve!: (result: KernelActivityResult) => void
    let reject!: (error: Error) => void
    const promise = new Promise<KernelActivityResult>((res, rej) => {
      resolve = res
      reject = rej
    })
    promise.catch(() => {})
    this.entries.set(callId, {
      sessionId,
      settled: false,
      waiters: 0,
      onAbort,
      onAbortFired: false,
      promise,
      resolve,
      reject,
    })
    return {
      complete: result => this.settle(callId, result, undefined),
      fail: error => this.settle(callId, undefined, error),
    }
  }

  async wait(callId: string, signal?: AbortSignal): Promise<KernelActivityResult> {
    const entry = this.entries.get(callId)
    if (!entry)
      throw new Error('This kernel activity is no longer available.')
    if (signal?.aborted) {
      if (!entry.onAbortFired) {
        entry.onAbortFired = true
        entry.onAbort?.()
      }
      throw new Error('Kernel activity was cancelled.')
    }
    entry.waiters += 1
    try {
      return await new Promise<KernelActivityResult>((resolve, reject) => {
        const onAbort = (): void => {
          if (!entry.onAbortFired) {
            entry.onAbortFired = true
            entry.onAbort?.()
          }
          reject(new Error('Kernel activity was cancelled.'))
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        entry.promise.then(
          (result) => {
            signal?.removeEventListener('abort', onAbort)
            resolve(result)
          },
          (error: unknown) => {
            signal?.removeEventListener('abort', onAbort)
            reject(error instanceof Error ? error : new Error(String(error)))
          },
        )
      })
    }
    finally {
      entry.waiters -= 1
      if (entry.settled && entry.waiters === 0 && this.entries.get(callId) === entry)
        this.entries.delete(callId)
    }
  }

  /** DSH acknowledged the tool result (or denial); no observer waiter is needed any more. */
  forget(callId: string): void {
    const entry = this.entries.get(callId)
    if (!entry)
      return
    if (!entry.settled) {
      entry.settled = true
      entry.reject(new Error('Kernel activity is no longer observed.'))
    }
    this.entries.delete(callId)
  }

  failSession(sessionId: string, error: Error): void {
    for (const [callId, entry] of [...this.entries]) {
      if (entry.sessionId !== sessionId)
        continue
      this.settle(callId, undefined, error)
      this.entries.delete(callId)
    }
  }

  failAll(error: Error): void {
    for (const callId of [...this.entries.keys()])
      this.settle(callId, undefined, error)
    this.entries.clear()
  }

  private settle(callId: string, result?: KernelActivityResult, error?: Error): void {
    const entry = this.entries.get(callId)
    if (!entry || entry.settled)
      return
    entry.settled = true
    if (result !== undefined)
      entry.resolve(result)
    else
      entry.reject(error instanceof Error ? error : new Error(String(error ?? 'Kernel activity failed.')))
    // Keep a settled entry until its tool body calls wait (the kernel can
    // finish before DSH starts executing the observer call). A session that
    // never waits is cleaned by failSession/forget.
  }
}
