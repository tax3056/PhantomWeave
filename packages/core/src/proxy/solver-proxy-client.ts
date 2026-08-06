// ── Solver Proxy Client ──
// Lightweight proxy client for use inside Solver Docker containers.
// Reads proxy configuration from environment variables set by the host.
// Provides fetch-like API with automatic proxy routing and ban detection/reporting.

// Env vars expected (set by host server.ts when launching container):
//   PHANTOM_PROXY_HOST         — proxy server IP
//   PHANTOM_PROXY_PORT         — proxy port
//   PHANTOM_PROXY_PROTOCOL     — socks5 | socks5h | http | https
//   PHANTOM_PROXY_USERNAME     — (optional) auth username
//   PHANTOM_PROXY_PASSWORD     — (optional) auth password
//   PHANTOM_PROXY_API_URL      — host API base URL for reporting (e.g. http://host.docker.internal:3000)
//   PHANTOM_BAN_STATUS_CODES   — comma-separated ban status codes (e.g. "403,429,502,503")
//   PHANTOM_BAN_KEYWORDS       — comma-separated ban keywords
//   PHANTOM_BAN_MAX_RETRIES    — max retries per request

export interface SolverProxyConfig {
  host: string
  port: number
  protocol: string
  username?: string
  password?: string
  apiUrl: string
  banStatusCodes: number[]
  banKeywords: string[]
  maxRetries: number
}

export interface BanDetectionResult {
  isBanned: boolean
  reason: string
  banType: "status_code" | "keyword" | "headers" | "empty_response" | "timeout" | "connection_reset" | null
}

/**
 * Read proxy configuration from environment variables.
 */
export function readSolverProxyConfig(): SolverProxyConfig | null {
  const host = process.env.PHANTOM_PROXY_HOST?.trim()
  const portStr = process.env.PHANTOM_PROXY_PORT?.trim()

  if (!host || !portStr) return null

  const port = parseInt(portStr, 10)
  if (isNaN(port)) return null

  const protocol = process.env.PHANTOM_PROXY_PROTOCOL?.trim() ?? "socks5"
  const username = process.env.PHANTOM_PROXY_USERNAME?.trim() || undefined
  const password = process.env.PHANTOM_PROXY_PASSWORD?.trim() || undefined
  const apiUrl = process.env.PHANTOM_PROXY_API_URL?.trim() ?? "http://host.docker.internal:3000"
  const maxRetries = parseInt(process.env.PHANTOM_BAN_MAX_RETRIES?.trim() ?? "3", 10)

  const banStatusCodes = (process.env.PHANTOM_BAN_STATUS_CODES ?? "403,429,502,503")
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n))

  const banKeywords = (process.env.PHANTOM_BAN_KEYWORDS ?? "")
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)

  return {
    host,
    port,
    protocol,
    username,
    password,
    apiUrl,
    banStatusCodes,
    banKeywords,
    maxRetries: isNaN(maxRetries) ? 3 : maxRetries,
  }
}

/**
 * Build a proxy URL string for use with HTTP_PROXY/HTTPS_PROXY env vars.
 */
export function buildProxyUrl(config: SolverProxyConfig): string {
  const auth = config.username && config.password
    ? `${encodeURIComponent(config.username)}:${encodeURIComponent(config.password)}@`
    : ""
  return `http://${auth}${config.host}:${config.port}`
}

/**
 * Build curl proxy arguments string.
 */
export function buildCurlProxyArgs(config: SolverProxyConfig): string {
  const auth = config.username && config.password
    ? `${config.username}:${config.password}@`
    : ""
  return `--proxy ${config.protocol}://${auth}${config.host}:${config.port}`
}

/**
 * Detect if an HTTP response indicates the IP has been banned.
 * Pure function, no dependencies.
 */
export function detectBan(
  status: number,
  body: string,
  config: SolverProxyConfig,
): BanDetectionResult {
  // Check status code
  if (config.banStatusCodes.includes(status)) {
    return {
      isBanned: true,
      reason: `HTTP ${status} (IP likely blocked)`,
      banType: "status_code",
    }
  }

  // Check keywords in body
  if (body && config.banKeywords.length > 0) {
    const lowerBody = body.toLowerCase()
    for (const keyword of config.banKeywords) {
      if (lowerBody.includes(keyword)) {
        return {
          isBanned: true,
          reason: `Ban keyword "${keyword}" found in response`,
          banType: "keyword",
        }
      }
    }
  }

  // Empty response with error status
  if (!body && status === 0) {
    return {
      isBanned: true,
      reason: "Empty response (possible connection reset by WAF)",
      banType: "empty_response",
    }
  }

  return { isBanned: false, reason: "", banType: null }
}

/**
 * Detect ban from connection error.
 */
export function detectBanFromError(
  error: Error,
  _config: SolverProxyConfig,
): BanDetectionResult {
  const msg = error.message.toLowerCase()

  if (msg.includes("connection reset") || msg.includes("econnreset") || msg.includes("socket hang up")) {
    return { isBanned: true, reason: `Connection reset: ${error.message}`, banType: "connection_reset" }
  }

  if (msg.includes("timeout") || msg.includes("etimedout") || msg.includes("timed out")) {
    return { isBanned: true, reason: `Timeout: ${error.message}`, banType: "timeout" }
  }

  return { isBanned: false, reason: "", banType: null }
}

/**
 * Report proxy result back to the host API.
 * This allows the host proxy pool manager to track proxy health.
 */
export async function reportProxyResult(
  config: SolverProxyConfig,
  success: boolean,
  error?: string,
): Promise<void> {
  try {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 5000)
    await fetch(`${config.apiUrl}/api/proxy/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        proxyHost: config.host,
        proxyPort: config.port,
        success,
        error,
        timestamp: new Date().toISOString(),
      }),
      signal: controller.signal,
    })
  } catch {
    // Silently ignore — reporting is best-effort
  }
}

/**
 * Set proxy environment variables for child processes.
 * Returns the original values so they can be restored.
 */
export function setProxyEnv(config: SolverProxyConfig): Record<string, string | undefined> {
  const original: Record<string, string | undefined> = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
    ALL_PROXY: process.env.ALL_PROXY,
    http_proxy: process.env.http_proxy,
    https_proxy: process.env.https_proxy,
    all_proxy: process.env.all_proxy,
  }

  const proxyUrl = buildProxyUrl(config)
  process.env.HTTP_PROXY = proxyUrl
  process.env.HTTPS_PROXY = proxyUrl
  process.env.ALL_PROXY = `socks5://${config.host}:${config.port}`
  process.env.http_proxy = proxyUrl
  process.env.https_proxy = proxyUrl
  process.env.all_proxy = `socks5://${config.host}:${config.port}`

  return original
}

/**
 * Restore original proxy environment variables.
 */
export function restoreProxyEnv(original: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

/**
 * Build the bash command prefix for proxychains4.
 * Returns existing docker proxychains config path or generates one.
 */
export function buildProxychainsConfig(config: SolverProxyConfig): string {
  const auth = config.username && config.password
    ? `${config.username} ${config.password}`
    : ""
  return [
    "strict_chain",
    "proxy_dns",
    "remote_dns_subnet 224",
    "tcp_read_time_out 15000",
    "tcp_connect_time_out 8000",
    "[ProxyList]",
    `${config.protocol} ${config.host} ${config.port} ${auth}`.trim(),
  ].join("\n")
}
