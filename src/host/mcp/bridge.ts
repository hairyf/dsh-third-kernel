import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const STDIO_BRIDGE_FILE = 'mcp-stdio.js'
const extractedBridges = new Map<string, string>()

function moduleFilePath(moduleUrl: string): string {
  return moduleUrl.startsWith('file:') ? fileURLToPath(moduleUrl) : moduleUrl
}

// Electron's ASAR reader does not span external CLI processes spawned by Node:
// extract the bridge once per process into a private 0700 temp directory, with
// a 0600 file, and remove it when the host process exits.
export function resolveStdioBridgePath(moduleUrl: string = import.meta.url): string {
  const source = join(dirname(moduleFilePath(moduleUrl)), STDIO_BRIDGE_FILE)
  if (!/\.asar[\\/]/iu.test(source))
    return source
  const cached = extractedBridges.get(source)
  if (cached !== undefined && existsSync(cached))
    return cached
  const dir = mkdtempSync(join(tmpdir(), 'tk-mcp-'))
  try {
    try {
      chmodSync(dir, 0o700)
    }
    catch {}
    const target = join(dir, 'mcp-stdio.mjs')
    writeFileSync(target, readFileSync(source), { flag: 'wx', mode: 0o600 })
    extractedBridges.set(source, target)
    process.once('exit', () => {
      try {
        rmSync(dir, { recursive: true, force: true })
      }
      catch {}
    })
    return target
  }
  catch (error) {
    try {
      rmSync(dir, { recursive: true, force: true })
    }
    catch {}
    throw error
  }
}
