import { redactDiagnostic } from './process'

// Only correct the displayed drive path, never the actual tool input.
export function displayFilePath(text: string): string {
  return text.replace(/(^|[\s'"`(])\/([a-z]:[\\/])/gi, '$1$2')
}

// Failure cards persist in the session log. Omit credentials and extra lines.
export function activityDiagnostic(text: string): string {
  const clean = redactDiagnostic(text)
    .replace(/\b(?:bearer|basic)\s+[^\s,;]+/gi, '[redacted]')
    .replace(/\b(?:[\w-]*token|api[_-]?key|password|secret|cookie|authorization)["']?\s*[:=].*/gi, '[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]+/g, '[redacted]')
    .replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*/g, '[redacted]')
    .trim()
  const line = clean.split(/[\r\n]/, 1)[0] ?? ''
  return displayFilePath(line.length > 512 ? `${line.slice(0, 511)}…` : line)
}
