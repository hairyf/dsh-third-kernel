import { PLUGIN_ID } from './shared/constants'

export const name = PLUGIN_ID
// connection.admit() resolves the associated connection:authentication service
// from the caller's context (Cordis 4.3 colon syntax), so the caller must
// inject that nested service as well.
export const inject = ['connection', 'connection:authentication', 'llm', 'webServer']
export { apply } from './host/apply'
export type { Config } from './host/apply'
export type {
  ThirdKernelAskRequest,
  ThirdKernelCompactRequest,
  ThirdKernelContextResult,
  ThirdKernelHostApi,
  ThirdKernelNoteRequest,
} from './host/service/kernel.types'
export { API_PREFIX, KERNEL_IDS, KERNEL_META, KERNEL_ROUTE_MAP, kernelIdFromProvider, PLUGIN_ID, providerFromKernelId, ROUTE_PREFIX } from './shared/constants'
export type {
  AuthRequest,
  AuthResponse,
  AuthStatus,
  BackendsResponse,
  DetectRequest,
  InstallOperation,
  InstallRequest,
  InstallResponse,
  InstallStage,
  KernelId,
  KernelInstallJobView,
  KernelInstallSpec,
  KernelLoginJobView,
  KernelModelOption,
  KernelReasoningEffort,
  KernelStatus,
  KernelUpdate,
  LoginMethod,
  LoginState,
  ModelsRefreshRequest,
  ModelsRefreshResponse,
  SelectKernelRequest,
  SelectKernelResponse,
} from './shared/types'
