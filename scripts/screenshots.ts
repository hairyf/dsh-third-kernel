import type { Buffer } from 'node:buffer'
import type { KernelStatus } from '../src/shared/types'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { API_PREFIX, KERNEL_IDS, KERNEL_META } from '../src/shared/constants'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(root, 'docs/screenshots')
const kernels: KernelStatus[] = KERNEL_IDS.map(id => ({
  ...KERNEL_META[id],
  installed: id !== 'agy',
  version: { codex: '0.177.4', claude: '2.1.346', agy: undefined }[id],
  executablePath: id === 'agy' ? undefined : `/example/bin/${id}`,
  auth: id === 'claude' ? 'ok' : 'missing',
  models: [],
  modelsLoaded: false,
  install: { supported: true, kind: id === 'agy' ? 'agy-release' : 'npm', label: id },
}))

const server = await createServer({
  root,
  configFile: false,
  publicDir: false,
  plugins: [tailwindcss()],
  optimizeDeps: {
    include: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client', 'clsx'],
  },
  resolve: {
    alias: { '@deepseek-ai/dsh-client-ui-primitives/client': resolve(root, 'scripts/screenshots/primitives.ts') },
    dedupe: ['react', 'react-dom', 'clsx'],
  },
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
})

try {
  await server.listen()
  const origin = server.resolvedUrls?.local[0]
  if (!origin)
    throw new Error('Missing screenshot server address')
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({
      locale: 'zh-CN',
      colorScheme: 'light',
      deviceScaleFactor: 2,
      viewport: { width: 840, height: 280 },
    })
    page.setDefaultTimeout(10000)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))

    // Serve fixtures only. No DSH session, installed CLI or real sign-in is needed.
    await page.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== new URL(origin).origin)
        return route.abort()
      if (!url.pathname.startsWith(`${API_PREFIX}/`))
        return route.continue()
      const body = request.postDataJSON()
      switch (url.pathname.slice(API_PREFIX.length)) {
        case '/backends':
        case '/detect':
          return route.fulfill({ json: { kernels } })
        case '/install':
          if (body.action === 'check') {
            const update = { manageable: true, updateAvailable: body.kernelId === 'claude', latestVersion: '2.1.347' }
            return route.fulfill({ json: { update } })
          }
          break
        case '/auth':
          if (body.kernelId === 'codex' && ['login', 'status'].includes(body.action)) {
            const job = { kernelId: 'codex', loginId: 'example', state: 'waiting', method: 'device-code', code: 'DEMO-12345', url: 'https://auth.openai.com/codex/device' }
            return route.fulfill({ json: { job, kernel: { ...kernels[0], loginJob: job } } })
          }
      }
      errors.push(`Unexpected request: ${url.pathname}`)
      return route.abort()
    })

    const url = new URL('/scripts/screenshots/index.html', origin)
    const capture = async (): Promise<Buffer> => {
      await page.mouse.move(1, 1)
      await page.evaluate(() => document.fonts.ready)
      return page.screenshot({ animations: 'disabled', omitBackground: true })
    }
    await page.goto(url.href)
    await page.getByRole('button', { name: '升级 2.1.347' }).waitFor()
    const settings = await capture()

    await page.setViewportSize({ width: 528, height: 480 })
    await page.goto(`${url.href}?picker`)
    await page.getByRole('textbox').waitFor()
    await page.getByRole('button', { name: '选择内核' }).click()
    await page.getByText('· 点击安装').waitFor()
    const picker = await capture()

    await page.getByRole('menuitem', { name: /Codex/ }).click()
    await page.getByText('DEMO-12345').waitFor()
    await page.setViewportSize({ width: 440, height: 400 })
    const login = await capture()
    if (errors.length)
      throw new Error(errors.join('\n'))
    await mkdir(output, { recursive: true })
    for (const [name, png] of Object.entries({ settings, picker, login }))
      await writeFile(resolve(output, `${name}.png`), png)
  }
  finally {
    await browser.close()
  }
}
finally {
  await server.close()
}
