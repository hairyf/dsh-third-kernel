import { spawn } from 'node:child_process'
import process from 'node:process'

export interface BrowserOpenCommand {
  readonly file: string
  readonly args: readonly string[]
}

/** Pick the platform opener without going through a shell. */
export function browserOpenCommand(url: string, platform: NodeJS.Platform = process.platform): BrowserOpenCommand {
  if (platform === 'win32')
    return { file: 'explorer.exe', args: [url] }
  if (platform === 'darwin')
    return { file: 'open', args: [url] }
  return { file: 'xdg-open', args: [url] }
}

/** Open an HTTPS URL in the user's default browser; failures keep the UI's manual link as fallback. */
export function openUrlInBrowser(url: string): void {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
      return
    const { file, args } = browserOpenCommand(parsed.toString())
    const child = spawn(file, [...args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.once('error', () => {})
    child.unref()
  }
  catch {
    // The modal still offers a manual "open sign-in page" link.
  }
}
