import { stripVTControlCharacters } from 'node:util'

// Match transport/network/TLS/DNS/proxy failures without misclassifying
// genuine sign-out or HTTP 401/403 credential rejections.
const NETWORK_ERROR_RE = new RegExp([
  // Go net/http & net transport errors (e.g. `Post "https://oauth2.googleapis.com/token": EOF`)
  String.raw`\b(?:post|get|head|put|delete|patch)\s+"https?:\/\/[^"]+":`,
  String.raw`\b(?:dial|read|write|proxyconnect)\s+(?:tcp|udp)\b`,
  String.raw`\bi\/o timeout\b`,
  String.raw`\bcontext deadline exceeded\b`,
  String.raw`\bclient\.timeout exceeded\b`,
  String.raw`(?:^|[\s:])unexpected\s+eof\b`,
  String.raw`:\s*eof(?:[\s)"]|$)`,
  String.raw`\bhttp2:\s*client connection lost\b`,
  String.raw`\bno such host\b`,
  String.raw`\b(?:wsarecv|wsasend):`,
  String.raw`\bx509:\s*certificate\b`,
  // POSIX / Node / undici / Chromium / Rust reqwest / curl transport errors
  String.raw`\b(?:econnrefused|econnreset|econnaborted|etimedout|enotfound|eai_again|ehostunreach|enetunreach|enetdown|epipe)\b`,
  String.raw`\berr_(?:connection_(?:refused|reset|closed|aborted|timed_out)|timed_out|proxy_connection_failed|name_not_resolved|socket_closed|tls_|ssl_)`,
  String.raw`\bund_err_(?:connect_timeout|socket|headers_timeout|body_timeout)\b`,
  String.raw`\bfetch failed\b`,
  String.raw`\bsocket hang up\b`,
  String.raw`\bconnection (?:reset|refused|timed out|closed|aborted)\b`,
  String.raw`\bbroken pipe\b`,
  String.raw`\b(?:network|host) (?:is )?unreachable\b`,
  String.raw`\btemporary failure in name resolution\b`,
  String.raw`\bdns (?:lookup |resolution )?failed\b`,
  String.raw`\bfailed to lookup address\b`,
  String.raw`\berror (?:sending request|trying to connect)\b`,
  String.raw`\bproxy (?:error|connect|connection|timeout)\b`,
  String.raw`\b(?:unable|failed|could not) (?:to )?(?:connect|reach)\b`,
  String.raw`\b(?:request|connect|connection|network|socket|read|write)\s+timed?\s*out\b`,
  String.raw`\bnetwork (?:error|timeout|failure)\b`,
  String.raw`\btls handshake\b`,
  String.raw`\b(?:unable to verify the first|self[- ]signed) certificate\b`,
  String.raw`\b(?:bad gateway|gateway timeout)\b`,
].join('|'), 'i')

export function isNetworkError(text: string): boolean {
  const clean = stripVTControlCharacters(String(text ?? '')).trim()
  if (!clean)
    return false
  return NETWORK_ERROR_RE.test(clean)
}
