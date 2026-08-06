import { startTunnel, type TunnelHandle, type StartTunnelOptions } from "./index"
import { generateTunnelCredential } from "./token"

/**
 * 进程级隧道管理单例。
 *
 * CLI 的 `--tunnel` 启动路径与 Web UI 的 `/api/tunnel/*` 操作路径
 * 都走这一个单例，因此：
 *   - CLI 带上 --tunnel 启动后，UI 首页能直接看到运行中的公网 URL / 口令；
 *   - UI 点「停止」会真正关掉 CLI 起的那条隧道；
 *   - 反之 UI 点「启动」等同 CLI --tunnel。
 *
 * 通过 `bindTarget()` 把真实 App 的监听地址登记进来，
 * 之后 UI 侧 start 不需要再传 target（用 127.0.0.1 + 已登记端口）。
 */

export type TunnelState = "idle" | "running" | "starting" | "stopping"

export interface TunnelStatus {
    state: TunnelState
    /** 运行中才有以下字段 */
    url?: string
    user?: string
    password?: string
    proxyPort?: number
    subdomain?: string
    /** 最近一次错误信息（启动失败时） */
    error?: string
    /**绑定的真实 App 监听地址 */
    target?: { host: string; port: number }
}

export interface TunnelStartInput {
    subdomain?: string
    /** `user:pass` 或纯 token；不传自动生成 */
    credentialRaw?: string
    proxyPort?: number
    ltHost?: string
}

function loopbackHost(hostname: string): string {
    // 0.0.0.0 / :: 等通配地址一律走 loopback，代理和 App 在同一台机
    if (!hostname || hostname === "0.0.0.0" || hostname === "::" || hostname === "[::]") {
        return "127.0.0.1"
    }
    return hostname
}

export class TunnelManager {
    private static instance: TunnelManager | undefined

    private handle: TunnelHandle | null = null
    private target: { host: string; port: number } | null = null
    private state: TunnelState = "idle"
    private lastError = ""
    private lastSubdomain: string | undefined

    private constructor() {}

    static getInstance(): TunnelManager {
        if (!this.instance) this.instance = new TunnelManager()
        return this.instance
    }

    /** 由 Web Server 在启动时调用，登记真实 App 的监听地址。 */
    bindTarget(hostname: string, port: number): void {
        this.target = { host: loopbackHost(hostname), port }
    }

    getStatus(): TunnelStatus {
        const base: TunnelStatus = {
            state: this.state,
            error: this.lastError || undefined,
            target: this.target ?? undefined,
        }
        if (this.handle) {
            base.url = this.handle.url
            base.user = this.handle.user
            base.password = this.handle.password
            base.proxyPort = this.handle.proxyPort
            base.subdomain = this.lastSubdomain
        }
        return base
    }

    async start(input: TunnelStartInput): Promise<TunnelStatus> {
        if (this.handle) {
            // 已在运行，直接返回当前状态
            return this.getStatus()
        }
        if (!this.target) {
            throw new Error("tunnel target not bound (web server must bindTarget first)")
        }
        this.state = "starting"
        this.lastError = ""
        this.lastSubdomain = input.subdomain
        try {
            const opts: StartTunnelOptions = {
                targetHost: this.target.host,
                targetPort: this.target.port,
                subdomain: input.subdomain,
                credentialRaw: input.credentialRaw,
                proxyPort: input.proxyPort,
                ltHost: input.ltHost,
            }
            this.handle = await startTunnel(opts)
            this.state = "running"
        } catch (err) {
            this.handle = null
            this.state = "idle"
            this.lastError = err instanceof Error ? err.message : String(err)
            throw err
        }
        return this.getStatus()
    }

    async stop(): Promise<TunnelStatus> {
        if (!this.handle) {
            this.state = "idle"
            return this.getStatus()
        }
        this.state = "stopping"
        try {
            await this.handle.close()
        } catch (err) {
            this.lastError = err instanceof Error ? err.message : String(err)
        }
        this.handle = null
        this.state = "idle"
        return this.getStatus()
    }

    /** 是否已自动生成过凭证的提示（供 CLI 路径复用单例时避免重复生成）。 */
    static generateCredential() {
        return generateTunnelCredential()
    }
}
