import { startAuthProxy, type AuthProxyHandle } from "./auth-proxy"
import { openLocaltunnel, type LocaltunnelHandle } from "./localtunnel"
import {
    generateTunnelCredential,
    parseTunnelCredential,
    type TunnelCredential,
} from "./token"

export { startAuthProxy } from "./auth-proxy"
export { openLocaltunnel } from "./localtunnel"
export { generateTunnelCredential, parseTunnelCredential, type TunnelCredential } from "./token"
export { TunnelManager } from "./manager"
export type { TunnelState, TunnelStatus, TunnelMode, TunnelStartInput } from "./manager"

/**
 * 一键内网穿透。
 *
 * 流程：
 *   真实 App (127.0.0.1:appPort)
 *        ↑ 转发
 *   鉴权代理 (127.0.0.1:proxyPort，Basic Auth / cookie)
 *        ↑ 转发
 *   localtunnel 公网 (https://<sub>.loca.lt)
 *
 * 真实 App 完全不需要改动；鉴权统一由代理层处理。
 */
export interface StartTunnelOptions {
    /** 真实 App 监听地址 */
    targetHost: string
    targetPort: number
    /** 想要的子域名前缀，不传随机 */
    subdomain?: string
    /** 显式凭证 `user:pass` 或纯 token；不传则自动生成 */
    credentialRaw?: string
    /**
     * 鉴权代理监听端口；默认 0 = 随机。
     * 一般不需要指定，除非想固定。
     */
    proxyPort?: number
    /** 自建 localtunnel-server 地址，覆盖默认 loca.lt */
    ltHost?: string
}

export interface TunnelHandle {
    /** 公网访问 URL */
    url: string
    /** 登录用户名 */
    user: string
    /** 登录口令（不传时自动生成的，需展示给用户） */
    password: string
    /** 鉴权代理端口（调试用） */
    proxyPort: number
    /** 关闭隧道与代理 */
    close: () => Promise<void>
}

export async function startTunnel(opts: StartTunnelOptions): Promise<TunnelHandle> {
    const credential: TunnelCredential = opts.credentialRaw
        ? parseTunnelCredential(opts.credentialRaw)
        : generateTunnelCredential()

    // 1. 起鉴权代理
    const proxy = await startAuthProxy({
        targetHost: opts.targetHost,
        targetPort: opts.targetPort,
        credential,
        proxyPort: opts.proxyPort,
    })

    // 2. 起公网隧道，指向代理端口
    let lt: LocaltunnelHandle
    try {
        lt = await openLocaltunnel({
            port: proxy.port,
            subdomain: opts.subdomain,
            host: opts.ltHost,
        })
    } catch (err) {
        // 隧道起不来，代理必须一起关掉
        await proxy.stop()
        throw err
    }

    return {
        url: lt.url,
        user: credential.user,
        password: credential.password,
        proxyPort: proxy.port,
        close: async () => {
            await lt.close()
            await proxy.stop()
        },
    }
}

// 重新导出内部类型，给 CLI 用
export type { AuthProxyHandle, LocaltunnelHandle }
