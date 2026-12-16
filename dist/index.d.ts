import { LlmAdapter } from "@deepseek-ai/dsh-llm";
import { Context } from "@deepseek-ai/cordis";
import "@deepseek-ai/dsh-user-approval";
type KernelId = 'codex' | 'claude' | 'agy';
type AuthStatus = 'ok' | 'missing' | 'unknown';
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
  readonly used?: number;
  readonly size?: number;
  readonly stale?: boolean;
}
interface HostConfig {
  /** Skip background startup detection (useful in deterministic tests). */
  disableStartupProbe?: boolean;
  /** Override discovery options (primarily for tests). */
  discovery?: DiscoveryOptions;
  /** Override opening the sign-in URL in the system browser (primarily for tests). */
  openBrowser?: (url: string) => void | Promise<void>;
  /** Disable the loopback MCP tool bridge for local CLI kernels. Enabled by default. */
  disableMcpBridge?: boolean;
  /** DSH tools exposed to local CLI kernels through MCP. Defaults to only `ask_user_question`. */
  mcpToolAllowlist?: readonly string[];
  /** Disable cross-process CLI session persistence. Enabled by default. */
  disableSessionPersistence?: boolean;
  /** Override the persisted CLI session file path, primarily for tests. */
  sessionStorePath?: string;
}
interface ThirdKernelContextResult {
  readonly kernelId: KernelId;
  readonly cliSessionId?: string;
  readonly cwd?: string;
  readonly context?: StoredContextUsage;
  readonly compactions?: number;
  readonly updatedAt?: number;
}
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