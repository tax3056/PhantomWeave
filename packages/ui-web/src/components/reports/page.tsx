import { useMemo, useState } from "react"
import {
    AlertTriangleIcon,
    ArrowRightIcon,
    BugIcon,
    CheckCircleIcon,
    ChevronDownIcon,
    ChevronRightIcon,
    CircleIcon,
    DatabaseIcon,
    FileKeyIcon,
    FileTextIcon,
    LayersIcon,
    SearchIcon,
    ShieldIcon,
    TerminalIcon,
    Trash2Icon,
    WrenchIcon,
    XIcon,
    ZapIcon,
} from "lucide-react"
import { reports, type SolverReportSummary, type SolverReportDetail } from "../../lib/api"
import { useFetch } from "../../hooks/use-fetch"
import { Badge } from "../ui/badge"
import { Button } from "../ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card"
import { Input } from "../ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select"
import { Separator } from "../ui/separator"
import { ScrollArea } from "../ui/scroll-area"
import { Skeleton } from "../ui/skeleton"
import { CleanupDialog } from "../runtime/cleanup-dialog"

// ── helpers ──

const severityColors: Record<string, string> = {
    critical: "border-red-500/30 bg-red-500/5 text-red-400",
    high: "border-orange-500/30 bg-orange-500/5 text-orange-400",
    medium: "border-yellow-500/30 bg-yellow-500/5 text-yellow-400",
    low: "border-blue-500/30 bg-blue-500/5 text-blue-400",
    info: "border-border bg-muted/20 text-muted-foreground",
}

const severityBadge: Record<string, string> = {
    critical: "bg-red-500/15 text-red-400 border-red-500/30",
    high: "bg-orange-500/15 text-orange-400 border-orange-500/30",
    medium: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30",
    low: "bg-blue-500/15 text-blue-400 border-blue-500/30",
    info: "bg-muted text-muted-foreground border-border",
}

const statusColors: Record<string, { dot: string; badge: string }> = {
    running: { dot: "bg-green-500", badge: "bg-green-500/10 text-green-400 border-green-500/30" },
    starting: { dot: "bg-yellow-500 animate-pulse", badge: "bg-yellow-500/10 text-yellow-400 border-yellow-500/30" },
    stopping: { dot: "bg-orange-500", badge: "bg-orange-500/10 text-orange-400 border-orange-500/30" },
    stopped: { dot: "bg-muted-foreground", badge: "bg-muted text-muted-foreground border-border" },
    error: { dot: "bg-red-500", badge: "bg-red-500/10 text-red-400 border-red-500/30" },
    idle: { dot: "bg-blue-500", badge: "bg-blue-500/10 text-blue-400 border-blue-500/30" },
}

const objectiveIcons: Record<string, (props: { className?: string }) => JSX.Element> = {
    RCE: TerminalIcon,
    Shell: LayersIcon,
    Source: FileKeyIcon,
    Credentials: FileKeyIcon,
    SQLi: DatabaseIcon,
    SSTI: ZapIcon,
}

const objectiveColors: Record<string, string> = {
    RCE: "bg-red-500/15 text-red-400 border-red-500/30",
    Shell: "bg-orange-500/15 text-orange-400 border-orange-500/30",
    Source: "bg-purple-500/15 text-purple-400 border-purple-500/30",
    Credentials: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30",
    SQLi: "bg-blue-500/15 text-blue-400 border-blue-500/30",
    SSTI: "bg-green-500/15 text-green-400 border-green-500/30",
}

function formatTime(ts: number): string {
    if (!ts) return "-"
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function relativeTime(ts: number): string {
    if (!ts) return ""
    const diff = Date.now() - ts
    const sec = Math.floor(diff / 1000)
    if (sec < 60) return `${sec}秒前`
    const min = Math.floor(sec / 60)
    if (min < 60) return `${min}分钟前`
    const hrs = Math.floor(min / 60)
    if (hrs < 24) return `${hrs}小时前`
    const days = Math.floor(hrs / 24)
    if (days < 30) return `${days}天前`
    const months = Math.floor(days / 30)
    return `${months}月前`
}

function formatDuration(ms: number): string {
    if (!ms || ms <= 0) return "-"
    const sec = Math.floor(ms / 1000)
    if (sec < 60) return `${sec}s`
    const min = Math.floor(sec / 60)
    const remainSec = sec % 60
    return `${min}m ${remainSec}s`
}

function truncate(text: string, maxLen: number): string {
    if (!text) return ""
    return text.length > maxLen ? text.slice(0, maxLen) + "…" : text
}

// ── Full Report Content (loaded per solver) ──

function VulnEntry({ v, idx }: { v: SolverReportDetail["vulnEvidence"][number]; idx: number }) {
    const [expanded, setExpanded] = useState(false)
    const sev = severityColors[v.severity] ?? severityColors.info
    const badge = severityBadge[v.severity] ?? severityBadge.info

    return (
        <div className={`rounded-md border px-3 py-2 text-xs ${sev}`}>
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                    <span className="mr-1 text-[10px] font-mono opacity-50">#{idx + 1}</span>
                    <span className="font-semibold">{v.name}</span>
                    <span className={`ml-2 rounded-full border px-1.5 py-px text-[10px] ${badge}`}>{v.severity}</span>
                    <span className="ml-1.5 text-[10px] opacity-50">{v.type}</span>
                    {v.confidence && (
                        <span className="ml-1.5 text-[10px] opacity-40">{v.confidence}</span>
                    )}
                </div>
                <button
                    type="button"
                    onClick={() => setExpanded(!expanded)}
                    className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                >
                    {expanded ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
                </button>
            </div>
            {expanded && (
                <div className="mt-2 space-y-2 border-t border-current/20 pt-2">
                    {v.description && <p className="leading-relaxed opacity-80">{v.description}</p>}
                    {v.exploitCommand && (
                        <div>
                            <span className="text-[10px] uppercase tracking-wider opacity-50">Payload / Command</span>
                            <pre className="mt-0.5 max-h-32 overflow-auto rounded bg-black/30 p-2 text-[11px] leading-relaxed select-all whitespace-pre-wrap">
                                {v.exploitCommand}
                            </pre>
                        </div>
                    )}
                    {v.responseSnippet && (
                        <div>
                            <span className="text-[10px] uppercase tracking-wider opacity-50">Response Evidence</span>
                            <pre className="mt-0.5 max-h-32 overflow-auto rounded bg-black/30 p-2 text-[11px] leading-relaxed select-all whitespace-pre-wrap">
                                {v.responseSnippet}
                            </pre>
                        </div>
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] opacity-50">
                        {v.toolName && <span>Tool: {v.toolName}</span>}
                        {v.endpoint && <span>Endpoint: {v.endpoint}</span>}
                        {v.timestamp > 0 && <span>Discovered: {formatTime(v.timestamp)}</span>}
                    </div>
                </div>
            )}
        </div>
    )
}

function ToolCallSummary({ tc }: { tc: SolverReportDetail["toolCalls"][number] }) {
    return (
        <div className="rounded-md border border-border/40 bg-muted/10 px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
                <WrenchIcon className="size-3 text-muted-foreground" />
                <span className="font-mono font-semibold">{tc.toolName}</span>
                <Badge variant="outline" className="h-4 px-1 text-[10px]">
                    ×{tc.callCount}
                </Badge>
            </div>
            {tc.examples.length > 0 && (
                <div className="mt-1.5 space-y-1">
                    {tc.examples.slice(0, 2).map((ex, i) => (
                        <div key={i} className="rounded bg-black/20 px-2 py-1">
                            <div className="text-[10px] opacity-40">Input</div>
                            <pre className="text-[11px] whitespace-pre-wrap">{truncate(ex.input, 300)}</pre>
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}

function FindingBlock({ finding }: { finding: { content: string; severity: string } }) {
    const badge = severityBadge[finding.severity] ?? severityBadge.info
    return (
        <div className={`rounded-md border px-3 py-2 text-xs ${severityColors[finding.severity] ?? ""}`}>
            <span className={`mb-1 inline-block rounded-full border px-1.5 py-px text-[10px] ${badge}`}>{finding.severity}</span>
            <p className="leading-relaxed">{finding.content}</p>
        </div>
    )
}

function FullReport({ detail, loading }: { detail: SolverReportDetail | null; loading: boolean }) {
    if (loading) {
        return (
            <div className="space-y-4">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-20 w-full" />
            </div>
        )
    }

    if (!detail) {
        return <p className="text-sm text-muted-foreground">无法加载报告</p>
    }

    if (!detail.found) {
        return (
            <div className="rounded-md border border-border/50 bg-card/50 px-4 py-3">
                <div className="flex items-center gap-2 mb-2">
                    <ShieldIcon className="size-4 text-muted-foreground" />
                    <span className="text-sm font-semibold">报告不可用</span>
                </div>
                <p className="text-sm text-muted-foreground">{detail.reason}</p>
            </div>
        )
    }

    const hasVulns = detail.vulnEvidence.length > 0
    const hasFindings = detail.assistantFindings.length > 0
    const hasToolCalls = detail.toolCalls.length > 0
    const hasProgress = detail.progress && (detail.progress.keyFindings.length > 0 || detail.progress.directionsTried.length > 0)
    const conclusion = hasVulns
        ? `发现 ${detail.vulnEvidence.length} 个漏洞证据`
        : detail.assistantFindings.length > 0
          ? `本次渗透发现 ${detail.assistantFindings.length} 条分析线索，但未匹配到可利用漏洞`
          : "本次渗透未发现经过验证的可利用漏洞"

    return (
        <div className="space-y-4">
            {/* ── Report Header ── */}
            <div className="rounded-md border border-border/50 bg-card/50 px-4 py-3">
                <div className="flex items-center gap-2 mb-2">
                    <ShieldIcon className="size-4 text-muted-foreground" />
                    <span className="text-sm font-semibold">🛡️ 渗透测试报告</span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground mb-2">
                    {detail.task && <span>目标: {truncate(detail.task, 80)}</span>}
                    <span>Prompt: {detail.promptName}</span>
                    {detail.modelName && <span>Model: {detail.modelName}</span>}
                    <span>消息数: {detail.messageCount}</span>
                    {detail.progress && <span>轮次: {detail.progress.totalRounds}</span>}
                    {detail.progress && detail.progress.duration > 0 && <span>耗时: {formatDuration(detail.progress.duration)}</span>}
                </div>
                <p className="text-sm font-medium">{conclusion}</p>
                <p className="mt-2 text-[10px] text-muted-foreground/60">
                    BreachWeave · {detail.promptName} · {formatTime(detail.createdAt ?? 0)}
                </p>
            </div>

            {/* ── Progress Summary ── */}
            {detail.progress && (detail.progress.objectivesAchieved.length > 0 || detail.progress.directionsTried.length > 0) && (
                <div>
                    <span className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        <ArrowRightIcon className="size-3" />
                        攻击进度
                    </span>
                    <div className="flex flex-wrap gap-1.5 mb-2">
                        {detail.progress.objectivesAchieved.map((obj) => {
                            const Icon = objectiveIcons[obj] ?? CheckCircleIcon
                            const col = objectiveColors[obj] ?? ""
                            return (
                                <span key={obj} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${col}`}>
                                    <Icon className="size-3" />
                                    {obj}
                                </span>
                            )
                        })}
                        {detail.progress.abandoned && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] text-red-400">
                                <XIcon className="size-3" />
                                Abandoned
                            </span>
                        )}
                    </div>
                    {detail.progress.directionsTried.length > 0 && (
                        <div className="space-y-1">
                            {detail.progress.directionsTried.map((d) => (
                                <div key={d.name} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                                    <span className={d.status === "abandoned" ? "text-red-400" : "text-green-400"}>
                                        {d.status === "abandoned" ? "✗" : "✓"}
                                    </span>
                                    <span>{d.name}</span>
                                    <span className="opacity-40">{d.rounds} rounds</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* ── Vulnerability Evidence (ALL, not just best) ── */}
            {hasVulns && (
                <div>
                    <span className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        <BugIcon className="size-3" />
                        漏洞证据 ({detail.vulnEvidence.length})
                    </span>
                    <div className="space-y-1.5 max-h-80 overflow-auto">
                        {detail.vulnEvidence.map((v, i) => (
                            <VulnEntry key={i} v={v} idx={i} />
                        ))}
                    </div>
                </div>
            )}

            {/* ── Assistant Analysis Findings ── */}
            {hasFindings && (
                <div>
                    <span className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        <SearchIcon className="size-3" />
                        AI 分析发现 ({detail.assistantFindings.length})
                    </span>
                    <div className="space-y-1.5 max-h-60 overflow-auto">
                        {detail.assistantFindings.slice(0, 30).map((f, i) => (
                            <FindingBlock key={i} finding={f} />
                        ))}
                        {detail.assistantFindings.length > 30 && (
                            <p className="text-[10px] text-muted-foreground italic">... 还有 {detail.assistantFindings.length - 30} 条</p>
                        )}
                    </div>
                </div>
            )}

            {/* ── Tool Calls ── */}
            {hasToolCalls && (
                <div>
                    <span className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        <WrenchIcon className="size-3" />
                        工具调用 ({detail.toolCalls.length} tools, {detail.toolCalls.reduce((s, t) => s + t.callCount, 0)} calls)
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 max-h-60 overflow-auto">
                        {detail.toolCalls.map((tc) => (
                            <ToolCallSummary key={tc.toolName} tc={tc} />
                        ))}
                    </div>
                </div>
            )}

            {/* ── Key Outputs ── */}
            {detail.keyOutputs.length > 0 && (
                <div>
                    <span className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        <FileTextIcon className="size-3" />
                        关键输出 ({detail.keyOutputs.length})
                    </span>
                    <div className="space-y-1.5 max-h-52 overflow-auto">
                        {detail.keyOutputs.map((out, i) => (
                            <p key={i} className="rounded bg-muted/20 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                                {truncate(out, 500)}
                            </p>
                        ))}
                    </div>
                </div>
            )}
        </div>
    )
}

// ── Solver Row (summary card → click loads full report) ──

function SolverReportRow({ summary }: { summary: SolverReportSummary }) {
    const [open, setOpen] = useState(false)
    const [detail, setDetail] = useState<SolverReportDetail | null>(null)
    const [loading, setLoading] = useState(false)
    const st = statusColors[summary.status] ?? statusColors.stopped
    const hasFindings = summary.findingsCount > 0
    const hasObjectives = summary.objectivesAchieved.length > 0

    async function handleToggle() {
        const willOpen = !open
        setOpen(willOpen)
        if (willOpen && !detail) {
            setLoading(true)
            try {
                const data = await reports.detail(summary.solverId)
                setDetail(data)
            } catch {
                setDetail(null)
            } finally {
                setLoading(false)
            }
        }
    }

    return (
        <Card className="overflow-hidden border-border/50 transition-colors hover:border-border/80">
            <button type="button" onClick={handleToggle} className="w-full text-left">
                <CardHeader className="flex flex-row items-center gap-3 px-4 py-3">
                    <CircleIcon className={`size-2.5 shrink-0 fill-current ${st.dot}`} />

                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                            <CardTitle className="truncate text-sm font-semibold">{summary.name}</CardTitle>
                            {summary.challengeId && <span className="shrink-0 text-[10px] text-muted-foreground">#{summary.challengeId}</span>}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">
                                {summary.promptName}
                            </Badge>
                            <span className={`rounded-full border px-1.5 py-px text-[10px] ${st.badge}`}>{summary.status}</span>
                            {summary.error && (
                                <span className="truncate text-red-400" title={summary.error}>
                                    {truncate(summary.error, 40)}
                                </span>
                            )}
                        </div>
                    </div>

                    <div className="shrink-0 text-[10px] text-muted-foreground text-right leading-tight">
                        <span className="block">{formatTime(summary.createdAt)}</span>
                        {summary.createdAt > 0 && (
                            <span className="block opacity-50">{relativeTime(summary.createdAt)}</span>
                        )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                        {hasFindings && (
                            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                                {summary.findingsCount} finding{summary.findingsCount > 1 ? "s" : ""}
                            </span>
                        )}
                        {hasObjectives &&
                            summary.objectivesAchieved.map((obj) => {
                                const Icon = objectiveIcons[obj] ?? BugIcon
                                const col = objectiveColors[obj] ?? "bg-muted text-muted-foreground border-border"
                                return (
                                    <span key={obj} className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${col}`}>
                                        <Icon className="size-2.5" />
                                        {obj}
                                    </span>
                                )
                            })}
                        {!hasFindings && !hasObjectives && (
                            <span className="text-[10px] text-muted-foreground">no vulns</span>
                        )}
                        {open ? <ChevronDownIcon className="size-4 text-muted-foreground" /> : <ChevronRightIcon className="size-4 text-muted-foreground" />}
                    </div>
                </CardHeader>
            </button>

            {open && (
                <CardContent className="space-y-4 border-t px-4 pb-5 pt-4">
                    <FullReport detail={detail} loading={loading} />
                </CardContent>
            )}
        </Card>
    )
}

// ── Summary Bar ──

function SummaryBar({ list }: { list: SolverReportSummary[] }) {
    const solverWithFindings = list.filter((r) => r.bestFinding).length
    const criticalCount = list.filter((r) => r.bestFinding?.severity === "critical").length
    const objectivesAll = list.flatMap((r) => r.objectivesAchieved)
    const rceCount = objectivesAll.filter((o) => o === "RCE").length
    const shellCount = objectivesAll.filter((o) => o === "Shell").length

    return (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/60 bg-card/50 px-4 py-2.5 text-xs">
            <span className="font-medium text-foreground">Overview</span>
            <Separator orientation="vertical" className="h-3" />
            <span className="text-muted-foreground">
                {list.length} solver{list.length !== 1 ? "s" : ""}
            </span>
            <span className="text-muted-foreground">{solverWithFindings} with findings</span>
            {criticalCount > 0 && <span className="rounded bg-red-500/10 px-1.5 py-px font-medium text-red-400">{criticalCount} critical</span>}
            {rceCount > 0 && <span className="rounded bg-red-500/10 px-1.5 py-px font-medium text-red-400">{rceCount} RCE</span>}
            {shellCount > 0 && <span className="rounded bg-orange-500/10 px-1.5 py-px font-medium text-orange-400">{shellCount} Shell</span>}
        </div>
    )
}

// ── Main Page ──

const STATUS_FILTERS = ["all", "running", "starting", "stopping", "stopped", "error"] as const
const TIME_PERIODS = [
    { value: "all", label: "全部时间" },
    { value: "24h", label: "最近 24 小时" },
    { value: "7d", label: "最近 7 天" },
    { value: "30d", label: "最近 30 天" },
    { value: "custom", label: "自定义范围" },
] as const

function getTimePeriodMs(period: string, customStart?: string, customEnd?: string): { start: number; end: number } | null {
    const now = Date.now()
    switch (period) {
        case "24h": return { start: now - 24 * 60 * 60 * 1000, end: now }
        case "7d": return { start: now - 7 * 24 * 60 * 60 * 1000, end: now }
        case "30d": return { start: now - 30 * 24 * 60 * 60 * 1000, end: now }
        case "custom": {
            if (customStart && customEnd) {
                return { start: new Date(customStart).getTime(), end: new Date(customEnd).getTime() }
            }
            return null
        }
        default: return null
    }
}

export function ReportsPage() {
    const { data: list, loading, error, reload } = useFetch(reports.solvers)
    const [filter, setFilter] = useState("")
    const [statusFilter, setStatusFilter] = useState<string>("all")
    const [timePeriod, setTimePeriod] = useState<string>("all")
    const [customStart, setCustomStart] = useState("")
    const [customEnd, setCustomEnd] = useState("")
    const [cleanupDialogOpen, setCleanupDialogOpen] = useState(false)
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(20)

    const stoppedCount = useMemo(() => {
        if (!list) return 0
        return list.filter((r) => r.status === "stopped" || r.status === "error").length
    }, [list])

    const filtered = useMemo(() => {
        if (!list) return []
        let result = statusFilter === "all" ? list : list.filter((r) => r.status === statusFilter)
        if (filter.trim()) {
            const kw = filter.trim().toLowerCase()
            result = result.filter(
                (r) =>
                    `${r.name} ${r.promptName} ${r.challengeId ?? ""}`.toLowerCase().includes(kw) ||
                    r.objectivesAchieved.some((o) => o.toLowerCase().includes(kw)),
            )
        }
        // Time period filter
        const tp = getTimePeriodMs(timePeriod, customStart, customEnd)
        if (tp) {
            result = result.filter((r) => r.createdAt >= tp.start && r.createdAt <= tp.end)
        }
        return result
    }, [list, filter, statusFilter, timePeriod, customStart, customEnd])

    // Pagination
    const totalPages = useMemo(() => Math.max(1, Math.ceil(filtered.length / pageSize)), [filtered.length, pageSize])
    const safePage = useMemo(() => Math.min(page, totalPages), [page, totalPages])
    const paged = useMemo(
        () => filtered.slice((safePage - 1) * pageSize, safePage * pageSize),
        [filtered, safePage, pageSize],
    )

    if (loading) {
        return (
            <div className="flex flex-1 flex-col gap-4 p-6">
                <h1 className="text-xl font-bold tracking-tight">容器报告</h1>
                <div className="space-y-3">
                    {Array.from({ length: 5 }).map((_, i) => (
                        <Skeleton key={i} className="h-16 w-full" />
                    ))}
                </div>
            </div>
        )
    }

    if (error) {
        return (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
                <AlertTriangleIcon className="size-8 text-red-400" />
                <p className="text-sm text-red-400">Failed to load reports</p>
                <p className="text-xs text-muted-foreground">{error.message}</p>
                <Button variant="outline" size="sm" onClick={reload}>
                    Retry
                </Button>
            </div>
        )
    }

    return (
        <div className="flex flex-1 flex-col gap-4 p-6">
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-bold tracking-tight">容器报告</h1>
                    <p className="mt-0.5 text-xs text-muted-foreground">展开查看每个 Solver 的完整漏洞挖掘报告</p>
                </div>
                <div className="flex items-center gap-2">
                    {stoppedCount > 0 && (
                        <Button variant="outline" size="sm" onClick={() => setCleanupDialogOpen(true)}>
                            <Trash2Icon className="size-3.5 mr-1" />
                            清理已停止容器 ({stoppedCount})
                        </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={reload}>
                        Refresh
                    </Button>
                </div>
            </div>

            {list && list.length > 0 && <SummaryBar list={list} />}

            <div className="flex items-center gap-2 flex-wrap">
                <Input
                    placeholder="Search solver name, prompt, challenge…"
                    value={filter}
                    onChange={(e) => { setFilter(e.target.value); setPage(1) }}
                    className="h-8 max-w-xs text-xs"
                />
                <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1) }}>
                    <SelectTrigger className="h-8 w-28 text-xs">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {STATUS_FILTERS.map((s) => (
                            <SelectItem key={s} value={s} className="text-xs">
                                {s}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select value={timePeriod} onValueChange={(value) => { setTimePeriod(value ?? "all"); setPage(1); if (value !== "custom") { setCustomStart(""); setCustomEnd("") } }}>
                    <SelectTrigger className="h-8 w-36 text-xs">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {TIME_PERIODS.map((tp) => (
                            <SelectItem key={tp.value} value={tp.value} className="text-xs">
                                {tp.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                {timePeriod === "custom" && (
                    <div className="flex items-center gap-1">
                        <Input
                            type="date"
                            value={customStart}
                            onChange={(e) => { setCustomStart(e.target.value); setPage(1) }}
                            className="h-8 w-32 text-xs"
                        />
                        <span className="text-xs text-muted-foreground">–</span>
                        <Input
                            type="date"
                            value={customEnd}
                            onChange={(e) => { setCustomEnd(e.target.value); setPage(1) }}
                            className="h-8 w-32 text-xs"
                        />
                    </div>
                )}
                {(filtered.length !== (list?.length ?? 0) || timePeriod !== "all") && (
                    <span className="text-[11px] text-muted-foreground">
                        {filtered.length} of {list?.length ?? 0}
                    </span>
                )}
            </div>

            {filtered.length === 0 ? (
                <div className="flex flex-1 items-center justify-center py-12">
                    <p className="text-sm text-muted-foreground">{list && list.length > 0 ? "No solvers match filters" : "No solver reports yet — run a solver first"}</p>
                </div>
            ) : (
                <>
                    <ScrollArea className="min-h-0 flex-1">
                        <div className="space-y-2 pr-2">
                            {paged.map((r) => (
                                <SolverReportRow key={r.solverId} summary={r} />
                            ))}
                        </div>
                    </ScrollArea>

                    {/* Pagination */}
                    {totalPages > 1 && (
                        <div className="flex items-center justify-between text-xs pt-2">
                            <div className="flex items-center gap-1.5">
                                <span className="text-muted-foreground">每页</span>
                                <Select value={String(pageSize)} onValueChange={(v) => { setPageSize(Number(v)); setPage(1) }}>
                                    <SelectTrigger className="h-7 w-14 text-xs">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {[10, 20, 50].map(n => (
                                            <SelectItem key={n} value={String(n)} className="text-xs">{n}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <span className="text-muted-foreground">条</span>
                            </div>
                            <div className="flex items-center gap-1">
                                <span className="text-muted-foreground">
                                    {filtered.length === 0 ? 0 : (safePage - 1) * pageSize + 1}-{Math.min(safePage * pageSize, filtered.length)} / {filtered.length}
                                </span>
                                <div className="flex gap-0.5 ml-1">
                                    <Button variant="outline" size="sm" className="h-7 w-7 p-0 text-xs" disabled={safePage <= 1} onClick={() => setPage(1)}>«</Button>
                                    <Button variant="outline" size="sm" className="h-7 w-7 p-0 text-xs" disabled={safePage <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>‹</Button>
                                    {(() => {
                                        const pages: number[] = []
                                        const start = Math.max(1, safePage - 2)
                                        const end = Math.min(totalPages, safePage + 2)
                                        for (let i = start; i <= end; i++) pages.push(i)
                                        return pages.map(p => (
                                            <Button key={p} variant={p === safePage ? "default" : "outline"} size="sm" className="h-7 w-7 p-0 text-xs" onClick={() => setPage(p)}>{p}</Button>
                                        ))
                                    })()}
                                    <Button variant="outline" size="sm" className="h-7 w-7 p-0 text-xs" disabled={safePage >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>›</Button>
                                    <Button variant="outline" size="sm" className="h-7 w-7 p-0 text-xs" disabled={safePage >= totalPages} onClick={() => setPage(totalPages)}>»</Button>
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}

            <CleanupDialog
                open={cleanupDialogOpen}
                onOpenChange={(v) => {
                    setCleanupDialogOpen(v)
                    if (!v) reload()
                }}
            />
        </div>
    )
}
