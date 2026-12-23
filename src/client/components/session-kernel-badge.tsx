import type { UseSessions } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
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
  sessionId: SessionId
  useSessions: UseSessions
}

export function SidebarSessionKernelBadge({ sessionId, useSessions }: SidebarSessionBadgeProps): ReactElement | null {
  const provider = useSessions(state => extractProviderFromProjection(state.projectionsBySession[sessionId]?.values.modelSelection))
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

  const [target, setTarget] = useState<{ sessionId?: string, provider?: string }>()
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
        onClick={() => {
          void store.load('auth', kernelId)
          setTarget({ sessionId, provider })
        }}
      >
        <KernelBrandIcon kernelId={kernelId} size={13} />
        <span className="text-xs">{KERNEL_META[kernelId].shortName}</span>
      </Button>
      {target && target.sessionId === sessionId && target.provider === provider && <KernelModal key={sessionId} store={store} kernel={kernel} onClose={() => setTarget(undefined)} />}
    </>
  )
}
