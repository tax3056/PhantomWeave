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
            const init: RequestInit & { duplex?: "half" } = {
                method: req.method,
                headers: filterRequestHeaders(req.headers),
                redirect: "manual",
                duplex: "half",
            }
            if (!["GET", "HEAD"].includes(req.method)) {
                init.body = req.body
            }

            let upstream: Response
            try {
                upstream = await fetch(upstreamUrl, init)
            } catch (err) {
                return new Response(`Proxy upstream unreachable: ${(err as Error).message}\n`, {
                    status: 502,
                    headers: { "content-type": "text/plain; charset=utf-8" },
                })
            }

            const res = new Response(upstream.body, {
                status: upstream.status,
                statusText: upstream.statusText,
                headers: filterResponseHeaders(upstream.headers),
            })
            // 首次 Basic 通过 → 种 cookie，WS 升级可复用
            return withAuthCookie(res, credential)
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
