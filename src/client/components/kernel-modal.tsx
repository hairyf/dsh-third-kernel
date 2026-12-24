import type { ReactElement } from 'react'
import type { KernelInstallJobView, KernelStatus } from '../../shared/types'
import type { ClientMessages } from '../locales'
import type { KernelClientStore } from '../store/kernel-store'
import { Button, Input, Modal, Tag, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useState } from 'react'
import { canUseKernel, KERNEL_META } from '../../shared/constants'
import { resolveMessages } from '../locales'
import { isInstallActive, isLoginActive, useKernelStore } from '../store/kernel-store'
import { KernelBrandIcon, SpinnerIcon } from './brand-icons'

function isLoginUrl(raw: string | undefined): raw is string {
  if (!raw)
    return false
  try {
    const parsed = new URL(raw)
    // The host validates vendor domains and also accepts CLI loopback challenges.
    const loopback = parsed.hostname === 'localhost' || parsed.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(parsed.hostname)
    return !parsed.username && !parsed.password && parsed.protocol === (loopback ? 'http:' : 'https:')
  }
  catch {
    return false
  }
}

function isInstallingStage(stage: KernelInstallJobView['stage'] | undefined): boolean {
  return stage === 'starting' || stage === 'downloading' || stage === 'output' || stage === 'retrying' || stage === 'verifying'
}

interface InstallProgressBarProps {
  job: KernelInstallJobView
  messages: ClientMessages
}

export function InstallProgressBar({ job, messages }: InstallProgressBarProps): ReactElement {
  const active = isInstallingStage(job.stage)
  const label = active && job.operation && job.operation !== 'install'
    ? messages.operationLabel[job.operation](KERNEL_META[job.kernelId].name)
    : messages.installStageText[job.stage]
  const hasDeterminate = typeof job.progress === 'number' && job.progress > 0 && job.progress <= 100
  const percent = hasDeterminate ? Math.round(job.progress!) : undefined

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium">
          {active && <SpinnerIcon size={13} />}
          <span>{label}</span>
          {job.stage === 'downloading' && job.progressText && (
            <span className="opacity-65">{`(${job.progressText})`}</span>
          )}
        </span>
        {percent !== undefined && (
          <span className="tabular-nums opacity-70">{`${percent}%`}</span>
        )}
      </div>

      <div className="tk-progress-track">
        {hasDeterminate
          ? <div className="tk-progress-fill" style={{ width: `${percent}%` }} />
          : active
            ? <div className="tk-progress-indeterminate" />
            : null}
      </div>

      {job.stage === 'failed' && job.error && (
        <p className="max-h-40 overflow-y-auto break-words whitespace-pre-wrap text-xs text-red-600 dark:text-red-400">
          {/^(?:Manifest|Download): /.test(job.error) ? `${messages.downloadFailure} ${job.error}` : job.error}
        </p>
      )}
    </div>
  )
}

interface DeviceCodeBoxProps {
  code: string
  messages: ClientMessages
}

function DeviceCodeBox({ code, messages }: DeviceCodeBoxProps): ReactElement {
  const { copied, onCopy } = useClipboardCopy(code)
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-black/10 bg-black/[0.03] px-3 py-2 dark:border-white/10 dark:bg-white/[0.04]">
      <span className="tk-code-box text-sm font-semibold tracking-wider select-all">{code}</span>
      <Button size="sm" variant="outline" className="shrink-0 whitespace-nowrap" onClick={onCopy}>
        {copied ? messages.copied : messages.copyCode}
      </Button>
    </div>
  )
}

interface LoginFlowPanelProps {
  kernel: KernelStatus
  store: KernelClientStore
  messages: ClientMessages
}

function LoginFlowPanel({ kernel, store, messages }: LoginFlowPanelProps): ReactElement | null {
  const [pastedCode, setPastedCode] = useState('')
  const loginJob = kernel.loginJob
  if (!loginJob || loginJob.state === 'idle')
    return null

  const loggingIn = isLoginActive(kernel)

  const apiKey = loginJob.method === 'api-key'
  const pending = loggingIn && !(apiKey && loginJob.state === 'waiting')
  const label = {
    'starting': messages.loggingInKernel(kernel.name),
    'waiting': apiKey ? messages.keyPrompt : messages.waitingDeviceAuth,
    'submitting': messages.submitting,
    'completed': messages.done,
    'failed': messages.loginFailed,
    'cancelled': messages.loginCancelled,
    'timed-out': messages.loginTimedOut,
  }[loginJob.state]

  const handleSubmitCode = async (): Promise<void> => {
    if (!loginJob.loginId || !pastedCode.trim())
      return
    const value = pastedCode.trim()
    setPastedCode('')
    await store.submitLoginCode(kernel.id, loginJob.loginId, value)
  }

  return (
    <div className="space-y-2.5 rounded-lg border border-black/10 bg-black/[0.02] p-3 text-xs dark:border-white/10 dark:bg-white/[0.03]">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 font-medium" role="status">
          {pending && <SpinnerIcon size={13} className="shrink-0" />}
          <span>{label}</span>
        </span>
        {loginJob.state === 'waiting' && isLoginUrl(loginJob.url) && (
          <a
            href={loginJob.url}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 whitespace-nowrap font-medium text-blue-600 underline hover:opacity-80 dark:text-blue-400"
          >
            {messages.openSignInPage}
          </a>
        )}
      </div>

      {pending && (
        <div className="tk-progress-track">
          <div className="tk-progress-indeterminate" />
        </div>
      )}

      {loginJob.state === 'waiting' && loginJob.code && <DeviceCodeBox code={loginJob.code} messages={messages} />}

      {loginJob.acceptsCode && loginJob.state === 'waiting' && (
        <div className="flex items-center gap-2">
          <Input
            value={pastedCode}
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label={apiKey ? 'API Key' : messages.codePlaceholder}
            placeholder={apiKey ? 'API Key' : messages.codePlaceholder}
            onChange={e => setPastedCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter')
                void handleSubmitCode()
            }}
            className="min-w-0 flex-1"
          />
          <Button
            size="sm"
            variant="primary"
            className="shrink-0 whitespace-nowrap"
            disabled={!pastedCode.trim()}
            onClick={() => void handleSubmitCode()}
          >
            {apiKey ? messages.keySubmit : messages.submitCode}
          </Button>
        </div>
      )}

      {loginJob.error && <p className="text-red-600 dark:text-red-400">{messages.authErrors[loginJob.error] ?? messages.authErrors['auth-failed']}</p>}
    </div>
  )
}

interface KernelModalProps {
  kernel: KernelStatus
  store: KernelClientStore
  activeSessionId?: string
  selected?: boolean
  onClose: () => void
}

export function KernelModal({ kernel, store, activeSessionId, selected, onClose }: KernelModalProps): ReactElement {
  const { locale, phase, busySelect, error, selectionError, busyRefreshModels, busyLogout, pollFailed, kernelErrors } = useKernelStore(store)
  const selectError = selectionError && selectionError.sessionId === activeSessionId && selectionError.kernelId === (selected ? null : kernel.id)
    ? selectionError.message
    : null
  const messages = resolveMessages(locale)
  const installJob = kernel.installJob
  const loginJob = kernel.loginJob
  const installing = isInstallActive(kernel)
  const loggingIn = isLoginActive(kernel)
  const checking = phase === 'loading'
  const failed = phase === 'error'
  const verified = !failed && !checking
  const unverified = kernel.installed && kernel.auth === 'unknown' && !canUseKernel(kernel)
  const networkError = unverified && kernel.authError === 'network'
  const showLoginView = !installing && kernel.installed && (loggingIn || (verified && kernel.auth !== 'ok' && !networkError))
  const ready = verified && !installing && !loggingIn && kernel.installed && canUseKernel(kernel)
  const busy = checking || busySelect || busyRefreshModels[kernel.id] || busyLogout[kernel.id]
  const chatgptDisabled = kernel.id === 'codex'
    && loginJob?.state === 'failed'
    && loginJob.method === 'device-code'
    && loginJob.error === 'auth-chatgpt-disabled'

  function close(): void {
    if (!installing && loggingIn)
      void store.dismissLogin(kernel.id, loginJob?.loginId)
    onClose()
  }

  const title = showLoginView && !ready && (!unverified || loggingIn)
    ? messages.loginTitle(kernel.name)
    : kernel.installed ? kernel.name : messages.installTitle(kernel.name)

  return (
    <Modal
      open
      onClose={close}
      title={title}
      description={messages.kernelDescription[kernel.id]}
      closeLabel={messages.close}
      className="w-[460px] max-w-[92vw]"
      footer={(
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {installing && (
            <Button
              size="sm"
              variant="outline"
              className="shrink-0 whitespace-nowrap"
              onClick={() => void store.cancelInstall(kernel.id)}
            >
              {installJob?.operation && installJob.operation !== 'install' ? messages.cancel : messages.cancelInstall}
            </Button>
          )}
          {!installing && !loggingIn && (failed || unverified) && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void (failed ? store.load(true) : store.load('auth', kernel.id))}>
              {messages.redetect}
            </Button>
          )}
          {verified && !installing && !kernel.installed && (
            <Button
              size="sm"
              variant="primary"
              className="shrink-0 whitespace-nowrap"
              disabled={!kernel.install.supported}
              onClick={() => void store.startInstall(kernel.id)}
            >
              {installJob?.stage === 'failed' || installJob?.stage === 'cancelled'
                ? messages.retry
                : messages.autoInstall}
            </Button>
          )}
          {!installing && showLoginView && !loggingIn && kernel.id === 'codex' && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void store.startLogin('codex', 'api-key')}>
              {messages.useApiKey}
            </Button>
          )}
          {!installing && showLoginView && !loggingIn && (
            <Button
              size="sm"
              variant={ready || unverified ? 'outline' : 'primary'}
              className="shrink-0 whitespace-nowrap"
              disabled={busy}
              onClick={() => void (chatgptDisabled ? store.allowChatGptLogin(kernel.id) : store.startLogin(kernel.id))}
            >
              {chatgptDisabled
                ? messages.allowChatgptLogin
                : kernel.id === 'codex' ? messages.chatgptLogin : messages.signInNow}
            </Button>
          )}
          {ready && !selected && activeSessionId && (
            <Button
              size="sm"
              variant="primary"
              className="shrink-0 whitespace-nowrap"
              disabled={busy}
              onClick={async () => {
                const ok = await store.selectKernel(activeSessionId, kernel.id)
                if (ok)
                  onClose()
              }}
            >
              {messages.useInSession}
            </Button>
          )}
          <Button
            size="sm"
            variant={installing ? 'ghost' : 'outline'}
            className="shrink-0 whitespace-nowrap"
            onClick={close}
          >
            {ready ? messages.done : messages.close}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3 py-1">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-black/10 bg-black/[0.02] dark:border-white/10 dark:bg-white/[0.04]">
            <KernelBrandIcon kernelId={kernel.id} size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-semibold">{kernel.name}</span>
              {kernel.version && <Tag tone="neutral">{kernel.version}</Tag>}
              {checking && <span role="status">{messages.checking}</span>}
              {ready && <Tag tone="success">{messages.ready}</Tag>}
            </div>
          </div>
        </div>

        {Object.entries({ global: error, selection: selectError, operation: kernelErrors[kernel.id] }).map(([scope, message]) => message && (
          <div key={scope} role="alert" className="break-words text-xs text-[var(--dsw-alias-state-error-primary)]">
            {message}
          </div>
        ))}
        {(installing || loggingIn) && pollFailed[kernel.id] && <p role="status" className="tk-kernel-meta">{messages.pollFailed}</p>}

        {installJob && installJob.stage !== 'idle' && (installing || (!showLoginView && (!installJob.operation || installJob.operation === 'install'))) && (
          <div className="rounded-lg border border-black/10 bg-black/[0.02] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <InstallProgressBar job={installJob} messages={messages} />
          </div>
        )}

        {!kernel.installed && !kernel.install.supported && <p>{messages.installUnsupported}</p>}
        {ready && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span>{messages.modelsCount(kernel.models.length)}</span>
            <Button size="sm" disabled={busy} onClick={() => void store.refreshModels(kernel.id)}>
              {busyRefreshModels[kernel.id] && <SpinnerIcon size={12} />}
              {messages.refreshModels}
            </Button>
            {kernel.auth === 'ok' && (
              <Button size="sm" disabled={busy} onClick={() => void store.logout(kernel.id)}>
                {busyLogout[kernel.id] && <SpinnerIcon size={12} />}
                {messages.signOut}
              </Button>
            )}
          </div>
        )}
        {networkError && !loggingIn && !installing && <p className="tk-kernel-meta" role="status">{messages.authNetworkError}</p>}
        {showLoginView && !loggingIn && kernel.auth === 'unknown' && <p className="tk-kernel-meta" role="status">{ready ? messages.providerHint : messages.authUnknown}</p>}
        {showLoginView && <LoginFlowPanel key={loginJob?.loginId} kernel={kernel} store={store} messages={messages} />}
      </div>
    </Modal>
  )
}
