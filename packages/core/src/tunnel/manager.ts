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
export type TunnelMode = "live" | "static"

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
    /** 当前隧道指向哪种前端形态 */
    mode?: TunnelMode
    /** dev 下 devTarget(5173) 是否活跃。true → 公网走实时 vite 源码 */
    devAhead?: boolean
}

export interface TunnelStartInput {
    subdomain?: string
    /** `user:pass` 或纯 token；不传自动生成 */
    credentialRaw?: string
    proxyPort?: number
    ltHost?: string
    /**
     * 是否强制走实时前端（vite dev server）。
     * 默认 false = 走 production 静态产物（预构建 bundle）。
     *
     * 静态是公网隧道的可靠默认：一个预构建 bundle 经海外
     * localtunnel 比 vite 的数十个按需编译小文件稳定得多
     * （后者每文件都要海外往返 + 现场编译，main.tsx 常超时 502）。
     * 仅在快速本地网络下想热更新前端时显式开启。
     */
    forceLive?: boolean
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
    /** devTarget：dev 形态下前端实时服务（vite 5173）。存在且活跃时优先，否则回退 prod target。 */
    private devTarget: { host: string; port: number } | null = null
    private state: TunnelState = "idle"
    private lastError = ""
    private lastSubdomain: string | undefined
    /** 本次启动实际选定的目标（dev-ahead 或 prod） */
    private activeTarget: { host: string; port: number } | null = null

    private constructor() {}

    static getInstance(): TunnelManager {
        if (!this.instance) this.instance = new TunnelManager()
        return this.instance
    }

    /** 由 Web Server 在启动时调用，登记真实 App 的监听地址（production 后端）。 */
    bindTarget(hostname: string, port: number): void {
        this.target = { host: loopbackHost(hostname), port }
    }

    /** 由 dev 启动器/后端在开发态调用，登记前端实时服务（vite dev server 等）。 */
    bindDevTarget(hostname: string, port: number): void {
        this.devTarget = { host: loopbackHost(hostname), port }
    }

    /** 探测某地址是否可访问（用于判断 devTarget 活跃 / 择优）。 */
    private async probe(address: { host: string; port: number }, ms = 1200): Promise<boolean> {
        try {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), ms)
            try {
                const res = await fetch(`http://${address.host}:${address.port}/`, {
                    signal: controller.signal,
                })
                return res.ok
            } finally {
                clearTimeout(timer)
            }
        } catch {
            return false
        }
    }

    getStatus(): TunnelStatus {
        const base: TunnelStatus = {
            state: this.state,
            error: this.lastError || undefined,
            target: this.target ?? undefined,
        }
        if (this.devTarget) {
            base.devAhead = true
        }
        if (this.handle && this.activeTarget) {
            // 用端口/主机比对（而非引用相等），chosen 拷贝自 devTarget 时也能正确判定
            base.mode = this.isDevTarget(this.activeTarget) ? "live" : "static"
            base.url = this.handle.url
            base.user = this.handle.user
            base.password = this.handle.password
            base.proxyPort = this.handle.proxyPort
            base.subdomain = this.lastSubdomain
        }
        return base
    }

    /** activeTarget 是否为 devTarget（按主机+端口比对，不依赖引用相等）。 */
    private isDevTarget(t: { host: string; port: number }): boolean {
        return !!this.devTarget && t.host === this.devTarget.host && t.port === this.devTarget.port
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

        // 目标择优：默认走 production 静态产物（预构建 bundle）。
        // 实时前端（vite 5173）仅在 forceLive=true 且 devTarget 活跃时启用。
        let chosen: { host: string; port: number } = { host: this.target.host, port: this.target.port }
        if (input.forceLive && this.devTarget) {
            const devAlive = await this.probe(this.devTarget)
            if (devAlive) {
                chosen = { host: this.devTarget.host, port: this.devTarget.port }
                console.log(`[tunnel] forceLive + devTarget 活跃，隧道走实时前端 ${this.devTarget.host}:${this.devTarget.port}`)
            } else {
                console.log(`[tunnel] forceLive=true 但 devTarget 不可达，回退 static production`)
            }
        }
        this.activeTarget = chosen

        try {
            const opts: StartTunnelOptions = {
                targetHost: chosen.host,
                targetPort: chosen.port,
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
