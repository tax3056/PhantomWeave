import { useMemo, useState } from "react"
import {
    ActivityIcon,
    ArrowRightIcon,
    BugIcon,
    CircleIcon,
    ContainerIcon,
    FileChartColumnIcon,
    PlayIcon,
    ShieldAlertIcon,
    TerminalIcon,
} from "lucide-react"
import { reports, type SolverReportSummary } from "../../lib/api"
import { useFetch } from "../../hooks/use-fetch"
import { useRuntimeStatus } from "../../hooks/use-runtime-status"
import { isLiveStatus, statusColors } from "../runtime/types"
import { StartSolverDialog } from "../runtime/start-solver-dialog"
import { Badge } from "../ui/badge"
import { Button } from "../ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card"
import { Skeleton } from "../ui/skeleton"

const severityBadge: Record<string, string> = {
    critical: "bg-red-500/15 text-red-400 border-red-500/30",
    high: "bg-orange-500/15 text-orange-400 border-orange-500/30",
    medium: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30",
    low: "bg-blue-500/15 text-blue-400 border-blue-500/30",
    info: "bg-muted text-muted-foreground border-border",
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
    return `${Math.floor(days / 30)}月前`
}

function truncate(text: string, maxLen: number): string {
    if (!text) return ""
    return text.length > maxLen ? text.slice(0, maxLen) + "…" : text
}

function StatTile(props: {
    icon: typeof BugIcon
    label: string
    value: string | number
    hint?: string
    tone?: string
    loading?: boolean
}) {
    const { icon: Icon, label, value, hint, tone, loading } = props
    return (
        <Card className="border-border/50">
            <CardContent className="flex items-center gap-3 px-4 py-3">
                <div className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${tone ?? "bg-muted text-muted-foreground"}`}>
                    <Icon className="size-4" />
                </div>
                <div className="min-w-0">
                    <div className="text-xs text-muted-foreground">{label}</div>
                    {loading ? (
                        <Skeleton className="mt-1 h-5 w-12" />
                    ) : (
                        <div className="text-lg font-semibold leading-tight">{value}</div>
                    )}
                    {hint ? <div className="truncate text-xs text-muted-foreground">{hint}</div> : null}
                </div>
            </CardContent>
        </Card>
    )
}

function CompactReportCard({ summary }: { summary: SolverReportSummary }) {
    const hasFindings = summary.findingsCount > 0
    const severity = summary.bestFinding?.severity
    const badge = severity ? severityBadge[severity] ?? severityBadge.info : null

    return (
        <button
            type="button"
            onClick={() => (location.hash = `#/runtime/${encodeURIComponent(summary.solverId)}`)}
            className="flex w-full items-start gap-3 rounded-lg border border-border/50 px-4 py-3 text-left transition-colors hover:border-border hover:bg-muted/40"
        >
            <CircleIcon className={`mt-1 size-2.5 shrink-0 fill-current ${statusColors[summary.status] ?? "text-zinc-400"}`} />
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{summary.name}</span>
                    <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">
                        {summary.promptName}
                    </Badge>
                    {badge && (
                        <span className={`shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium ${badge}`}>
                            {severity}
                        </span>
                    )}
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                    {summary.challengeId ? `#${summary.challengeId} · ` : ""}
                    {hasFindings
                        ? `${summary.findingsCount} finding${summary.findingsCount > 1 ? "s" : ""} · ${summary.objectivesAchieved.join(", ") || "no objective"}`
                        : summary.error
                          ? truncate(summary.error, 60)
                          : "no vulns"}
                </div>
            </div>
            <div className="shrink-0 text-right text-[10px] leading-tight text-muted-foreground">
                <div>{relativeTime(summary.createdAt)}</div>
                <div className="mt-0.5 opacity-60">{summary.status}</div>
            </div>
        </button>
    )
}

function ActiveSolverRow({ id, name, promptName, task, status }: { id: string; name: string; promptName: string; task: string; status: string }) {
    return (
        <button
            type="button"
            onClick={() => (location.hash = `#/runtime/${encodeURIComponent(id)}`)}
            className="flex w-full items-center gap-3 rounded-lg border border-border/50 px-4 py-2.5 text-left transition-colors hover:border-border hover:bg-muted/40"
        >
            <CircleIcon className={`size-2.5 shrink-0 fill-current ${statusColors[status] ?? "text-zinc-400"}`} />
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{name}</span>
                    <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">
                        {promptName}
                    </Badge>
                </div>
                <div className="truncate text-xs text-muted-foreground">{task || "—"}</div>
            </div>
            <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
    )
}

export function DashboardPage() {
    const { data: reportList, loading: reportsLoading } = useFetch(reports.solvers)
    const runtimeStatus = useRuntimeStatus()
    const [startDialogOpen, setStartDialogOpen] = useState(false)

    const reports = reportList ?? []
    const recentReports = useMemo(
        () => [...reports].sort((a, b) => b.createdAt - a.createdAt).slice(0, 8),
        [reports],
    )

    const liveSolvers = useMemo(
        () => runtimeStatus.solverList.filter((solver) => isLiveStatus(solver.status)),
        [runtimeStatus.solverList],
    )

    const stats = useMemo(() => {
        const withFindings = reports.filter((r) => r.findingsCount > 0).length
        const critical = reports.filter((r) => r.bestFinding?.severity === "critical").length
        const objectives = reports.flatMap((r) => r.objectivesAchieved)
        const rce = objectives.filter((o) => o === "RCE").length
        const shell = objectives.filter((o) => o === "Shell").length
        return { total: reports.length, withFindings, critical, rce, shell }
    }, [reports])

    const dockerOk = runtimeStatus.docker && !runtimeStatus.initializing

    return (
        <div className="flex min-w-0 flex-1 flex-col gap-5 p-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
                    <p className="mt-0.5 text-sm text-muted-foreground">Solver 运行态与漏洞成果概览</p>
                </div>
                <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => (location.hash = "#/reports")}>
                        <FileChartColumnIcon className="size-4" />
                        全部报告
                    </Button>
                    <Button size="sm" onClick={() => setStartDialogOpen(true)} disabled={!dockerOk}>
                        <PlayIcon className="size-4" />
                        启动 Solver
                    </Button>
                </div>
            </div>

            {/* KPI 条 */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <StatTile
                    icon={ContainerIcon}
                    label="运行中 Solver"
                    value={liveSolvers.length}
                    hint={runtimeStatus.initializing ? "Runtime 初始化中…" : runtimeStatus.solverList.length ? `共 ${runtimeStatus.solverList.length} 个` : "空"}
                    tone="bg-emerald-500/10 text-emerald-500"
                />
                <StatTile
                    icon={ActivityIcon}
                    label="Solver 总数"
                    value={stats.total}
                    hint="所有会话"
                    loading={reportsLoading}
                />
                <StatTile
                    icon={BugIcon}
                    label="有漏洞发现"
                    value={stats.withFindings}
                    hint={reportsLoading ? undefined : `${stats.total - stats.withFindings} 无发现`}
                    tone="bg-blue-500/10 text-blue-500"
                    loading={reportsLoading}
                />
                <StatTile
                    icon={ShieldAlertIcon}
                    label="Critical"
                    value={stats.critical}
                    hint={stats.critical > 0 ? "需优先处理" : "无 critical"}
                    tone="bg-red-500/10 text-red-500"
                    loading={reportsLoading}
                />
                <StatTile
                    icon={TerminalIcon}
                    label="RCE / Shell"
                    value={`${stats.rce} / ${stats.shell}`}
                    hint="达成目标数"
                    tone="bg-orange-500/10 text-orange-500"
                    loading={reportsLoading}
                />
            </div>

            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
                {/* 最近报告 */}
                <Card className="border-border/50">
                    <CardHeader className="flex flex-row items-center justify-between gap-3">
                        <CardTitle className="text-sm">最近报告</CardTitle>
                        <button
                            type="button"
                            onClick={() => (location.hash = "#/reports")}
                            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                        >
                            查看全部 →
                        </button>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        {reportsLoading ? (
                            Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)
                        ) : recentReports.length === 0 ? (
                            <div className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                                还没有 Solver 报告 — 启动一个 Solver 开始渗透。
                            </div>
                        ) : (
                            recentReports.map((summary) => <CompactReportCard key={summary.solverId} summary={summary} />)
                        )}
                    </CardContent>
                </Card>

                {/* 活跃 Solver */}
                <Card className="border-border/50">
                    <CardHeader className="flex flex-row items-center justify-between gap-3">
                        <CardTitle className="text-sm">活跃 Solver</CardTitle>
                        <button
                            type="button"
                            onClick={() => (location.hash = "#/runtime")}
                            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                        >
                            管理 →
                        </button>
                    </CardHeader>
                    <CardContent className="space-y-2">
                        {runtimeStatus.initializing ? (
                            <div className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                                Runtime 初始化中…
                            </div>
                        ) : liveSolvers.length === 0 ? (
                            <div className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                                无运行中 Solver。
                                <button
                                    type="button"
                                    onClick={() => setStartDialogOpen(true)}
                                    className="ml-1 underline-offset-4 hover:underline"
                                >
                                    启动 Solver
                                </button>
                            </div>
                        ) : (
                            liveSolvers.map((solver) => (
                                <ActiveSolverRow
                                    key={solver.id}
                                    id={solver.id}
                                    name={solver.name}
                                    promptName={solver.promptName}
                                    task={solver.task}
                                    status={solver.status}
                                />
                            ))
                        )}
                    </CardContent>
                </Card>
            </div>

            <StartSolverDialog
                open={startDialogOpen}
                onOpenChange={setStartDialogOpen}
                mode="runtime"
                onStarted={(solverId) => (location.hash = `#/runtime/${encodeURIComponent(solverId)}`)}
            />
        </div>
    )
}
