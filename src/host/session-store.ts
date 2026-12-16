import type { KernelId } from '../shared/types'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { PLUGIN_ID } from '../shared/constants'

export interface StoredContextUsage { used?: number, size?: number, stale?: boolean }
export interface StoredPendingContext { id?: string, key?: string, kind?: string, text: string }
export interface KernelSessionRecord { route: KernelId, cliSessionId?: string, cwd?: string, handedId?: string, promptHash?: string, model?: string, effort?: string, context?: StoredContextUsage, compactions?: number, pendingContext?: StoredPendingContext[], updatedAt?: number }

interface SessionStoreOptions {
  filePath?: string
  disabled?: boolean
  onError?: (error: unknown) => void
}

const keyOf = (sessionId: string, kernelId: KernelId): string => `${sessionId}\0${kernelId}`

export class KernelSessionStore {
  private readonly filePath: string
  private readonly disabled: boolean
  private readonly onError?: (error: unknown) => void
  private readonly records = new Map<string, KernelSessionRecord>()

  constructor(options: SessionStoreOptions = {}) {
    const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
    this.filePath = options.filePath ?? join(home, 'storages', PLUGIN_ID, 'sessions.json')
    this.disabled = options.disabled === true
    this.onError = options.onError
    if (this.disabled || !existsSync(this.filePath))
      return
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as { version?: unknown, sessions?: Record<string, KernelSessionRecord> }
      if (parsed.version === 1 && parsed.sessions) {
        for (const [key, record] of Object.entries(parsed.sessions)) {
          if (record?.route)
            this.records.set(key, record)
        }
      }
    }
    catch (error) {
      this.onError?.(error)
    }
  }

  get(sessionId: string, kernelId: KernelId): KernelSessionRecord | undefined {
    return this.records.get(keyOf(sessionId, kernelId))
  }

  all(): KernelSessionRecord[] {
    return [...this.records.values()]
  }

  entriesForSession(sessionId: string): Array<{ kernelId: KernelId, record: KernelSessionRecord }> {
    const prefix = `${sessionId}\0`
    return [...this.records]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, record]) => ({ kernelId: key.slice(prefix.length) as KernelId, record }))
  }

  patch(sessionId: string, kernelId: KernelId, patch: Partial<KernelSessionRecord>): KernelSessionRecord {
    const key = keyOf(sessionId, kernelId)
    const next: KernelSessionRecord = { ...this.records.get(key), ...patch, route: kernelId, updatedAt: Date.now() }
    this.records.set(key, next)
    if (!this.disabled) {
      try {
        mkdirSync(dirname(this.filePath), { recursive: true })
        const temp = `${this.filePath}.${process.pid}.tmp`
        writeFileSync(temp, JSON.stringify({ version: 1, sessions: Object.fromEntries(this.records) }), { mode: 0o600 })
        renameSync(temp, this.filePath)
      }
      catch (error) {
        this.onError?.(error)
      }
    }
    return next
  }
}
