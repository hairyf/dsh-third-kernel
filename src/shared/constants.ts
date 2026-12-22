import type { KernelId, KernelStatus } from './types'

/** Execution is not proof of account sign-in. Only Codex can use this exception. */
export function canUseKernel(kernel: Pick<KernelStatus, 'id' | 'auth' | 'authViaProvider'>): boolean {
  return kernel.auth === 'ok' || (kernel.id === 'codex' && kernel.auth === 'unknown' && kernel.authViaProvider === true)
}

export const PLUGIN_ID = 'dsh-third-kernel'

export const ROUTE_PREFIX = 'third-kernel-'

export const API_PREFIX = '/api/third-kernel'

export const DEFAULT_MODEL_ID = 'default'

export const KERNEL_IDS = ['codex', 'claude', 'agy'] as const

export interface KernelMeta {
  readonly id: KernelId
  readonly name: string
  readonly shortName: string
  readonly command: string
  readonly provider: string
  readonly docsUrl: string
}

export const KERNEL_META: Readonly<Record<KernelId, KernelMeta>> = {
  codex: {
    id: 'codex',
    name: 'Codex',
    shortName: 'Codex',
    command: 'codex',
    provider: `${ROUTE_PREFIX}codex`,
    docsUrl: 'https://github.com/openai/codex',
  },
  claude: {
    id: 'claude',
    name: 'Claude Code',
    shortName: 'Claude',
    command: 'claude',
    provider: `${ROUTE_PREFIX}claude`,
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code',
  },
  agy: {
    id: 'agy',
    name: 'Antigravity',
    shortName: 'Antigravity',
    command: 'agy',
    provider: `${ROUTE_PREFIX}agy`,
    docsUrl: 'https://antigravity.google/docs/cli/reference',
  },
}

export const KERNEL_ROUTE_MAP: Readonly<Record<KernelId, string>> = {
  codex: KERNEL_META.codex.provider,
  claude: KERNEL_META.claude.provider,
  agy: KERNEL_META.agy.provider,
}

export function isKernelId(value: unknown): value is KernelId {
  return value === 'codex' || value === 'claude' || value === 'agy'
}

export function providerFromKernelId(id: KernelId): string {
  return KERNEL_ROUTE_MAP[id]
}

export function kernelIdFromProvider(provider: string | undefined | null): KernelId | undefined {
  if (typeof provider !== 'string' || !provider.startsWith(ROUTE_PREFIX))
    return undefined
  const candidate = provider.slice(ROUTE_PREFIX.length)
  return isKernelId(candidate) ? candidate : undefined
}
