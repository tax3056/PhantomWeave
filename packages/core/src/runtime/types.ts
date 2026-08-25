import { TCH_AGENT_HOME_DIR } from "../config/index"
import { resolve } from "path"
import type { Message } from "@mariozechner/pi-ai"
import type { AgentSessionEvent } from "@mariozechner/pi-coding-agent"
import type { HostBridgeRequestEvent } from "../challenge/host-bridge-types"
import type { RpcCommand } from "../solver/rpc/rpc-types"

export const SOLVERS_DIR = resolve(TCH_AGENT_HOME_DIR, "solvers")
export const ARCHIVE_SOLVERS_DIR = resolve(TCH_AGENT_HOME_DIR, "archive_solvers")

export interface ContainerConfig {
    /** Docker image to use */
    image: string
    /** Extra environment variables */
    env?: Record<string, string>
    /** Extra volume binds (host:container format) */
    binds?: string[]
    /** Docker network mode */
    networkMode?: "bridge" | "host"
}

export interface SolverInstance {
    /** Unique solver ID */
    id: string
    /** Docker container ID */
    containerId: string
    /** Container name */
    name: string
    /** Prompt name used to create this solver */
    promptName: string
    /** Model name or id resolved for this solver */
    modelName?: string
    /** Initial task prompt given to the solver */
    task: string
    /** Bound challenge id when launched in challenge mode */
    challengeId?: string
    /** Label used for container naming and restart tracking */
    containerLabel?: string
    /** ID of the autonomous orchestrator task that launched this solver */
    autonomousTaskId?: string
    /** Current status
     *  - "queued": accepted for launch but waiting for a running-concurrency slot
     *  - "stalled": running but stdout has been silent past the stall threshold; still alive
     */
    status: "starting" | "running" | "idle" | "stopping" | "stopped" | "error" | "queued" | "stalled"
    /** Creation timestamp */
    createdAt: number
    /** Error message if status is "error" */
    error?: string
    /** Position in the launch queue when status === "queued" (0-based). Absent otherwise. */
    queuePosition?: number
    /** Per-container internal solver concurrency cap (tools/parallel work), propagated via env. */
    labelConcurrency?: number
}

export interface RuntimeMessageThread {
    id: string
    solverId: string
    kind: "main" | "subagent" | "observer"
    label: string
    parentToolCallId?: string
    promptName?: string
    task?: string
    sessionId?: string
    createdAt?: number
    messages: Message[]
    /** Total messages on disk (may exceed messages.length when paginated) */
    messageCount?: number
}

export interface RuntimeSolverDetails {
    solver: SolverInstance
    threads: RuntimeMessageThread[]
    startup?: unknown
}

/** A stopped tch-solver-* container discovered via Docker (the source of truth
 *  for cleanup). `orphan` is true when no matching solver dir exists on disk —
 *  these are invisible to the disk-driven `listAll()` and were previously
 *  impossible to clean up. */
export interface OrphanContainerInfo {
    /** Docker container name, e.g. "tch-solver-easm-https-example.com-a1b2c3d4" */
    name: string
    /** Raw docker ps status string, e.g. "Exited (127) 14 hours ago" */
    status: string
    /** Raw docker ps size string, e.g. "707MB (virtual 6.75GB)" */
    size: string
    /** Raw docker ps RunningFor string, e.g. "14 hours ago" */
    age: string
    /** Parsed solverId (last 8-hex segment), or "" if the name is malformed */
    solverId: string
    /** True when solverDir(solverId) does not exist — a pure orphan */
    orphan: boolean
}

/** Subset of `docker system df` for the Containers/Images/Build-Cache rows. */
export interface DockerDiskInfo {
    containers: { total: number; active: number; size: string; reclaimable: string }
    images: { total: number; active: number; size: string; reclaimable: string }
    buildCache: { total: number; active: number; size: string; reclaimable: string }
}

/** Result of cleanupStoppedContainers(). `orphanOnly` counts containers that had
 *  no matching solver dir on disk (the previously-uncleanable kind). */
export interface CleanupStoppedResult {
    /** Total containers removed */
    deleted: number
    /** Containers removed that had no disk dir (orphans) */
    orphanOnly: number
    /** Kept for frontend type compatibility — always 0 */
    skipped: number
    /** Per-directory removal errors (does not include container rm failures) */
    errors: string[]
    /** Reclaimable size string from `docker system df` BEFORE cleanup, if available */
    diskReclaimed?: string
}

/** Resolve an archive dir name to its on-disk path. `entryId` is either a bare
 *  solverId ("a1b2c3d4") or a stamp-suffixed duplicate ("a1b2c3d4-2026-08-05T16-58-27-071Z"). */
export function archiveDir(entryId: string) {
    return resolve(ARCHIVE_SOLVERS_DIR, entryId)
}

/** Per-label live occupancy for the concurrency snapshot. */
export interface RuntimeConcurrencyLabel {
    /** Configured running quota for this label (0 = unlimited, only global cap applies). */
    limit: number
    /** Solvers of this label currently occupying a running slot. */
    active: number
    /** Solvers of this label waiting in the FIFO queue. */
    queued: number
}

/** Live concurrency state, surfaced via GET /api/runtime/concurrency and SSE. */
export interface RuntimeConcurrencyStatus {
    /** Global cap on simultaneously running solvers (hot-tunable). */
    maxRunning: number
    /** Solvers currently occupying a running slot (running + starting + stalled).
     *  NOTE: idle solvers do NOT hold a slot — their slot is released the instant
     *  they go idle (agent_end), so the queue can drain into it. They stay alive
     *  for follow-ups and re-acquire a slot only when a prompt/steer/follow_up
     *  wakes them back to running. */
    running: number
    /** Solvers idle (task finished, container alive awaiting follow-up). Do not
     *  count against `running`/`maxRunning` — see the idle release model. */
    idle: number
    /** Solvers waiting for a slot. */
    queued: number
    /** Per-label live occupancy. */
    labelLimits: Record<string, RuntimeConcurrencyLabel>
    /** Current stall policy: never_suspend keeps slow solvers running (default). */
    stallPolicy: "never_suspend" | "restart"
    /** stdout silence (ms) before a solver is marked stalled. */
    stallThresholdMs: number
    /** Per-solver internal parallelism caps keyed by solverId. */
    perSolverConcurrency: Record<string, number>
}

/** One archived solver session under ARCHIVE_SOLVERS_DIR, enumerated by
 *  listArchivedSolvers(). Archives are produced by deleteSolver()'s default
 *  (archive, not skipArchive) path: the live solver dir is renamed here, and
 *  re-archiving the same solverId gets a `<id>-<ISOstamp>` suffix. */
export interface ArchivedSolverEntry {
    /** Full archive dir name — the unique key for delete/select.
     *  Either "<solverId>" or "<solverId>-<stamp>" for duplicate-at-archive-time. */
    entryId: string
    /** Bare solverId (8-hex, without the -stamp suffix). */
    solverId: string
    /** True when entryId is "<solverId>-<stamp>" form. */
    isDuplicate: boolean
    promptName: string
    /** Task text, truncated to ~160 chars for list preview. */
    task: string
    /** Target URL/IP extracted from task, if any. */
    target?: string
    /** Creation time (ms). Source preference: startup.json.createdAt →
     *  session JSONL filename parse → dir mtime. */
    createdAt: number
    /** Dir mtime (ms) — used as fallback createdAt and for age display. */
    dirMtime: number
    /** Size in bytes. 0 means "not computed" (lazy); UI fetches via
     *  computeArchiveSizes(). */
    sizeBytes: number
    /** containerLabel from startup.json/init-payload.json, if present. */
    containerLabel?: string
    /** Which metadata file was found: "startup" | "init-payload" | "none". */
    metaSource: "startup" | "init-payload" | "none"
}

/** Result of bulkDeleteArchives(). Mirrors the {ok, results} shape that the
 *  reports cleanup UI already renders, plus a deleted count and error list. */
export interface ArchiveDeleteResult {
    ok: boolean
    deleted: number
    errors: string[]
    /** Per-entry human-readable lines for UI display (e.g. "deleted archive: 0053726e"). */
    results: string[]
}

export type SolverEventHandler = (solverId: string, event: AgentSessionEvent) => void

export interface HostBridgeHandleContext {
    solverId: string
    action: HostBridgeRequestEvent["action"]
    params: unknown
    getSolverEnvValue: (key: string) => string | undefined
    getSolver?: () => SolverInstance | undefined
    getSolverStartup?: () => Promise<unknown | undefined>
    listSolvers?: () => SolverInstance[]
    sendCommand?: (solverId: string, command: RpcCommand) => void
}

export interface HostBridgeHandleResult {
    handled: boolean
    data?: unknown
}

export interface HostBridgeHandler {
    handle(context: HostBridgeHandleContext): Promise<HostBridgeHandleResult>
}

export function solverDir(solverId: string) {
    return resolve(SOLVERS_DIR, solverId)
}

export function solverSessionDir(solverId: string) {
    return resolve(SOLVERS_DIR, solverId, "session")
}

export function solverWorkspaceDir(solverId: string) {
    return resolve(SOLVERS_DIR, solverId, "workspace")
}

export function solverStartupPath(solverId: string) {
    return resolve(SOLVERS_DIR, solverId, "startup.json")
}
