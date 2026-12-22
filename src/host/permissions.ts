import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalPolicy, PermissionMode } from './drivers'
import { PLUGIN_ID } from '../shared/constants'

/**
 * DSH 0.3.0-rc.2 exposes the sandbox policy service, while older compatible
 * hosts (0.3.0-alpha.1) only have the session event log. Keep the shape local
 * so this package still compiles against the alpha.1 peer target.
 */
interface SandboxPolicyServiceLike {
  resolve?: (request: { session?: Session }) => unknown
  overrideOf?: (session: Session) => unknown
}

interface ApprovalServiceLike {
  config?: { policy?: unknown }
  overrideOf?: (session: Session) => unknown
}

interface EventLogReader {
  snapshotEvents?: () => readonly unknown[]
}

const warnedFallbacks = new WeakMap<object, Set<string>>()

function warnFallback(ctx: Context, key: string, message: string, error?: unknown): void {
  const logger = ctx.logger as { warn?: (message: string, ...args: unknown[]) => void } | undefined
  if (typeof logger?.warn !== 'function')
    return
  let seen = warnedFallbacks.get(ctx)
  if (!seen) {
    seen = new Set()
    warnedFallbacks.set(ctx, seen)
  }
  if (seen.has(key))
    return
  seen.add(key)
  try {
    logger.warn(`[${PLUGIN_ID}] ${message}`, error)
  }
  catch {}
}

function sessionFor(ctx: Context, sessionId: string | undefined): Session | undefined {
  if (!sessionId)
    return undefined
  const agents = ctx.get('agents') as { get?: (id: SessionId) => { session?: Session } | undefined } | undefined
  return agents?.get?.(sessionId as SessionId)?.session
}

function lastEventData(ctx: Context, session: Session, eventType: string): unknown {
  const reader = session as unknown as EventLogReader
  let events: readonly unknown[]
  if (typeof reader.snapshotEvents !== 'function') {
    warnFallback(ctx, `events-unavailable:${eventType}`, `Session permission fallback: snapshotEvents() is unavailable while reading ${eventType}.`)
    return undefined
  }
  try {
    // snapshotEvents() is deprecated in rc.2 but remains the only synchronous
    // full-log read available in both supported versions. The public
    // sandboxPolicy service above is preferred whenever it is present.
    events = reader.snapshotEvents() ?? []
  }
  catch (error) {
    warnFallback(ctx, `events-failed:${eventType}`, `Session permission fallback: snapshotEvents() failed while reading ${eventType}.`, error)
    return undefined
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (!event || typeof event !== 'object')
      continue
    const record = event as { type?: unknown, data?: unknown }
    if (record.type === eventType)
      return record.data
  }
  return undefined
}

function permissionModeFrom(raw: unknown): PermissionMode | undefined {
  if (raw === 'danger-full-access')
    return 'full-access'
  if (raw === 'workspace-write')
    return 'workspace-write'
  if (raw === 'read-only')
    return 'read-only'
  return undefined
}

function permissionModeFromEvent(data: unknown): PermissionMode | undefined {
  if (typeof data === 'string')
    return permissionModeFrom(data)
  if (data && typeof data === 'object')
    return permissionModeFrom((data as { mode?: unknown }).mode)
  return undefined
}

function approvalPolicyFrom(raw: unknown): ApprovalPolicy | undefined {
  if (raw === 'ask' || raw === 'never')
    return raw
  return undefined
}

function approvalPolicyFromEvent(data: unknown): ApprovalPolicy | undefined {
  if (typeof data === 'string')
    return approvalPolicyFrom(data)
  if (data && typeof data === 'object')
    return approvalPolicyFrom((data as { policy?: unknown }).policy)
  return undefined
}

// Auto review shares the unrestricted file sandbox with Full access, but
// still asks for tool decisions. Do not launch a CLI in bypass mode there.
function effectiveKernelMode(ctx: Context, session: Session, mode: PermissionMode): PermissionMode {
  if (mode !== 'full-access')
    return mode
  const presets = ctx.get('permissionPresets') as {
    current?: (session: Session) => string
    resolve?: (name: string) => { approval?: unknown } | undefined
  } | undefined
  try {
    const preset = presets?.current?.(session)
    if (preset === 'auto' || (preset && presets?.resolve?.(preset)?.approval === 'ask'))
      return 'workspace-write'
  }
  catch (error) {
    warnFallback(ctx, 'permission-preset-failed', 'Cannot verify the full-access preset; retaining CLI approvals.', error)
    return 'workspace-write'
  }
  return mode
}

/**
 * Resolve the DSH permission mode that applies to one live session.
 *
 * Order: public sandbox policy resolution, its session override, the last
 * durable `sandbox/mode` event, then the balanced fallback. Full access must
 * never be assumed without evidence, while the historical fallback keeps
 * sessions usable on hosts that expose no sandbox information at all.
 */
export function resolveSessionPermissionMode(
  ctx: Context,
  sessionId: string | undefined,
  fallback: PermissionMode = 'workspace-write',
): PermissionMode {
  const session = sessionFor(ctx, sessionId)
  if (!session) {
    warnFallback(ctx, 'permission-no-session', `Session permission mode unavailable (no live session for ${sessionId ?? 'ephemeral request'}); using ${fallback}.`)
    return fallback
  }

  const sandboxPolicy = ctx.get('sandboxPolicy') as SandboxPolicyServiceLike | undefined
  if (sandboxPolicy && typeof sandboxPolicy === 'object') {
    if (typeof sandboxPolicy.resolve === 'function') {
      try {
        const resolved = sandboxPolicy.resolve({ session })
        const rawMode = resolved && typeof resolved === 'object'
          ? (resolved as { mode?: unknown }).mode
          : undefined
        const mode = permissionModeFrom(rawMode)
        if (mode)
          return effectiveKernelMode(ctx, session, mode)
        warnFallback(ctx, 'sandboxPolicy-resolve-invalid', `sandboxPolicy.resolve returned unsupported mode ${String(rawMode)}; falling back to session events.`)
      }
      catch (error) {
        warnFallback(ctx, 'sandboxPolicy-resolve-failed', 'sandboxPolicy.resolve failed; falling back to session events.', error)
      }
    }
    if (typeof sandboxPolicy.overrideOf === 'function') {
      try {
        const rawMode = sandboxPolicy.overrideOf(session)
        const mode = permissionModeFrom(rawMode)
        if (mode)
          return effectiveKernelMode(ctx, session, mode)
        if (rawMode !== undefined)
          warnFallback(ctx, 'sandboxPolicy-override-invalid', `sandboxPolicy.overrideOf returned unsupported mode ${String(rawMode)}; falling back to session events.`)
      }
      catch (error) {
        warnFallback(ctx, 'sandboxPolicy-override-failed', 'sandboxPolicy.overrideOf failed; falling back to session events.', error)
      }
    }
  }

  const eventMode = permissionModeFromEvent(lastEventData(ctx, session, 'sandbox/mode'))
  if (eventMode)
    return effectiveKernelMode(ctx, session, eventMode)
  warnFallback(ctx, `permission-default:${fallback}`, `Permission mode fallback: no sandboxPolicy resolution or sandbox/mode event; using ${fallback}.`)
  return fallback
}

/**
 * Resolve the DSH approval policy for one session. Approval is an independent
 * axis from the sandbox mode: `never` rejects every ask without prompting.
 */
export function resolveSessionApprovalPolicy(
  ctx: Context,
  sessionId: string | undefined,
  fallback: ApprovalPolicy = 'ask',
): ApprovalPolicy {
  const session = sessionFor(ctx, sessionId)
  const approval = ctx.get('approval') as ApprovalServiceLike | undefined

  if (session && approval && typeof approval.overrideOf === 'function') {
    try {
      const rawPolicy = approval.overrideOf(session)
      const policy = approvalPolicyFrom(rawPolicy)
      if (policy)
        return policy
      if (rawPolicy !== undefined)
        warnFallback(ctx, 'approval-override-invalid', `approval.overrideOf returned unsupported policy ${String(rawPolicy)}; falling back to session events and config.`)
    }
    catch (error) {
      warnFallback(ctx, 'approval-override-failed', 'approval.overrideOf failed; falling back to session events and config.', error)
    }
  }

  if (session) {
    const eventPolicy = approvalPolicyFromEvent(lastEventData(ctx, session, 'approval/policy'))
    if (eventPolicy)
      return eventPolicy
  }

  const rawConfigured = approval?.config?.policy
  const configured = approvalPolicyFrom(rawConfigured)
  if (configured)
    return configured
  if (rawConfigured !== undefined)
    warnFallback(ctx, 'approval-config-invalid', `approval.config.policy has unsupported value ${String(rawConfigured)}; using ${fallback}.`)
  warnFallback(ctx, `approval-default:${fallback}`, `Approval policy fallback: no approval override, event, or config policy; using ${fallback}.`)
  return fallback
}
