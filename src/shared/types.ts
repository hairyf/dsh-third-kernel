export type KernelId = 'codex' | 'claude' | 'agy'

export type AuthStatus = 'ok' | 'missing' | 'unknown'

export type AuthErrorKind = 'network'

export type InstallStage
  = | 'idle'
    | 'starting'
    | 'downloading'
    | 'output'
    | 'retrying'
    | 'verifying'
    | 'complete'
    | 'failed'
    | 'cancelled'

export type LoginMethod = 'device-code' | 'paste-code' | 'api-key'

export type LoginState
  = | 'idle'
    | 'starting'
    | 'waiting'
    | 'submitting'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'timed-out'

export interface KernelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

export type KernelInputModality = 'text' | 'image'

export interface KernelModelOption {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly contextWindow?: number
  /** The CLI's configured default model used by the synthetic "default" alias. */
  readonly isDefault?: boolean
  readonly reasoningEfforts?: readonly KernelReasoningEffort[]
  readonly defaultReasoningEffort?: string
  readonly inputModalities?: readonly KernelInputModality[]
}

export interface KernelInstallSpec {
  readonly supported: boolean
  readonly kind: 'npm' | 'agy-release'
  readonly label: string
  readonly reason?: string
}

export type InstallOperation = 'install' | 'upgrade' | 'uninstall'

export interface KernelUpdate {
  readonly latestVersion?: string
  readonly updateAvailable: boolean
  readonly manageable: boolean
}

export interface KernelInstallJobView {
  readonly kernelId: KernelId
  readonly operation?: InstallOperation
  readonly stage: InstallStage
  readonly manager?: string
  readonly progress?: number
  readonly progressText?: string
  readonly tail: readonly string[]
  readonly error?: string
  readonly startedAt?: number
  readonly finishedAt?: number
}

export interface KernelLoginJobView {
  readonly kernelId: KernelId
  readonly loginId?: string
  readonly method: LoginMethod
  readonly state: LoginState
  readonly url?: string
  readonly code?: string
  readonly acceptsCode?: boolean
  readonly error?: string
  readonly tail?: readonly string[]
}

export interface KernelStatus {
  readonly id: KernelId
  readonly name: string
  readonly provider: string
  readonly command: string
  readonly installed: boolean
  readonly executablePath?: string
  readonly version?: string
  readonly auth: AuthStatus
  readonly authError?: AuthErrorKind
  readonly authViaProvider?: true
  readonly authDetail?: string
  readonly models: readonly KernelModelOption[]
  readonly modelsLoaded: boolean
  readonly install: KernelInstallSpec
  readonly installJob?: KernelInstallJobView
  readonly loginJob?: KernelLoginJobView
  readonly hint?: string
}

export interface BackendsResponse {
  readonly kernels: readonly KernelStatus[]
}

export interface DetectRequest {
  readonly kernelIds?: readonly KernelId[]
  readonly refresh?: boolean
  readonly authOnly?: boolean
}

export interface ModelsRefreshRequest {
  readonly kernelId: KernelId
}

export interface ModelsRefreshResponse {
  readonly kernel: KernelStatus
}

export interface InstallRequest {
  readonly kernelId: KernelId
  readonly action: 'start' | 'cancel' | 'status' | 'check' | 'upgrade' | 'uninstall'
  readonly expectedPath?: string
}

export interface InstallResponse {
  readonly job: KernelInstallJobView
  readonly kernel: KernelStatus
  readonly update?: KernelUpdate
}

export interface AuthRequest {
  readonly kernelId: KernelId
  readonly action: 'status' | 'login' | 'allow-chatgpt-login' | 'submit' | 'cancel' | 'logout'
  readonly loginId?: string
  readonly code?: string
  readonly force?: boolean
  readonly method?: 'device-code' | 'api-key'
}

export interface AuthResponse {
  readonly job: KernelLoginJobView
  readonly kernel: KernelStatus
}

export interface SelectKernelRequest {
  readonly sessionId: string
  /** null restores the session's previous non-plugin model. */
  readonly kernelId: KernelId | null
  readonly model?: string
  readonly reasoningEffort?: string
}

export interface SelectKernelResponse {
  readonly ok: true
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}
