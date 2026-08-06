import { useState, useRef } from "react"
import { payloads } from "../../lib/api"
import { useFetch } from "../../hooks/use-fetch"
import { Button } from "../ui/button"
import { Trash2Icon, UploadIcon, DownloadIcon, FileCode2Icon, PackageIcon } from "lucide-react"

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function PayloadsPage() {
    const { data: list, loading, reload } = useFetch(payloads.list)
    const fileRef = useRef<HTMLInputElement>(null)
    const [uploading, setUploading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [success, setSuccess] = useState<string | null>(null)

    async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        if (!file) return
        setUploading(true)
        setError(null)
        setSuccess(null)
        try {
            const result = await payloads.upload(file)
            setSuccess(`已上传 payload: ${result.name}`)
            reload()
        } catch (err: any) {
            setError(err.message || "上传失败")
        } finally {
            setUploading(false)
            if (fileRef.current) fileRef.current.value = ""
        }
    }

    async function handleRemove(name: string) {
        await payloads.remove(name)
        reload()
    }

    return (
        <div className="space-y-4">
            {/* 说明：共享 payload 库只读挂载 */}
            <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-4 py-2.5 text-xs text-amber-700 dark:text-amber-400">
                <PackageIcon className="size-4 shrink-0 translate-y-0.5" />
                <div className="space-y-1">
                    <p>
                        共享 Payload 库：webshell / 反序列化 gadget chain 等攻击载荷统一存放于宿主
                        <code className="mx-1 font-mono">~/.tch-agent/payloads/</code>
                        ，启动 solver 时只读挂载到容器
                        <code className="mx-1 font-mono">/payloads</code>
                        。
                    </p>
                    <p className="text-amber-600/80 dark:text-amber-400/80">
                        运行中新增的 payload 需重启 solver 才可在容器内可见。
                    </p>
                </div>
            </div>

            {/* Upload */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <input ref={fileRef} type="file" className="hidden" onChange={handleUpload} />
                <Button variant="outline" disabled={uploading} onClick={() => fileRef.current?.click()}>
                    <UploadIcon className="size-4" />
                    {uploading ? "上传中..." : "上传 Payload"}
                </Button>
            </div>

            {/* Status */}
            {error && <div className="rounded-md border border-destructive bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</div>}
            {success && <div className="rounded-md border border-green-600 bg-green-600/10 px-4 py-2 text-sm text-green-700 dark:text-green-400">{success}</div>}

            {/* List */}
            {loading ? (
                <p className="text-sm text-muted-foreground">Loading...</p>
            ) : list && list.length > 0 ? (
                <div className="space-y-2">
                    {list.map((p) => (
                        <div
                            key={p.name}
                            className="flex items-center justify-between rounded-lg border px-4 py-3 w-full text-left hover:bg-accent/50 transition-colors"
                        >
                            <div className="flex items-center gap-3 flex-1 min-w-0">
                                <FileCode2Icon className="size-4 shrink-0 text-muted-foreground" />
                                <div className="flex-1 min-w-0 space-y-0.5">
                                    <span className="font-mono text-sm font-medium break-all">{p.name}</span>
                                    <p className="text-xs text-muted-foreground">
                                        {formatSize(p.size)} · {new Date(p.modifiedAt).toLocaleString()}
                                    </p>
                                </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0 ml-3">
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    render={<a href={payloads.downloadUrl(p.name)} target="_blank" rel="noreferrer" />}
                                    aria-label={`下载 ${p.name}`}
                                >
                                    <DownloadIcon className="size-4" />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => handleRemove(p.name)}
                                    aria-label={`删除 ${p.name}`}
                                >
                                    <Trash2Icon className="size-4 text-destructive" />
                                </Button>
                            </div>
                        </div>
                    ))}
                </div>
            ) : (
                <p className="text-sm text-muted-foreground">暂无 payload。上传哥斯拉 shell / 反序列化 gadget 等文件。</p>
            )}
        </div>
    )
}
