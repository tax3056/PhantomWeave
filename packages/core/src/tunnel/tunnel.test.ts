/**
 * 隧道模块自检：起一个最小目标 server，起鉴权代理，校验
 *   - 无凭证 → 401
 *   - 错凭证 → 401
 *   - 对凭证 (Basic) → 200 + cookie
 *   - cookie 复用 → 200
 *   - SSE 流透传
 * 不连真实 localtunnel 公网服务器（避免依赖外部网络）。
 */
import { test, expect } from "bun:test"
import { startAuthProxy } from "./auth-proxy"
import { generateTunnelCredential, parseTunnelCredential, checkBasicAuth } from "./token"

function makeTarget(port: number) {
    return Bun.serve({
        hostname: "127.0.0.1",
        port,
        async fetch(req) {
            if (req.url.includes("/sse")) {
                const body = new ReadableStream({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode("data: hello\n\n"))
                        setTimeout(() => {
                            controller.enqueue(new TextEncoder().encode("data: world\n\n"))
                            controller.close()
                        }, 20)
                    },
                })
                return new Response(body, {
                    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
                })
            }
            return new Response(`target ok ${req.url}`, { status: 200 })
        },
    })
}

test("generateTunnelCredential: 默认 user=tch，密码非空且 URL 安全", () => {
    const c = generateTunnelCredential()
    expect(c.user).toBe("tch")
    expect(c.password.length).toBeGreaterThan(10)
    expect(/^[A-Za-z0-9_-]+$/.test(c.password)).toBe(true)
})

test("parseTunnelCredential: 纯 token → user=tch", () => {
    const c = parseTunnelCredential("abc123")
    expect(c.user).toBe("tch")
    expect(c.password).toBe("abc123")
})

test("parseTunnelCredential: user:pass 形式", () => {
    const c = parseTunnelCredential("alice:s3cret:with:colons")
    expect(c.user).toBe("alice")
    expect(c.password).toBe("s3cret:with:colons")
})

test("checkBasicAuth: 正确凭证通过", () => {
    const c = { user: "tch", password: "hunter2" }
    const header = "Basic " + Buffer.from("tch:hunter2").toString("base64")
    expect(checkBasicAuth(header, c)).toBe(true)
})

test("checkBasicAuth: 错误凭证不通过", () => {
    const c = { user: "tch", password: "hunter2" }
    const header = "Basic " + Buffer.from("tch:wrong").toString("base64")
    expect(checkBasicAuth(header, c)).toBe(false)
    expect(checkBasicAuth(null, c)).toBe(false)
    expect(checkBasicAuth("Bearer xxx", c)).toBe(false)
})

test("auth proxy: 无凭证 401，正确 Basic 200 且种 cookie", async () => {
    const target = makeTarget(0)
    const cred = generateTunnelCredential()
    const proxy = await startAuthProxy({
        targetHost: "127.0.0.1",
        targetPort: target.port!,
        credential: cred,
        proxyPort: 0,
    })

    try {
        // 无凭证
        const noAuth = await fetch(`http://127.0.0.1:${proxy.port}/foo`)
        expect(noAuth.status).toBe(401)
        expect(noAuth.headers.get("www-authenticate")).toContain("Basic")

        // 错凭证
        const badAuth = await fetch(`http://127.0.0.1:${proxy.port}/foo`, {
            headers: { authorization: "Basic " + Buffer.from("tch:wrong").toString("base64") },
        })
        expect(badAuth.status).toBe(401)

        // 正确凭证
        const goodAuth = await fetch(`http://127.0.0.1:${proxy.port}/foo`, {
            headers: { authorization: "Basic " + Buffer.from(`${cred.user}:${cred.password}`).toString("base64") },
        })
        expect(goodAuth.status).toBe(200)
        const setCookie = goodAuth.headers.get("set-cookie") ?? ""
        expect(setCookie).toContain("_tch_tok=")

        // 用种下的 cookie 复用（不带 Basic）
        const cookieVal = setCookie.split(";")[0]
        const withCookie = await fetch(`http://127.0.0.1:${proxy.port}/bar`, {
            headers: { cookie: cookieVal },
        })
        expect(withCookie.status).toBe(200)
        const body = await withCookie.text()
        expect(body).toContain("target ok")
    } finally {
        await proxy.stop()
        target.stop(true)
    }
})

test("auth proxy: SSE 流式透传", async () => {
    const target = makeTarget(0)
    const cred = generateTunnelCredential()
    const proxy = await startAuthProxy({
        targetHost: "127.0.0.1",
        targetPort: target.port!,
        credential: cred,
        proxyPort: 0,
    })

    try {
        const res = await fetch(`http://127.0.0.1:${proxy.port}/sse`, {
            headers: { authorization: "Basic " + Buffer.from(`${cred.user}:${cred.password}`).toString("base64") },
        })
        expect(res.status).toBe(200)
        expect(res.headers.get("content-type")).toContain("text/event-stream")
        const text = await res.text()
        expect(text).toContain("data: hello")
        expect(text).toContain("data: world")
    } finally {
        await proxy.stop()
        target.stop(true)
    }
})
