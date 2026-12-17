import type { KernelId } from '../shared/types'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { isKernelId, PLUGIN_ID } from '../shared/constants'

export interface StoredContextUsage { used?: number, size?: number, stale?: boolean }
export interface StoredPendingContext { id?: string, key?: string, kind?: string, text: string }
export interface KernelSessionRecord { route: KernelId, cliSessionId?: string, cwd?: string, handedId?: string, promptHash?: string, model?: string, effort?: string, context?: StoredContextUsage, compactions?: number, pendingContext?: StoredPendingContext[], updatedAt?: number }

interface SessionStoreOptions {
  filePath?: string
  disabled?: boolean
  onError?: (error: unknown) => void
}

const keyOf = (sessionId: string, kernelId: KernelId): string => `${sessionId}\0${kernelId}`

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function optionalNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function sanitizeContext(value: unknown): StoredContextUsage | undefined {
  if (!isPlainObject(value))
    return undefined
  const context: StoredContextUsage = {}
  if (typeof value.used === 'number' && Number.isFinite(value.used))
    context.used = value.used
  if (typeof value.size === 'number' && Number.isFinite(value.size))
    context.size = value.size
  if (typeof value.stale === 'boolean')
    context.stale = value.stale
  return context.used === undefined && context.size === undefined && context.stale === undefined ? undefined : context
}

function sanitizePendingContext(value: unknown): StoredPendingContext[] | undefined {
  if (!Array.isArray(value))
    return undefined
  const entries: StoredPendingContext[] = []
  for (const raw of value) {
    if (!isPlainObject(raw) || typeof raw.text !== 'string')
      continue
    entries.push({
      ...(optionalString(raw.id) !== undefined ? { id: optionalString(raw.id) } : {}),
      ...(optionalString(raw.key) !== undefined ? { key: optionalString(raw.key) } : {}),
      ...(optionalString(raw.kind) !== undefined ? { kind: optionalString(raw.kind) } : {}),
      text: raw.text,
    })
  }
  return entries
}

// A persisted record without a usable route or with wrongly-typed fields must
// never reach resume code: drop what cannot be trusted instead of handing a
// bogus session id to the CLI.
function sanitizeRecord(value: unknown, kernelId: KernelId): KernelSessionRecord | undefined {
  if (!isPlainObject(value) || value.route !== kernelId)
    return undefined
  const record: KernelSessionRecord = { route: kernelId }
  const cliSessionId = optionalString(value.cliSessionId)
  if (cliSessionId !== undefined && cliSessionId !== '')
    record.cliSessionId = cliSessionId
  const cwd = optionalString(value.cwd)
  if (cwd !== undefined)
    record.cwd = cwd
  const handedId = optionalString(value.handedId)
  if (handedId !== undefined)
    record.handedId = handedId
  const promptHash = optionalString(value.promptHash)
  if (promptHash !== undefined)
    record.promptHash = promptHash
  const model = optionalString(value.model)
  if (model !== undefined)
    record.model = model
  const effort = optionalString(value.effort)
  if (effort !== undefined)
    record.effort = effort
  const context = sanitizeContext(value.context)
  if (context !== undefined)
    record.context = context
  const compactions = optionalNonNegativeInteger(value.compactions)
  if (compactions !== undefined)
    record.compactions = compactions
  const pendingContext = sanitizePendingContext(value.pendingContext)
  if (pendingContext !== undefined && pendingContext.length > 0)
    record.pendingContext = pendingContext
  if (typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt))
    record.updatedAt = value.updatedAt
  return record
}

function sessionOfKey(key: string): string | undefined {
  const index = key.indexOf('\0')
  return index > 0 ? key.slice(0, index) : undefined
}

function kernelOfKey(key: string): KernelId | undefined {
  const index = key.indexOf('\0')
  if (index <= 0)
    return undefined
  const candidate = key.slice(index + 1)
  return isKernelId(candidate) ? candidate : undefined
}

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
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown
      if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.sessions))
        return
      for (const [key, value] of Object.entries(parsed.sessions)) {
        const kernelId = kernelOfKey(key)
        if (kernelId === undefined)
          continue
        const record = sanitizeRecord(value, kernelId)
        if (record !== undefined)
          this.records.set(key, record)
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
    const out: Array<{ kernelId: KernelId, record: KernelSessionRecord }> = []
    for (const [key, record] of this.records) {
      if (!key.startsWith(prefix))
        continue
      const kernelId = kernelOfKey(key)
      if (kernelId === undefined || record.route !== kernelId)
        continue
      out.push({ kernelId, record })
    }
    return out
  }

  patch(sessionId: string, kernelId: KernelId, patch: Partial<KernelSessionRecord>): KernelSessionRecord {
    const key = keyOf(sessionId, kernelId)
    const next: KernelSessionRecord = { ...this.records.get(key), ...patch, route: kernelId, updatedAt: Date.now() }
    this.records.set(key, next)
    this.persist()
    return next
  }

  /**
   * Remove the stored binding for a forgotten session. Without a kernelId the
   * bindings of every kernel for that session are removed.
   */
  delete(sessionId: string, kernelId?: KernelId): boolean {
    let removed = false
    if (kernelId !== undefined) {
      removed = this.records.delete(keyOf(sessionId, kernelId))
    }
    else {
      for (const key of [...this.records.keys()]) {
        if (sessionOfKey(key) === sessionId) {
          this.records.delete(key)
          removed = true
        }
      }
    }
    if (removed)
      this.persist()
    return removed
  }

  /**
   * Drop bindings whose DSH session is no longer present in `liveSessionIds`.
   * Callers own the decision of which sessions are restorable (archived
   * sessions must be kept by including them in the set).
   */
  prune(liveSessionIds: ReadonlySet<string>): number {
    let removed = 0
    for (const key of [...this.records.keys()]) {
      const sessionId = sessionOfKey(key)
      if (sessionId !== undefined && liveSessionIds.has(sessionId))
        continue
      this.records.delete(key)
      removed += 1
    }
    if (removed > 0)
      this.persist()
    return removed
  }

  flush(): void {
    this.persist()
  }

  private persist(): void {
    if (this.disabled)
      return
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
}
