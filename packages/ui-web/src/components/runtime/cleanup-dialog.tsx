import { useEffect, useState } from "react"
import { DatabaseIcon, Trash2Icon } from "lucide-react"
import { runtime, type CleanupStoppedResult, type DockerDiskInfo, type OrphanContainerInfo } from "../../lib/api"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog"

export interface CleanupDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
}

/**
 * Shared "清理已停止容器" confirmation dialog.
 *
 * On open, fetches a Docker-direct preview ({ orphans, disk }) so the user sees
 * exactly what will be removed — including orphan containers that have no solver
 * dir on disk (the previously-uncleanable kind). On confirm, calls
 * cleanupStopped() and surfaces deleted / orphanOnly / disk-reclaimed figures.
 */
export function CleanupDialog({ open, onOpenChange }: CleanupDialogProps) {
    const [preview, setPreview] = useState<{ orphans: OrphanContainerInfo[]; disk: DockerDiskInfo } | null>(null)
    const [loadingPreview, setLoadingPreview] = useState(false)
    const [cleaning, setCleaning] = useState(false)
    const [result, setResult] = useState<CleanupStoppedResult | null>(null)
    const [error, setError] = useState("")

    // Fetch preview whenever the dialog opens (no stale data across opens).
    useEffect(() => {
        if (!open) return
        setResult(null)
        setError("")
        setPreview(null)
        setLoadingPreview(true)
        let active = true
        runtime.orphans()
            .then((data) => { if (active) setPreview(data) })
            .catch((err) => { if (active) setError(err instanceof Error ? err.message : String(err)) })
            .finally(() => { if (active) setLoadingPreview(false) })
        return () => { active = false }
    }, [open])

    async function handleConfirm() {
        setCleaning(true)
        setError("")
        try {
            const res = await runtime.cleanupStopped()
            setResult(res)
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
        } finally {
            setCleaning(false)
        }
    }

    function handleClose() {
        onOpenChange(false)
        setResult(null)
        setError("")
        setPreview(null)
    }

    const orphans = preview?.orphans ?? []
    const stoppedCount = orphans.length
    const orphanOnlyCount = orphans.filter((o) => o.orphan).length
    const disk = preview?.disk

    return (
        <Dialog open={open} onOpenChange={(v) => (v ? onOpenChange(true) : handleClose())}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>清理已停止的容器</DialogTitle>
                    <DialogDescription>
                        {result
                            ? `清理完成：删除 ${result.deleted} 个容器${result.orphanOnly > 0 ? `（其中 ${result.orphanOnly} 个孤儿）` : ""}${result.diskReclaimed ? `，回收 ${result.diskReclaimed}` : ""}${result.errors.length > 0 ? `，${result.errors.length} 个错误` : ""}`
                            : `将删除所有已停止的 tch-solver-* 容器并释放磁盘空间。此操作不可撤销。`}
                    </DialogDescription>
                </DialogHeader>

                {/* Disk usage snapshot */}
                {!result && disk && (disk.containers.total > 0 || disk.buildCache.size !== "0B") && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1 font-medium text-foreground">
                            <DatabaseIcon className="size-3" /> Docker 占用
                        </span>
                        <span>容器 {disk.containers.size}（可回收 {disk.containers.reclaimable}）</span>
                        <span>镜像 {disk.images.size}（可回收 {disk.images.reclaimable}）</span>
                        <span>构建缓存 {disk.buildCache.size}（可回收 {disk.buildCache.reclaimable}）</span>
                    </div>
                )}

                {/* Preview list — shows orphan + disk-known stopped containers */}
                {!result && (
                    loadingPreview ? (
                        <div className="py-6 text-center text-xs text-muted-foreground">加载停止容器列表…</div>
                    ) : stoppedCount === 0 ? (
                        <div className="py-6 text-center text-xs text-muted-foreground">
                            {error ? <span className="text-red-400">{error}</span> : "没有已停止的 tch-solver-* 容器。"}
                        </div>
                    ) : (
                        <div className="space-y-1.5">
                            <div className="text-[11px] text-muted-foreground">
                                共 {stoppedCount} 个停止容器{orphanOnlyCount > 0 && <span className="text-amber-400">（含 {orphanOnlyCount} 个孤儿：磁盘无目录）</span>}
                            </div>
                            <div className="max-h-48 overflow-y-auto border rounded-md divide-y">
                                {orphans.slice(0, 30).map((o) => (
                                    <div key={o.name} className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
                                        <div className="min-w-0 flex-1">
                                            <code className="font-mono text-[11px] truncate">{o.name}</code>
                                            <span className="ml-2 text-[10px] text-muted-foreground">{o.status}</span>
                                            {o.orphan && <span className="ml-1 rounded bg-amber-500/15 px-1 text-[9px] text-amber-400">orphan</span>}
                                        </div>
                                        <span className="shrink-0 text-[10px] text-muted-foreground">{o.size}</span>
                                    </div>
                                ))}
                                {stoppedCount > 30 && (
                                    <div className="px-3 py-1.5 text-[10px] text-muted-foreground text-center">
                                        … 还有 {stoppedCount - 30} 个
                                    </div>
                                )}
                            </div>
                        </div>
                    )
                )}

                {result && result.errors.length > 0 && (
                    <div className="max-h-32 overflow-auto rounded bg-muted/20 p-2 text-xs text-red-400">
                        {result.errors.map((err, i) => (
                            <p key={i}>{err}</p>
                        ))}
                    </div>
                )}

                {error && !result && (
                    <div className="rounded bg-muted/20 p-2 text-xs text-red-400">{error}</div>
                )}

                <DialogFooter>
                    <Button variant="outline" onClick={handleClose}>
                        {result ? "关闭" : "取消"}
                    </Button>
                    {!result && (
                        <Button onClick={() => void handleConfirm()} disabled={cleaning || stoppedCount === 0}>
                            <Trash2Icon className="size-3.5 mr-1" />
                            {cleaning ? "清理中..." : `确认删除 (${stoppedCount})`}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
