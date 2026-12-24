import type { InstallOperation, InstallStage, KernelId } from '../../shared/types'

export type LocaleCode = 'zh-CN' | 'en-US'

export interface ClientMessages {
  close: string
  done: string
  retry: string
  redetect: string
  refreshModels: string
  autoInstall: string
  clickToInstall: string
  clickToSignIn: string
  installing: string
  operationLabel: Record<InstallOperation, (name: string) => string>
  manage: string
  manageKernel: string
  checking: string
  checkFailed: string
  pollFailed: string
  requestTimedOut: string
  authUnknown: string
  authNetworkError: string
  networkErrorShort: string
  customProvider: string
  providerHint: string
  submitFailed: string
  signedIn: string
  install: string
  upgrade: string
  uninstall: string
  login: string
  cancel: string
  externalInstall: string
  confirmUninstall: (name: string) => string
  uninstallDescription: string
  installTitle: (name: string) => string
  loginTitle: (name: string) => string
  loggingInKernel: (name: string) => string
  keyPrompt: string
  chatgptLogin: string
  allowChatgptLogin: string
  useApiKey: string
  keySubmit: string
  cancelInstall: string
  signInNow: string
  signOut: string
  useInSession: string
  restoreNative: string
  openSignInPage: string
  copyCode: string
  copied: string
  codePlaceholder: string
  submitCode: string
  submitting: string
  loginFailed: string
  loginCancelled: string
  loginTimedOut: string
  authErrors: Record<string, string>
  downloadFailure: string
  waitingDeviceAuth: string
  ready: string
  modelsCount: (count: number) => string
  heroTriggerDefault: string
  loadFailed: string
  installUnsupported: string
  installStageText: Record<InstallStage, string>
  kernelDescription: Record<KernelId, string>
}

const ZH: ClientMessages = {
  close: '关闭',
  done: '完成',
  retry: '重试安装',
  redetect: '重新检测',
  refreshModels: '刷新模型',
  autoInstall: '自动安装',
  clickToInstall: '点击安装',
  clickToSignIn: '点击登录',
  installing: '安装中...',
  operationLabel: { install: name => `正在安装 ${name}…`, upgrade: name => `正在升级 ${name}…`, uninstall: name => `正在卸载 ${name}…` },
  manage: '内核管理',
  manageKernel: '管理',
  checking: '正在检测…',
  checkFailed: '无法确认安装来源，请重新检测后再升级或卸载。',
  pollFailed: '暂时无法获取任务进度，正在重试…',
  requestTimedOut: '请求超时，请重新检测以确认当前状态。',
  authUnknown: '未能确认登录状态。可重新检测，或手动登录。',
  authNetworkError: '网络连接异常，未能连接服务。请检查网络或代理设置后重新检测，无需重新登录。',
  networkErrorShort: '网络异常',
  customProvider: '自定义服务',
  providerHint: 'Codex 已配置自定义服务，可直接选择。未登录 OpenAI，服务连接和凭据尚未验证。',
  submitFailed: '提交失败，请检查输入和网络连接后重试。',
  signedIn: '已登录',
  install: '安装',
  upgrade: '升级',
  uninstall: '卸载',
  login: '登录',
  cancel: '取消',
  externalInstall: '请使用原安装工具升级或卸载',
  confirmUninstall: name => `确认卸载 ${name}？`,
  uninstallDescription: '卸载将关闭该内核的会话，保留用户配置。',
  installTitle: name => `安装 ${name}`,
  loginTitle: name => `登录 ${name}`,
  loggingInKernel: name => `正在登录 ${name}...`,
  keyPrompt: '请输入 Codex 使用的 API Key。',
  chatgptLogin: '使用 ChatGPT 登录',
  allowChatgptLogin: '修改配置并登录',
  useApiKey: '使用 API Key',
  keySubmit: '登录',
  cancelInstall: '取消安装',
  signInNow: '立即登录',
  signOut: '退出登录',
  useInSession: '切换到此内核',
  restoreNative: '切回原生模型',
  openSignInPage: '打开登录页面',
  copyCode: '复制验证码',
  copied: '已复制',
  codePlaceholder: '粘贴验证码或回调链接',
  submitCode: '提交验证',
  submitting: '提交中...',
  loginFailed: '登录失败',
  loginCancelled: '已取消登录',
  loginTimedOut: '授权已超时，请重新登录。',
  authErrors: {
    'auth-network': '无法连接授权服务，请检查 DSH 的网络或代理设置后重试。',
    'auth-denied': '授权请求被拒绝，请确认账号允许使用此登录方式。',
    'auth-device-blocked': '无法发起 ChatGPT 登录：授权服务拒绝了当前连接（HTTP 403）。请检查 DSH 的网络或代理设置后重试。',
    'auth-limit': '授权请求过于频繁，请稍后重试。',
    'auth-config': 'CLI 配置有误，请检查配置后重试。',
    'auth-tls': '授权服务的证书验证失败，请检查网络和系统证书。',
    'auth-output-unsupported': '无法验证登录链接，请更新 CLI 后重试。',
    'auth-launch': '无法启动 CLI，请检查安装是否完整。',
    'auth-refresh': '无法确认登录状态，请重新检测。',
    'auth-chatgpt-disabled': '本机 Codex 禁用了 ChatGPT 登录。选择“修改配置并登录”会注释掉 Codex 的 config.toml 中的 forced_login_method 设置，然后重新登录。',
    'auth-key-failed': 'Codex 未能完成登录，请检查 API Key 后重试。',
    'auth-failed': 'CLI 未能完成授权，请重试或在本机终端登录。',
  },
  downloadFailure: '下载失败，请检查网络或代理后重试。',
  waitingDeviceAuth: '请在浏览器中完成授权。',
  ready: '已就绪',
  modelsCount: count => count > 0 ? `${count} 个模型` : 'CLI 默认',
  heroTriggerDefault: '选择内核',
  loadFailed: '内核加载失败，点击重试',
  installUnsupported: '当前平台暂不支持自动安装',
  installStageText: {
    idle: '准备就绪',
    starting: '正在准备安装环境...',
    downloading: '正在下载安装包...',
    output: '正在下载并安装组件...',
    retrying: '正在自动重试安装...',
    verifying: '正在校验安装结果...',
    complete: '安装完成',
    failed: '安装失败',
    cancelled: '已取消安装',
  },
  kernelDescription: {
    codex: 'OpenAI Codex CLI（app-server）',
    claude: 'Anthropic Claude Code CLI（stream-json）',
    agy: 'Google Antigravity CLI（ACP）',
  },
}

const EN: ClientMessages = {
  close: 'Close',
  done: 'Done',
  retry: 'Retry install',
  redetect: 'Re-detect',
  refreshModels: 'Refresh models',
  autoInstall: 'Auto install',
  clickToInstall: 'Install',
  clickToSignIn: 'Sign in',
  installing: 'Installing...',
  operationLabel: { install: name => `Installing ${name}…`, upgrade: name => `Upgrading ${name}…`, uninstall: name => `Uninstalling ${name}…` },
  manage: 'Manage kernels',
  manageKernel: 'Manage',
  checking: 'Checking…',
  checkFailed: 'Could not verify the installation source. Re-detect before upgrading or uninstalling.',
  pollFailed: 'Could not fetch progress. Retrying…',
  requestTimedOut: 'Request timed out. Re-detect to confirm the current status.',
  authUnknown: 'Could not verify sign-in. Re-detect or sign in manually.',
  authNetworkError: 'Network error while reaching the service. Check your network or proxy settings and re-detect — no need to sign in again.',
  networkErrorShort: 'Network error',
  customProvider: 'Custom provider',
  providerHint: 'Codex is configured with a custom provider and can be selected without signing in to OpenAI. Connectivity and credentials are unverified.',
  submitFailed: 'Submission failed. Check your input and connection, then retry.',
  signedIn: 'Signed in',
  install: 'Install',
  upgrade: 'Upgrade',
  uninstall: 'Uninstall',
  login: 'Sign in',
  cancel: 'Cancel',
  externalInstall: 'Use the original installer to upgrade or uninstall',
  confirmUninstall: name => `Uninstall ${name}?`,
  uninstallDescription: 'This closes the kernel’s sessions but keeps your settings.',
  installTitle: name => `Install ${name}`,
  loginTitle: name => `Sign in to ${name}`,
  loggingInKernel: name => `Signing in to ${name}...`,
  keyPrompt: 'Enter your Codex API key.',
  chatgptLogin: 'Sign in with ChatGPT',
  allowChatgptLogin: 'Update config and sign in',
  useApiKey: 'Use API key',
  keySubmit: 'Sign in',
  cancelInstall: 'Cancel install',
  signInNow: 'Sign in now',
  signOut: 'Sign out',
  useInSession: 'Use in session',
  restoreNative: 'Restore native model',
  openSignInPage: 'Open sign-in page',
  copyCode: 'Copy code',
  copied: 'Copied',
  codePlaceholder: 'Paste code or callback URL',
  submitCode: 'Submit code',
  submitting: 'Submitting...',
  loginFailed: 'Sign-in failed',
  loginCancelled: 'Sign-in cancelled',
  loginTimedOut: 'Authorization timed out. Sign in again.',
  authErrors: {
    'auth-network': 'Cannot reach the sign-in service. Check the DSH network or proxy settings.',
    'auth-denied': 'Authorization denied. Check whether your account allows this sign-in method.',
    'auth-device-blocked': 'Could not start ChatGPT sign-in: the authorization service rejected this connection (HTTP 403). Check the DSH network or proxy settings and retry.',
    'auth-limit': 'Too many sign-in attempts. Try again later.',
    'auth-config': 'Check your CLI configuration and try again.',
    'auth-tls': 'Certificate verification failed. Check network and system certificates.',
    'auth-output-unsupported': 'Cannot verify the sign-in link. Update the CLI and try again.',
    'auth-launch': 'Cannot start the CLI. Check the installation.',
    'auth-refresh': 'Could not verify sign-in. Re-detect the CLI.',
    'auth-chatgpt-disabled': 'ChatGPT sign-in is disabled. “Update config and sign in” comments out forced_login_method in the local Codex config.toml and retries sign-in.',
    'auth-key-failed': 'Codex login failed. Check your API key and retry.',
    'auth-failed': 'Authorization failed. Retry or sign in from your terminal.',
  },
  downloadFailure: 'Download failed. Check the network or proxy and retry.',
  waitingDeviceAuth: 'Finish authorization in your browser.',
  ready: 'Ready',
  modelsCount: count => count > 0 ? `${count} models` : 'CLI default',
  heroTriggerDefault: 'Select kernel',
  loadFailed: 'Failed to load kernels. Retry',
  installUnsupported: 'Auto-install unavailable on this platform',
  installStageText: {
    idle: 'Ready',
    starting: 'Preparing installation...',
    downloading: 'Downloading package...',
    output: 'Downloading and installing...',
    retrying: 'Retrying installation...',
    verifying: 'Verifying installation...',
    complete: 'Installation complete',
    failed: 'Installation failed',
    cancelled: 'Installation cancelled',
  },
  kernelDescription: {
    codex: 'OpenAI Codex CLI (app-server)',
    claude: 'Anthropic Claude Code CLI (stream-json)',
    agy: 'Google Antigravity CLI (ACP)',
  },
}

export function resolveMessages(lang?: string): ClientMessages {
  const value = (lang ?? (typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')).toLowerCase()
  return value.startsWith('zh') ? ZH : EN
}
