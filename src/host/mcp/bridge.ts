import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const STDIO_BRIDGE_FILE = 'mcp-stdio.js'

export function resolveStdioBridgePath(moduleUrl: string = import.meta.url): string {
  const source = moduleUrl.startsWith('file:') ? fileURLToPath(moduleUrl) : moduleUrl
  return join(dirname(source), STDIO_BRIDGE_FILE)
}
