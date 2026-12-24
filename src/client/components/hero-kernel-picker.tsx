import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ReactElement } from 'react'
import type { KernelId } from '../../shared/types'
import type { KernelClientStore } from '../store/kernel-store'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useState } from 'react'
import { canUseKernel, isKernelId, KERNEL_META, kernelIdFromProvider } from '../../shared/constants'
import { resolveMessages } from '../locales'
import { isInstallActive, isLoginActive, useKernelStore } from '../store/kernel-store'
import { KernelBrandIcon, SpinnerIcon } from './brand-icons'
import { Chip } from './chip'
import { KernelModal } from './kernel-modal'

export interface HeroKernelPickerProps {
  store: KernelClientStore
  sessionId?: string
  useProjection?: (key: string) => unknown
}

function readActiveProvider(projection: unknown): string | undefined {
  if (!projection || typeof projection !== 'object')
    return undefined
  const obj = projection as { next?: { provider?: string } | null, lastUsed?: { provider?: string } | null }
  return obj.next?.provider ?? obj.lastUsed?.provider ?? undefined
}

function ChevronDown(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.5 6.5L8 10L11.5 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function HeroKernelPicker({ store, sessionId, useProjection }: HeroKernelPickerProps): ReactElement {
  return <SessionKernelPicker key={sessionId} store={store} sessionId={sessionId} useProjection={useProjection} />
}

function SessionKernelPicker({ store, sessionId, useProjection }: HeroKernelPickerProps): ReactElement {
  const snap = useKernelStore(store)
  const messages = resolveMessages(snap.locale)
  const modelSelection = useProjection?.('modelSelection')
  const activeProvider = readActiveProvider(modelSelection)
  const activeKernelId = kernelIdFromProvider(activeProvider)

  const [open, setOpen] = useState(false)
  const menuOpen = open && snap.phase !== 'error'

  const [targetId, setTargetId] = useState<KernelId>()
  const target = snap.kernels.find(kernel => kernel.id === targetId)

  const installingKernel = snap.kernels.find(isInstallActive)
  const loggingInKernel = snap.kernels.find(isLoginActive)
  const busyKernel = installingKernel ?? loggingInKernel
  const isLoading = snap.phase === 'loading' || snap.busySelect || Boolean(busyKernel)
  const canRestore = (id: KernelId): boolean => !!sessionId && id === activeKernelId && !isLoading

  const triggerLabel = installingKernel
    ? messages.operationLabel[installingKernel.installJob?.operation ?? 'install'](installingKernel.name)
    : loggingInKernel
      ? messages.loggingInKernel(loggingInKernel.name)
      : snap.phase === 'loading'
        ? <span className="text-[var(--dsw-alias-label-secondary)]">{messages.checking}</span>
        : snap.phase === 'error'
          ? <span className="text-[var(--dsw-alias-label-secondary)]">{messages.loadFailed}</span>
          : activeKernelId
            ? KERNEL_META[activeKernelId].name
            : <span className="text-[var(--dsw-alias-label-secondary)]">{messages.heroTriggerDefault}</span>

  const handleSelectId = (id: string): void => {
    setOpen(false)
    if (!isKernelId(id) || snap.phase !== 'ready')
      return
    const kernel = snap.kernels.find(item => item.id === id)
    if (!kernel)
      return
    // Returning to the native model does not need a working CLI sign-in.
    if (sessionId && canRestore(id)) {
      void store.selectKernel(sessionId, null).then((ok) => {
        if (!ok && store.getSnapshot().selectionError?.sessionId === sessionId)
          setTargetId(id)
      })
      return
    }
    if (isInstallActive(kernel) || isLoginActive(kernel)) {
      setTargetId(kernel.id)
      return
    }

    if (!kernel.installed) {
      setTargetId(kernel.id)
      if (kernel.install.supported)
        void store.startInstall(kernel.id)
      return
    }

    if (!canUseKernel(kernel)) {
      setTargetId(kernel.id)
      if (kernel.auth === 'unknown')
        void store.load('auth', kernel.id)
      else
        void store.autoLogin(kernel)
      return
    }

    if (sessionId && !isLoading) {
      void store.selectKernel(sessionId, id).then((ok) => {
        if (!ok && store.getSnapshot().selectionError?.sessionId === sessionId)
          setTargetId(id)
      })
    }
  }

  const items: MenuEntry[] = snap.kernels.map((kernel) => {
    const installing = isInstallActive(kernel)
    const loggingIn = isLoginActive(kernel)
    const checking = snap.phase === 'loading'
    const ready = !checking && !loggingIn && !installing && kernel.installed && canUseKernel(kernel)
    const statusHint = installing
      ? messages.operationLabel[kernel.installJob?.operation ?? 'install'](kernel.name)
      : loggingIn
        ? messages.loggingInKernel(kernel.name)
        : !kernel.installed
            ? kernel.install.supported ? messages.clickToInstall : messages.installUnsupported
            : kernel.auth === 'unknown'
              ? kernel.authError === 'network' ? messages.networkErrorShort : messages.redetect
              : messages.clickToSignIn

    return {
      id: kernel.id,
      disabled: snap.phase !== 'ready' || snap.busySelect || snap.busyLogout[kernel.id] || snap.busyRefreshModels[kernel.id],
      icon: installing || loggingIn || checking
        ? <SpinnerIcon size={14} />
        : <KernelBrandIcon kernelId={kernel.id} size={14} />,
      label: (
        <div className="flex flex-col gap-0.5 py-0.5 text-left">
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-medium leading-[18px] text-[var(--dsw-alias-label-primary)]">
              {kernel.name}
            </span>
            {(!ready || canRestore(kernel.id)) && (
              <span className="text-[11px] leading-[16px] text-[var(--dsw-alias-label-tertiary)]">
                {`· ${checking ? messages.checking : canRestore(kernel.id) ? messages.restoreNative : statusHint}`}
              </span>
            )}
          </div>
          <span className="text-[12px] leading-[17px] text-[var(--dsw-alias-label-tertiary)] whitespace-normal">
            {messages.kernelDescription[kernel.id]}
          </span>
        </div>
      ),
    }
  })

  const handleTriggerClick = async (): Promise<void> => {
    if (busyKernel) {
      setTargetId(busyKernel.id)
      return
    }
    if (snap.phase === 'error') {
      setOpen(false)
      await store.load(true)
      if (store.getSnapshot().phase === 'ready')
        setOpen(true)
      return
    }
    if (!open)
      void store.load('auth')
    setOpen(!open)
  }

  return (
    <>
      <Menu
        open={menuOpen}
        onClose={() => setOpen(false)}
        onSelect={handleSelectId}
        selectedId={activeKernelId}
        items={items}
        portal
        align="end"
        listClassName="w-[300px]"
        anchor={(
          <Chip
            variant="seat"
            title={snap.phase === 'error' ? snap.error ?? messages.redetect : snap.error ?? undefined}
            open={menuOpen}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            icon={isLoading
              ? <SpinnerIcon size={14} />
              : activeKernelId ? <KernelBrandIcon kernelId={activeKernelId} size={14} /> : undefined}
            disabled={(!open && snap.phase === 'loading') || snap.busySelect}
            chevron={<ChevronDown />}
            onClick={() => { void handleTriggerClick() }}
          >
            {triggerLabel}
          </Chip>
        )}
      />
      {target && <KernelModal key={target.id} store={store} kernel={target} activeSessionId={sessionId} selected={target.id === activeKernelId} onClose={() => setTargetId(undefined)} />}
    </>
  )
}
