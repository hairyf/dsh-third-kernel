import { Context } from "@deepseek-ai/cordis";
type KernelId = 'codex' | 'claude' | 'agy';
type AuthStatus = 'ok' | 'missing' | 'unknown';
type AuthErrorKind = 'network';
type InstallStage = 'idle' | 'starting' | 'downloading' | 'output' | 'retrying' | 'verifying' | 'complete' | 'failed' | 'cancelled';
type LoginMethod = 'device-code' | 'paste-code' | 'api-key';
type LoginState = 'idle' | 'starting' | 'waiting' | 'submitting' | 'completed' | 'failed' | 'cancelled' | 'timed-out';
interface KernelReasoningEffort {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}
type KernelInputModality = 'text' | 'image';
interface KernelModelOption {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly contextWindow?: number;
  /** The CLI's configured default model used by the synthetic "default" alias. */
  readonly isDefault?: boolean;
  readonly reasoningEfforts?: readonly KernelReasoningEffort[];
  readonly defaultReasoningEffort?: string;
  readonly inputModalities?: readonly KernelInputModality[];
}
interface KernelInstallSpec {
  readonly supported: boolean;
  readonly kind: 'npm' | 'agy-release';
  readonly label: string;
  readonly reason?: string;
}
type InstallOperation = 'install' | 'upgrade' | 'uninstall';
interface KernelUpdate {
  readonly latestVersion?: string;
  readonly updateAvailable: boolean;
  readonly manageable: boolean;
}
interface KernelInstallJobView {
  readonly kernelId: KernelId;
  readonly operation?: InstallOperation;
  readonly stage: InstallStage;
  readonly manager?: string;
  readonly progress?: number;
  readonly progressText?: string;
  readonly tail: readonly string[];
  readonly error?: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}
interface KernelLoginJobView {
  readonly kernelId: KernelId;
  readonly loginId?: string;
  readonly method: LoginMethod;
  readonly state: LoginState;
  readonly url?: string;
  readonly code?: string;
  readonly acceptsCode?: boolean;
  readonly error?: string;
  readonly tail?: readonly string[];
}
interface KernelStatus {
  readonly id: KernelId;
  readonly name: string;
  readonly provider: string;
  readonly command: string;
  readonly installed: boolean;
  readonly executablePath?: string;
  readonly version?: string;
  readonly auth: AuthStatus;
  readonly authError?: AuthErrorKind;
  readonly authViaProvider?: true;
  readonly authDetail?: string;
  readonly models: readonly KernelModelOption[];
  readonly modelsLoaded: boolean;
  readonly install: KernelInstallSpec;
  readonly installJob?: KernelInstallJobView;
  readonly loginJob?: KernelLoginJobView;
  readonly hint?: string;
}
interface BackendsResponse {
  readonly kernels: readonly KernelStatus[];
}
interface DetectRequest {
  readonly kernelIds?: readonly KernelId[];
  readonly refresh?: boolean;
  readonly authOnly?: boolean;
}
interface ModelsRefreshRequest {
  readonly kernelId: KernelId;
}
interface ModelsRefreshResponse {
  readonly kernel: KernelStatus;
}
interface InstallRequest {
  readonly kernelId: KernelId;
  readonly action: 'start' | 'cancel' | 'status' | 'check' | 'upgrade' | 'uninstall';
  readonly expectedPath?: string;
}
interface InstallResponse {
  readonly job: KernelInstallJobView;
  readonly kernel: KernelStatus;
  readonly update?: KernelUpdate;
}
interface AuthRequest {
  readonly kernelId: KernelId;
  readonly action: 'status' | 'login' | 'allow-chatgpt-login' | 'submit' | 'cancel' | 'logout';
  readonly loginId?: string;
  readonly code?: string;
  readonly force?: boolean;
  readonly method?: 'device-code' | 'api-key';
}
interface AuthResponse {
  readonly job: KernelLoginJobView;
  readonly kernel: KernelStatus;
}
interface SelectKernelRequest {
  readonly sessionId: string;
  /** null restores the session's previous non-plugin model. */
  readonly kernelId: KernelId | null;
  readonly model?: string;
  readonly reasoningEffort?: string;
}
interface SelectKernelResponse {
  readonly ok: true;
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}
interface ResolvedExecutable {
  /** Direct file to spawn (`node` when unwrapping a verified vendor `.cmd`, or the binary itself). */
  readonly file: string;
  /** Leading arguments before subcommand args (e.g. `[vendorCliJs]` for unwrapped shims). */
  readonly prefixArgs: readonly string[];
  /** Human-visible executable path reported in status UI. */
  readonly displayPath: string;
  /**
   * Sanitized runtime environment for this executable (PATH hydrated from the
   * discovery search dirs; ELECTRON_RUN_AS_NODE kept only for process.execPath).
   * Present on results returned by KernelDiscovery.resolveExecutable/detectOne;
   * absent on the low-level helpers and on test stubs (callers fall back to
   * envForExecutable(executable.file)).
   */
  readonly env?: NodeJS.ProcessEnv;
  /** Same as env plus the MISE_OFFLINE=1 background-probe default. For probes/listModels only. */
  readonly probeEnv?: NodeJS.ProcessEnv;
}
interface DiscoveryOptions {
  /** Override search directories (primarily for deterministic unit tests). */
  searchDirs?: () => Promise<readonly string[]>;
  /** Global npm prefix, which may not be on a desktop host's PATH. */
  npmPrefix?: () => Promise<string | undefined>;
  /** Override executable resolution per kernel (for tests). */
  resolveExecutable?: (kernelId: KernelId) => Promise<ResolvedExecutable | undefined>;
  /** Probe timeout in ms. */
  probeTimeoutMs?: number;
}
interface StoredContextUsage {
  used?: number;
  size?: number;
  stale?: boolean;
}
interface StoredPendingContext {
  id?: string;
  key?: string;
  kind?: string;
  text: string;
}
interface KernelSessionRecord {
  route: KernelId;
  cliSessionId?: string;
  cwd?: string;
  handedId?: string;
  promptHash?: string;
  model?: string;
  effort?: string;
  context?: StoredContextUsage;
  compactions?: number;
  pendingContext?: StoredPendingContext[];
  updatedAt?: number;
}
interface HostConfig {
  disableStartupProbe?: boolean;
  discovery?: DiscoveryOptions;
  openBrowser?: (url: string) => void | Promise<void>;
  disableMcpBridge?: boolean;
  mcpToolAllowlist?: readonly string[];
  disableSessionPersistence?: boolean;
  sessionStorePath?: string; /** Optional context budget overrides keyed by "<kernelId>/<modelId>", for example "agy/gemini-4-helium". */
  contextWindowOverrides?: Readonly<Record<string, number>>;
}
type ThirdKernelContextResult = KernelSessionRecord & {
  readonly kernelId: KernelId;
};
interface ThirdKernelAskRequest {
  readonly kernelId?: KernelId;
  readonly sessionId?: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
}
interface ThirdKernelNoteRequest {
  readonly sessionId: string;
  readonly kernelId?: KernelId;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly signal?: AbortSignal;
}
interface ThirdKernelCompactRequest {
  readonly sessionId: string;
  readonly kernelId?: KernelId;
  readonly signal?: AbortSignal;
}
interface ThirdKernelHostApi {
  context: (sessionId: string) => readonly ThirdKernelContextResult[];
  ask: (request: ThirdKernelAskRequest) => Promise<string>;
  note: (request: ThirdKernelNoteRequest) => Promise<string>;
  compact: (request: ThirdKernelCompactRequest) => Promise<boolean>;
}
declare function apply(ctx: Context, config?: HostConfig): void;
declare const PLUGIN_ID = "dsh-third-kernel";
declare const ROUTE_PREFIX = "third-kernel-";
declare const API_PREFIX = "/api/third-kernel";
declare const KERNEL_IDS: readonly ["codex", "claude", "agy"];
interface KernelMeta {
  readonly id: KernelId;
  readonly name: string;
  readonly shortName: string;
  readonly command: string;
  readonly provider: string;
  readonly docsUrl: string;
}
declare const KERNEL_META: Readonly<Record<KernelId, KernelMeta>>;
declare const KERNEL_ROUTE_MAP: Readonly<Record<KernelId, string>>;
declare function providerFromKernelId(id: KernelId): string;
declare function kernelIdFromProvider(provider: string | undefined | null): KernelId | undefined;
declare const name = "dsh-third-kernel";
declare const inject: string[];
export { API_PREFIX, type AuthRequest, type AuthResponse, type AuthStatus, type BackendsResponse, type HostConfig as Config, type DetectRequest, type InstallOperation, type InstallRequest, type InstallResponse, type InstallStage, KERNEL_IDS, KERNEL_META, KERNEL_ROUTE_MAP, type KernelId, type KernelInstallJobView, type KernelInstallSpec, type KernelLoginJobView, type KernelModelOption, type KernelReasoningEffort, type KernelStatus, type KernelUpdate, type LoginMethod, type LoginState, type ModelsRefreshRequest, type ModelsRefreshResponse, PLUGIN_ID, ROUTE_PREFIX, type SelectKernelRequest, type SelectKernelResponse, type ThirdKernelAskRequest, type ThirdKernelCompactRequest, type ThirdKernelContextResult, type ThirdKernelHostApi, type ThirdKernelNoteRequest, apply, inject, kernelIdFromProvider, name, providerFromKernelId };