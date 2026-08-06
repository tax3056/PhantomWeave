import { useState } from "react"
import { tunnel, type TunnelStatus } from "../../lib/api"
import { useFetch } from "../../hooks/use-fetch"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { Label } from "../ui/label"
import { Badge } from "../ui/badge"
import { GlobeIcon, CopyIcon, CheckIcon, LoaderIcon, StopCircleIcon, EyeIcon, EyeOffIcon } from "lucide-react"

const POLL_INTERVAL = 5000

/**
 * 隧道状态轮询 hook。
 * 启动/停止过渡期会加快轮询，平稳后降频。
 */
function useTunnelStatus() {
    const { data, loading, error, reload } = useFetch(tunnel.status)
    // 简化：始终 5s 轮询一次，过渡态下足够灵敏
    usePolling(reload, POLL_INTERVAL)
    return { data, loading, error, reload }
}

import { useEffect, useRef } from "react"
function usePolling(fn: () => void, interval: number) {
    const saved = useRef(fn)
    useEffect(() => { saved.current = fn }, [fn])
    useEffect(() => {
        const id = setInterval(() => saved.current(), interval)
        return () => clearInterval(id)
    }, [interval])
}

export function TunnelPage() {
    const { data, loading, reload } = useTunnelStatus()
    const [subdomain, setSubdomain] = useState("")
    const [token, setToken] = useState("")
    const [showToken, setShowToken] = useState(false)
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")

    async function handleStart() {
        setBusy(true)
        setMessage("")
        try {
            await tunnel.start({
                subdomain: subdomain.trim() || undefined,
                token: token.trim() || undefined,
            })
            setMessage("隧道已开启")
            reload()
        } catch (e) {
            setMessage(e instanceof Error ? e.message : String(e))
        } finally {
            setBusy(false)
        }
    }

    async function handleStop() {
        setBusy(true)
        setMessage("")
        try {
            await tunnel.stop()
            setMessage("隧道已关闭")
            reload()
        } catch (e) {
            setMessage(e instanceof Error ? e.message : String(e))
        } finally {
            setBusy(false)
        }
    }

    const isRunning = data?.state === "running"
    const isTransition = data?.state === "starting" || data?.state === "stopping"

    return (
        <div className="space-y-6">
            {/* 状态卡 */}
            <section className="rounded-lg border p-5">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <GlobeIcon className="size-5 text-muted-foreground" />
                        <span className="text-sm font-medium">公网隧道</span>
                        <StateBadge state={data?.state} />
                    </div>
                    {isRunning ? (
                        <Button variant="destructive" size="sm" onClick={handleStop} disabled={busy || isTransition}>
                            <StopCircleIcon className="mr-1.5 size-4" />
                            停止隧道
                        </Button>
                    ) : null}
                </div>

                {loading ? (
                    <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                        <LoaderIcon className="size-4 animate-spin" />
                        加载中…
                    </div>
                ) : isRunning && data?.url ? (
                    <div className="mt-4 space-y-3">
                        <CopyableRow label="公网 URL" value={data.url} />
                        <CopyableRow label="登录用户" value={data.user ?? ""} />
                        <CopyableRow label="登录口令" value={data.password ?? ""} masked />
                        {data.subdomain ? (
                            <div className="text-xs text-muted-foreground">子域名：{data.subdomain}.loca.lt</div>
                        ) : null}
                        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-700 dark:text-emerald-400">
                            把「公网 URL + 登录用户 + 登录口令」发给其他人。浏览器打开 URL 会弹出登录框，输入后即可访问完整界面。
                        </div>
                    </div>
                ) : (
                    <div className="mt-4 text-sm text-muted-foreground">
                        {data?.error ? (
                            <span className="text-red-500">上次错误：{data.error}</span>
                        ) : (
                            "隧道未开启。在下方填写参数后点击「开启隧道」，即可获得一个带鉴权的公网 URL。"
                        )}
                    </div>
                )}
            </section>

            {/* 启动参数（仅非运行态可用） */}
            {!isRunning ? (
                <section className="rounded-lg border p-5 space-y-4">
                    <div className="text-sm font-medium">启动参数</div>
                    <div className="grid gap-4 md:grid-cols-2">
                        <div className="space-y-2">
                            <Label htmlFor="tunnel-subdomain">子域名（可选）</Label>
                            <Input
                                id="tunnel-subdomain"
                                placeholder="留空则随机"
                                value={subdomain}
                                onChange={(e) => setSubdomain(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                            />
                            <p className="text-xs text-muted-foreground">
                                形如 <code className="rounded bg-muted px-1">myteam</code> → https://myteam.loca.lt
                            </p>
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="tunnel-token">登录口令（可选）</Label>
                            <div className="flex gap-2">
                                <Input
                                    id="tunnel-token"
                                    type={showToken ? "text" : "password"}
                                    placeholder="留空则自动生成"
                                    value={token}
                                    onChange={(e) => setToken(e.target.value)}
                                />
                                <Button variant="outline" size="icon" onClick={() => setShowToken(!showToken)} type="button">
                                    {showToken ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
                                </Button>
                            </div>
                            <p className="text-xs text-muted-foreground">不填则自动生成 22 位随机口令（用户名固定 tch）。</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3">
                        <Button onClick={handleStart} disabled={busy || isTransition}>
                            {busy || isTransition ? (
                                <LoaderIcon className="mr-1.5 size-4 animate-spin" />
                            ) : (
                                <GlobeIcon className="mr-1.5 size-4" />
                            )}
                            开启隧道
                        </Button>
                        {message ? <span className="text-sm text-muted-foreground">{message}</span> : null}
                    </div>
                </section>
            ) : null}

            {/* 说明 */}
            <section className="rounded-lg border p-5 text-sm text-muted-foreground space-y-2">
                <div className="font-medium text-foreground">工作原理</div>
                <p>公网 URL 经 localtunnel 转发到本地鉴权代理，代理校验登录凭证后再转发到真实 App。真实 App 不需任何改动，关闭隧道即恢复纯本地访问。</p>
                <p className="text-xs">限制：localtunnel 公网服务器在海外，URL 在重启后会变（固定子域名被占用时也会换）。需要稳定固定域名可后续接入 ssh -R 后端。</p>
            </section>
        </div>
    )
}

function StateBadge({ state }: { state?: string }) {
    if (state === "running") {
        return <Badge className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30">运行中</Badge>
    }
    if (state === "starting") {
        return <Badge className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30">启动中</Badge>
    }
    if (state === "stopping") {
        return <Badge className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30">关闭中</Badge>
    }
    return <Badge variant="outline">未开启</Badge>
}

function CopyableRow({ label, value, masked }: { label: string; value: string; masked?: boolean }) {
    const [copied, setCopied] = useState(false)
    const [revealed, setRevealed] = useState(false)

    async function handleCopy() {
        try {
            await navigator.clipboard.writeText(value)
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
        } catch {
            /* clipboard 可能被阻止 */
        }
    }

    const display = masked && !revealed ? "•".repeat(Math.min(value.length, 16)) : value

    return (
        <div className="flex items-center gap-2">
            <span className="w-20 shrink-0 text-xs text-muted-foreground">{label}</span>
            <code className="flex-1 rounded-md border bg-muted/30 px-3 py-1.5 font-mono text-xs break-all">{display}</code>
            {masked ? (
                <Button variant="ghost" size="icon" onClick={() => setRevealed(!revealed)} type="button">
                    {revealed ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
                </Button>
            ) : null}
            <Button variant="ghost" size="icon" onClick={handleCopy} type="button">
                {copied ? <CheckIcon className="size-4 text-emerald-500" /> : <CopyIcon className="size-4" />}
            </Button>
        </div>
    )
}
