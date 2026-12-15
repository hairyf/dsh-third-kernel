import type { ReactElement } from 'react'
import type { KernelClientStore } from '../store/kernel-store'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useState } from 'react'
import { KERNEL_META, kernelIdFromProvider } from '../../shared/constants'
import { useKernelStore } from '../store/kernel-store'
import { KernelBrandIcon } from './brand-icons'
import { KernelModal } from './kernel-modal'

function extractProviderFromProjection(projection: unknown): string | undefined {
  if (!projection || typeof projection !== 'object')
    return undefined
  const obj = projection as { next?: { provider?: string } | null, lastUsed?: { provider?: string } | null }
  return obj.next?.provider ?? obj.lastUsed?.provider ?? undefined
}

export interface SidebarSessionBadgeProps {
  sessionId?: string
  useSessions?: () => { projectionsBySession?: Record<string, { values?: Record<string, unknown> }> }
}

export function SidebarSessionKernelBadge({ sessionId, useSessions }: SidebarSessionBadgeProps): ReactElement | null {
  const listState = useSessions?.()
  const modelSelection = sessionId ? listState?.projectionsBySession?.[sessionId]?.values?.modelSelection : undefined
  const provider = extractProviderFromProjection(modelSelection)
  const kernelId = kernelIdFromProvider(provider)
  if (!kernelId)
    return null
  return (
    <span className="inline-flex items-center opacity-80" title={KERNEL_META[kernelId].name}>
      <KernelBrandIcon kernelId={kernelId} size={13} />
    </span>
  )
}

export interface HeaderSessionBadgeProps {
  store: KernelClientStore
  sessionId?: string
  useProjection?: (key: string) => unknown
}

export function HeaderSessionKernelBadge({ store, sessionId, useProjection }: HeaderSessionBadgeProps): ReactElement | null {
  const modelSelection = useProjection?.('modelSelection')
  const provider = extractProviderFromProjection(modelSelection)

  const [open, setOpen] = useState(false)
  const kernel = useKernelStore(store).kernels.find(item => item.provider === provider)

  const kernelId = kernelIdFromProvider(provider)
  if (!kernelId || !kernel)
    return null
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="gap-1.5"
        title={KERNEL_META[kernelId].name}
        onClick={() => setOpen(true)}
      >
        <KernelBrandIcon kernelId={kernelId} size={13} />
        <span className="text-xs">{KERNEL_META[kernelId].shortName}</span>
      </Button>
      {open && <KernelModal key={sessionId} store={store} kernel={kernel} onClose={() => setOpen(false)} />}
    </>
  )
}
