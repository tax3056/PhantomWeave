import type { AddResult, HostSettings } from "../../../core/src/config/index"
import type { ChallengeInfoRecord, ChallengeAttemptLogRecord, ChallengeSubmissionLogRecord } from "../../../core/src/challenge/store"
import type { AddIdeaResult, IdeaRecord, MemoryEntry } from "../../../core/src/challenge/manager"
import type { AttackTimelineEvent, AttackTimelineSnapshot } from "../../../core/src/challenge/attack-timeline"
import type { ChallengeStatsOverview, ChallengeStatsOverviewBucket, ChallengeStatsRecord, SolverStatsRecord } from "../../../core/src/challenge/stats"
import type { McpServerItem, ProbeResult } from "../../../core/src/config/mcp/index"
import type { PromptFile } from "../../../core/src/config/prompts/index"
import type { BuiltInProvider, ConfiguredModel, ModelConfigEntry, ModelDefinition, ProviderPrefEntry } from "../../../core/src/config/providers/types"
import type { QuickImportResult, ProviderHealthResult } from "../../../core/src/config/types"
import type { ToolEntry } from "../../../core/src/config/tools/index"
import type { PayloadEntry } from "../../../core/src/config/payloads/index"
import type { RuntimeMessageThread, RuntimeSolverDetails, SolverInstance, OrphanContainerInfo, DockerDiskInfo, CleanupStoppedResult } from "../../../core/src/runtime/types"
import type { Skill } from "@mariozechner/pi-coding-agent"
import type { Api, Model } from "@mariozechner/pi-ai"
import type { ServerEntry as McpServerEntry, McpSettings } from "pi-mcp-adapter/types.js"

// 从 @tch/core re-export，前端组件直接用
export type {
    AddResult,
    HostSettings,
    ModelConfigEntry,
    ModelDefinition,
    ToolEntry,
    ChallengeInfoRecord,
    ChallengeAttemptLogRecord,
    ChallengeSubmissionLogRecord,
    ChallengeStatsRecord,
    ChallengeStatsOverview,
    ChallengeStatsOverviewBucket,
    AttackTimelineEvent,
    AttackTimelineSnapshot,
    SolverStatsRecord,
    MemoryEntry,
    IdeaRecord,
    McpServerEntry,
    McpServerItem,
    McpSettings,
    BuiltInProvider,
    ConfiguredModel,
    PromptFile,
    ProbeResult,
    SolverInstance,
    RuntimeMessageThread,
    RuntimeSolverDetails,
    OrphanContainerInfo,
    DockerDiskInfo,
    CleanupStoppedResult,
    Skill,
    Model,
    Api,
    PayloadEntry,
    QuickImportResult,
    ProviderHealthResult,
}
export type ProviderEntry = ProviderPrefEntry

// ── HTTP helpers ──

async function json<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, init)
    const text = await res.text()
    const body = text ? safeParseJson(text) : null
    if (!res.ok) {
        const message =
            body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`
        throw new Error(message)
    }
    return body as T
}

function safeParseJson(text: string): Record<string, unknown> | unknown {
    try {
        return JSON.parse(text)
    } catch {
        return text
    }
}

function resolveErrorMessage(status: number, statusText: string, body: unknown): string {
    return body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : `${status} ${statusText}`
}

function parseDownloadFileName(contentDisposition: string | null): string | undefined {
    if (!contentDisposition) return

    const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)
    if (utf8Match?.[1]) {
        try {
            return decodeURIComponent(utf8Match[1])
        } catch {
            return utf8Match[1]
        }
    }

    const plainMatch = contentDisposition.match(/filename="?([^";]+)"?/i)
    return plainMatch?.[1]
}

function post(url: string, body: unknown) {
    return json<{ ok: boolean }>(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    })
}

function del(url: string, body: unknown) {
    return json<{ ok: boolean }>(url, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    })
}

function patch(url: string, body: unknown) {
    return json<{ ok: boolean }>(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    })
}

async function download(url: string): Promise<{ blob: Blob; fileName: string }> {
    const res = await fetch(url)
    if (!res.ok) {
        const text = await res.text()
        throw new Error(resolveErrorMessage(res.status, res.statusText, text ? safeParseJson(text) : null))
    }

    return {
        blob: await res.blob(),
        fileName: parseDownloadFileName(res.headers.get("Content-Disposition")) ?? "download.bin",
    }
}

// ── API Keys ──

export const apiKeys = {
    list: () => json<string[]>("/api/config/api-keys"),
    set: (provider: string, key: string) => post("/api/config/api-keys", { provider, key }),
    remove: (provider: string) => del("/api/config/api-keys", { provider }),
}

// ── Providers ──

export const providers = {
    list: () => json<ProviderEntry[]>("/api/config/providers"),
    add: (entry: Omit<ProviderEntry, "id" | "hash"> & { id?: string }) =>
        json<AddResult>("/api/config/providers", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(entry),
        }),
    update: (id: string, fields: Partial<ProviderEntry>) =>
        json<AddResult>("/api/config/providers", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id, ...fields }),
        }),
    remove: (id: string) => del("/api/config/providers", { id }),
    test: (id: string) =>
        json<ProviderHealthResult>("/api/config/test-provider", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id }),
        }),
    testAll: () => json<ProviderHealthResult[]>("/api/config/test-providers"),
}

// ── Quick Connect (一键导入) ──

export const quickConnect = {
    import: (input: {
        raw?: string
        name?: string
        protocol?: string
        baseUrl?: string
        apiKey?: string
        headers?: Record<string, string>
        compat?: Record<string, unknown>
        models?: string[]
        bindPromptName?: string
        bindModelIndex?: number
    }) =>
        json<QuickImportResult>("/api/config/quick-import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
        }),
}

// ── Models ──

export const models = {
    list: () => json<Model<Api>[]>("/api/config/models"),
}

export const providerModels = {
    list: () => json<ConfiguredModel[]>("/api/config/provider-models"),
    add: (provider: string, model: ModelDefinition) => post("/api/config/provider-models", { provider, model }),
    remove: (provider: string, modelId: string) => del("/api/config/provider-models", { provider, modelId }),
}

export const modelPrefs = {
    list: () => json<ModelConfigEntry[]>("/api/config/model-prefs"),
    add: (entry: ModelConfigEntry) =>
        json<AddResult>("/api/config/model-prefs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(entry),
        }),
    remove: (id: string) => del("/api/config/model-prefs", { id }),
    test: (id: string) =>
        json<{
            ok: boolean
            error?: string
            response?: string
            details?: {
                modelPrefId: string
                provider: string
                providerId?: string
                providerLabel: string
                runtimeProvider: string
                modelId: string
                api?: string
                baseUrl?: string
                baseOrigin?: string
                baseHost?: string
                basePath?: string
                thinkingLevel?: string
                reasoning?: boolean
                contextWindow?: number
                maxTokens?: number
                apiKeySummary?: string
                headers?: Record<string, string>
                compat?: Record<string, unknown>
            }
        }>("/api/config/test-model", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id }),
        }),
    batchAdd: (entries: ModelConfigEntry[]) =>
        json<{ results: AddResult[] }>("/api/config/model-prefs/batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entries }),
        }),
}

// ── Skills ──

export const skills = {
    list: () => json<Pick<Skill, "name" | "description" | "filePath">[]>("/api/config/skills"),
    upload: async (file: File) => {
        const form = new FormData()
        form.append("file", file)
        const res = await fetch("/api/config/skills", { method: "POST", body: form })
        if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            throw new Error(body.error || `${res.status} ${res.statusText}`)
        }
        return res.json() as Promise<{ name: string }>
    },
    remove: (name: string) => del("/api/config/skills", { name }),
    content: (name: string) => json<{ content: string }>(`/api/config/skills/${encodeURIComponent(name)}/content`),
    installFromGit: async (url: string) => {
        const res = await fetch("/api/config/skills-git", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
        })
        if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            throw new Error(body.error || `${res.status} ${res.statusText}`)
        }
        return res.json() as Promise<{ name: string }>
    },
}

// ── Prompts ──

export const prompts = {
    listAgents: () => json<PromptFile[]>("/api/config/prompts?type=agent"),
    listSubagents: () => json<PromptFile[]>("/api/config/prompts?type=subagent"),
    set: (prompt: PromptFile) => post("/api/config/prompts", prompt),
    remove: (name: string) => del("/api/config/prompts", { name }),
    /** 只改 meta.model，不动 content — 当前模型快速切换 */
    setModel: (name: string, model?: string) => post("/api/config/prompt-model", { name, model }),
}

// ── Tools ──

export const tools = {
    list: () => json<ToolEntry[]>("/api/config/tools"),
}

// ── Payloads（共享 payload 库）──

export const payloads = {
    list: () => json<PayloadEntry[]>("/api/config/payloads"),
    upload: async (file: File) => {
        const form = new FormData()
        form.append("file", file)
        const res = await fetch("/api/config/payloads", { method: "POST", body: form })
        if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            throw new Error(body.error || `${res.status} ${res.statusText}`)
        }
        return res.json() as Promise<{ name: string }>
    },
    remove: (name: string) => del("/api/config/payloads", { name }),
    downloadUrl: (name: string) => `/api/config/payloads/${encodeURIComponent(name)}/content`,
}

// ── MCP Servers ──

export const mcpServers = {
    list: () => json<McpServerItem[]>("/api/config/mcp"),
    add: (name: string, server: McpServerEntry) => post("/api/config/mcp", { name, server }),
    remove: (name: string) => del("/api/config/mcp", { name }),
    update: (name: string, server: Partial<McpServerEntry>, newName?: string) => patch("/api/config/mcp", { name, server, newName }),
    probe: (name?: string) =>
        json<ProbeResult | ProbeResult[]>("/api/config/mcp-probe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name }),
        }),
    probeDraft: (name: string, server: McpServerEntry) =>
        json<ProbeResult>("/api/config/mcp-probe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, server }),
        }),
}

// ── MCP Settings ──

export const mcpSettings = {
    get: () => json<McpSettings>("/api/config/mcp-settings"),
    set: (settings: McpSettings) => post("/api/config/mcp-settings", settings),
}

export const hostSettings = {
    get: () => json<HostSettings>("/api/config/host-settings"),
    set: (settings: Partial<HostSettings>) =>
        json<HostSettings>("/api/config/host-settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(settings),
        }),
}

export const hostPlannerPrompt = {
    get: () => json<PromptFile>("/api/config/host-planner-prompt"),
    set: (content: string, model?: string) =>
        json<PromptFile>("/api/config/host-planner-prompt", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content, model }),
        }),
}

// ── Tunnel (一键内网穿透) ──

export type TunnelState = "idle" | "running" | "starting" | "stopping"

export interface TunnelStatus {
    state: TunnelState
    url?: string
    user?: string
    password?: string
    proxyPort?: number
    subdomain?: string
    error?: string
    target?: { host: string; port: number }
}

export const tunnel = {
    status: () => json<TunnelStatus>("/api/tunnel/status"),
    start: (input: { subdomain?: string; token?: string; proxyPort?: number }) =>
        json<TunnelStatus>("/api/tunnel/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
        }),
    stop: () =>
        json<TunnelStatus>("/api/tunnel/stop", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
        }),
}

export interface ChallengeDetails {
    challenge: ChallengeInfoRecord
    memory: MemoryEntry[]
    ideas: IdeaRecord[]
    attempts: ChallengeAttemptLogRecord[]
    submissions: ChallengeSubmissionLogRecord[]
    stats: ChallengeStatsRecord
    solver_stats: SolverStatsRecord[]
    solvers: SolverInstance[]
}

export const challenges = {
    list: () => json<ChallengeInfoRecord[]>("/api/challenges"),
    create: (challenge: ChallengeInfoRecord | Omit<ChallengeInfoRecord, "updated_at" | "source">) =>
        json<ChallengeInfoRecord>("/api/challenges", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(challenge),
        }),
    get: (id: string) => json<ChallengeDetails>(`/api/challenges/${encodeURIComponent(id)}`),
    attackTimeline: (id: string) => json<AttackTimelineSnapshot>(`/api/challenges/${encodeURIComponent(id)}/attack-timeline`),
    exportSolverSessions: (id: string) => download(`/api/challenges/${encodeURIComponent(id)}/solver-sessions.zip`),
    startSolver: (id: string, promptName: string) =>
        json<SolverInstance>(`/api/challenges/${encodeURIComponent(id)}/solvers`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ promptName }),
        }),
    addMemory: (id: string, input: { kind: MemoryEntry["kind"]; content: string; refs?: string[]; source?: string }) =>
        json<MemoryEntry>(`/api/challenges/${encodeURIComponent(id)}/memory`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
        }),
    updateMemory: (
        id: string,
        entryId: string,
        patch: { kind?: MemoryEntry["kind"]; content?: string; refs?: string[]; source?: string },
    ) =>
        json<MemoryEntry>(`/api/challenges/${encodeURIComponent(id)}/memory/${encodeURIComponent(entryId)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
        }),
    deleteMemory: (id: string, entryId: string) =>
        json<MemoryEntry>(`/api/challenges/${encodeURIComponent(id)}/memory/${encodeURIComponent(entryId)}`, {
            method: "DELETE",
        }),
    addIdea: (id: string, input: { content: string; status?: IdeaRecord["status"]; result?: string }) =>
        json<AddIdeaResult>(`/api/challenges/${encodeURIComponent(id)}/ideas`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
        }),
    updateIdea: (
        id: string,
        ideaId: string,
        patch: { content?: string; status?: IdeaRecord["status"]; result?: string },
    ) =>
        json<IdeaRecord>(`/api/challenges/${encodeURIComponent(id)}/ideas/${encodeURIComponent(ideaId)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
        }),
    deleteIdea: (id: string, ideaId: string) =>
        json<IdeaRecord>(`/api/challenges/${encodeURIComponent(id)}/ideas/${encodeURIComponent(ideaId)}`, {
            method: "DELETE",
        }),
    statsOverview: () => json<ChallengeStatsOverview>("/api/challenges/stats-overview"),
}

// ── Built-in Reference ──

export const builtIn = {
    providers: () => json<BuiltInProvider[]>("/api/config/built-in/providers"),
    protocols: () => json<string[]>("/api/config/built-in/protocols"),
    models: (provider: string) => json<Model<Api>[]>(`/api/config/built-in/models/${encodeURIComponent(provider)}`),
    lookupModel: (api: string, modelId: string) =>
        json<Model<Api> | null>(`/api/config/built-in/model-lookup?api=${encodeURIComponent(api)}&modelId=${encodeURIComponent(modelId)}`),
    discoverModels: (provider: string) => json<Array<{ id: string; name: string }>>(`/api/config/discover-models/${encodeURIComponent(provider)}`),
}

// ── Runtime (Container Management) ──

export interface RuntimeStatus {
    docker: boolean
    solvers: number
    initializing?: boolean
    initError?: string | null
}

export const runtime = {
    status: () => json<RuntimeStatus>("/api/runtime/status"),
    list: () => json<SolverInstance[]>("/api/runtime/solvers"),
    start: (promptName: string, task: string) =>
        json<SolverInstance>("/api/runtime/solvers", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ promptName, task }),
        }),
    get: (id: string) => json<RuntimeSolverDetails>(`/api/runtime/solvers/${id}`),
    stop: (id: string) => json<{ ok: boolean }>(`/api/runtime/solvers/${id}`, { method: "DELETE" }),
    send: (id: string, message: Record<string, unknown>) => post(`/api/runtime/solvers/${id}/message`, message),
    startupLog: (id: string) => json<{ lines: string[]; exists: boolean; count: number }>(`/api/runtime/solvers/${encodeURIComponent(id)}/startup-log`),
    cleanupStopped: () => json<CleanupStoppedResult>("/api/runtime/cleanup-stopped", { method: "DELETE" }),
    /** Preview of stopped tch-solver-* containers + Docker disk usage (for the cleanup dialog). */
    orphans: () => json<{ orphans: OrphanContainerInfo[]; disk: DockerDiskInfo }>("/api/runtime/orphans"),
    /** Prune dangling/unused Docker build cache. */
    pruneBuildCache: () => json<{ ok: boolean; reclaimableBefore?: string; error?: string }>("/api/runtime/prune-build-cache", { method: "POST" }),
}

// ── Reports ──

export interface SolverReportSummary {
    solverId: string
    name: string
    promptName: string
    challengeId: string | null
    status: string
    createdAt: number
    error: string | null
    bestFinding: {
        name: string
        type: string
        severity: string
        confidence: string
        exploitCommand: string
        toolName: string
        responseSnippet: string
        description: string
        endpoint?: string
        timestamp: number
    } | null
    findingsCount: number
    objectivesAchieved: string[]
    recentActivity: string | null
    keyOutputs: string[]
}

export interface SolverReportDetail {
    solverId: string
    found: boolean
    reason?: string
    task?: string
    promptName?: string
    modelName?: string | null
    createdAt?: number
    messageCount?: number
    status?: string
    error?: string | null
    /** 完整漏洞证据（包含未验证的） */
    vulnEvidence: Array<{
        name: string
        type: string
        severity: string
        confidence: string
        exploitCommand: string
        toolName: string
        responseSnippet: string
        description: string
        endpoint?: string
        timestamp: number
    }>
    /** 全部 Assistant 分析发现 */
    assistantFindings: Array<{ content: string; severity: string }>
    /** 全部工具调用摘要 */
    toolCalls: Array<{ toolName: string; callCount: number; examples: Array<{ input: string; outputSnippet: string }> }>
    /** 关键输出 */
    keyOutputs: string[]
    /** 进度报告 */
    progress: {
        totalRounds: number
        totalFindings: number
        objectivesAchieved: string[]
        directionsTried: Array<{ name: string; status: string; rounds: number }>
        keyFindings: string[]
        abandoned: boolean
        abandonedReason?: string
        duration: number
    } | null
}

export const reports = {
    solvers: () => json<SolverReportSummary[]>("/api/reports/solvers"),
    detail: (id: string) => json<SolverReportDetail>(`/api/reports/solvers/${encodeURIComponent(id)}`),
}
