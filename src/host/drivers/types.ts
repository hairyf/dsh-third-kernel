import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelId, KernelModelOption } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'

export type PermissionMode = 'read-only' | 'workspace-write' | 'full-access'
export type ApprovalPolicy = 'ask' | 'never'

export interface PermissionOption {
  readonly optionId: string
  readonly name: string
  readonly kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export type DriverEvent
  = | { readonly type: 'text', readonly text: string }
    | { readonly type: 'thought', readonly text: string }
    | { readonly type: 'activity', readonly text: string, readonly failed?: boolean }
    | { readonly type: 'usage', readonly usage: TokenUsage }
    | { readonly type: 'models', readonly models: readonly KernelModelOption[] }
    | {
      readonly type: 'permission'
      readonly id: string
      readonly title: string
      readonly detail?: string
      readonly changes?: boolean
      readonly options: readonly PermissionOption[]
      readonly reply: (optionId: string | null) => void
    }
    | { readonly type: 'done', readonly stopReason?: 'stop' | 'max-tokens' | 'cancelled' }
    | { readonly type: 'error', readonly message: string, readonly code?: string }

export interface DriverTurnRequest {
  readonly blocks: readonly DriverContentBlock[]
  readonly systemPrompt?: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly cwd: string
  readonly permissionMode: PermissionMode
  readonly approvalPolicy: ApprovalPolicy
  readonly signal: AbortSignal
}

export interface DriverImage {
  readonly mediaType: string
  readonly base64: string
}

export type DriverContentBlock
  = | { readonly type: 'text', readonly text: string }
    | ({ readonly type: 'image' } & DriverImage)

export interface KernelDriverSession {
  readonly id: string
  readonly kernelId: KernelId
  readonly cwd: string
  readonly dead: boolean
  readonly supportsImages?: boolean
  runTurn: (request: DriverTurnRequest, onEvent: (event: DriverEvent) => void) => Promise<void>
  cancel: () => void
  close: () => Promise<void>
}

export interface KernelDriver {
  readonly kernelId: KernelId
  listModels: (executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }) => Promise<KernelModelOption[]>
  openSession: (
    executable: ResolvedExecutable,
    opts: { cwd: string, resumeId?: string, permissionMode: PermissionMode, approvalPolicy: ApprovalPolicy, signal: AbortSignal },
  ) => Promise<KernelDriverSession>
}
