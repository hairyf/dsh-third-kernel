import type { ReactElement } from 'react'
import type { KernelStatus, KernelUpdate } from '../../shared/types'
import type { ClientMessages } from '../locales'
import type { KernelClientStore } from '../store/kernel-store'
import { Button, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useState } from 'react'
import { canUseKernel } from '../../shared/constants'
import { postInstall } from '../apis'
import { resolveMessages } from '../locales'
import { isInstallActive, isLoginActive, useKernelStore } from '../store/kernel-store'
import { KernelBrandIcon, SpinnerIcon } from './brand-icons'
import { InstallProgressBar, KernelModal } from './kernel-modal'

interface RowProps {
  kernel: KernelStatus
  store: KernelClientStore
  messages: ClientMessages
  checking: boolean
  revision: number
}

export function kernelActions(kernel: KernelStatus, update?: KernelUpdate): Record<'signedIn' | 'install' | 'login' | 'upgrade' | 'uninstall', boolean> {
  const signedIn = kernel.installed && kernel.auth === 'ok'
  return {
    signedIn,
    install: !kernel.installed,
    login: kernel.installed && kernel.auth === 'missing',
    upgrade: kernel.installed && update?.manageable === true && update.updateAvailable && Boolean(update.latestVersion),
    uninstall: kernel.installed && update?.manageable === true,
  }
}

function KernelRow({ kernel, store, messages: m, checking, revision }: RowProps): ReactElement {
  const { id, installed, name, version, executablePath, installJob } = kernel
  const [update, setUpdate] = useState<KernelUpdate | null>()
  const [modalOpen, setModalOpen] = useState(false)
  const [confirmPath, setConfirmPath] = useState<string>()
  const installing = isInstallActive(kernel)
  const loggingIn = isLoginActive(kernel)
  const { busyRefreshModels, busyLogout, pollFailed, kernelErrors } = useKernelStore(store)
  const busy = installing || checking || busyRefreshModels[id] || busyLogout[id]
  const actions = kernelActions(kernel, update ?? undefined)
  const unverified = installed && !loggingIn && kernel.auth === 'unknown' && !canUseKernel(kernel)
  const confirming = Boolean(confirmPath && confirmPath === executablePath && !installing)

  useEffect(() => {
    setUpdate(undefined)
    setConfirmPath(undefined)
    if (!installed || installing || !revision)
      return
    const controller = new AbortController()
    void postInstall({ kernelId: id, action: 'check' }, controller.signal).then((res) => {
      if (!controller.signal.aborted)
        setUpdate(res.update ?? null)
    }).catch(() => {
      if (!controller.signal.aborted)
        setUpdate(null)
    })
    return () => controller.abort()
  }, [id, installed, installing, revision, version, executablePath])

  return (
    <li className="tk-kernel-row" aria-label={name}>
      <div className="tk-kernel-line">
        <div className="tk-kernel-identity" title={executablePath}>
          <KernelBrandIcon kernelId={id} size={18} />
          <div className="flex items-center gap-1.5 font-medium">
            {name}
            {installed && kernel.auth === 'unknown' && canUseKernel(kernel) && !checking && <span className="tk-kernel-meta">{m.customProvider}</span>}
            {actions.signedIn && !checking && (
              <span className="inline-flex" role="img" aria-label={m.signedIn} title={m.signedIn}><StateDot state="done" size={10} /></span>
            )}
          </div>
          {version && <span className="tk-kernel-meta">{`v${version}`}</span>}
        </div>
        <div className="tk-kernel-actions">
          {installing
            ? <Button size="sm" variant="outline" onClick={() => void store.cancelInstall(id)}>{m.cancel}</Button>
            : actions.install
              ? <Button size="sm" variant="outline" disabled={busy || !kernel.install.supported} onClick={() => void store.startInstall(id)}>{m.install}</Button>
              : (
                  <>
                    {actions.upgrade && (
                      <Button size="sm" variant="primary" disabled={busy || loggingIn || confirming} onClick={() => void store.startInstall(id, 'upgrade')}>
                        {`${m.upgrade} ${update?.latestVersion}`}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant={actions.login || unverified ? 'primary' : 'outline'}
                      disabled={busy || confirming}
                      onClick={() => {
                        setModalOpen(true)
                        if (unverified)
                          void store.load('auth', id)
                        else
                          void store.autoLogin(kernel)
                      }}
                    >
                      {loggingIn && <SpinnerIcon size={12} />}
                      {unverified ? m.redetect : actions.login ? m.login : m.manageKernel}
                    </Button>
                    <Button size="sm" title={update === undefined ? m.checking : update === null ? m.checkFailed : !actions.uninstall ? m.externalInstall : undefined} disabled={busy || loggingIn || confirming || !actions.uninstall || !executablePath} onClick={() => setConfirmPath(executablePath)}>{m.uninstall}</Button>
                  </>
                )}
        </div>
      </div>
      {confirming && (
        <Modal
          open
          tone="warning"
          title={m.confirmUninstall(name)}
          description={m.uninstallDescription}
          closeLabel={m.close}
          onClose={() => setConfirmPath(undefined)}
          footer={(
            <div className="tk-kernel-actions">
              <Button size="sm" data-modal-autofocus onClick={() => setConfirmPath(undefined)}>{m.cancel}</Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy || loggingIn || !actions.uninstall}
                onClick={() => {
                  setConfirmPath(undefined)
                  void store.startInstall(id, 'uninstall')
                }}
              >
                {m.uninstall}
              </Button>
            </div>
          )}
        >
          <div className="tk-kernel-meta">{confirmPath}</div>
        </Modal>
      )}
      {installing && installJob && <InstallProgressBar job={installJob} messages={m} />}
      {unverified && !checking && !installing && (
        <p className="tk-kernel-meta" role="status">
          {kernel.authError === 'network' ? m.authNetworkError : m.authUnknown}
        </p>
      )}
      {kernelErrors[id] && <p className="tk-kernel-danger" role="alert">{kernelErrors[id]}</p>}
      {installed && !installing && update === null && <p className="tk-kernel-meta" role="alert">{m.checkFailed}</p>}
      {(installing || loggingIn) && pollFailed[id] && <p className="tk-kernel-meta" role="status">{m.pollFailed}</p>}
      {installJob?.stage === 'failed' && <p className="tk-kernel-danger" role="alert">{installJob.error}</p>}
      {!installed && !kernel.install.supported && <p className="tk-kernel-meta">{m.installUnsupported}</p>}
      {modalOpen && <KernelModal kernel={kernel} store={store} onClose={() => setModalOpen(false)} />}
    </li>
  )
}

export function KernelSettings({ store, view }: { store: KernelClientStore, view: 'page' | 'summary' }): ReactElement {
  const { kernels, locale, phase, error } = useKernelStore(store)
  const m = resolveMessages(locale)
  const checking = phase === 'loading' || phase === 'idle'
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (view !== 'page')
      return
    void store.load(true).then(() => setRevision(r => r + 1))
    const refreshAuth = (): void => {
      const state = store.getSnapshot()
      if (state.phase !== 'loading' && !state.kernels.some(k => isInstallActive(k) || isLoginActive(k)))
        void store.load('auth')
    }
    window.addEventListener('focus', refreshAuth)
    return () => window.removeEventListener('focus', refreshAuth)
  }, [store, view])

  if (view === 'summary')
    return <span>{m.manage}</span>

  return (
    <section className="tk-kernel-settings" aria-label={m.manage}>
      <header className="tk-kernel-line">
        <h3 className="m-0 text-sm font-semibold">{m.manage}</h3>
        <Button
          size="sm"
          disabled={checking}
          onClick={async () => {
            await store.load(true)
            setRevision(r => r + 1)
          }}
        >
          {checking && <SpinnerIcon size={12} />}
          {checking ? m.checking : m.redetect}
        </Button>
      </header>
      {error && <p role="alert" className="tk-kernel-danger">{error}</p>}
      {kernels.length > 0 && (
        <ul className="tk-kernel-list">
          {kernels.map(kernel => <KernelRow key={kernel.id} kernel={kernel} messages={m} store={store} checking={phase !== 'ready'} revision={revision} />)}
        </ul>
      )}
    </section>
  )
}
