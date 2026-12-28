import type { KernelId } from '../../shared/types'
import type { DiscoveryOptions } from '../discovery'
import type { KernelSessionRecord } from '../session-store'

export interface HostConfig { disableStartupProbe?: boolean, discovery?: DiscoveryOptions, openBrowser?: (url: string) => void | Promise<void>, disableMcpBridge?: boolean, mcpToolAllowlist?: readonly string[], disableSessionPersistence?: boolean, sessionStorePath?: string, /** Optional context budget overrides keyed by "<kernelId>/<modelId>", for example "agy/gemini-4-helium". */ contextWindowOverrides?: Readonly<Record<string, number>> }
export type ThirdKernelContextResult = KernelSessionRecord & { readonly kernelId: KernelId }
export interface ThirdKernelAskRequest { readonly kernelId?: KernelId, readonly sessionId?: string, readonly prompt: string, readonly systemPrompt?: string, readonly cwd?: string, readonly signal?: AbortSignal }
export interface ThirdKernelNoteRequest { readonly sessionId: string, readonly kernelId?: KernelId, readonly prompt: string, readonly systemPrompt?: string, readonly signal?: AbortSignal }
export interface ThirdKernelCompactRequest { readonly sessionId: string, readonly kernelId?: KernelId, readonly signal?: AbortSignal }
export interface ThirdKernelHostApi { context: (sessionId: string) => readonly ThirdKernelContextResult[], ask: (request: ThirdKernelAskRequest) => Promise<string>, note: (request: ThirdKernelNoteRequest) => Promise<string>, compact: (request: ThirdKernelCompactRequest) => Promise<boolean> }
