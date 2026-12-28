import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { KernelId, KernelModelOption } from '../../shared/types'
import type { ResolvedExecutable } from '../discovery'

export type PermissionMode = 'read-only' | 'workspace-write' | 'full-access'
export type ApprovalPolicy = 'ask' | 'never'

export type DriverToolKind = 'command' | 'edit' | 'read' | 'search' | 'mcp' | 'web' | 'other'

export interface PermissionOption {
  readonly optionId: string
  readonly name: string
  readonly kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export interface DriverQuestionOption {
  readonly label: string
  readonly description?: string
}

export interface DriverQuestionItem {
  readonly id: string
  readonly header?: string
  readonly question: string
  readonly options?: readonly DriverQuestionOption[]
  readonly multiSelect?: boolean
  readonly isOther?: boolean
  readonly isSecret?: boolean
}

export interface DriverQuestionAnswer {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

export type DriverEvent
  = | { readonly type: 'text', readonly text: string, readonly blockId?: string, readonly phase?: string, readonly turnId?: string }
    | { readonly type: 'thought', readonly text: string, readonly blockId?: string, readonly turnId?: string }
    | {
      readonly type: 'tool'
      readonly id: string
      readonly phase: 'started' | 'completed'
      readonly kind: DriverToolKind
      readonly name: string
      readonly title: string
      readonly detail?: string
      readonly command?: string
      readonly cwd?: string
      readonly output?: string
      readonly exitCode?: number
      readonly durationMs?: number
      readonly failed?: boolean
      readonly team?: boolean
      readonly turnId?: string
    }
    | {
      readonly type: 'question'
      readonly id: string
      readonly title?: string
      /** Passive ACP notifications have no reply channel; answer in the next prompt. */
      readonly continuation?: 'prompt'
      readonly questions: readonly DriverQuestionItem[]
      readonly reply: (answers: readonly DriverQuestionAnswer[] | null) => void
      readonly turnId?: string
    }
    | { readonly type: 'usage', readonly usage: TokenUsage, readonly turnId?: string }
    | { readonly type: 'models', readonly models: readonly KernelModelOption[], readonly partial?: boolean, readonly modelId?: string, readonly turnId?: string }
    | { readonly type: 'accepted', readonly turnId?: string }
    | { readonly type: 'session-id', readonly id: string, readonly turnId?: string }
    | { readonly type: 'context', readonly used?: number, readonly size?: number, readonly stale?: boolean, readonly turnId?: string }
    | { readonly type: 'idle', readonly turnId?: string }
    | { readonly type: 'status', readonly text: string, readonly warning?: boolean, readonly turnId?: string }
    | { readonly type: 'compaction', readonly status: 'started' | 'completed' | 'failed', readonly turnId?: string }
    | {
      readonly type: 'permission'
      readonly id: string
      readonly title: string
      readonly detail?: string
      readonly changes?: boolean
      readonly options: readonly PermissionOption[]
      readonly reply: (optionId: string | null) => void
      readonly turnId?: string
    }
    | { readonly type: 'done', readonly stopReason?: 'stop' | 'max-tokens' | 'cancelled', readonly turnId?: string }
    | { readonly type: 'error', readonly message: string, readonly code?: string, readonly status?: number, readonly turnId?: string }

export interface DriverMcpConfig { readonly name: string, readonly url: string, readonly token: string, readonly bridgePath: string }
export interface DriverOpenOptions {
  readonly cwd: string
  readonly model?: string
  readonly resumeId?: string
  readonly resumeOnly?: boolean
  readonly ephemeral?: boolean
  readonly forkFromId?: string
  readonly permissionMode: PermissionMode
  readonly approvalPolicy: ApprovalPolicy
  readonly signal: AbortSignal
  readonly systemPrompt?: string
  readonly systemPromptChanged?: boolean
  readonly mcp?: DriverMcpConfig
}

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

export interface DriverContextWindowQuery {
  readonly model: string
  readonly matched?: KernelModelOption
  readonly models: readonly KernelModelOption[]
  /** Look up a validated "<kernelId>/<modelId>" override for one model id. */
  readonly overrideFor?: (modelId: string) => number | undefined
}

export interface DriverImage { readonly mediaType: string, readonly base64: string }
export type DriverContentBlock = { readonly type: 'text', readonly text: string } | ({ readonly type: 'image' } & DriverImage)

export interface KernelDriverSession {
  readonly id: string
  readonly kernelId: KernelId
  readonly cwd: string
  readonly dead: boolean
  readonly supportsImages?: boolean
  readonly resumed?: boolean
  readonly forked?: boolean
  readonly idConfirmed?: boolean
  readonly toolRunning?: () => boolean
  /** A human steer must cancel the old prompt and wait for its reply before reuse. */
  readonly interruptOnSteer?: boolean
  runTurn: (request: DriverTurnRequest, onEvent: (event: DriverEvent) => void) => Promise<void>
  steer?: (blocks: readonly DriverContentBlock[], signal?: AbortSignal) => Promise<boolean>
  cancel: () => void
  close: () => Promise<void>
  compact?: (signal: AbortSignal) => Promise<boolean>
}

export interface KernelDriver {
  readonly kernelId: KernelId
  listModels: (executable: ResolvedExecutable, opts: { cwd: string, signal: AbortSignal }) => Promise<KernelModelOption[]>
  /** Kernel-specific effective context budget, including default-alias handling. */
  effectiveContextWindow?: (query: DriverContextWindowQuery) => number | undefined
  openSession: (executable: ResolvedExecutable, opts: DriverOpenOptions) => Promise<KernelDriverSession>
}
