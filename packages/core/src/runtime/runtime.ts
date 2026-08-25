import Dockerode from "dockerode"
import { basename, dirname, resolve } from "node:path"
import { appendFile, cp, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import type {
    ArchiveDeleteResult,
    ArchivedSolverEntry,
    ContainerConfig,
    HostBridgeHandler,
    RuntimeMessageThread,
    RuntimeSolverDetails,
    SolverEventHandler,
    SolverInstance,
    OrphanContainerInfo,
    DockerDiskInfo,
    CleanupStoppedResult,
    RuntimeConcurrencyStatus,
} from "./types"
import { ARCHIVE_SOLVERS_DIR, SOLVERS_DIR, archiveDir, solverDir, solverSessionDir, solverStartupPath, solverWorkspaceDir } from "./types"
import { ConfigManager, DEFAULT_CONFIG_DIR, PAYLOADS_DIR } from "../config/index"
import { CHALLENGE_ENV_CHALLENGE_ID } from "../challenge/env"
import type { AgentSessionEvent } from "@mariozechner/pi-coding-agent"
import type { Message } from "@mariozechner/pi-ai"
import type { HostBridgeRequestEvent } from "../challenge/host-bridge-types"
import type { RpcCommand, SolverInitPayload } from "../solver/rpc/rpc-types"
import type { Subprocess } from "bun"
import {
    DOCKERFILE_HASH_LABEL,
    RUNTIME_IMAGE_ARCH,
    ensureSolverBinary,
    getAgentEndError,
    getAssistantError,
    getStableSolverCreatedAt,
    hashDockerfileContent,
    pathExists,
    readMessagesFromSessionDir,
    readStartup,
    resolveDockerfilePath,
    resolveSolverInjection,
} from "./helpers"
import { persistQueuedLaunch, clearQueuedLaunch, listQueuedLaunches } from "./queued-launch-store"
const SOLVER_NAME_PREFIX = "tch-solver"

// ── Container health watchdog ──
//
// Design constraints:
//   - Containers may not read stdin during heavy LLM inference → ping/pong
//     is a SECONDARY check, not the primary one.
//   - The primary health signal is stdout read activity: as long as the
//     container produces output (agent events, tool results, etc.), it's alive.
//   - Process death (exitCode !== null) is always a hard failure.
//   - A grace period after launch prevents false-positive kills during the
//     container's initial compilation / first-prompt phase.
//   - Restart attempts are tracked by containerLabel (logical solver identity),
//     NOT by solverId (which changes on every restart), to prevent infinite loops.

/** Don't start health checks until this many ms after launch */
const HEARTBEAT_GRACE_PERIOD_MS = 90_000
/** Interval between health checks (process liveness + stdout activity + ping) */
const HEALTH_CHECK_INTERVAL_MS = 15_000
/** If no stdout data received in this window AND no pong, consider hung.
 *  Increased from 120s to 3600s (1 hour) to allow long-running tasks to complete
 *  without being killed prematurely. */
const READ_STALL_TIMEOUT_MS = 3_600_000
/** Minimum time between auto-restarts for the same logical solver */
const RESTART_COOLDOWN_MS = 120_000
/** Maximum total auto-restarts for a single logical solver (ever).
 *  Set to 0 to disable auto-restart entirely — tasks run until natural completion. */
const MAX_AUTO_RESTART_ATTEMPTS = 0

/** Sanitize a target name into a valid Docker container name label.
 *  Only [a-zA-Z0-9_.-] allowed, max 40 chars. */
function sanitizeContainerLabel(raw?: string): string {
    if (!raw?.trim()) return ""
    let s = raw.trim().toLowerCase()
    // Replace common separators with hyphens
    s = s.replace(/[:\/@\\?&=+%# ]+/g, "-")
    // Keep only valid Docker container name chars
    s = s.replace(/[^a-zA-Z0-9_.-]/g, "")
    // Collapse multiple hyphens/underscores/dots
    s = s.replace(/[-_.]{2,}/g, "-")
    // Strip leading/trailing non-alphanumeric
    s = s.replace(/^[-_.]+/, "").replace(/[-_.]+$/, "")
    // Truncate
    if (s.length > 40) s = s.slice(0, 40)
    return s || "target"
}
const DOCKER_PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"] as const

/** Read the max concurrent solver launches from TCH_MAX_SOLVERS, coerced to [1,200].
 *  Default 8. Caps how many docker attach pipes + stdout readers + heartbeat
 *  timers run at once; excess launches queue FIFO (see acquireLaunchSlot). */
function readMaxConcurrentLaunches(): number {
    const raw = process.env.TCH_MAX_SOLVERS
    if (raw && /^\d+$/.test(raw)) {
        const n = parseInt(raw, 10)
        if (n >= 1) return Math.min(n, 200)
    }
    return 8
}

/** Parse the trailing solverId segment from a "tch-solver-{label-}?{id}" container name.
 *  Returns the 8-hex id when the last `-` segment matches /^[0-9a-f]{8}$/, else "" (malformed). */
function parseSolverIdFromName(containerName: string): string {
    const prefix = `${SOLVER_NAME_PREFIX}-`
    if (!containerName.startsWith(prefix)) return ""
    const rest = containerName.slice(prefix.length)
    const parts = rest.split("-")
    const last = parts[parts.length - 1] ?? ""
    return /^[0-9a-f]{8}$/.test(last) ? last : ""
}

export { getAgentEndError, hashDockerfileContent } from "./helpers"

function isHostBridgeRequestEvent(value: unknown): value is HostBridgeRequestEvent {
    if (!value || typeof value !== "object") return false
    const event = value as { type?: unknown; request_id?: unknown; action?: unknown }
    return event.type === "host_bridge_request" && typeof event.request_id === "string" && typeof event.action === "string"
}

function getMessageTimestamp(message: { timestamp?: unknown }): number | undefined {
    return typeof message.timestamp === "number" ? message.timestamp : undefined
}

function normalizeToolResultContent(payload: unknown): Array<{ type: "text"; text: string } | Record<string, unknown>> {
    if (payload && typeof payload === "object" && "content" in payload) {
        const content = (payload as { content?: unknown }).content
        if (Array.isArray(content)) {
            return content.filter((item): item is { type: "text"; text: string } | Record<string, unknown> => !!item && typeof item === "object")
        }
    }

    if (typeof payload === "string" && payload.trim()) {
        return [{ type: "text", text: payload }]
    }

    if (payload == null) return []

    try {
        return [{ type: "text", text: JSON.stringify(payload, null, 2) }]
    } catch {
        return [{ type: "text", text: String(payload) }]
    }
}

function buildRuntimeToolResultMessage(event: AgentSessionEvent): Message | undefined {
    if (event.type !== "tool_execution_end") return
    if (!event.toolCallId || !event.toolName) return

    const payload = event.result
    const message = {
        role: "toolResult",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        content: normalizeToolResultContent(payload),
        isError: event.isError === true,
        timestamp: "timestamp" in event && typeof event.timestamp === "number" ? event.timestamp : Date.now(),
    } as Message & { details?: unknown }

    if (payload && typeof payload === "object" && "details" in payload) {
        message.details = (payload as { details?: unknown }).details
    }

    return message
}

function upsertToolResultMessage(messages: Message[], nextMessage: Message): Message[] {
    const toolCallId = "toolCallId" in nextMessage && typeof nextMessage.toolCallId === "string" ? nextMessage.toolCallId : ""
    if (!toolCallId) return [...messages, nextMessage]

    const index = messages.findIndex(
        (message) => message.role === "toolResult" && "toolCallId" in message && typeof message.toolCallId === "string" && message.toolCallId === toolCallId,
    )
    if (index < 0) return [...messages, nextMessage]

    const merged = [...messages]
    merged[index] = {
        ...merged[index],
        ...nextMessage,
    }
    return merged
}

function mergeMainThreadMessages(baseMessages: Message[], liveMessages: Message[]): Message[] {
    if (liveMessages.length === 0) return baseMessages

    let merged = [...baseMessages]
    for (const liveMessage of liveMessages) {
        merged = upsertToolResultMessage(merged, liveMessage)
    }

    return merged
        .map((message, index) => ({ message, index }))
        .sort((left, right) => {
            const leftTs = getMessageTimestamp(left.message)
            const rightTs = getMessageTimestamp(right.message)
            if (leftTs === undefined && rightTs === undefined) return left.index - right.index
            if (leftTs === undefined) return 1
            if (rightTs === undefined) return -1
            if (leftTs === rightTs) return left.index - right.index
            return leftTs - rightTs
        })
        .map((item) => item.message)
}

function getTextContent(content: unknown): string {
    if (typeof content === "string") return content.trim()
    if (!Array.isArray(content)) return ""
    return content
        .filter((item): item is { type: string; text?: string } => !!item && typeof item === "object" && "type" in item)
        .filter((item) => item.type === "text" && typeof item.text === "string")
        .map((item) => item.text)
        .join("\n")
        .trim()
}

function getObserverReasonLabel(message: { role?: unknown; content?: unknown }, index: number): string {
    if (message.role !== "user") return `Observer #${index + 1}`
    const text = getTextContent(message.content)
    const reason = text.match(/本次触发原因:\s*([^\n]+)/)?.[1]?.trim()
    return reason ? `Observer ${reason}` : `Observer #${index + 1}`
}

function splitObserverThreads(
    solverId: string,
    session: { sessionId?: string; createdAt?: number; messages: Array<{ role?: unknown; timestamp?: unknown; content?: unknown }> },
    messageLimit?: number,
): RuntimeMessageThread[] {
    const groups: Array<Array<{ role?: unknown; timestamp?: unknown; content?: unknown }>> = []
    let current: Array<{ role?: unknown; timestamp?: unknown; content?: unknown }> = []

    for (const message of session.messages) {
        if (message.role === "user" && current.length > 0) {
            groups.push(current)
            current = [message]
            continue
        }
        current.push(message)
    }

    if (current.length > 0) {
        groups.push(current)
    }

    // Track total observer messages before any slicing
    const totalCount = session.messages.length

    return groups.map((messages, index) => {
        const firstMessage = messages[0]
        // Estimate this group's fraction of the total count
        const groupCount = messages.length
        return {
            id: `${solverId}:observer:${index + 1}`,
            solverId,
            kind: "observer",
            label: getObserverReasonLabel(firstMessage ?? {}, index),
            promptName: "observer",
            sessionId: session.sessionId,
            createdAt: getMessageTimestamp(firstMessage ?? {}) ?? session.createdAt,
            messages: messages as RuntimeMessageThread["messages"],
            messageCount: messageLimit ? totalCount : undefined,
        }
    })
}

function readDockerBuildProxyArgs(): string[] {
    const args: string[] = []
    for (const key of DOCKER_PROXY_ENV_KEYS) {
        const value = process.env[key]?.trim()
        if (!value) continue
        args.push("--build-arg", `${key}=${value}`)
    }
    return args
}

function formatError(error: unknown): string {
    return error instanceof Error ? error.stack || error.message : String(error)
}

// ── Docker binary detection ──

let _dockerBin: string | null = null

function getDockerBin(): string { return _dockerBin ?? "docker" }

/** Spawn a command with a hard timeout. Kills the process if it exceeds the limit. */
async function spawnWithTimeout(binary: string, args: string[], timeoutMs: number): Promise<{ stdout: string; code: number } | "timeout" | "error"> {
    let proc: Subprocess<"pipe", "pipe", "ignore"> | null = null
    try {
        proc = Bun.spawn([binary, ...args], { stdout: "pipe", stderr: "ignore" })
    } catch {
        return "error"
    }
    try {
        const result = await Promise.race([
            (async () => {
                const stdout = await new Response(proc!.stdout).text()
                const code = await proc!.exited
                return { stdout: stdout.trim(), code }
            })(),
            new Promise<"timeout">(r => setTimeout(() => r("timeout"), timeoutMs)),
        ])
        if (result === "timeout") {
            try { proc.kill("SIGKILL") } catch {}
            return "timeout"
        }
        return result
    } catch {
        try { proc.kill("SIGKILL") } catch {}
        return "error"
    }
}

/**
 * Detect the working docker binary.
 * Two-step: 1) can we run the binary? 2) is the daemon reachable?
 * Total budget: ~8s. Caches result. Never hangs.
 */
async function detectDockerBin(): Promise<{ bin: string; ok: boolean; error?: string }> {
    for (const bin of ["docker", "docker.exe"]) {
        // Step 1: binary check — `docker version` is fast, daemon-down returns in <1s
        const vResult = await spawnWithTimeout(bin, ["version"], 5000)
        if (vResult === "timeout") {
            console.warn(`[runtime] ${bin} version timed out — binary may hang`)
            continue
        }
        if (vResult === "error" || vResult.code !== 0) {
            continue // binary not found or broken
        }

        // Step 2: daemon check — `docker ps` verifies daemon is responsive
        const psResult = await spawnWithTimeout(bin, ["ps"], 5000)
        if (psResult === "timeout") {
            console.warn(`[runtime] ${bin} binary works but daemon is not responding (ps timed out)`)
            _dockerBin = bin
            return { bin, ok: false, error: "Docker daemon not responding — start Docker Desktop" }
        }
        if (psResult === "error") {
            _dockerBin = bin
            return { bin, ok: false, error: "Docker daemon unreachable" }
        }
        if (psResult.code !== 0) {
            _dockerBin = bin
            return { bin, ok: false, error: `Docker daemon returned exit code ${psResult.code}` }
        }

        // Both checks passed!
        console.log(`[runtime] docker detected: ${bin} (daemon reachable)`)
        _dockerBin = bin
        return { bin, ok: true }
    }

    _dockerBin = "docker"
    return { bin: "docker", ok: false, error: "Neither 'docker' nor 'docker.exe' found on PATH" }
}

/**
 * Dockerode connection options.
 * Default: undefined (Dockerode uses /var/run/docker.sock — correct for WSL + Docker Desktop).
 * If DOCKER_HOST is set, Dockerode parses it automatically via its default resolver.
 *
 * C-01 修复：原函数体两条分支都 return undefined（恒为 no-op），属空逻辑死码。
 * 删除该包装函数，构造处直接传 undefined；调用点减少一层误导性间接。
 */
function solverStartupLogPath(solverId: string): string {
    return resolve(solverDir(solverId), "startup.log")
}

const SOLVER_IMAGE = "tch-agent:latest"

/**
 * Delete solver directories that may contain root-owned files.
 *
 * Docker bind-mounts create files owned by the container's root user (UID 0).
 * Neither Node's fs.rm nor the host's rm -rf can delete them.
 *
 * We spawn a throwaway container using the project's OWN image (tch-agent:latest,
 * guaranteed to exist) with --entrypoint rm.  It mounts SOLVERS_DIR and deletes
 * the target subdirectories as root.  No external image pull needed.
 */
async function removeSolverDirs(dirs: string[]): Promise<string[]> {
    if (dirs.length === 0) return []
    const errors: string[] = []

    // Try direct fs.rm first — works for files owned by current user
    const remaining: string[] = []
    for (const dir of dirs) {
        try {
            await rm(dir, { recursive: true, force: true })
        } catch (err: any) {
            if (err?.code === "EACCES" || err?.code === "EPERM") {
                remaining.push(dir)
            } else if (err?.code === "ENOENT") {
                // already gone
            } else {
                errors.push(`${dir}: ${err.message}`)
            }
        }
    }

    if (remaining.length === 0) return errors

    // Bulk-delete remaining root-owned directories via a helper container.
    // Mount SOLVERS_DIR → /solvers and let the container (running as root) rm them.
    const bin = getDockerBin()
    const relativePaths = remaining.map(d => d.replace(SOLVERS_DIR + "/", "")).filter(Boolean)
    const safe = relativePaths.filter(p => !p.includes("..") && !p.startsWith("/"))
    const targets = safe.map(p => `/solvers/${p}`)

    const proc = Bun.spawn(
        [bin, "run", "--rm", "--entrypoint", "rm", "-v", `${SOLVERS_DIR}:/solvers:rw`, SOLVER_IMAGE, "-rf", ...targets],
        { stdout: "ignore", stderr: "pipe" },
    )
    const exitCode = await proc.exited
    if (exitCode !== 0) {
        const stderr = await new Response(proc.stderr).text()
        errors.push(`Docker cleanup failed (exit ${exitCode}): ${stderr}`)
    }
    return errors
}

async function removeSolverDir(dir: string): Promise<void> {
    const errs = await removeSolverDirs([dir])
    if (errs.length > 0) throw new Error(errs[0])
}

/** Bulk-delete archived solver dirs. Mirrors removeSolverDirs but mounts
 *  ARCHIVE_SOLVERS_DIR (not SOLVERS_DIR) so the Docker-root fallback can rm
 *  root-owned files written by containers. Direct fs.rm is tried first (fast
 *  path for user-owned files); failures with EACCES/EPERM fall through to a
 *  helper container running `rm -rf` as root. Returns per-dir errors. */
async function removeArchiveDirs(dirs: string[]): Promise<string[]> {
    if (dirs.length === 0) return []
    const errors: string[] = []

    const remaining: string[] = []
    for (const dir of dirs) {
        try {
            await rm(dir, { recursive: true, force: true })
        } catch (err: any) {
            if (err?.code === "EACCES" || err?.code === "EPERM") {
                remaining.push(dir)
            } else if (err?.code === "ENOENT") {
                // already gone
            } else {
                errors.push(`${dir}: ${err.message}`)
            }
        }
    }

    if (remaining.length === 0) return errors

    const bin = getDockerBin()
    const relativePaths = remaining.map(d => d.replace(ARCHIVE_SOLVERS_DIR + "/", "")).filter(Boolean)
    const safe = relativePaths.filter(p => !p.includes("..") && !p.startsWith("/"))
    const targets = safe.map(p => `/archives/${p}`)

    const proc = Bun.spawn(
        [bin, "run", "--rm", "--entrypoint", "rm", "-v", `${ARCHIVE_SOLVERS_DIR}:/archives:rw`, SOLVER_IMAGE, "-rf", ...targets],
        { stdout: "ignore", stderr: "pipe" },
    )
    const exitCode = await proc.exited
    if (exitCode !== 0) {
        const stderr = await new Response(proc.stderr).text()
        errors.push(`Docker archive cleanup failed (exit ${exitCode}): ${stderr}`)
    }
    return errors
}

/** Module-level cache for computeArchiveSizes: key = `<entryId>@<mtimeMs>` →
 *  bytes. Archive dirs are append-only at archive time and never mutated
 *  after, so mtime is a stable correctness guard across list refreshes. */
const archiveSizeCache = new Map<string, number>()

/** Single-line regex test for a bare 8-hex solverId (no stamp). */
const ARCHIVE_ENTRY_ID_RE = /^([0-9a-f]{8})(-\d{4}-[0-9T:-]+Z)?$/

/** Recursively sum file sizes via readdir+stat (no shell `du` — that hangs on
 *  the WSL 9p mount for 2+ minutes per dir). Returns 0 on unreadable paths. */
async function walkDirSize(dirPath: string): Promise<number> {
    let size = 0
    let entries: import("node:fs").Dirent[]
    try {
        entries = await readdir(dirPath, { withFileTypes: true })
    } catch {
        return 0
    }
    for (const entry of entries) {
        const full = resolve(dirPath, entry.name)
        try {
            if (entry.isDirectory()) {
                size += await walkDirSize(full)
            } else if (entry.isFile()) {
                size += (await stat(full)).size
            }
        } catch { /* skip unreadable entry */ }
    }
    return size
}

/** Describe a single archive dir name → ArchivedSolverEntry. Reads startup.json
 *  then init-payload.json for metadata, resolves createdAt by fallback chain,
 *  and extracts a target from the task text. Never throws — malformed/empty
 *  dirs yield metaSource "none" entries (still listed & deletable). */
async function describeArchive(entryId: string): Promise<ArchivedSolverEntry> {
    const dir = archiveDir(entryId)
    const m = entryId.match(/^([0-9a-f]{8})(-\d{4}-[0-9T:-]+Z)?$/)
    const solverId = m?.[1] ?? entryId
    const isDuplicate = !!(m && m[2])

    let dirMtime = 0
    try {
        dirMtime = (await stat(dir)).mtimeMs
    } catch { /* dir vanished */ }

    const startup: any = await readStartup(resolve(dir, "startup.json"))
    const init = (startup && typeof startup === "object" && "init" in startup)
        ? (startup as any).init
        : undefined
    const initObj = init && typeof init === "object" ? init : undefined

    let promptName = ""
    let task = ""
    let containerLabel: string | undefined
    let createdAt: number | undefined
    let metaSource: "startup" | "init-payload" | "none" = "none"

    if (startup && typeof startup === "object") {
        metaSource = "startup"
    }

    if (metaSource === "startup") {
        if (typeof startup.createdAt === "number" && Number.isFinite(startup.createdAt)) createdAt = startup.createdAt
        const p = initObj?.promptName
        const t = initObj?.task
        const c = initObj?.containerLabel
        if (typeof p === "string") promptName = p
        if (typeof t === "string") task = t
        if (typeof c === "string") containerLabel = c
    }

    if (metaSource === "none") {
        try {
            const initPayload: any = await Bun.file(resolve(dir, "init-payload.json")).json()
            if (initPayload && typeof initPayload === "object") {
                metaSource = "init-payload"
                const p = initPayload.promptName
                const t = initPayload.task
                const c = initPayload.containerLabel
                if (typeof p === "string") promptName = p
                if (typeof t === "string") task = t
                if (typeof c === "string") containerLabel = c
            }
        } catch { /* not init-payload.json */ }
    }

    if (createdAt === undefined) createdAt = await parseSessionCreatedAt(dir, dirMtime)

    const cleanedTask = task.replace(/\s+/g, " ").slice(0, 160)
    return {
        entryId,
        solverId,
        isDuplicate,
        promptName,
        task: cleanedTask,
        target: extractTarget(task),
        createdAt,
        dirMtime,
        sizeBytes: 0,
        containerLabel,
        metaSource,
    }
}

/** Resolve createdAt ms from the first session/*.jsonl filename's ISO prefix,
 *  falling back to dir mtime. */
async function parseSessionCreatedAt(dir: string, fallback: number): Promise<number> {
    try {
        const files = await readdir(resolve(dir, "session")).catch(() => [] as string[])
        for (const f of files) {
            if (!f.endsWith(".jsonl")) continue
            const m = f.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})/)
            if (m) {
                const ms = Date.parse(m[1].replace(/-(\d{2}-\d{2}-)/, "T$1"))
                if (Number.isFinite(ms)) return ms
            }
        }
    } catch { /* no session dir */ }
    return fallback
}

/** Extract a display target from task text: 目标[:：] value, then a URL, then an IP. */
function extractTarget(task: string): string | undefined {
    if (!task) return undefined
    const m = task.match(/目标[:：]\s*(\S+)/)
        || task.match(/(https?:\/\/[^\s，。；、,.]+)/i)
        || task.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})[^\s，。；、]*/)
    if (!m) return undefined
    return (m[1] ?? m[0]).replace(/[，。；、,.]+$/, "").slice(0, 80)
}

export class RuntimeManager {
    private docker: Dockerode
    private config: ContainerConfig
    private solvers = new Map<string, SolverInstance>()
    private procs = new Map<string, Subprocess<"pipe", "pipe", "pipe">>()
    private solverEnvs = new Map<string, Record<string, string>>()
    private liveMainThreadMessages = new Map<string, Message[]>()
    private hostBridgeHandlers: HostBridgeHandler[]
    private hostConfig: ConfigManager
    private ready: Promise<void>
    // ── Per-solver proxy state ──
    private solverProxyState = new Map<string, { currentIP: string | null; previousIP: string | null; ipHistory: string[]; host: string; port: number }>()
    // ── Hook to enrich solver env vars (set by server.ts for proxy injection) ──
    private solverEnvHooks: Array<(env: Record<string, string>) => Record<string, string>> = []

    /** Register a hook that enriches solver env vars for every launch. */
    onSolverEnv(hook: (env: Record<string, string>) => Record<string, string>) {
        this.solverEnvHooks.push(hook)
    }
    private eventHandlers: SolverEventHandler[] = []
    private logSubscribers: Array<(solverId: string, line: string) => void> = []

    /** Subscribe to real-time solver log lines (startup.log + diagnostic events) */
    onSolverLog(handler: (solverId: string, line: string) => void) {
        this.logSubscribers.push(handler)
    }

    private broadcastSolverLog(solverId: string, line: string) {
        for (const h of this.logSubscribers) {
            try { h(solverId, line) } catch { /* ignore */ }
        }
    }

    // ── Health watchdog state ──
    /** Timestamp of last pong response, keyed by solverId */
    private lastPongTimestamps = new Map<string, number>()
    /** Timestamp of last stdout read activity, keyed by solverId */
    private lastReadTimestamps = new Map<string, number>()
    /** Active health-check intervals, keyed by solverId */
    private heartbeatTimers = new Map<string, ReturnType<typeof setInterval>>()
    /** Grace-period end timestamp, keyed by solverId */
    private gracePeriodUntil = new Map<string, number>()
    /** Number of auto-restarts, keyed by containerLabel (logical solver identity) */
    private restartAttemptsByLabel = new Map<string, number>()
    /** Timestamp of last auto-restart, keyed by containerLabel */
    private lastRestartTimestamps = new Map<string, number>()
    /** Callback to request a solver restart from the UI layer */
    private onSolverHung: ((solverId: string, reason: string) => void) | null = null
    /** Whether Dockerode is usable — if false, all image ops go through CLI */
    private dockerodeOk = true

    // ── Concurrency control ──
    // Caps how many solvers are *running at once* (running + idle + stale all
    // occupy a slot). Excess launches sit FIFO in runningQueue until a slot frees.
    // Global cap is hot-tunable (setConcurrency) and persistable via
    // HostRuntimeSettings.maxRunningSolvers; per-label quotas override the global
    // budget per containerLabel when set. Default from TCH_MAX_SOLVERS, [1,200], 8.
    private maxRunning: number
    private runningCount = 0
    private runningQueue: Array<() => void> = []
    private labelLimits = new Map<string, number>()
    private labelActive = new Map<string, number>()
    private labelQueues = new Map<string, Array<() => void>>()
    private perSolverConcurrency = new Map<string, number>()
    private stallPolicy: "never_suspend" | "restart" = "never_suspend"
    /** Per-solver stdout-silence threshold (ms); 0 → built-in READ_STALL_TIMEOUT_MS */
    private stallThresholdMsOverride = 0
    /** solverId → label it holds a running slot under. Absent ⇒ slot not held
     *  (idle / queued / terminal). The single source of truth for slot ownership,
     *  making release idempotent by id (no double-release, no reliance on status). */
    private slotHeld = new Map<string, string>()
    /** Callbacks fired whenever running/queue/idle/slot state changes, so the
     *  server can push a fresh snapshot without waiting for an agent event. */
    private concurrencyChangedCbs: Array<() => void> = []
    private onConcurrencyChanged: (() => void) | null = null
    /** Re-entrancy guard for rehydrateQueuedLaunches (per-process; the method is
     *  fire-and-forget from reconnect, so two reconnects must not double-pump). */
    private rehydrateInFlight = false

    constructor(config: ConfigManager, hostBridgeHandlers: HostBridgeHandler[]) {
        // C-01: 直接用 Dockerode 默认解析（/var/run/docker.sock 或 DOCKER_HOST 环境变量）。
        this.docker = new Dockerode()
        this.config = {
            image: "tch-agent:latest",
            binds: [`${DEFAULT_CONFIG_DIR}:/root/.tch-agent/config:ro`],
        }
        this.hostConfig = config
        this.hostBridgeHandlers = hostBridgeHandlers
        this.maxRunning = readMaxConcurrentLaunches()
        this.ready = this.reloadFromConfig()
    }

    private async ensureReady(): Promise<void> {
        await this.ready
    }

    async reloadFromConfig(): Promise<void> {
        const hostSettings = await this.hostConfig.getHostSettings()
        this.config = { ...this.config, ...hostSettings.runtime }
        // Adopt persisted concurrency defaults (hot-tunable later via setConcurrency).
        const runtimeCfg = hostSettings.runtime
        const mr = runtimeCfg?.maxRunningSolvers
        if (typeof mr === "number" && mr >= 1) this.maxRunning = Math.min(mr, 200)
        if (runtimeCfg?.labelLimits) this.labelLimits = new Map(Object.entries(runtimeCfg.labelLimits))
        if (runtimeCfg?.perSolverConcurrency) this.perSolverConcurrency = new Map(Object.entries(runtimeCfg.perSolverConcurrency))
        if (runtimeCfg?.stallPolicy === "restart" || runtimeCfg?.stallPolicy === "never_suspend") {
            this.stallPolicy = runtimeCfg.stallPolicy
        }
        if (typeof runtimeCfg?.stallThresholdMs === "number" && runtimeCfg.stallThresholdMs >= 0) {
            this.stallThresholdMsOverride = runtimeCfg.stallThresholdMs
        }
    }

    /** Whether the Docker image and solver binary are ready. */
    private _initDone = false
    /** Whether Docker is currently reachable. */
    private _dockerAvailable = false
    /** Last error from Docker ping/image build. */
    private _dockerLastError: string | null = null
    /** Whether the Docker image is built and cached. */
    private _imageReady = false
    /** Promise that resolves when image build completes (null if not building). */
    private _imageBuildPromise: Promise<void> | null = null
    /** Progress message for ongoing image build. */
    private _imageBuildProgress: string = ""

    async init(onProgress?: (message: string) => void) {
        await this.ensureReady()

        // ── Step 1: Compile solver binary (does NOT need Docker) ──
        const execName = basename(process.execPath).toLowerCase()
        if (execName === "bun" || execName === "bun.exe") {
            onProgress?.("Compiling runtime solver binary...")
            await ensureSolverBinary()
        }

        this._initDone = true

        // ── Step 2: Detect Docker binary ──
        onProgress?.("Detecting Docker binary...")
        const detected = await detectDockerBin()
        if (!detected.ok) {
            this._dockerAvailable = false
            this._dockerLastError = detected.error ?? "Docker not detected"
            onProgress?.(`Docker not available: ${this._dockerLastError}`)
            return
        }

        // ── Step 3: Verify Docker daemon is reachable ──
        const ok = await this.ping()
        if (!ok) {
            this._dockerAvailable = false
            this._dockerLastError = "Docker daemon not reachable (docker ps failed)"
            onProgress?.("Docker daemon not available — start Docker Desktop and use 'd' (reconnect) to retry")
            return
        }
        this._dockerAvailable = true

        // ── Step 4: Kick off image build (non-blocking — runs in background) ──
        this._startImageBuild(onProgress)
    }

    /** Start building the Docker image in the background. Safe to call multiple times. */
    private _startImageBuild(onProgress?: (message: string) => void) {
        if (this._imageReady) return
        if (this._imageBuildPromise) return // already building

        this._imageBuildPromise = this._buildImage(onProgress).then(() => {
            this._imageReady = true
            this._imageBuildPromise = null
            this._imageBuildProgress = ""
            onProgress?.("Docker image ready!")
        }).catch((err) => {
            this._imageBuildPromise = null
            this._imageBuildProgress = `Build failed: ${err instanceof Error ? err.message : String(err)}`
            console.error("[runtime] image build failed:", this._imageBuildProgress)
        })
    }

    private async _buildImage(onProgress?: (message: string) => void): Promise<void> {
        this._imageBuildProgress = "Checking image..."
        onProgress?.("Checking Docker image...")

        // Check if image already exists (fast, ~1s)
        if (await this.hasImage()) {
            const arch = await this.getImageArchitecture()
            if (arch === RUNTIME_IMAGE_ARCH) {
                this._imageBuildProgress = ""
                onProgress?.("Docker image already cached")
                return
            }
            onProgress?.(`Image has wrong architecture (${arch ?? "unknown"}), rebuilding...`)
        }

        // Build the image (slow, 5-30 min on first run)
        const dockerfilePath = await resolveDockerfilePath(onProgress)
        const expectedHash = await this.getDockerfileHash(dockerfilePath)
        onProgress?.(`Building image ${this.config.image}... (may take 5-30 min on first run)`)

        const contextDir = dirname(dockerfilePath)
        const proxyArgs = readDockerBuildProxyArgs()
        const proc = Bun.spawn(
            [getDockerBin(), "buildx", "build", "--progress=plain", "--platform", "linux/amd64", "--load",
             "-t", this.config.image, "-f", dockerfilePath,
             "--label", `${DOCKERFILE_HASH_LABEL}=${expectedHash}`, ...proxyArgs, contextDir],
            { stdout: "pipe", stderr: "pipe" },
        )

        const decoder = new TextDecoder()
        const readProgress = async (stream: ReadableStream<Uint8Array> | null) => {
            if (!stream) return
            const reader = stream.getReader()
            let buffer = ""
            while (true) {
                const { done, value } = await reader.read()
                if (done) break
                buffer += decoder.decode(value)
                const lines = buffer.split("\n")
                buffer = lines.pop() ?? ""
                for (const line of lines) {
                    const text = line.trim()
                    if (text) {
                        this._imageBuildProgress = text.slice(0, 200)
                        onProgress?.(text)
                    }
                }
            }
            const tail = buffer.trim()
            if (tail) { this._imageBuildProgress = tail.slice(0, 200); onProgress?.(tail) }
        }

        await Promise.all([readProgress(proc.stdout), readProgress(proc.stderr)])
        const exitCode = await proc.exited
        if (exitCode !== 0) {
            throw new Error(`镜像构建失败 (exit ${exitCode})`)
        }

        const builtArch = await this.getImageArchitecture()
        if (builtArch !== RUNTIME_IMAGE_ARCH) {
            throw new Error(`Image architecture mismatch: ${builtArch ?? "unknown"} (expected ${RUNTIME_IMAGE_ARCH})`)
        }

        onProgress?.(`Image ${this.config.image} built successfully`)
        this._imageBuildProgress = ""
    }

    /** Is the Docker image ready? */
    get imageReady(): boolean { return this._imageReady }
    /** Current image build progress message. */
    get imageBuildProgress(): string { return this._imageBuildProgress }
    /** Is the image currently building? */
    get imageBuilding(): boolean { return this._imageBuildPromise !== null }

    /** Is Docker available for launching solver containers? */
    get dockerAvailable(): boolean { return this._dockerAvailable }

    /** Last Docker error message. */
    get dockerLastError(): string | null { return this._dockerLastError }

    /**
     * Retry Docker connection + image build. Call this when the user clicks "reconnect".
     * Returns { ok, error } for the caller to display.
     */
    async retryDocker(onProgress?: (message: string) => void): Promise<{ ok: boolean; error?: string; imageReady?: boolean; imageProgress?: string }> {
        try {
            onProgress?.("Re-detecting Docker binary...")
            const detected = await detectDockerBin()
            if (!detected.ok) {
                this._dockerAvailable = false
                this._dockerLastError = detected.error ?? "Docker not detected"
                return { ok: false, error: this._dockerLastError }
            }

            onProgress?.("Checking Docker daemon...")
            const ok = await this.ping()
            if (!ok) {
                this._dockerAvailable = false
                this._dockerLastError = "Docker daemon not reachable"
                return { ok: false, error: "Docker daemon 不可达 — 确认 Docker Desktop 正在运行" }
            }
            this._dockerAvailable = true
            this._dockerLastError = null

            // Start image build in background (non-blocking)
            this._startImageBuild(onProgress)
            return {
                ok: true,
                imageReady: this._imageReady,
                imageProgress: this._imageBuildProgress || (this._imageReady ? "ready" : "building...")
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            this._dockerAvailable = false
            this._dockerLastError = msg
            return { ok: false, error: msg }
        }
    }

    onEvent(handler: SolverEventHandler) {
        this.eventHandlers.push(handler)
    }

    /** Register an additional host-bridge handler (e.g. for proxy management). */
    registerHostBridgeHandler(handler: HostBridgeHandler) {
        this.hostBridgeHandlers.push(handler)
    }

    private emit(solverId: string, event: AgentSessionEvent) {
        const liveMessage = buildRuntimeToolResultMessage(event)
        if (liveMessage) {
            const current = this.liveMainThreadMessages.get(solverId) ?? []
            this.liveMainThreadMessages.set(solverId, upsertToolResultMessage(current, liveMessage))
        }
        for (const handler of this.eventHandlers) {
            try {
                handler(solverId, event)
            } catch {
                // ignore handler errors
            }
        }
    }

    private recordAgentEnd(solverId: string, errorMessage?: string) {
        const solver = this.solvers.get(solverId)
        if (solver) {
            if (errorMessage) solver.error = errorMessage
            else delete solver.error
        }
    }

    private clearSolverRuntimeState(solverId: string): void {
        // Release the running slot (idempotent by solverId — safe even if the
        // solver was already deleted from this.solvers or this is the second
        // call, e.g. stopSolver's explicit release + terminal cleanup). Queued
        // solvers never entered slotHeld, so this is a no-op for them.
        this.releaseSolverSlot(solverId)
        this.stopHeartbeat(solverId)
        this.procs.delete(solverId)
        this.solverEnvs.delete(solverId)
        this.liveMainThreadMessages.delete(solverId)
    }

    private async appendSolverStartupLog(solverId: string, line: string): Promise<void> {
        const text = line.trim()
        if (!text) return
        this.broadcastSolverLog(solverId, text)
        try {
            await appendFile(solverStartupLogPath(solverId), `${new Date().toISOString()} ${text}\n`)
        } catch (error) {
            console.error(`[runtime:${solverId}] failed to append startup log`, formatError(error))
        }
    }

    private normalizeSolverEnv(solverEnv?: Record<string, string>): Record<string, string> {
        if (!solverEnv) return {}
        const normalized: Record<string, string> = {}
        for (const [rawKey, rawValue] of Object.entries(solverEnv)) {
            const key = rawKey.trim()
            if (!key) continue
            if (typeof rawValue !== "string") continue
            normalized[key] = rawValue
        }
        return normalized
    }

    private getSolverEnvValue(solverId: string, key: string): string | undefined {
        const solverEnv = this.solverEnvs.get(solverId)
        if (!solverEnv) return
        const value = solverEnv[key]
        if (typeof value !== "string") return
        const text = value.trim()
        return text || undefined
    }

    private async executeHostBridgeAction(solverId: string, action: HostBridgeRequestEvent["action"], params: unknown): Promise<unknown> {
        for (const handler of this.hostBridgeHandlers) {
            const result = await handler.handle({
                solverId,
                action,
                params,
                getSolverEnvValue: (key: string) => this.getSolverEnvValue(solverId, key),
                getSolver: () => this.get(solverId),
                getSolverStartup: () => readStartup(solverStartupPath(solverId)),
                listSolvers: () => this.list(),
                sendCommand: (targetSolverId, command) => this.sendCommand(targetSolverId, command),
            })
            if (result.handled) {
                return result.data
            }
        }
        throw new Error(`unsupported host bridge action: ${action}`)
    }

    private async handleHostBridgeRequest(solverId: string, request: HostBridgeRequestEvent): Promise<void> {
        const commandId = `host-bridge-${request.request_id}`
        try {
            const data = await this.executeHostBridgeAction(solverId, request.action, request.params)
            try {
                this.sendCommand(solverId, {
                    id: commandId,
                    type: "host_bridge_response",
                    request_id: request.request_id,
                    success: true,
                    data,
                })
            } catch (sendError) {
                console.error(`[runtime:${solverId}] failed to send host bridge success response`, formatError(sendError))
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            try {
                this.sendCommand(solverId, {
                    id: commandId,
                    type: "host_bridge_response",
                    request_id: request.request_id,
                    success: false,
                    error: message,
                })
            } catch (sendError) {
                console.error(`[runtime:${solverId}] failed to send host bridge error response`, formatError(sendError))
            }
        }
    }

    /** Check if Docker daemon is accessible.
     *  First call triggers binary detection. Subsequent calls are instant. */
    async ping(): Promise<boolean> {
        // Step 1: detect docker binary (first call only, cached)
        if (!_dockerBin) {
            const detected = await detectDockerBin()
            if (!detected.ok) {
                console.warn(`[runtime] docker ping: ${detected.error}`)
                return false
            }
        }

        // Step 2: try Dockerode API (fast path)
        if (this.dockerodeOk) {
            try {
                const pingPromise = this.docker.ping()
                const timeout = new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error("timeout")), 3000),
                )
                await Promise.race([pingPromise, timeout])
                this._dockerAvailable = true
                return true
            } catch {
                this.dockerodeOk = false
            }
        }

        // Step 3: CLI fallback — re-run docker ps
        try {
            const { exitCode } = await this.dockerCli(["ps"])
            const ok = exitCode === 0
            if (ok) this._dockerAvailable = true
            return ok
        } catch {
            return false
        }
    }

    // ── Container health watchdog ──

    /** Register a callback for when a solver is detected as hung and needs restart */
    onSolverHungHandler(handler: (solverId: string, reason: string) => void) {
        this.onSolverHung = handler
    }

    /** Resolve the logical solver key used for restart tracking (containerLabel, or fall back to solverId) */
    private logicalSolverKey(solverId: string): string {
        const solver = this.solvers.get(solverId)
        // containerLabel is stored on the name field: "tch-solver-{label}-{id}" or "tch-solver-{id}"
        if (solver) {
            const name = solver.name
            const prefix = `${SOLVER_NAME_PREFIX}-`
            if (name.startsWith(prefix)) {
                const rest = name.slice(prefix.length)
                const lastDash = rest.lastIndexOf("-")
                if (lastDash > 0) {
                    // Has a label: "label-id"
                    return rest.slice(0, lastDash)
                }
            }
        }
        // Fall back to solverId if no label
        return solverId
    }

    /** Start the health watchdog for a solver.  Checks are deferred until the grace period ends. */
    private startHeartbeat(solverId: string) {
        if (this.heartbeatTimers.has(solverId)) return

        const graceEnd = Date.now() + HEARTBEAT_GRACE_PERIOD_MS
        this.gracePeriodUntil.set(solverId, graceEnd)
        this.lastPongTimestamps.set(solverId, Date.now())
        this.lastReadTimestamps.set(solverId, Date.now())

        const timer = setInterval(() => {
            this.checkSolverHealth(solverId)
        }, HEALTH_CHECK_INTERVAL_MS)

        this.heartbeatTimers.set(solverId, timer)
    }

    /** Stop the health watchdog for a solver */
    private stopHeartbeat(solverId: string) {
        const timer = this.heartbeatTimers.get(solverId)
        if (timer) {
            clearInterval(timer)
            this.heartbeatTimers.delete(solverId)
        }
        this.lastPongTimestamps.delete(solverId)
        this.lastReadTimestamps.delete(solverId)
        this.gracePeriodUntil.delete(solverId)
    }

    /** Record that a pong response was received from the container */
    private recordPong(solverId: string) {
        this.lastPongTimestamps.set(solverId, Date.now())
    }

    /** Record that data was read from container stdout */
    private recordReadActivity(solverId: string) {
        this.lastReadTimestamps.set(solverId, Date.now())
        // Recover stalled → running when stdout resumes (slot was held throughout).
        const solver = this.solvers.get(solverId)
        if (solver?.status === "stalled") {
            solver.status = "running"
            this.appendSolverStartupLog(solverId, `[health-watchdog] recovered from stall → running`).catch(() => {})
        }
    }

    /** Check if a solver process is alive */
    private isProcessAlive(solverId: string): boolean {
        const proc = this.procs.get(solverId)
        if (!proc) return false
        return proc.exitCode === null && proc.killed !== true
    }

    /** Send a lightweight ping to the container via stdin */
    private sendHeartbeat(solverId: string): boolean {
        const proc = this.procs.get(solverId)
        if (!proc || proc.exitCode !== null || proc.killed) return false
        try {
            proc.stdin.write(JSON.stringify({ id: `hb-${Date.now()}`, type: "ping" }) + "\n")
            return true
        } catch {
            return false
        }
    }

    /** Main health check — called on a timer.  During the grace period only
     *  process death is actionable; after the grace period all checks apply. */
    private checkSolverHealth(solverId: string) {
        const solver = this.solvers.get(solverId)
        if (!solver) {
            this.stopHeartbeat(solverId)
            return
        }

        // Only monitor live solvers (stalled is still live — it keeps running under never_suspend)
        if (solver.status !== "running" && solver.status !== "idle" && solver.status !== "starting" && solver.status !== "stalled") {
            return
        }

        const now = Date.now()
        const inGrace = (this.gracePeriodUntil.get(solverId) ?? 0) > now

        // ── Hard check: process death ──
        if (!this.isProcessAlive(solverId)) {
            const proc = this.procs.get(solverId)
            const exitCode = proc?.exitCode
            const reason = `process exited with code ${exitCode}`
            console.warn(`[runtime:${solverId}] ${reason}`)
            if (inGrace) {
                // Process died during grace period — this is a real startup crash,
                // NOT a transient hang. Mark as error, do NOT auto-restart.
                console.error(`[runtime:${solverId}] solver crashed during grace period — not restarting (likely startup failure)`)
                solver.status = "error"
                solver.error = reason
                this.stopHeartbeat(solverId)
                this.appendSolverStartupLog(solverId, `[health-watchdog] startup crash: ${reason}`).catch(() => {})
                return
            }
            this.handleHungSolver(solverId, reason)
            return
        }

        // ── During grace period: no further checks ──
        if (inGrace) return

        // ── Primary health signal: stdout read activity ──
        const lastRead = this.lastReadTimestamps.get(solverId) ?? now
        const readStallMs = now - lastRead
        const stallThreshold = this.stallThresholdMsOverride > 0 ? this.stallThresholdMsOverride : READ_STALL_TIMEOUT_MS

        if (readStallMs > stallThreshold) {
            // If stdout just woke up after a stall, recover stalled → running.
            if (solver.status === "stalled") {
                // already flagged; keep waiting (recovery happens in recordReadActivity)
            }
            console.warn(`[runtime:${solverId}] stdout stalled for ${Math.round(readStallMs / 1000)}s (limit ${Math.round(stallThreshold / 1000)}s)`)
            this.handleHungSolver(solverId, `stdout stalled for ${Math.round(readStallMs / 1000)}s`)
            return
        }

        // ── Send heartbeat ping (secondary — container may not read stdin when busy) ──
        this.sendHeartbeat(solverId)
    }

    /** Handle a hung solver — decide whether to stall (keep running) or restart/give up.
     *  Stall policy defaults to never_suspend: the solver is flagged "stalled" and
     *  keeps running until natural completion; no kill, no slot release. restart mode
     *  restores the historical kill+auto-restart behavior. */
    private async handleHungSolver(solverId: string, reason: string) {
        const solver = this.solvers.get(solverId)
        if (!solver) return

        const logicalKey = this.logicalSolverKey(solverId)

        // ── Idle solvers: never auto-restart. They are waiting for user input ──
        if (solver.status === "idle") return

        // ── never_suspend (default): mark stalled and keep running ──
        if (this.stallPolicy === "never_suspend") {
            if (solver.status !== "stalled") {
                solver.status = "stalled"
                await this.appendSolverStartupLog(solverId, `[health-watchdog] stalled: ${reason} — still running (never_suspend)`)
                // Notify UI for status refresh. reason avoids fatal keywords so the
                // server-side hung handler does not treat this as a relaunch trigger.
                if (this.onSolverHung) this.onSolverHung(solverId, `stalled-but-alive: ${reason}`)
            }
            // Don't stop heartbeat, don't mark error, don't release the slot — keep waiting.
            return
        }

        // ── restart mode: never_restart short-circuit (keeps legacy behavior) ──
        if (MAX_AUTO_RESTART_ATTEMPTS <= 0) {
            console.log(`[runtime:${solverId}] ${solver.id.slice(0, 12)} is running slow (${reason}) but will not be restarted (never_restart mode)`)
            await this.appendSolverStartupLog(solverId, `[health-watchdog] slow-but-alive: ${reason} — continuing to wait (never_restart)`)
            return
        }

        // Check cooldown — don't restart too quickly
        const lastRestart = this.lastRestartTimestamps.get(logicalKey)
        if (lastRestart && (Date.now() - lastRestart) < RESTART_COOLDOWN_MS) {
            const remaining = Math.round((RESTART_COOLDOWN_MS - (Date.now() - lastRestart)) / 1000)
            console.error(`[runtime:${solverId}] restart cooldown active (${remaining}s remaining for "${logicalKey}") — not restarting`)
            solver.status = "error"
            solver.error = `${reason} (restart cooldown active, giving up)`
            this.stopHeartbeat(solverId)
            await this.appendSolverStartupLog(solverId, `[health-watchdog] ${solver.error}`)
            if (this.onSolverHung) this.onSolverHung(solverId, solver.error)
            return
        }

        // Check max restart attempts for this logical solver
        const attempts = (this.restartAttemptsByLabel.get(logicalKey) ?? 0) + 1
        this.restartAttemptsByLabel.set(logicalKey, attempts)

        if (attempts > MAX_AUTO_RESTART_ATTEMPTS) {
            console.error(`[runtime:${solverId}] max auto-restarts (${MAX_AUTO_RESTART_ATTEMPTS}) reached for "${logicalKey}" — giving up`)
            solver.status = "error"
            solver.error = `Container hung repeatedly: ${reason} (${MAX_AUTO_RESTART_ATTEMPTS} auto-restarts exhausted)`
            this.stopHeartbeat(solverId)
            await this.appendSolverStartupLog(solverId, `[health-watchdog] ${solver.error}`)
            if (this.onSolverHung) this.onSolverHung(solverId, solver.error)
            return
        }

        console.warn(`[runtime:${solverId}] hung: ${reason} — auto-restart #${attempts} for "${logicalKey}" (max ${MAX_AUTO_RESTART_ATTEMPTS})`)
        await this.appendSolverStartupLog(solverId, `[health-watchdog] hung: ${reason} — auto-restart #${attempts} for "${logicalKey}"`)

        // Record restart timestamp
        this.lastRestartTimestamps.set(logicalKey, Date.now())

        // Kill existing process
        try {
            const proc = this.procs.get(solverId)
            if (proc && proc.exitCode === null) proc.kill("SIGKILL")
        } catch { /* best effort */ }

        // Stop docker container
        try {
            await this.dockerCli(["stop", "-t", "5", solver.containerId])
        } catch { /* container may already be gone */ }

        // Clean up state
        this.stopHeartbeat(solverId)
        this.clearSolverRuntimeState(solverId)
        solver.status = "error"

        // Notify UI layer to trigger restart
        if (this.onSolverHung) {
            this.onSolverHung(solverId, reason)
        }
    }

    /** Run a docker CLI command. Uses the cached binary, falls back to the other one automatically. */
    private async dockerCli(args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
        const bin = getDockerBin()
        const tryRun = async (binary: string) => {
            try {
                const proc = Bun.spawn([binary, ...args], { stdout: "pipe", stderr: "pipe" })
                const [stdout, stderr] = await Promise.all([
                    new Response(proc.stdout).text(),
                    new Response(proc.stderr).text(),
                ])
                const exitCode = await proc.exited
                return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode }
            } catch { return null }
        }

        const result = await tryRun(bin)
        if (result !== null) return result

        const fallback = bin === "docker" ? "docker.exe" : "docker"
        const fbResult = await tryRun(fallback)
        if (fbResult !== null) { _dockerBin = fallback; return fbResult }

        return { stdout: "", stderr: `docker unavailable (tried: ${bin}, ${fallback})`, exitCode: 127 }
    }

    /** Check a list of `host:container[:mode]` bind mounts and return the first host
     *  path that does not exist on disk. Returns undefined when all host paths exist.
     *  Used as a launch pre-flight to avoid Exited (127)/(1) containers caused by
     *  missing solver binary / package.json binds (the dominant startup-crash cause). */
    private async findMissingBindMount(binds: string[]): Promise<string | undefined> {
        for (const bind of binds) {
            // A bind spec is `host:container[:mode]`. The host path is everything up to
            // the FIRST colon — but Windows paths (C:\...) and WSL paths both use a single
            // leading colon-free segment, so splitting on the first ':' is safe here.
            const colon = bind.indexOf(":")
            if (colon <= 0) continue
            const hostPath = bind.slice(0, colon)
            if (!hostPath) continue
            if (!(await pathExists(hostPath))) return hostPath
        }
        return undefined
    }

    /** Check if the configured image exists locally */
    async hasImage(image?: string): Promise<boolean> {
        const img = image ?? this.config.image
        // Prefer CLI on Windows / when Dockerode is known-broken
        if (!this.dockerodeOk) {
            try { const { exitCode } = await this.dockerCli(["image", "inspect", img]); return exitCode === 0 } catch { return false }
        }
        try { await this.docker.getImage(img).inspect(); return true } catch {
            this.dockerodeOk = false
            try { const { exitCode } = await this.dockerCli(["image", "inspect", img]); return exitCode === 0 } catch { return false }
        }
    }

    private async getImageDockerfileHash(image?: string): Promise<string | undefined> {
        const img = image ?? this.config.image
        if (!this.dockerodeOk) {
            try { const { stdout, exitCode } = await this.dockerCli(["image", "inspect", "--format", `{{index .Config.Labels "${DOCKERFILE_HASH_LABEL}"}}`, img]); if (exitCode === 0 && stdout) return stdout } catch { /* ignore */ }
            return
        }
        try { const inspect = await this.docker.getImage(img).inspect(); return inspect.Config?.Labels?.[DOCKERFILE_HASH_LABEL] } catch {
            this.dockerodeOk = false
            try { const { stdout, exitCode } = await this.dockerCli(["image", "inspect", "--format", `{{index .Config.Labels "${DOCKERFILE_HASH_LABEL}"}}`, img]); if (exitCode === 0 && stdout) return stdout } catch { /* ignore */ }
            return
        }
    }

    /** Hash the Dockerfile content to detect changes that require a rebuild */
    private async getDockerfileHash(dockerfilePath: string): Promise<string> {
        const content = await Bun.file(dockerfilePath).text()
        return hashDockerfileContent(content)
    }

    private async getImageArchitecture(image?: string): Promise<string | undefined> {
        const img = image ?? this.config.image
        if (!this.dockerodeOk) {
            try { const { stdout, exitCode } = await this.dockerCli(["image", "inspect", "--format", "{{.Architecture}}", img]); if (exitCode === 0 && stdout) return stdout } catch { /* ignore */ }
            return
        }
        try { const inspect = await this.docker.getImage(img).inspect(); return inspect.Architecture } catch {
            this.dockerodeOk = false
            try { const { stdout, exitCode } = await this.dockerCli(["image", "inspect", "--format", "{{.Architecture}}", img]); if (exitCode === 0 && stdout) return stdout } catch { /* ignore */ }
            return
        }
    }

    /** Start a new solver container for a given prompt.
     *  Acquires a running slot (queues FIFO when the global/label budget is full),
     *  runs the launch, and keeps the slot held for the container's lifetime —
     *  it is released when the solver leaves a live status (stopped/error/stopping). */
    async launch(promptName: string, task: string, solverEnv?: Record<string, string>, options?: {
        solverId?: string; containerLabel?: string; autonomousTaskId?: string
        /** 额外 host:container[:mode] bind mounts（如审计源码 /root/source:ro）。 */
        extraBinds?: string[]
    }): Promise<SolverInstance> {
        await this.ensureReady()
        if (!this._dockerAvailable) {
            throw new Error(`Docker 未连接。${this._dockerLastError ?? "请按 d 重连"}`)
        }
        if (!this._imageReady) {
            if (this._imageBuildPromise) {
                throw new Error(`Docker 镜像构建中... 请等待完成后再创建容器。进度: ${this._imageBuildProgress}`)
            }
            this._startImageBuild()
            throw new Error("Docker 镜像尚未构建，已开始后台构建。请等待 5-30 分钟后重试。")
        }

        const id = options?.solverId?.trim() || crypto.randomUUID().slice(0, 8)
        const label = sanitizeContainerLabel(options?.containerLabel)

        // Register the solver as "queued" before blocking so the UI sees it while waiting.
        const queued = this.placeQueued(id, label, { promptName, task, autonomousTaskId: options?.autonomousTaskId?.trim() })

        // Persist to the on-disk queued-launch ledger so a host restart can
        // rehydrate this solver even if it never reached a container. Pure
        // in-memory queued/starting placeholders are otherwise lost on restart
        // (reconnect only re-claims solvers whose Docker container is running).
        // Cleared once the container is confirmed running — see doLaunch — or on
        // terminal launch failure — see runQueuedLaunch's catch.
        persistQueuedLaunch({
            solverId: queued.id,
            promptName,
            task,
            solverEnv,
            containerLabel: label || undefined,
            autonomousTaskId: options?.autonomousTaskId?.trim(),
            extraBinds: options?.extraBinds,
            createdAt: queued.createdAt,
        })

        // Fast path: a slot is free right now → acquire inline (resolves in a microtask)
        // and run the real launch before returning. The caller gets a running solver.
        if (this.runningCount < this.maxRunning && this.labelSlotOk(label)) {
            await this.acquireRunningSlot(label, queued.id)
            return this.runQueuedLaunch(promptName, task, solverEnv, options, label, queued.id)
        }
        // Slow path: no slot yet. Return the queued placeholder immediately so the HTTP
        // request does not block on the FIFO wait; the real launch runs in the background
        // once a slot frees (status transitions queued → starting → running via SSE).
        this.queueBackgroundLaunch(label, queued.id, () => this.runQueuedLaunch(promptName, task, solverEnv, options, label, queued.id))
        return queued
    }

    /** True when the per-label budget (if any) still has room. */
    private labelSlotOk(label: string): boolean {
        const q = this.labelLimits.get(label)
        if (!q || q <= 0) return true
        return (this.labelActive.get(label) ?? 0) < q
    }

    /** Flip queued → starting, run doLaunch, and release the slot on failure.
     *  The caller MUST have already acquired the running slot for `solverId`. */
    private async runQueuedLaunch(
        promptName: string, task: string, solverEnv: Record<string, string> | undefined,
        options: { solverId?: string; containerLabel?: string; autonomousTaskId?: string; extraBinds?: string[] } | undefined,
        label: string, solverId: string,
    ): Promise<SolverInstance> {
        const existing = this.solvers.get(solverId)
        if (existing?.status === "queued") {
            existing.status = "starting"
            delete existing.queuePosition
        }
        this.recomputeQueuePositions()
        try {
            return await this.doLaunch(promptName, task, solverEnv, options)
        } catch (err) {
            // On launch failure the container never went live — free the slot now.
            this.releaseSolverSlot(solverId)
            const s = this.solvers.get(solverId)
            if (s && s.status !== "queued") {
                s.status = "error"
                s.error = err instanceof Error ? err.message : String(err)
            }
            // A doomed launch must not be rehydrated on restart — drop the ledger entry.
            clearQueuedLaunch(solverId)
            throw err
        }
        // On success the slot stays held until the solver goes idle or terminal.
    }

    /** Wait for a running slot in the background, then run runQueuedLaunch.
     *  Used by the slow path so launch() can return a queued placeholder immediately.
     *  Errors flip the placeholder to error and release the slot. */
    private queueBackgroundLaunch(label: string, solverId: string, run: () => Promise<SolverInstance>) {
        this.acquireRunningSlot(label, solverId)
            .then(() => run())
            .catch(() => {
                // run() already released the slot and marked the solver; swallow.
            })
            .catch(() => {
                // acquire itself rejected (should not happen with current FIFO impl).
            })
    }

    /** Is a solver operational enough to count against the running budget?
     *  idle is NOT live for slot purposes (its slot is released on agent_end),
     *  but it is still tracked as "alive" elsewhere (UI, heartbeat). */
    private static isLiveStatus(status: string): boolean {
        return status === "running" || status === "idle" || status === "starting" || status === "stalled"
    }

    /** Acquire a running slot, waiting FIFO (global then per-label) when at capacity.
     *  The slot for a successfully launched solver is held until it goes idle/terminal. */
    private acquireRunningSlot(label: string, solverId: string): Promise<void> {
        const globalOk = () => this.runningCount < this.maxRunning
        const labelOk = () => {
            const q = this.labelLimits.get(label)
            if (!q || q <= 0) return true
            return (this.labelActive.get(label) ?? 0) < q
        }
        if (globalOk() && labelOk()) {
            this.runningCount += 1
            this.labelActive.set(label, (this.labelActive.get(label) ?? 0) + 1)
            this.slotHeld.set(solverId, label)
            this.notifyConcurrencyChanged()
            return Promise.resolve()
        }

        return new Promise<void>((resolve) => {
            const waiter = () => {
                // The waker (releaseSolverSlot / drainQueues) already shifted this
                // waiter out of the label queue before calling it — no splice needed
                // (and splicing by indexOf here would corrupt the queue, since the
                // waiter is no longer in it). Re-check budgets when woken (limits may
                // have changed via hot-tune) and re-acquire, or requeue at the end.
                if (globalOk() && labelOk()) {
                    this.runningCount += 1
                    this.labelActive.set(label, (this.labelActive.get(label) ?? 0) + 1)
                    this.slotHeld.set(solverId, label)
                    this.notifyConcurrencyChanged()
                    resolve()
                } else {
                    // Still blocked — requeue at end.
                    this.enqueueWaiter(label, waiter)
                }
            }
            this.enqueueWaiter(label, waiter)
        })
    }

    /** Append a waiter to the per-label FIFO (global queue is implied by the label's own queue). */
    private enqueueWaiter(label: string, waiter: () => void) {
        let q = this.labelQueues.get(label)
        if (!q) { q = []; this.labelQueues.set(label, q) }
        q.push(waiter)
    }

    /** Free the running slot held by `solverId` (idempotent — safe to call any number
     *  of times, and safe when the solver never held a slot / was already deleted).
     *  Decrements the global+label budget once, wakes the next queued launcher (FIFO),
     *  recomputes queue positions, and notifies the UI. */
    private releaseSolverSlot(solverId: string): void {
        const label = this.slotHeld.get(solverId)
        if (label === undefined) return // never held / already released — idempotent no-op
        this.slotHeld.delete(solverId)
        if (this.runningCount > 0) this.runningCount -= 1
        const cur = this.labelActive.get(label) ?? 0
        if (cur > 0) this.labelActive.set(label, cur - 1)
        // Wake the next queued launcher for this label (FIFO). The woken waiter
        // re-checks budgets and re-acquires on its own solverId.
        const q = this.labelQueues.get(label)
        const next = q && q.length ? q.shift()! : undefined
        if (!q || !q.length) this.labelQueues.delete(label)
        if (next) next()
        this.recomputeQueuePositions()
        this.notifyConcurrencyChanged()
    }

    /** Wake any queued launchers when a budget increased. Returns count woken. */
    private drainQueues(label?: string): number {
        const labels = label ? [label] : [...this.labelQueues.keys()]
        let woken = 0
        for (const lb of labels) {
            const q = this.labelQueues.get(lb)
            while (q && q.length && this.runningCount < this.maxRunning) {
                const lim = this.labelLimits.get(lb)
                if (lim && lim > 0 && (this.labelActive.get(lb) ?? 0) >= lim) break
                q.shift()!()
                woken += 1
            }
            if (q && !q.length) this.labelQueues.delete(lb)
        }
        if (woken > 0) {
            this.recomputeQueuePositions()
            this.notifyConcurrencyChanged()
        }
        return woken
    }

    /** Reassign 1-based queuePosition to every still-queued solver (by createdAt
     *  ascending) and clear it on everything else. Keeps the UI #N badges live as
     *  the queue drains instead of freezing at the insertion-time number. */
    private recomputeQueuePositions(): void {
        const queued = [...this.solvers.values()]
            .filter((s) => s.status === "queued")
            .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
        let pos = 0
        const queuedIds = new Set<string>()
        for (const s of queued) {
            pos += 1
            s.queuePosition = pos
            queuedIds.add(s.id)
        }
        // Clear stale positions on solvers that are no longer queued.
        for (const s of this.solvers.values()) {
            if (!queuedIds.has(s.id)) delete s.queuePosition
        }
    }

    /** Register a callback fired on any running/queued/idle/slot state change. */
    onConcurrencyChangedHandler(handler: () => void) {
        this.onConcurrencyChanged = handler
    }

    /** Fire the concurrency-changed callback (best-effort; never throws). */
    private notifyConcurrencyChanged(): void {
        try { this.onConcurrencyChanged?.() } catch { /* ignore handler errors */ }
        for (const cb of this.concurrencyChangedCbs) {
            try { cb() } catch { /* ignore */ }
        }
    }

    /** Total number of solvers currently queued for a running slot. */
    private totalQueued(): number {
        let n = 0
        for (const s of this.solvers.values()) if (s.status === "queued") n++
        return n
    }

    /** Insert a solver as "queued" (status placeholder) before it blocks on the slot.
     *  Returns the placeholder so the caller can release it on failure. */
    private placeQueued(id: string, label: string, partial: { promptName: string; task: string; autonomousTaskId?: string }): SolverInstance {
        if (!this.solvers.has(id)) {
            const solver: SolverInstance = {
                id,
                containerId: id,
                name: `${SOLVER_NAME_PREFIX}-${label ? `${label}-` : ""}${id}`,
                promptName: partial.promptName,
                task: partial.task,
                containerLabel: label || undefined,
                autonomousTaskId: partial.autonomousTaskId || undefined,
                status: "queued",
                queuePosition: this.totalQueued() + 1,
                createdAt: Date.now(),
            }
            this.solvers.set(id, solver)
            // Recompute so earlier queued solvers keep contiguous 1..N positions.
            this.recomputeQueuePositions()
            this.notifyConcurrencyChanged()
            return solver
        }
        return this.solvers.get(id)!
    }

    private async doLaunch(promptName: string, task: string, solverEnv?: Record<string, string>, options?: {
        solverId?: string; containerLabel?: string; autonomousTaskId?: string; extraBinds?: string[]
    }): Promise<SolverInstance> {
        const id = options?.solverId?.trim() || crypto.randomUUID().slice(0, 8)
        const label = sanitizeContainerLabel(options?.containerLabel)
        const autonomousTaskId = options?.autonomousTaskId?.trim() || undefined
        const extraBinds = options?.extraBinds ?? []
        const name = label ? `${SOLVER_NAME_PREFIX}-${label}-${id}` : `${SOLVER_NAME_PREFIX}-${id}`

        let normalizedSolverEnv = this.normalizeSolverEnv(solverEnv)
        // Apply registered env hooks (e.g. proxy injection)
        for (const hook of this.solverEnvHooks) {
            normalizedSolverEnv = hook(normalizedSolverEnv)
        }

        const solver: SolverInstance = {
            id,
            containerId: name,
            name,
            promptName,
            task,
            challengeId: normalizedSolverEnv[CHALLENGE_ENV_CHALLENGE_ID]?.trim() || undefined,
            containerLabel: label || undefined,
            autonomousTaskId,
            status: "starting",
            createdAt: Date.now(),
        }
        this.solvers.set(id, solver)
        this.solverEnvs.set(id, normalizedSolverEnv)

        const baseDir = solverDir(id)
        const sessionDir = solverSessionDir(id)
        const workspaceDir = solverWorkspaceDir(id)
        const containerRuntimeDir = "/runtime"
        const containerSessionDir = `${containerRuntimeDir}/session`
        const containerWorkspaceDir = "/root/workspace"

        await mkdir(baseDir, { recursive: true })
        await mkdir(sessionDir, { recursive: true })
        await mkdir(workspaceDir, { recursive: true })

        // ── 诊断日志：模型、API 地址、compat 状态 ──
        await this.appendSolverStartupLog(id, `🚀 Solver starting — Prompt: ${promptName}`)
        try {
            const prompt = await this.hostConfig.getPrompt(promptName)
            if (prompt) {
                // 容器启动时注入的 TCH_MODEL_PREF_ID 优先于 prompt.meta.model
                const envModelPrefId = normalizedSolverEnv.TCH_MODEL_PREF_ID?.trim() || ""
                const modelPrefId = envModelPrefId || (typeof prompt.meta.model === "string" ? prompt.meta.model.trim() : "")
                const modelSource = envModelPrefId ? "user-selected (TCH_MODEL_PREF_ID)" : "prompt default"
                if (modelPrefId) {
                    const resolved = await this.hostConfig.resolveModelPref(modelPrefId)
                    const m = resolved.model
                    await this.appendSolverStartupLog(id, `🤖 Model [${modelSource}]: ${(m as any).provider ?? "?"}/${m.id}`)
                    await this.appendSolverStartupLog(id, `🌐 API: ${m.api ?? "?"} → ${m.baseUrl ?? "(default)"}`)
                    const comp = (m as any).compat
                    await this.appendSolverStartupLog(id, `⚙️  Compat: ${comp ? JSON.stringify(comp) : "(none) — pure OpenAI format"}`)
                }
            }
        } catch (e) {
            await this.appendSolverStartupLog(id, `⚠️  Model info unavailable: ${e instanceof Error ? e.message : String(e)}`)
        }

        // ── Inject proxy helper into workspace ──
        try {
            const proxyHelperPath = resolve(import.meta.dir, "assets", "proxy-helper.sh")
            const proxyHelperDest = resolve(workspaceDir, "proxy-helper.sh")
            const helperContent = await Bun.file(proxyHelperPath).text()
            await writeFile(proxyHelperDest, helperContent, "utf-8")
        } catch {
            // Non-critical — solver can still manage proxy via API calls
        }

        // ── Inject crypto helper into workspace (AICryptoProxy 融合,明文通道 bash 端) ──
        // 与 proxy-helper.sh 并列,提供 crypto-curl/crypto-status。容器发明文→宿主加密→
        // curl+SOCKS5→宿主解密→明文。密钥宿主持有,容器零密钥。
        try {
            const cryptoHelperPath = resolve(import.meta.dir, "assets", "crypto-helper.sh")
            const cryptoHelperDest = resolve(workspaceDir, "crypto-helper.sh")
            const cryptoContent = await Bun.file(cryptoHelperPath).text()
            await writeFile(cryptoHelperDest, cryptoContent, "utf-8")
        } catch {
            // Non-critical — solver can still use encrypted_request custom tool
        }

        // ── 共享 payload 库只读挂载 ──
        // ~/.tch-agent/payloads → 容器 /payloads:ro。webshell/反序列化 gadget chain
        // 等攻击载荷统一存放，所有 solver 共享。mkdir 确保宿主目录在 bind 前已存在，
        // 否则 Docker 会以 root 创建该目录导致宿主侧无权写。
        await mkdir(PAYLOADS_DIR, { recursive: true })
        const containerPayloadsDir = "/payloads"
        const binds = [
            ...(this.config.binds ?? []),
            `${baseDir}:${containerRuntimeDir}`,
            `${workspaceDir}:${containerWorkspaceDir}`,
            `${PAYLOADS_DIR}:${containerPayloadsDir}:ro`,
            // 调用方请求的额外 bind（如代码审计源码 /root/source:ro）。
            ...extraBinds,
        ]

        const injection = await resolveSolverInjection()
        binds.push(...injection.binds)

        // ── Pre-flight: verify everything `docker run` will mount actually exists.
        //  The #1 cause of Exited (127)/(1) startup crashes is a bind mount whose host
        //  path is missing — the container then fails to exec the solver binary with
        //  "no such file or directory" (logs as `fatal startup error ENOENT ... package.json`
        //  or `exec: stat ... no such file`). Catching this HERE lets the retry loop
        //  re-resolve the injection (ensureSolverBinary may have just finished building)
        //  instead of producing a dead container the watchdog must later reap.
        const missingBind = await this.findMissingBindMount(binds)
        if (missingBind) {
            const errMsg = `pre-flight failed: bind mount host path missing — ${missingBind}`
            await this.appendSolverStartupLog(id, `[pre-flight] ${errMsg}`)
            // Re-resolve injection so a just-built binary/package.json is picked up on retry.
            const refreshed = await resolveSolverInjection().catch(() => injection)
            const freshMissing = await this.findMissingBindMount([...binds.filter(b => !injection.binds.includes(b)), ...refreshed.binds])
            if (freshMissing) throw new Error(`${errMsg} (still missing after re-resolve: ${freshMissing})`)
            // Replace injection binds with the refreshed ones.
            for (let i = binds.length - 1; i >= 0; i -= 1) {
                if (injection.binds.includes(binds[i])) binds.splice(i, 1)
            }
            binds.push(...refreshed.binds)
            await this.appendSolverStartupLog(id, `[pre-flight] re-resolved injection binds after missing path`)
        }

        // ── docker run retry loop ──
        const MAX_RUN_RETRIES = 2
        let runSucceeded = false

        for (let runAttempt = 0; runAttempt < MAX_RUN_RETRIES && !runSucceeded; runAttempt += 1) {
            if (runAttempt > 0) {
                console.warn(`[runtime:${id}] docker run attempt ${runAttempt + 1}/${MAX_RUN_RETRIES}...`)
                await new Promise((r) => setTimeout(r, 2000))
                // Clean up any stale container from previous failed attempt
                try {
                    const { exitCode: rmCode } = await this.dockerCli(["rm", "-f", name])
                    if (rmCode === 0) console.log(`[runtime:${id}] cleaned up stale container ${name}`)
                } catch { /* ignore */ }
            }

            try {
            // ── Write init file BEFORE docker run ──
            // Sanitize: replace newlines in task to prevent splitting the single-line JSONL payload
            const safeTask = task.replace(/\n/g, "\\n")
            const initPayload: SolverInitPayload = { solverId: id, promptName, task: safeTask, challengeId: solver.challengeId, containerLabel: label || undefined, autonomousTaskId }
            await writeFile(resolve(baseDir, "init-payload.json"), JSON.stringify(initPayload), "utf-8")

            const perSolver = this.perSolverConcurrency.get(id)
            const solverEnvWithId: Record<string, string> = { ...normalizedSolverEnv, TCH_SOLVER_ID: id, TCH_SOLVER_BASE_DIR: containerRuntimeDir, TCH_SOLVER_SESSION_DIR: containerSessionDir, TCH_SOLVER_WORKSPACE: containerWorkspaceDir, TCH_PAYLOADS_DIR: containerPayloadsDir }
            if (typeof perSolver === "number" && perSolver > 0) {
                solverEnvWithId.TCH_MAX_PARALLEL_TOOLS = String(perSolver)
                solver.labelConcurrency = perSolver
            }
            const command = this.buildSolverRpcCommand(
                injection.cmd,
                solverEnvWithId,
            )
            const args = this.buildDockerArgs(name, binds, command, containerWorkspaceDir)

            // docker run -d starts the container detached. The container survives project restarts.
            const runResult = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" })
            // docker run under WSL2/Docker-Desktop can偶发挂起(stdout pipe 不关闭,进程不退出),
            // 而 await runResult.exited 无超时 → doLaunch 永久卡在 starting 行 1680 占位符上。
            // 包一层有界超时:超时则杀子进程 + 走 retry/throw,绝不留 dangling 的 starting 幽灵。
            const runText = await Promise.race([
                new Response(runResult.stdout).text(),
                new Promise<string>((_r, rej) => setTimeout(() => rej(new Error("docker run stdout timed out after 60s")), 60_000)),
            ])
            let runExitCode: number
            try {
                runExitCode = await Promise.race([
                    runResult.exited,
                    new Promise<number>((_r, rej) => setTimeout(() => rej(new Error("docker run process did not exit within 60s")), 60_000)),
                ])
            } catch (toErr) {
                try { runResult.kill() } catch { /* already dead */ }
                const errMsg = `docker run timed out: ${toErr instanceof Error ? toErr.message : String(toErr)}`
                if (runAttempt < MAX_RUN_RETRIES - 1) {
                    console.error(`[runtime:${id}] ${errMsg} — retrying...`)
                    continue
                }
                throw new Error(errMsg)
            }
            if (runExitCode !== 0) {
                const stderr = await new Response(runResult.stderr).text()
                const errMsg = `docker run failed (exit ${runExitCode}): ${stderr.trim() || runText.trim()}`
                if (runAttempt < MAX_RUN_RETRIES - 1) {
                    console.error(`[runtime:${id}] ${errMsg} — retrying...`)
                    continue
                }
                throw new Error(errMsg)
            }

            // Wait for the container to be fully running before attaching.
            // WSL may need longer — use up to 90 attempts (18s).
            const maxWaitAttempts = 60
            let containerRunning = false
            for (let attempt = 0; attempt < maxWaitAttempts; attempt += 1) {
                await new Promise((r) => setTimeout(r, 200))
                const { stdout, exitCode } = await this.dockerCli(["inspect", "--format", "{{.State.Running}}", name])
                if (exitCode === 0 && stdout === "true") { containerRunning = true; break }
            }
            if (!containerRunning) {
                // Container didn't start — attempt to clean up
                try { await this.dockerCli(["rm", "-f", name]) } catch { /* ignore */ }
                const errMsg = `Docker container ${name} failed to start within ${Math.round(maxWaitAttempts * 0.2)}s`
                if (runAttempt < MAX_RUN_RETRIES - 1) {
                    console.error(`[runtime:${id}] ${errMsg} — retrying...`)
                    continue
                }
                throw new Error(errMsg)
            }

            // Attach for stdout/stderr streaming. Send init via stdin.
            // Disk file (init-payload.json) is the fallback if stdin write fails (WSL2).
            const attachProc = this.attachToContainer(name)
            this.procs.set(id, attachProc)
            solver.status = "running"
            // The container is now live; reconnect will own it on future restarts,
            // so the queued-launch ledger entry is no longer needed.
            clearQueuedLaunch(id)
            // ── Record proxy state for this solver ──
            const pxHost = normalizedSolverEnv["PHANTOM_PROXY_HOST"]
            const pxPort = normalizedSolverEnv["PHANTOM_PROXY_PORT"]
            if (pxHost && pxPort) {
                this.setSolverProxy(id, pxHost, parseInt(pxPort, 10))
            }
            // Best-effort stdin write with sanitized task.
            // In WSL2, stdin write via docker attach can be unreliable — the disk file is the fallback.
            const stdinPayload = { ...initPayload, task: safeTask }
            try {
                attachProc.stdin.write(JSON.stringify(stdinPayload) + "\n")
            } catch {
                // WSL-specific: attach stdin may not accept writes immediately.
                // Retry once after a short delay.
                try {
                    await new Promise((r) => setTimeout(r, 300))
                    attachProc.stdin.write(JSON.stringify(stdinPayload) + "\n")
                } catch {
                    console.warn(`[runtime:${id}] stdin write failed — solver will read init from disk`)
                }
            }
            await this.readStream(id, attachProc)

            // Start health watchdog — heartbeat pings keep the container connection monitored
            this.startHeartbeat(id)

            runSucceeded = true
            } catch (err) {
                if (runAttempt < MAX_RUN_RETRIES - 1) {
                    console.error(`[runtime:${id}] launch attempt ${runAttempt + 1} failed: ${err instanceof Error ? err.message : String(err)} — retrying...`)
                    continue
                }
                this.stopHeartbeat(id)
                solver.status = "error"
                solver.error = err instanceof Error ? err.message : String(err)
                await this.appendSolverStartupLog(id, `[launch-error] ${solver.error}`)
                this.clearSolverRuntimeState(id)
                throw err
            }
        }

        return solver
    }

    /** Spawn docker attach to establish stdin/stdout communication with a running container.
     *  Uses the resolved Docker CLI binary for WSL compatibility. */
    private attachToContainer(containerName: string): Subprocess<"pipe", "pipe", "pipe"> {
        return Bun.spawn([getDockerBin(), "attach", "--sig-proxy=false", containerName], {
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
        })
    }

    /** Build `docker run` CLI arguments from config */
    private buildDockerArgs(name: string, binds: string[], cmd: string[], workdir: string): string[] {
        const args: string[] = [
            getDockerBin(),
            "run",
            "-d",
            "-i",
            "--restart=no",
            "--platform",
            "linux/amd64",
            "--network",
            this.config.networkMode ?? "host",
            "--name",
            name,
            "-w",
            workdir,
        ]

        // NOT using --rm: containers persist across project restarts.
        // stopSolver explicitly calls docker rm to clean up.

        // Allow container to reach host API (needed for proxy ban reporting)
        args.push("--add-host", "host.docker.internal:host-gateway")

        for (const bind of binds) args.push("-v", bind)

        for (const envVar of this.buildEnv()) args.push("-e", envVar)

        args.push(this.config.image, ...cmd)
        return args
    }

    /** Send an RPC command to a solver's stdin */
    sendCommand(solverId: string, command: RpcCommand) {
        const proc = this.procs.get(solverId)
        if (!proc) throw new Error(`No process for solver ${solverId}`)

        // Verify process is still alive before writing
        if (proc.exitCode !== null || proc.killed) {
            throw new Error(`Process for solver ${solverId} has exited (exit code: ${proc.exitCode})`)
        }

        try {
            proc.stdin.write(JSON.stringify(command) + "\n")
        } catch (err) {
            throw new Error(`Failed to write to solver ${solverId}: ${err instanceof Error ? err.message : String(err)}`)
        }

        // Transition from idle back to running when sending a prompt/steer/follow_up
        // command. The idle solver released its slot on agent_end (idle = no slot);
        // waking it back to running must re-acquire a slot so the runningCount stays
        // truthful. If we are already at maxRunning, allow a bounded +1 overshoot
        // rather than blocking/dropping the user's explicit follow-up — the container
        // is already alive and a silent drop ("message sent, nothing happens") is
        // worse than a brief overrun. It self-heals as soon as any solver ends.
        if (command.type === "prompt" || command.type === "steer" || command.type === "follow_up") {
            const solver = this.solvers.get(solverId)
            if (solver && solver.status === "idle") {
                const label = solver.containerLabel ?? ""
                if (!this.slotHeld.has(solverId)) {
                    if (this.runningCount < this.maxRunning && this.labelSlotOk(label)) {
                        this.runningCount += 1
                        this.labelActive.set(label, (this.labelActive.get(label) ?? 0) + 1)
                        this.slotHeld.set(solverId, label)
                    } else {
                        // At capacity — bounded overshoot +1 (user-driven, self-healing).
                        this.runningCount += 1
                        this.labelActive.set(label, (this.labelActive.get(label) ?? 0) + 1)
                        this.slotHeld.set(solverId, label)
                        console.warn(`[concurrency] follow-up overshoot +1 for ${solverId} (runningCount=${this.runningCount}/${this.maxRunning})`)
                    }
                    this.notifyConcurrencyChanged()
                }
                solver.status = "running"
            }
        }
    }

    /** Send a command to all running/idle solvers. Returns count of solvers broadcasted to. */
    broadcastCommand(command: RpcCommand): number {
        let count = 0
        for (const [id, solver] of this.solvers) {
            if (solver.status !== "running" && solver.status !== "idle") continue
            try { this.sendCommand(id, command); count++ }
            catch { /* skip dead solvers */ }
        }
        return count
    }

    // ── Per-solver proxy tracking ──

    /** Set or update proxy info for a solver (called at launch + on rotate). */
    setSolverProxy(solverId: string, host: string, port: number) {
        const existing = this.solverProxyState.get(solverId)
        this.solverProxyState.set(solverId, {
            currentIP: null,
            previousIP: existing?.currentIP ?? null,
            ipHistory: existing?.ipHistory ?? [],
            host,
            port,
        })
    }

    /** Record a new IP for a solver (called after IP check). */
    recordSolverIP(solverId: string, ip: string) {
        const state = this.solverProxyState.get(solverId)
        if (!state) return
        state.previousIP = state.currentIP
        state.currentIP = ip
        if (!state.ipHistory.includes(ip)) {
            state.ipHistory.push(ip)
            if (state.ipHistory.length > 20) state.ipHistory = state.ipHistory.slice(-20)
        }
    }

    /** Rotate IP for a specific solver. Returns new IP if check succeeded. */
    getSolverProxyState(solverId: string) {
        return this.solverProxyState.get(solverId) ?? null
    }

    /** Stop a solver container and clean it up */
    async stopSolver(solverId: string) {
        const solver = this.solvers.get(solverId)
        if (!solver) throw new Error(`Solver ${solverId} not found`)

        // If still queued, it never took a live slot — just drop the placeholder.
        if (solver.status === "queued") {
            this.clearSolverRuntimeState(solverId)
            this.solvers.delete(solverId)
            clearQueuedLaunch(solverId)
            return
        }

        // Releasing the live slot before we teardown lets a queued launch start sooner.
        // Idempotent by solverId: the later clearSolverRuntimeState() call will no-op.
        this.releaseSolverSlot(solverId)
        solver.status = "stopping"

        // Stop health watchdog
        this.stopHeartbeat(solverId)

        // Kill the attach process (if still alive) so stdin/stdout pipes close
        const proc = this.procs.get(solverId)
        if (proc && proc.exitCode === null && !proc.killed) {
            try { proc.kill() } catch { /* already dead */ }
        }

        try {
            await this.dockerCli(["stop", "-t", "5", solver.containerId])
        } catch {
            // Container may already be stopped
        }

        // Remove the container since we no longer use --rm
        try {
            await this.dockerCli(["rm", solver.containerId])
        } catch {
            // Container may already be removed
        }

        solver.status = "stopped"
        this.clearSolverRuntimeState(solverId)
    }

    // ── Concurrency status & control (runtime-tunable, persisted via HostSettings) ──

    /** Snapshot of the live concurrency state for the UI / SSE. */
    getConcurrencyStatus(): RuntimeConcurrencyStatus {
        const labels: Record<string, { limit: number; active: number; queued: number }> = {}
        const seen = new Set<string>()
        let idle = 0
        for (const s of this.solvers.values()) {
            if (s.containerLabel) seen.add(s.containerLabel)
            if (s.status === "idle") idle += 1
        }
        for (const lb of [...this.labelLimits.keys(), ...seen]) {
            if (labels[lb]) continue
            labels[lb] = {
                limit: this.labelLimits.get(lb) ?? 0,
                active: this.labelActive.get(lb) ?? 0,
                queued: this.labelQueues.get(lb)?.length ?? 0,
            }
        }
        return {
            maxRunning: this.maxRunning,
            running: this.runningCount,
            idle,
            queued: this.totalQueued(),
            labelLimits: labels,
            stallPolicy: this.stallPolicy,
            stallThresholdMs: this.stallThresholdMsOverride > 0 ? this.stallThresholdMsOverride : READ_STALL_TIMEOUT_MS,
            perSolverConcurrency: Object.fromEntries(this.perSolverConcurrency),
        }
    }

    /** Hot-tune concurrency limits. Raises wake queued launchers; lowering freezes
     *  future acquires (does not kill running solvers). Returns the new status. */
    setConcurrency(patch: {
        maxRunning?: number
        labelLimits?: Record<string, number>
        perSolverConcurrency?: Record<string, number>
        stallPolicy?: "never_suspend" | "restart"
        stallThresholdMs?: number
    }): RuntimeConcurrencyStatus {
        if (typeof patch.maxRunning === "number" && patch.maxRunning >= 1) {
            this.maxRunning = Math.min(patch.maxRunning, 200)
        }
        if (patch.labelLimits) {
            this.labelLimits = new Map(Object.entries(patch.labelLimits).filter(([, v]) => typeof v === "number"))
        }
        if (patch.perSolverConcurrency) {
            this.perSolverConcurrency = new Map(Object.entries(patch.perSolverConcurrency).filter(([, v]) => typeof v === "number"))
        }
        if (patch.stallPolicy === "never_suspend" || patch.stallPolicy === "restart") {
            this.stallPolicy = patch.stallPolicy
        }
        if (typeof patch.stallThresholdMs === "number" && patch.stallThresholdMs >= 0) {
            this.stallThresholdMsOverride = patch.stallThresholdMs
        }
        // A raise may let queued launchers proceed.
        this.drainQueues()
        return this.getConcurrencyStatus()
    }

    /** List all tracked solver instances */
    list(): SolverInstance[] {
        return [...this.solvers.values()]
    }

    async listAll(): Promise<SolverInstance[]> {
        const items = new Map<string, SolverInstance>()
        for (const solver of this.solvers.values()) items.set(solver.id, solver)

        // Query docker ps to know which containers are actually running (for post-restart accuracy)
        let runningContainerNames = new Set<string>()
        try {
            // docker ps --filter may fail silently in WSL if docker.exe doesn't support the same flags.
            // Use `docker ps -a` (no filter) as primary, then filter in JS for reliability.
            const { stdout, exitCode } = await this.dockerCli(["ps", "-a", "--filter", `name=${SOLVER_NAME_PREFIX}-`, "--format", "{{.Names}}"])
            if (exitCode === 0 && stdout) {
                runningContainerNames = new Set(stdout.split("\n").filter(Boolean))
            } else {
                // Fallback: unfiltered docker ps -a, grep client-side
                const { stdout: raw } = await this.dockerCli(["ps", "-a", "--format", "{{.Names}}"])
                const prefix = `${SOLVER_NAME_PREFIX}-`
                runningContainerNames = new Set(
                    raw.split("\n").filter(n => n.startsWith(prefix))
                )
            }
            console.log(`[runtime] listAll: docker ps found ${runningContainerNames.size} solver container(s): ${[...runningContainerNames].join(", ") || "(none)"}`)
        } catch {
            console.warn("[runtime] listAll: docker ps failed — containers from disk may show as stopped")
        }

        let solverIds: string[] = []
        try {
            solverIds = (await readdir(SOLVERS_DIR, { withFileTypes: true }))
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name)
            console.log(`[runtime] listAll: ${solverIds.length} solver dir(s) on disk: ${solverIds.map(id => id.slice(0, 8)).join(", ") || "(none)"}`)
        } catch {
            console.log(`[runtime] listAll: no solver dirs at ${SOLVERS_DIR}, returning ${items.size} in-memory solver(s)`)
            return [...items.values()].sort((a, b) => b.createdAt - a.createdAt)
        }

        for (const solverId of solverIds) {
            if (items.has(solverId)) continue
            const startup = await readStartup(solverStartupPath(solverId))
            const mainSession = await readMessagesFromSessionDir(solverSessionDir(solverId), { limit: 5 })
            const startupInit =
                startup && typeof startup === "object" && "init" in startup
                    ? (startup as { init?: { promptName?: string; task?: string; challengeId?: string; containerLabel?: string; autonomousTaskId?: string } }).init
                    : undefined
            const label = startupInit?.containerLabel?.trim() || undefined
            // Container names: "tch-solver-{id}" or "tch-solver-{label}-{id}"
            // Match by checking if any docker ps name ends with the solverId segment.
            const isDockerRunning = [...runningContainerNames].some(name => {
                const nameAfterPrefix = name.startsWith(`${SOLVER_NAME_PREFIX}-`) ? name.slice(`${SOLVER_NAME_PREFIX}-`.length) : ""
                const parts = nameAfterPrefix.split("-")
                return parts[parts.length - 1] === solverId
            })
            // Resolve the actual container name (prefer the one from docker ps)
            const matchedName = [...runningContainerNames].find(name => name.endsWith(`-${solverId}`))
            const containerName = matchedName ?? (label ? `${SOLVER_NAME_PREFIX}-${label}-${solverId}` : `${SOLVER_NAME_PREFIX}-${solverId}`)
            const status = isDockerRunning ? "running"
                : getAssistantError(mainSession.messages) ? "error"
                : "stopped"
            const createdAt = await getStableSolverCreatedAt(solverId, startup, mainSession.createdAt)
            items.set(solverId, {
                id: solverId,
                containerId: containerName,
                name: containerName,
                promptName: startupInit?.promptName ?? "unknown",
                task: startupInit?.task ?? "",
                challengeId: startupInit?.challengeId?.trim() || undefined,
                containerLabel: startupInit?.containerLabel?.trim() || undefined,
                autonomousTaskId: startupInit?.autonomousTaskId?.trim() || undefined,
                status,
                createdAt,
                error: getAssistantError(mainSession.messages),
            })
        }

        return [...items.values()].sort((a, b) => b.createdAt - a.createdAt)
    }

    /** Get a solver by ID */
    get(solverId: string): SolverInstance | undefined {
        return this.solvers.get(solverId)
    }

    async getDetails(solverId: string, opts?: { messageLimit?: number }): Promise<RuntimeSolverDetails | undefined> {
        const solver = this.get(solverId) ?? (await this.listAll()).find((item) => item.id === solverId)
        if (!solver) return undefined

        const startup = await readStartup(solverStartupPath(solverId))
        const mainSession = await readMessagesFromSessionDir(solverSessionDir(solverId), { limit: opts?.messageLimit })
        const liveMessages = this.liveMainThreadMessages.get(solverId) ?? []
        const mergedMessages = mergeMainThreadMessages(mainSession.messages, liveMessages)
        const threads: RuntimeMessageThread[] = [
            {
                id: `${solverId}:main`,
                solverId,
                kind: "main",
                label: "Main",
                promptName: solver.promptName,
                task: solver.task,
                sessionId: mainSession.sessionId,
                createdAt: mainSession.createdAt,
                messages: mergedMessages,
                messageCount: mainSession.totalCount,
            },
        ]

        const subagentsDir = resolve(solverWorkspaceDir(solverId), ".subagents")
        try {
            const entries = await readdir(subagentsDir, { withFileTypes: true })
            for (const entry of entries) {
                if (!entry.isDirectory()) continue
                const subagentDir = resolve(subagentsDir, entry.name)
                const subStartup = await readStartup(resolve(subagentDir, "startup.json"))
                const subSession = await readMessagesFromSessionDir(resolve(subagentDir, "session"), { limit: opts?.messageLimit })
                const init =
                    subStartup && typeof subStartup === "object" && "init" in subStartup
                        ? (subStartup as { init?: { promptName?: string; task?: string; parentToolCallId?: string } }).init
                        : undefined
                threads.push({
                    id: `${solverId}:subagent:${entry.name}`,
                    solverId,
                    kind: "subagent",
                    label: entry.name,
                    parentToolCallId: init?.parentToolCallId?.trim() || undefined,
                    promptName: init?.promptName,
                    task: init?.task,
                    sessionId: subSession.sessionId,
                    createdAt: subSession.createdAt,
                    messages: subSession.messages,
                    messageCount: subSession.totalCount,
                })
            }
        } catch {}

        const observerSessionDir = resolve(solverSessionDir(solverId), ".observer")
        if (await pathExists(observerSessionDir)) {
            const observerSession = await readMessagesFromSessionDir(observerSessionDir, { limit: opts?.messageLimit })
            threads.push(...splitObserverThreads(solverId, observerSession, opts?.messageLimit))
        }

        threads.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
        return { solver, threads, startup }
    }

    /** Remove a stopped solver from tracking */
    remove(solverId: string) {
        const solver = this.solvers.get(solverId)
        if (solver && (solver.status === "stopped" || solver.status === "error")) {
            this.solvers.delete(solverId)
            this.clearSolverRuntimeState(solverId)
        }
    }

    /** Delete a solver. Archives data by default (recoverable).
     *  Pass skipArchive=true for fast bulk cleanup that purges immediately. */
    async deleteSolver(solverId: string, opts?: { skipArchive?: boolean }) {
        const solver = this.solvers.get(solverId)
        if (solver && (solver.status === "running" || solver.status === "starting" || solver.status === "stopping" || solver.status === "idle")) {
            throw new Error(`Solver ${solverId} is still running`)
        }

        this.solvers.delete(solverId)
        this.clearSolverRuntimeState(solverId)

        const sourceDir = solverDir(solverId)
        if (!(await pathExists(sourceDir))) return

        // Fast path: skip archiving, just nuke the directory
        if (opts?.skipArchive) {
            await removeSolverDir(sourceDir)
            return
        }

        // Archive path: move to archive_solvers for potential recovery
        await mkdir(ARCHIVE_SOLVERS_DIR, { recursive: true })
        let archiveDir = resolve(ARCHIVE_SOLVERS_DIR, solverId)
        if (await pathExists(archiveDir)) {
            const stamp = new Date().toISOString().replace(/[:.]/g, "-")
            archiveDir = resolve(ARCHIVE_SOLVERS_DIR, `${solverId}-${stamp}`)
        }

        try {
            await rename(sourceDir, archiveDir)
        } catch (err: any) {
            const code = err?.code
            if (code === "EACCES" || code === "EXDEV" || code === "EPERM") {
                await cp(sourceDir, archiveDir, { recursive: true, force: true })
                await removeSolverDir(sourceDir)
            } else {
                throw err
            }
        }
    }

    /** Stop all running solvers */
    async stopAll() {
        const running = [...this.solvers.values()].filter((s) => s.status === "running" || s.status === "starting" || s.status === "idle")
        await Promise.allSettled(running.map((s) => this.stopSolver(s.id)))
    }

    /** Enumerate stopped tch-solver-* containers DIRECTLY from Docker (source of truth),
     *  classifying each as orphan (no solver dir on disk) or disk-known. Used by the
     *  cleanup preview UI. Safe to call even when Docker is unavailable (returns []). */
    async listOrphanContainers(): Promise<OrphanContainerInfo[]> {
        const entries = await this.listStoppedDockerContainers()
        if (entries.length === 0) return []
        return Promise.all(entries.map(async (e) => {
            const solverId = parseSolverIdFromName(e.name)
            const orphan = solverId === "" ? true : !(await pathExists(solverDir(solverId)))
            return { name: e.name, status: e.status, size: e.size, age: e.age, solverId, orphan }
        }))
    }

    /** Query `docker system df` and return the Containers/Images/Build-Cache rows.
     *  Returns a zeroed DockerDiskInfo on any failure (Docker down, parse error) —
     *  never throws, since this is advisory info for the cleanup UI. */
    async systemDf(): Promise<DockerDiskInfo> {
        const empty: DockerDiskInfo = {
            containers: { total: 0, active: 0, size: "0B", reclaimable: "0B" },
            images: { total: 0, active: 0, size: "0B", reclaimable: "0B" },
            buildCache: { total: 0, active: 0, size: "0B", reclaimable: "0B" },
        }
        try {
            const { stdout, exitCode } = await this.dockerCli(["system", "df", "--format", "{{json .}}"])
            if (exitCode !== 0 || !stdout) return empty
            const rows = stdout.split("\n").filter(Boolean).map((line) => {
                try { return JSON.parse(line) as { Type?: string; TotalCount?: string; Active?: string; Size?: string; Reclaimable?: string } }
                catch { return null }
            }).filter((v): v is NonNullable<typeof v> => v !== null)
            const num = (s: string | undefined) => Number.parseInt((s ?? "0").replace(/[^0-9]/g, ""), 10) || 0
            const pick = (type: string) => rows.find((r) => r.Type === type)
            const c = pick("Containers")
            const i = pick("Images")
            const b = pick("Build Cache")
            return {
                containers: { total: num(c?.TotalCount), active: num(c?.Active), size: c?.Size ?? "0B", reclaimable: c?.Reclaimable ?? "0B" },
                images: { total: num(i?.TotalCount), active: num(i?.Active), size: i?.Size ?? "0B", reclaimable: i?.Reclaimable ?? "0B" },
                buildCache: { total: num(b?.TotalCount), active: num(b?.Active), size: b?.Size ?? "0B", reclaimable: b?.Reclaimable ?? "0B" },
            }
        } catch {
            return empty
        }
    }

    /** Internal: list stopped (exited) tch-solver-* containers from Docker.
     *  Returns parsed TSV rows [{id, name, status, size, age}]. Uses --filter
     *  status=exited with a client-side fallback (WSL reliability — see listAll). */
    private async listStoppedDockerContainers(): Promise<Array<{ id: string; name: string; status: string; size: string; age: string }>> {
        const fmt = "{{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Size}}\t{{.RunningFor}}"
        const parseRows = (out: string, requireExited: boolean) =>
            out.split("\n").filter(Boolean).map((line) => {
                const [id, name, status, size, age] = line.split("\t")
                return { id: id ?? "", name: name ?? "", status: status ?? "", size: size ?? "", age: age ?? "" }
            }).filter((r) => r.id && r.name.startsWith(`${SOLVER_NAME_PREFIX}-`) && (!requireExited || r.status.startsWith("Exited")))

        try {
            const { stdout, exitCode } = await this.dockerCli(["ps", "-a", "--filter", `name=${SOLVER_NAME_PREFIX}-`, "--filter", "status=exited", "--format", fmt])
            if (exitCode === 0 && stdout) return parseRows(stdout, false)
        } catch { /* fall through to unfiltered query */ }

        // Fallback: unfiltered ps, filter client-side to Exited rows (WSL-friendly)
        try {
            const { stdout } = await this.dockerCli(["ps", "-a", "--filter", `name=${SOLVER_NAME_PREFIX}-`, "--format", fmt])
            return parseRows(stdout, true)
        } catch {
            return []
        }
    }

    /** Clean up ALL stopped tch-solver-* containers and their solver dirs.
     *
     *  Docker is the source of truth — this catches "orphan" containers whose
     *  solver dir never existed or was already removed (crashed-at-launch,
     *  Exited (127)/(255), externally-deleted dirs). The previous disk-driven
     *  implementation missed these entirely.
     *
     *  Flow: (1) snapshot reclaimable size, (2) docker rm -f all exited
     *  tch-solver-* containers (batch then per-id fallback), (3) for those with
     *  a valid solverId AND a solver dir, bulk-delete dirs via removeSolverDirs.
     *
     *  On startup, {@link sweepStoppedContainers} runs the SAME container sweep
     *  proactively via {@link reconnectToRunningContainers}, so dead containers
     *  never pile up between manual cleanups. */
    async cleanupStoppedContainers(): Promise<CleanupStoppedResult> {
        // Snapshot reclaimable size BEFORE deletion for the UI's "disk reclaimed" line.
        let diskReclaimed: string | undefined
        try {
            const df = await this.systemDf()
            if (df.containers.reclaimable && df.containers.reclaimable !== "0B") {
                diskReclaimed = df.containers.reclaimable
            }
        } catch { /* advisory only */ }

        const entries = await this.listStoppedDockerContainers()
        if (entries.length === 0) {
            return { deleted: 0, orphanOnly: 0, skipped: 0, errors: [], ...(diskReclaimed ? { diskReclaimed } : {}) }
        }

        // Phase 1: batch docker rm -f all exited containers; fall back to per-id on failure.
        const allIds = entries.map((e) => e.id).filter(Boolean)
        let removedIds = new Set<string>()
        if (allIds.length > 0) {
            try {
                const { exitCode } = await this.dockerCli(["rm", "-f", ...allIds])
                if (exitCode === 0) {
                    removedIds = new Set(allIds)
                }
            } catch { /* fall through to per-id */ }
            if (removedIds.size === 0) {
                // Per-id fallback — best-effort, collect what actually got removed.
                const results = await Promise.allSettled(
                    allIds.map((id) => this.dockerCli(["rm", "-f", id]).then((r) => (r.exitCode === 0 ? id : null)))
                )
                for (const r of results) {
                    if (r.status === "fulfilled" && r.value) removedIds.add(r.value)
                }
            }
        }

        // Phase 2: for removed containers with a valid solverId, clear in-memory state
        // and resolve disk dirs IN PARALLEL (pathExists × N was the old serial bottleneck).
        // Pure orphans (no dir) need no further work.
        const removedValid = entries.filter((e) => removedIds.has(e.id) && parseSolverIdFromName(e.name) !== "")
        const removedMalformed = entries.filter((e) => removedIds.has(e.id) && parseSolverIdFromName(e.name) === "").length
        const dirChecks = await Promise.all(
            removedValid.map(async (entry) => {
                const solverId = parseSolverIdFromName(entry.name)
                this.solvers.delete(solverId)
                this.clearSolverRuntimeState(solverId)
                const dir = solverDir(solverId)
                return { solverId, dir, exists: await pathExists(dir) }
            }),
        )
        const dirs = dirChecks.filter((c) => c.exists).map((c) => c.dir)
        const orphanOnly = (removedValid.length - dirs.length) + removedMalformed
        const errors: string[] = []

        // Phase 3: bulk-delete solver dirs (handles root-owned bind-mount files).
        if (dirs.length > 0) {
            const rmErrors = await removeSolverDirs(dirs)
            errors.push(...rmErrors)
        }

        const deleted = removedIds.size
        return { deleted, orphanOnly, skipped: 0, errors, ...(diskReclaimed ? { diskReclaimed } : {}) }
    }

    /** Prune dangling/unused Docker build cache (`docker builder prune -f`).
     *  Returns the reclaimable size string seen BEFORE pruning (best-effort) —
     *  the actual freed amount isn't reported by the CLI in a stable format.
     *  Never throws: build-cache prune is opportunistic disk reclaim. */
    async pruneBuildCache(): Promise<{ ok: boolean; reclaimableBefore?: string; error?: string }> {
        let reclaimableBefore: string | undefined
        try {
            const df = await this.systemDf()
            if (df.buildCache.reclaimable && df.buildCache.reclaimable !== "0B") {
                reclaimableBefore = df.buildCache.reclaimable
            }
        } catch { /* advisory */ }
        try {
            const { exitCode, stderr } = await this.dockerCli(["builder", "prune", "-f"])
            if (exitCode !== 0) {
                return { ok: false, ...(reclaimableBefore ? { reclaimableBefore } : {}), error: stderr || `builder prune exited ${exitCode}` }
            }
            return { ok: true, ...(reclaimableBefore ? { reclaimableBefore } : {}) }
        } catch (err) {
            return { ok: false, ...(reclaimableBefore ? { reclaimableBefore } : {}), error: err instanceof Error ? err.message : String(err) }
        }
    }

    /** Proactive startup sweep: remove stopped tch-solver-* containers so dead
     *  ones never accumulate between manual cleanups. Shares the Docker-direct
     *  enumeration with {@link cleanupStoppedContainers} but skips the UI-facing
     *  disk-size snapshot and is fire-and-forget. Called by reconnect on startup
     *  BEFORE the reconnect scan, so only genuinely running containers are left
     *  for reconnect to consider. */
    private async sweepStoppedContainers(): Promise<void> {
        try {
            const entries = await this.listStoppedDockerContainers()
            if (entries.length === 0) return
            const allIds = entries.map((e) => e.id).filter(Boolean)
            let removed = 0
            if (allIds.length > 0) {
                try {
                    const { exitCode } = await this.dockerCli(["rm", "-f", ...allIds])
                    if (exitCode === 0) removed = allIds.length
                } catch { /* ignore — best-effort */ }
                if (removed === 0) {
                    // Per-id fallback
                    const results = await Promise.allSettled(
                        allIds.map((id) => this.dockerCli(["rm", "-f", id]).then((r) => (r.exitCode === 0 ? id : "")))
                    )
                    removed = results.filter((r) => r.status === "fulfilled" && r.value).length
                }
            }
            // Clear in-memory state for any removed container we happened to track.
            for (const entry of entries) {
                const solverId = parseSolverIdFromName(entry.name)
                if (solverId && this.solvers.has(solverId)) {
                    this.solvers.delete(solverId)
                    this.clearSolverRuntimeState(solverId)
                }
            }
            if (removed > 0) {
                console.log(`[runtime] sweepStoppedContainers: removed ${removed} stopped container(s) on startup`)
            }
        } catch (err) {
            console.warn(`[runtime] sweepStoppedContainers: failed — ${err instanceof Error ? err.message : String(err)}`)
        }
    }

    /** Bulk-delete stopped/error solvers, skipping archives for speed.
     *  Removes Docker containers first, then deletes all directories
     *  in a single Docker Alpine invocation. Much faster than one-by-one. */
    async bulkDeleteSolvers(ids: string[]): Promise<{ deleted: number; errors: string[] }> {
        const errors: string[] = []
        let deleted = 0

        // Phase 1: Remove Docker containers and clear state (fast, parallel)
        const dirsToDelete: string[] = []
        const containerIds: string[] = []

        for (const id of ids) {
            const solver = this.solvers.get(id)
            if (solver && (solver.status === "running" || solver.status === "starting" || solver.status === "stopping" || solver.status === "idle")) {
                errors.push(`${id}: still running (${solver.status})`)
                continue
            }
            if (solver) containerIds.push(solver.containerId)
            this.solvers.delete(id)
            this.clearSolverRuntimeState(id)

            const dir = solverDir(id)
            if (await pathExists(dir)) dirsToDelete.push(dir)
            deleted++
        }

        // Remove Docker containers in parallel
        if (containerIds.length > 0) {
            await Promise.allSettled(
                containerIds.map(cid =>
                    this.dockerCli(["rm", "-f", cid]).catch(() => {})
                )
            )
        }

        // Phase 2: Bulk-delete all solver directories with one Docker run
        if (dirsToDelete.length > 0) {
            const rmErrors = await removeSolverDirs(dirsToDelete)
            errors.push(...rmErrors)
        }

        return { deleted, errors }
    }

    /** Enumerate archived solver sessions under ARCHIVE_SOLVERS_DIR (the
     *  deleteSolver()-archive path). Invisible to listAll(), so this is the only
     *  way to surface them for cleanup. Fast: one stat per dir + one small JSON
     *  read, parallelized with a concurrency cap — no recursive size walk. */
    async listArchivedSolvers(): Promise<ArchivedSolverEntry[]> {
        let names: string[]
        try {
            const dirents = await readdir(ARCHIVE_SOLVERS_DIR, { withFileTypes: true })
            names = dirents.filter(d => d.isDirectory()).map(d => d.name)
        } catch {
            return []
        }

        const CONCURRENCY = 16
        const entries = new Array<ArchivedSolverEntry | undefined>(names.length)
        let idx = 0
        async function worker() {
            while (true) {
                const i = idx++
                if (i >= names.length) break
                entries[i] = await describeArchive(names[i])
            }
        }
        // run a bounded pool
        const pool: Promise<void>[] = []
        for (let i = 0; i < Math.min(CONCURRENCY, names.length); i++) pool.push(worker())
        await Promise.all(pool)

        const out = entries.filter((e): e is ArchivedSolverEntry => e !== undefined)
        return out.sort((a, b) => b.createdAt - a.createdAt)
    }

    /** Compute on-disk sizes for a set of archive entryIds, lazily for the
     *  currently visible page. No shell `du` (hangs on the WSL 9p mount); uses
     *  an in-process recursive walk, cached by entryId+mtime. */
    async computeArchiveSizes(entryIds: string[]): Promise<Record<string, number>> {
        const out: Record<string, number> = {}
        const ids = entryIds.filter(id => ARCHIVE_ENTRY_ID_RE.test(id))
        const CONCURRENCY = 8
        let idx = 0
        async function worker() {
            while (true) {
                const i = idx++
                if (i >= ids.length) break
                const id = ids[i]
                try {
                    const dir = archiveDir(id)
                    const st = await stat(dir)
                    const cacheKey = `${id}@${st.mtimeMs}`
                    const cached = archiveSizeCache.get(cacheKey)
                    if (cached !== undefined) {
                        out[id] = cached
                    } else {
                        const bytes = await walkDirSize(dir)
                        archiveSizeCache.set(cacheKey, bytes)
                        out[id] = bytes
                    }
                } catch {
                    out[id] = 0
                }
            }
        }
        const workers: Promise<void>[] = []
        for (let i = 0; i < Math.min(CONCURRENCY, ids.length); i++) workers.push(worker())
        await Promise.all(workers)
        return out
    }

    /** Delete a single archived solver session (delegates to bulk). */
    async deleteArchivedSolver(entryId: string): Promise<ArchiveDeleteResult> {
        return this.bulkDeleteArchives([entryId])
    }

    /** Permanently delete archived solver dirs. Validates entryId shape
     *  (rejects traversal/absolute paths), fs.rm user-owned files directly, and
     *  routes root-owned leftovers through removeArchiveDirs (Docker-root rm).
     *  Partial success is reported per-entry; one bad dir never fails the whole
     *  batch. */
    async bulkDeleteArchives(entryIds: string[]): Promise<ArchiveDeleteResult> {
        const results: string[] = []
        const errors: string[] = []
        let deleted = 0
        const remaining: string[] = []

        for (const id of entryIds) {
            if (typeof id !== "string" || !ARCHIVE_ENTRY_ID_RE.test(id) || id.includes("..") || id.startsWith("/")) {
                errors.push(`${id}: invalid entry id`)
                results.push(`skipped invalid archive: ${id}`)
                continue
            }
            const dir = archiveDir(id)
            let ok = false
            try {
                await rm(dir, { recursive: true, force: true })
                ok = true
            } catch (err: any) {
                if (err?.code === "EACCES" || err?.code === "EPERM") {
                    remaining.push(dir)
                } else if (err?.code === "ENOENT") {
                    ok = true // already gone — count as deleted
                } else {
                    errors.push(`${id}: ${err.message}`)
                }
            }
            if (ok) {
                deleted++
                results.push(`deleted archive: ${id}`)
            }
        }

        if (remaining.length > 0) {
            const rmErrors = await removeArchiveDirs(remaining)
            errors.push(...rmErrors)
            // removeArchiveDirs reports only failures; re-check existence to
            // decide which each remaining dir actually got removed.
            for (const dir of remaining) {
                const id = dir.split("/").pop() ?? dir
                let gone = false
                try { gone = !(await pathExists(dir)) } catch { gone = false }
                if (gone) {
                    deleted++
                    results.push(`deleted archive: ${id}`)
                } else {
                    results.push(`failed archive: ${id}`)
                }
            }
        }

        // clear size cache for deleted entries
        for (const id of [...entryIds]) {
            for (const key of [...archiveSizeCache.keys()]) {
                if (key.startsWith(`${id}@`)) archiveSizeCache.delete(key)
            }
        }

        return { ok: true, deleted, errors, results }
    }

    /** Scan for running Docker containers on startup and reconnect to them */
    async reconnectToRunningContainers(): Promise<SolverInstance[]> {
        // ── Phase 0: sweep stopped (exited) tch-solver-* containers BEFORE reconnecting.
        //  Orphan containers (crashed-at-launch, Exited (127)/(255), externally-deleted
        //  solver dirs) pile up forever if not removed here — this is the proactive
        //  counterpart to cleanupStoppedContainers(). Reusing the Docker-direct
        //  enumeration avoids the disk-driven blind spot of listAll().
        await this.sweepStoppedContainers()

        // Use unfiltered docker ps -a with client-side filtering for WSL reliability
        let names: string[] = []
        try {
            const { stdout, exitCode } = await this.dockerCli(["ps", "-a", "--filter", `name=${SOLVER_NAME_PREFIX}-`, "--format", "{{.Names}}"])
            if (exitCode === 0 && stdout) {
                names = stdout.split("\n").filter(Boolean)
            } else {
                // Fallback: unfiltered, filter in JS
                const { stdout: raw } = await this.dockerCli(["ps", "-a", "--format", "{{.Names}}"])
                const prefix = `${SOLVER_NAME_PREFIX}-`
                names = raw.split("\n").filter(n => n.startsWith(prefix))
            }
        } catch {
            console.warn("[runtime] reconnectToRunningContainers: docker ps failed")
            return []
        }
        console.log(`[runtime] reconnectToRunningContainers: found ${names.length} solver container(s): ${names.join(", ") || "(none)"}`)
        if (names.length === 0) return []

        const reconnected: SolverInstance[] = []
        for (const containerName of names) {
            try {
                // Extract solver id from container name: "tch-solver-<id>" or "tch-solver-<label>-<id>"
                // The id is the last segment after the prefix
                const nameAfterPrefix = containerName.slice(`${SOLVER_NAME_PREFIX}-`.length)
                // id is the last 8-char UUID segment. Container name format:
                // tch-solver-<id> or tch-solver-<label>-<id>
                // Since the id is 8 chars of lowercase hex, find the last occurrence
                const parts = nameAfterPrefix.split("-")
                const solverId = parts[parts.length - 1] ?? nameAfterPrefix

                // Skip if we already track this solver
                if (this.solvers.has(solverId)) continue

                // Read metadata from disk
                const startup = await readStartup(solverStartupPath(solverId))
                const startupInit =
                    startup && typeof startup === "object" && "init" in startup
                        ? (startup as { init?: { promptName?: string; task?: string; challengeId?: string; containerLabel?: string; autonomousTaskId?: string } }).init
                        : undefined

                // Check if the solver dir exists; if not, this container doesn't belong to us
                if (!(await pathExists(solverDir(solverId)))) continue

                const mainSession = await readMessagesFromSessionDir(solverSessionDir(solverId), { limit: 5 })
                const createdAt = await getStableSolverCreatedAt(solverId, startup, mainSession.createdAt)

                const solver: SolverInstance = {
                    id: solverId,
                    containerId: containerName,
                    name: containerName,
                    promptName: startupInit?.promptName ?? "unknown",
                    task: startupInit?.task ?? "",
                    challengeId: startupInit?.challengeId?.trim() || undefined,
                    containerLabel: startupInit?.containerLabel?.trim() || undefined,
                    autonomousTaskId: startupInit?.autonomousTaskId?.trim() || undefined,
                    status: "running",
                    createdAt,
                }
                this.solvers.set(solverId, solver)

                // Re-claim the running slot this solver holds. reconnect only
                // ever re-claims solvers whose container is actually running, so
                // each one holds a slot — refill the slot ledger so post-restart
                // runningCount/labelActive are truthful. Without this, the
                // rehydrated queue (rehydrateQueuedLaunches) would over-launch
                // past maxRunning and the concurrency panel would under-count.
                const reconLabel = solver.containerLabel ?? ""
                this.slotHeld.set(solverId, reconLabel)
                this.runningCount += 1
                this.labelActive.set(reconLabel, (this.labelActive.get(reconLabel) ?? 0) + 1)

                // Re-attach to the running container
                try {
                    const attachProc = this.attachToContainer(containerName)
                    this.procs.set(solverId, attachProc)
                    // Start reading events without init handshake (container is already initialized)
                    this.readStream(solverId, attachProc, { skipInit: true })
                    this.startHeartbeat(solverId)
                    reconnected.push(solver)
                } catch (attachError) {
                    console.error(`[runtime:${solverId}] Failed to attach to running container ${containerName}:`, formatError(attachError))
                    solver.status = "error"
                    solver.error = `Reconnect attach failed: ${attachError instanceof Error ? attachError.message : String(attachError)}`
                    // We refilled the slot above; attach failed so we won't track
                    // this solver's lifecycle — release the slot to avoid a leak.
                    this.releaseSolverSlot(solverId)
                    reconnected.push(solver)
                }
            } catch (error) {
                console.error(`[runtime] Failed to reconnect to container ${containerName}:`, formatError(error))
            }
        }

        if (reconnected.length > 0) {
            console.log(`[runtime] Reconnected to ${reconnected.length} running container(s): ${reconnected.map((s) => s.id).join(", ")}`)
        }
        return reconnected
    }

    /** Rehydrate queued/starting solvers that were on disk when the host exited
     *  but never reached a running container (so reconnect could not claim them).
     *  Fires after reconnect so already-re-claimed solvers are skipped. Waits for
     *  the Docker image to be ready (init kicks the build off in the background),
     *  then re-enters each ledger record through the normal launch() path in FIFO
     *  order. Idempotent: a per-process guard prevents concurrent rehydrate runs,
     *  and per-solver `this.solvers.has()` skips anything already tracked.
     *
     *  Failures (image build failed, Docker down, individual launch error) are
     *  non-fatal: the ledger entry survives so the next reconnect/rehydrate retry
     *  can pick it up — nothing is dropped unless launch() itself clears it on
     *  terminal failure. */
    async rehydrateQueuedLaunches(): Promise<{ rehydrated: number; skipped: number }> {
        if (this.rehydrateInFlight) return { rehydrated: 0, skipped: 0 }
        this.rehydrateInFlight = true
        try {
            const records = listQueuedLaunches()
            if (records.length === 0) return { rehydrated: 0, skipped: 0 }
            console.log(`[runtime] rehydrateQueuedLaunches: ${records.length} pending launch(es) on disk`)

            // Launching needs Docker + a built image. init() starts the image
            // build in the background and returns once the daemon is reachable —
            // so at reconnect time the image is usually still building. Wait for
            // it (bounded; a build failure leaves the ledger intact for retry).
            if (!await this.waitForImageReady()) {
                console.warn("[runtime] rehydrateQueuedLaunches: image not ready — deferring (ledger retained)")
                return { rehydrated: 0, skipped: 0 }
            }

            let rehydrated = 0
            let skipped = 0
            for (const rec of records) {
                // Already tracked (reconnect claimed it, or a concurrent path) —
                // stale ledger entry, drop it.
                if (this.solvers.has(rec.solverId)) {
                    clearQueuedLaunch(rec.solverId)
                    skipped += 1
                    continue
                }
                try {
                    // Re-enter the normal launch path. launch() re-persists the
                    // ledger entry (preserving the original FIFO order on conflict)
                    // and clears it once the container is running, or on failure.
                    // Passing the original solverId keeps identity stable across
                    // the restart.
                    await this.launch(rec.promptName, rec.task, rec.solverEnv, {
                        solverId: rec.solverId,
                        containerLabel: rec.containerLabel,
                        autonomousTaskId: rec.autonomousTaskId,
                        extraBinds: rec.extraBinds,
                    })
                    rehydrated += 1
                } catch (err) {
                    // Individual launch failure (e.g. transient Docker hiccup) —
                    // leave the ledger entry; the next reconnect/rehydrate can
                    // retry. Do NOT abort the whole batch.
                    console.warn(`[runtime] rehydrateQueuedLaunches: failed to relaunch ${rec.solverId} (will retry next restart): ${err instanceof Error ? err.message : String(err)}`)
                }
            }
            console.log(`[runtime] rehydrateQueuedLaunches: rehydrated ${rehydrated}, skipped ${skipped}`)
            return { rehydrated, skipped }
        } finally {
            this.rehydrateInFlight = false
        }
    }

    /** Wait for the Docker image to finish building, with a bounded timeout.
     *  Returns true if the image is ready, false on timeout/build-failure/Docker-down. */
    private async waitForImageReady(timeoutMs = 30 * 60_000): Promise<boolean> {
        if (this._imageReady) return true
        if (!this._dockerAvailable) return false
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
            if (this._imageReady) return true
            // If the build promise exists, await a slice of it; otherwise poll.
            if (this._imageBuildPromise) {
                try { await Promise.race([this._imageBuildPromise, new Promise((r) => setTimeout(r, 5000))]) } catch {
                    // build failed — image will never be ready this run
                    return false
                }
            } else {
                // No build in flight and not ready — kick one (matches init's
                // non-blocking start) and keep polling.
                this._startImageBuild()
                await new Promise((r) => setTimeout(r, 5000))
            }
        }
        return this._imageReady
    }

    private buildSolverRpcCommand(baseCmd: string[], solverEnv?: Record<string, string>): string[] {
        if (!solverEnv) return baseCmd
        const args = [...baseCmd]
        for (const [key, value] of Object.entries(solverEnv)) {
            if (!key.trim()) continue
            if (typeof value !== "string") continue
            if (!value.trim()) continue
            args.push("--env", `${key}=${value}`)
        }
        return args
    }

    private buildEnv(): string[] {
        const env: string[] = []
        if (this.config.env) {
            for (const [k, v] of Object.entries(this.config.env)) {
                env.push(`${k}=${v}`)
            }
        }
        return env
    }

    private readStream(solverId: string, proc: Subprocess<"pipe", "pipe", "pipe">, opts?: { skipInit?: boolean }): Promise<void> {
        const decoder = new TextDecoder()

        // Promise resolves when init response is received (or immediately for reconnect)
        let resolveInit!: () => void
        let rejectInit!: (err: Error) => void
        const initReady = new Promise<void>((res, rej) => {
            resolveInit = res
            rejectInit = rej
        })

        // For reconnect, skip the init handshake — the container is already initialized
        const skipInit = opts?.skipInit === true

        // Read stdout for JSONL events
        ;(async () => {
            const reader = proc.stdout.getReader()
            let buffer = ""
            let initResolved = skipInit
            if (skipInit) resolveInit()
            try {
                while (true) {
                    const { done, value } = await reader.read()
                    if (done) break
                    buffer += decoder.decode(value)
                    const parts = buffer.split("\n")
                    buffer = parts.pop()!
                    for (const line of parts) {
                        if (!line.trim()) continue
                        try {
                            // Record activity timestamp for health watchdog
                            this.recordReadActivity(solverId)

                            const parsed = JSON.parse(line)
                            if (isHostBridgeRequestEvent(parsed)) {
                                await this.handleHostBridgeRequest(solverId, parsed)
                                continue
                            }
                            if (parsed.type === "response") {
                                if (!initResolved && parsed.command === "init") {
                                    initResolved = true
                                    if (parsed.success) {
                                        resolveInit()
                                    } else {
                                        rejectInit(new Error(parsed.error ?? "init failed"))
                                    }
                                }
                                // Track ping responses for health watchdog.
                                if (parsed.command === "ping") {
                                    this.recordPong(solverId)
                                }
                                // ── Handle fatal solver / prompt errors ──
                                // When the initial prompt or a follow-up prompt fails with a
                                // non-transient error, the solver reports it as a "solver" or
                                // "prompt" error response.  Mark the solver as errored so the
                                // UI shows the correct status instead of misleading "idle".
                                if (!parsed.success && (parsed.command === "solver" || parsed.command === "prompt")) {
                                    const errMsg: string = typeof parsed.error === "string" && parsed.error.trim()
                                        ? parsed.error.trim()
                                        : `solver ${parsed.command} failed`
                                    const errSolver = this.solvers.get(solverId)
                                    if (errSolver && errSolver.status !== "error") {
                                        errSolver.status = "error"
                                        errSolver.error = errMsg
                                    }
                                    this.appendSolverStartupLog(solverId, `[solver-${parsed.command}-error] ${errMsg}`).catch(() => {})
                                }
                                continue
                            }
                            const event = parsed as AgentSessionEvent
                            const finalError = getAgentEndError(event)
                            if (event.type === "agent_end") {
                                this.recordAgentEnd(solverId, finalError)
                                // Transition to idle — solver process stays alive for follow-up commands.
                                // If the solver already has an error (from a fatal solver/prompt error
                                // response), keep the error status instead of overwriting to idle.
                                const idleSolver = this.solvers.get(solverId)
                                if (idleSolver && idleSolver.status === "running") {
                                    const goingIdle = !idleSolver.error
                                    idleSolver.status = goingIdle ? "idle" : "error"
                                    // idle = no slot: release the running slot immediately so the
                                    // next queued solver can start, without stopping this container
                                    // (it stays alive for follow-ups). On error it goes terminal →
                                    // clearSolverRuntimeState (finally block below) releases the slot.
                                    if (goingIdle) this.releaseSolverSlot(solverId)
                                }
                            }
                            this.emit(solverId, event)
                        } catch {
                            // ignore malformed stdout lines
                        }
                    }
                }
            } catch (error) {
                console.error(`[runtime:${solverId}] stdout reader failed`, formatError(error))
                const solver = this.solvers.get(solverId)
                if (solver && !solver.error) {
                    solver.error = error instanceof Error ? error.message : String(error)
                }
                await this.appendSolverStartupLog(solverId, `[stdout-reader-failed] ${formatError(error)}`)
                if (!initResolved) {
                    rejectInit(error instanceof Error ? error : new Error(String(error)))
                }
            } finally {
                // Set status BEFORE stopping heartbeat to close a race: if the
                // watchdog fires between these two statements, it must see the
                // updated (non-live) status and skip this solver.
                if (!initResolved) {
                    rejectInit(new Error("solver process exited before init response"))
                }
                const solver = this.solvers.get(solverId)
                if (solver && (solver.status === "running" || solver.status === "starting" || solver.status === "stopping" || solver.status === "idle")) {
                    solver.status = solver.error ? "error" : "stopped"
                }
                this.stopHeartbeat(solverId)
                this.clearSolverRuntimeState(solverId)
            }
        })().catch((error) => {
            console.error(`[runtime:${solverId}] stdout loop crashed`, formatError(error))
        })

        // Read stderr (log for debugging)
        ;(async () => {
            try {
                const reader = proc.stderr.getReader()
                while (true) {
                    const { done, value } = await reader.read()
                    if (done) break
                    const text = decoder.decode(value).trim()
                    if (!text) continue
                    console.error(`[solver:${solverId}:stderr]`, text)
                    await this.appendSolverStartupLog(solverId, `[stderr] ${text}`)
                }
            } catch (error) {
                console.error(`[runtime:${solverId}] stderr reader failed`, formatError(error))
                await this.appendSolverStartupLog(solverId, `[stderr-reader-failed] ${formatError(error)}`)
            }
        })().catch((error) => {
            console.error(`[runtime:${solverId}] stderr loop crashed`, formatError(error))
        })

        return initReady
    }
}
