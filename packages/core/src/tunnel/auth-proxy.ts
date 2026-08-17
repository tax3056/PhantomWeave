import type { ServerWebSocket, WebSocketHandler } from "bun"
import { checkBasicAuth, basicAuthChallenge, type TunnelCredential } from "./token"

/**
 * 鉴权反代：监听 127.0.0.1，校验凭证后把请求转发到真实 App（同样 loopback）。
 *
 * 鉴权来源（任一通过即可）：
 *   1. Authorization: Basic 头（curl / 浏览器原生弹窗，每次请求带）
 *   2. _tch_tok cookie（首次 Basic 通过后由代理种下，覆盖 WebSocket 升级场景）
 *   3. ?_tch_tok= 查询参数（逃生口，便于手动构造链接）
 *
 * 真实 App 不需要任何改动；本代理只做转发 + 鉴权 + WS 透传。
 */

const HOP_BY_HOP = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
])

const COOKIE_NAME = "_tch_tok"

/** 上游 fetch 超时:留足后端聚合 solver 全量会话(几十秒)的时间,2 分钟后才放弃。 */
const UPSTREAM_TIMEOUT_MS = 120_000

export interface AuthProxyOptions {
    /** 真实 App 监听地址，例如 127.0.0.1:3000 */
    targetHost: string
    targetPort: number
    /** 鉴权凭证 */
    credential: TunnelCredential
    /** 本代理监听端口；默认 0 = 随机端口 */
    proxyPort?: number
}

export interface AuthProxyHandle {
    port: number
    stop: () => Promise<void>
}

interface WsRelayData {
    upstreamUrl: string
    upstream: WebSocket | null
    client: ServerWebSocket<WsRelayData>
}

function filterRequestHeaders(headers: Headers): Headers {
    const out = new Headers()
    for (const [k, v] of headers) {
        if (HOP_BY_HOP.has(k.toLowerCase())) continue
        out.set(k, v)
    }
    // 透出原始 Host，部分框架用它做路由
    return out
}

function filterResponseHeaders(headers: Headers): Headers {
    const out = new Headers()
    for (const [k, v] of headers) {
        if (HOP_BY_HOP.has(k.toLowerCase())) continue
        out.set(k, v)
    }
    return out
}

/**
 * 缓存头策略 —— 稳定性第一。
 *
 * 经海外 localtunnel 时,浏览器若用陈旧缓存(旧 hash 的 chunk 文件),会去
 * import() 已被新 build 删除的 chunk → 500/Failed to fetch → 白屏。
 * 按 path 分类下发 Cache-Control,从源头杜绝这套坑:
 *   - /assets/<name>-<hash>.<ext>  永久缓存(public, max-age=1年, immutable)
 *       hash 随内容变,文件名一换就得联网取新的,可放心长期缓存(单次隧道访问就省下大半往返)。
 *   - /index.html / 文档          no-cache(每次带条件回源校验,新 entry hash 立刻被看到)
 *   - /sw.js / service worker     no-cache(SW 自身必须每次校验,否则旧 SW 永驻)
 *   - 其它(/api、动态接口等)      no-store(绝不缓存)
 *
 * 上游若已带 Cache-Control,会被此处覆盖以保持一致语义。
 */
function applyCacheHeaders(res: Response, reqUrl: URL): Response {
    const path = reqUrl.pathname
    const headers = new Headers(res.headers)

    if (path.startsWith("/assets/")) {
        // hashed bundle/font —— 内容已带 hash,长期可缓存
        headers.set("cache-control", "public, max-age=31536000, immutable")
    } else if (path === "/" || path === "/index.html" || path.endsWith(".html")) {
        // 入口文档 —— 始终带条件回源,确保拿到最新 entry hash
        headers.set("cache-control", "no-cache")
    } else if (path === "/sw.js" || path.endsWith("sw.js") || path.endsWith(".webmanifest")) {
        // service worker / PWA manifest —— 每次校验,防旧 SW 卡住
        headers.set("cache-control", "no-cache")
    } else if (path.startsWith("/api/")) {
        // 接口 / 动态数据 —— 绝不缓存
        headers.set("cache-control", "no-store")
    } else {
        // 兜底:其它静态或未知 —— 保守 no-store,避免任何陈旧
        headers.set("cache-control", "no-store")
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/** 校验请求是否携带合法凭证。 */
export function authorizeRequest(req: Request, cred: TunnelCredential): boolean {
    // 1. Basic 头
    if (checkBasicAuth(req.headers.get("authorization"), cred)) return true
    // 2. Cookie
    const cookie = req.headers.get("cookie") ?? ""
    for (const part of cookie.split(";")) {
        const eq = part.indexOf("=")
        if (eq === -1) continue
        const name = part.slice(0, eq).trim()
        const value = part.slice(eq + 1).trim()
        if (name === COOKIE_NAME && value === cred.password) return true
    }
    // 3. 查询参数（仅用于升级与非升级的逃生口）
    try {
        const url = new URL(req.url)
        if (url.searchParams.get("_tch_tok") === cred.password) return true
    } catch {
        /* ignore */
    }
    return false
}

/** 构造带 Set-Cookie 的响应，把 Basic 凭证固化为 cookie，方便后续 WS 升级复用。 */
function withAuthCookie(res: Response, cred: TunnelCredential): Response {
    const headers = new Headers(res.headers)
    const existing = headers.get("set-cookie")
    const authCookie = `${COOKIE_NAME}=${cred.password}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`
    headers.set("set-cookie", existing ? `${existing}, ${authCookie}` : authCookie)
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/** 给 401 响应统一带 WWW-Authenticate。 */
function unauthorized(): Response {
    return new Response("Unauthorized: tunnel credential required\n", {
        status: 401,
        headers: { "www-authenticate": basicAuthChallenge(), "content-type": "text/plain; charset=utf-8" },
    })
}

export async function startAuthProxy(opts: AuthProxyOptions): Promise<AuthProxyHandle> {
    const { targetHost, targetPort, credential } = opts
    const proxyPort = opts.proxyPort ?? 0
    const targetOrigin = `http://${targetHost}:${targetPort}`

    const websocketHandler: WebSocketHandler<WsRelayData> = {
        open(ws) {
            const url = ws.data.upstreamUrl
            // 用 Bun 内置 WebSocket 客户端连到真实 App
            const upstream = new WebSocket(url)
            ws.data.upstream = upstream
            upstream.onopen = () => {
                ws.data.client = ws
            }
            upstream.onmessage = (event) => {
                const data = typeof event.data === "string" ? event.data : event.data
                if (ws.readyState === 1) ws.send(data)
            }
            upstream.onclose = () => {
                try { ws.close(1000, "upstream closed") } catch { /* noop */ }
            }
            upstream.onerror = () => {
                try { ws.close(1011, "upstream error") } catch { /* noop */ }
            }
        },
        message(ws, message) {
            // 客户端 → 上游
            if (ws.data.upstream && ws.data.upstream.readyState === 1) {
                ws.data.upstream.send(message)
            }
        },
        close(ws) {
            try { ws.data.upstream?.close() } catch { /* noop */ }
        },
    }

    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: proxyPort,
        idleTimeout: 255,
        websocket: websocketHandler,
        async fetch(req, server) {
            const isWsUpgrade = req.headers.get("upgrade") === "websocket"

            // 鉴权
            if (!authorizeRequest(req, credential)) {
                return unauthorized()
            }

            // ── WebSocket：剥掉 token 查询参数，升级并双向 pump ──
            if (isWsUpgrade) {
                const url = new URL(req.url)
                // 还原到上游的 ws://
                const upstreamUrl = `ws://${targetHost}:${targetPort}${url.pathname}${cleanSearch(url.searchParams)}`
                const upgraded = server.upgrade(req, {
                    data: { upstreamUrl, upstream: null, client: undefined as never },
                })
                if (upgraded) return undefined as unknown as Response
                return new Response("WebSocket upgrade failed", { status: 500 })
            }

            // ── 普通 HTTP / SSE：流式转发 ──
            const url = new URL(req.url)
            const upstreamUrl = `${targetOrigin}${url.pathname}${url.search}`
            // 海外 localtunnel 会在 ~10s 后掐断空闲转发;后端聚合 solver 全量会话
            // (aggregateSolverSessionData 等)动辄几十秒返回,fetch 无超时就会一直
            // 等到隧道端断开 → 客户端收到 localtunnel 的 502 Bad Gateway。
            // 给上游 fetch 留足窗口(2 分钟),后端慢响应也能完整转出。
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)
            const init: RequestInit & { duplex?: "half" } = {
                method: req.method,
                headers: filterRequestHeaders(req.headers),
                redirect: "manual",
                duplex: "half",
                signal: controller.signal,
            }
            if (!["GET", "HEAD"].includes(req.method)) {
                init.body = req.body
            }

            let upstream: Response
            try {
                upstream = await fetch(upstreamUrl, init)
            } catch (err) {
                clearTimeout(timer)
                const aborted = (err as Error).name === "AbortError"
                return new Response(
                    aborted
                        ? `Proxy upstream timeout after ${UPSTREAM_TIMEOUT_MS / 1000}s\n`
                        : `Proxy upstream unreachable: ${(err as Error).message}\n`,
                    { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } },
                )
            }
            clearTimeout(timer)

            const res = new Response(upstream.body, {
                status: upstream.status,
                statusText: upstream.statusText,
                headers: filterResponseHeaders(upstream.headers),
            })
            // 覆盖缓存语义、再种 cookie(WS 升级可复用)
            return withAuthCookie(applyCacheHeaders(res, url), credential)
        },
    })

    const boundPort = server.port ?? proxyPort
    if (!boundPort) {
        server.stop(true)
        throw new Error("auth proxy failed to bind a port")
    }

    return {
        port: boundPort,
        stop: async () => {
            server.stop(true)
        },
    }
}

/** 去掉 _tch_tok 参数，保留其余 query。 */
function cleanSearch(params: URLSearchParams): string {
    const clone = new URLSearchParams(params)
    clone.delete("_tch_tok")
    const str = clone.toString()
    return str ? `?${str}` : ""
}
