import localtunnel from "localtunnel"

/**
 * localtunnel 客户端封装。
 *
 * localtunnel 是 CJS 模块，默认导出一个工厂函数：
 *   const client = await localtunnel({ port, subdomain, host, allow_invalid_cert })
 *   client.url       // 公网 URL，形如 https://xxx.loca.lt
 *   client.on('error', fn)
 *   client.close()
 *
 * 这里把它包成更可控的 Promise 句柄，并把关键事件转成回调。
 */

export interface LocaltunnelOptions {
    /** 要暴露的本地端口（即鉴权代理监听的端口） */
    port: number
    /** 想要的子域名前缀；不传则随机 */
    subdomain?: string
    /**
     * 隧道服务器地址。默认 https://localtunnel.me（公网 URL 落在 *.loca.lt）。
     * 可用环境变量 TUNNEL_LT_HOST 覆盖，便于自建 localtunnel-server。
     */
    host?: string
    /** 是否允许上游自签证书（自建 server 时用） */
    allowInvalidCert?: boolean
}

export interface LocaltunnelHandle {
    /** 公网访问 URL，形如 https://xxx.loca.lt */
    url: string
    /** 关闭隧道 */
    close: () => Promise<void>
}

export async function openLocaltunnel(opts: LocaltunnelOptions): Promise<LocaltunnelHandle> {
    const host = opts.host ?? process.env.TUNNEL_LT_HOST ?? "https://localtunnel.me"
    // localtunnel 工厂返回 Promise<Tunnel>；类型来自其 .d.ts（@types/localtunnel）
    const client = await localtunnel({
        port: opts.port,
        subdomain: opts.subdomain,
        host,
        allow_invalid_cert: opts.allowInvalidCert ?? false,
    })

    // socket 级别错误不能让进程崩；透出到调用方即可
    client.on("error", (err: Error) => {
        // 由上层决定如何处理；这里吞掉以免 unhandledRejection
        console.error(`[tunnel:localtunnel] socket error: ${err.message}`)
    })

    if (!client.url) {
        client.close()
        throw new Error("localtunnel opened but no URL was assigned")
    }

    return {
        url: client.url,
        close: async () => {
            try {
                client.close()
            } catch (err) {
                console.error(`[tunnel:localtunnel] close error: ${(err as Error).message}`)
            }
        },
    }
}
