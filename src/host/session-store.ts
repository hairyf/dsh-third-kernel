import type { KernelId } from '../shared/types'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { PLUGIN_ID } from '../shared/constants'

export interface StoredContextUsage {
  readonly used?: number
  readonly size?: number
  readonly stale?: boolean
}

export interface StoredPendingContext {
  readonly id?: string
  readonly key?: string
  readonly kind?: string
  readonly text: string
}

export interface KernelSessionRecord {
  readonly route: KernelId
  readonly cliSessionId?: string
  readonly cwd?: string
  readonly handedId?: string
  readonly promptHash?: string
  readonly model?: string
  readonly effort?: string
  readonly context?: StoredContextUsage
  readonly compactions?: number
  readonly pendingContext?: readonly StoredPendingContext[]
  readonly updatedAt?: number
}

interface StoredFile {
  readonly version: 1
  readonly sessions: Readonly<Record<string, KernelSessionRecord>>
}

export function defaultSessionStorePath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'storages', PLUGIN_ID, 'sessions.json')
}

export interface KernelSessionStoreOptions {
  /** Override the state file, primarily for deterministic tests. */
  readonly filePath?: string
  /** Disable disk persistence; records then live only for this process. */
  readonly disabled?: boolean
  readonly onError?: (error: unknown) => void
}

function recordKey(sessionId: string, kernelId: KernelId): string {
  return `${sessionId}\0${kernelId}`
}

function isRecord(value: unknown): value is KernelSessionRecord {
  if (!value || typeof value !== 'object')
    return false
  const obj = value as Record<string, unknown>
  return obj.route === 'codex' || obj.route === 'claude' || obj.route === 'agy'
}

/**
 * Durable CLI session bindings owned by this plugin. The records are stored in
 * a small JSON file under the DSH home instead of DSH Session metadata because
 * third-party plugins have no supported way to add custom fields to a Session.
 */
export class KernelSessionStore {
  private readonly filePath: string
  private readonly disabled: boolean
  private readonly onError?: (error: unknown) => void
  private readonly records = new Map<string, KernelSessionRecord>()

  constructor(options: KernelSessionStoreOptions = {}) {
    this.filePath = options.filePath ?? defaultSessionStorePath()
    this.disabled = options.disabled === true
    this.onError = options.onError
    if (!this.disabled)
      this.load()
  }

  get(sessionId: string, kernelId: KernelId): KernelSessionRecord | undefined {
    return this.records.get(recordKey(sessionId, kernelId))
  }

  entriesForSession(sessionId: string): Array<{ kernelId: KernelId, record: KernelSessionRecord }> {
    const prefix = `${sessionId}\0`
    const out: Array<{ kernelId: KernelId, record: KernelSessionRecord }> = []
    for (const [key, record] of this.records) {
      if (!key.startsWith(prefix))
        continue
      const kernelId = key.slice(prefix.length)
      if (kernelId === 'codex' || kernelId === 'claude' || kernelId === 'agy')
        out.push({ kernelId, record })
    }
    return out
  }

  patch(sessionId: string, kernelId: KernelId, patch: Partial<KernelSessionRecord>): KernelSessionRecord {
    const key = recordKey(sessionId, kernelId)
    const current = this.records.get(key) ?? { route: kernelId }
    const next: KernelSessionRecord = { ...current, ...patch, route: kernelId, updatedAt: Date.now() }
    this.records.set(key, next)
    this.persist()
    return next
  }

  delete(sessionId: string, kernelId: KernelId): void {
    if (this.records.delete(recordKey(sessionId, kernelId)))
      this.persist()
  }

  all(): readonly KernelSessionRecord[] {
    return [...this.records.values()]
  }

  flush(): void {
    this.persist()
  }

  private load(): void {
    if (!existsSync(this.filePath))
      return
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredFile>
      if (!parsed || parsed.version !== 1 || !parsed.sessions || typeof parsed.sessions !== 'object')
        return
      for (const [key, value] of Object.entries(parsed.sessions)) {
        if (isRecord(value))
          this.records.set(key, value)
      }
    }
    catch (error) {
      this.onError?.(error)
    }
  }

  private persist(): void {
    if (this.disabled)
      return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const temp = `${this.filePath}.${process.pid}.tmp`
      const data: StoredFile = {
        version: 1,
        sessions: Object.fromEntries(this.records),
      }
      writeFileSync(temp, `${JSON.stringify(data, undefined, 2)}\n`, { mode: 0o600 })
      renameSync(temp, this.filePath)
    }
    catch (error) {
      this.onError?.(error)
    }
  }
}
