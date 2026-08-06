import { randomBytes, timingSafeEqual } from "node:crypto"

/**
 * 隧道访问凭证生成与校验。
 *
 * 设计：HTTP Basic Auth（用户名固定 `tch`，密码为随机 token）。
 * Basic Auth 的好处是浏览器原生弹窗、所有客户端通用、无需前端改造；
 * 缺点是凭证随每次请求明文走（但隧道全程 HTTPS，可接受）。
 */

const TUNNEL_USER = "tch"

export interface TunnelCredential {
    user: string
    password: string
}

/** 生成 16 字节随机口令，base64url 编码（URL 安全，22 字符）。 */
export function generateTunnelCredential(): TunnelCredential {
    const password = randomBytes(16).toString("base64url")
    return { user: TUNNEL_USER, password }
}

/**
 * 解析 `--tunnel-token user:pass` 形式的凭证。
 * 允许只传 token（默认 user=tch），或 user:pass 完整形式。
 */
export function parseTunnelCredential(raw: string): TunnelCredential {
    const text = raw.trim()
    const idx = text.indexOf(":")
    if (idx === -1) {
        return { user: TUNNEL_USER, password: text }
    }
    const user = text.slice(0, idx).trim() || TUNNEL_USER
    const password = text.slice(idx + 1)
    if (!password) throw new Error("tunnel token: empty password")
    return { user, password }
}

/** 校验 Authorization: Basic 头是否匹配给定凭证。 */
export function checkBasicAuth(header: string | null | undefined, cred: TunnelCredential): boolean {
    if (!header?.startsWith("Basic ")) return false
    const received = header.slice(6).trim()
    // expected 的 base64
    const expected = Buffer.from(`${cred.user}:${cred.password}`).toString("base64")
    if (received.length !== expected.length) return false
    try {
        return timingSafeEqual(Buffer.from(received), Buffer.from(expected))
    } catch {
        return false
    }
}

/** 生成 WWW-Authenticate 头值，用于 401 响应。 */
export function basicAuthChallenge(): string {
    return `Basic realm="tch-agent tunnel", charset="UTF-8"`
}
