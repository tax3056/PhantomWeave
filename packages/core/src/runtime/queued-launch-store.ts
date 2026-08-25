// Pending-Launch Ledger — SQLite-backed durable record of solvers that were
// QUEUED or MID-LAUNCH (starting, container not yet confirmed running) when the
// host process exited.
//
// Problem this solves: queued + starting-not-yet-container solvers live purely
// in `RuntimeManager.solvers` (in-memory). On restart, `reconnectToRunningContainers`
// only re-claims solvers whose Docker container is actually running — solvers
// that never got a container (queued) or were mid-`doLaunch` when the process
// died are LOST. The user wants the queue to survive a restart ("重启就不会流失").
//
// Design (mirrors the miniapp/EASM store idiom: bun:sqlite + WAL, ~/.tch-agent):
//   - persistQueuedLaunch() is called in launch() right after placeQueued(), for
//     BOTH the fast and slow path — so even a crash mid-fast-path-launch is
//     recoverable. The record carries everything needed to re-call launch()
//     (promptName, task, solverEnv, label, autonomousTaskId, extraBinds, order).
//   - clearQueuedLaunch() is called from runQueuedLaunch once the container is
//     confirmed RUNNING (reconnect will own it on future restarts) OR on
//     terminal launch failure (don't rehydrate a doomed launch).
//   - rehydrateQueuedLaunches() (in runtime.ts) reads the ledger after reconnect
//     and re-launches each record that reconnect did NOT claim, in FIFO order.
//
// Storage: ~/.tch-agent/queued-launches.db (WAL). The parent ~/.tch-agent always
// exists (it holds config/), so no async mkdir is needed — getDb() opens lazily
// and synchronously, like the sibling stores.

import { Database } from "bun:sqlite"
import { resolve } from "node:path"
import { TCH_AGENT_HOME_DIR } from "../config/index"

const DB_PATH = resolve(TCH_AGENT_HOME_DIR, "queued-launches.db")

let dbInstance: Database | null = null

/** A pending-launch record — everything `launch()` needs to re-enter the queue. */
export interface QueuedLaunchRecord {
    solverId: string
    promptName: string
    task: string
    /** Solver env (may include model pref / proxy). JSON-blobbed on disk. */
    solverEnv?: Record<string, string>
    containerLabel?: string
    autonomousTaskId?: string
    /** Extra host:container[:mode] binds (e.g. code-audit source mount). */
    extraBinds?: string[]
    /** Original creation time (ms) — preserved across rehydrate for ordering/display. */
    createdAt: number
    /** Monotonic insertion order — FIFO reconstruction is robust to ms collisions. */
    queueOrder: number
}

interface QueuedLaunchInput {
    solverId: string
    promptName: string
    task: string
    solverEnv?: Record<string, string>
    containerLabel?: string
    autonomousTaskId?: string
    extraBinds?: string[]
    createdAt: number
}

function getDb(): Database {
    if (!dbInstance) {
        dbInstance = new Database(DB_PATH, { create: true })
        dbInstance.exec("PRAGMA journal_mode = WAL")
        dbInstance.exec("PRAGMA synchronous = NORMAL")
        migrate(dbInstance)
    }
    return dbInstance
}

/** Initialize lazily once. Idempotent; safe to call from server boot or tests. */
export async function initQueuedLaunchStore(): Promise<void> {
    // Opening the DB creates the file; ~/.tch-agent already exists, so this is
    // just a touch to force lazy open + migrate on the main thread.
    getDb()
}

function migrate(db: Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS queued_launches (
            solver_id          TEXT PRIMARY KEY,
            prompt_name        TEXT NOT NULL,
            task               TEXT NOT NULL,
            solver_env         TEXT,
            container_label    TEXT,
            autonomous_task_id TEXT,
            extra_binds        TEXT,
            created_at         INTEGER NOT NULL,
            queue_order        INTEGER NOT NULL,
            status             TEXT NOT NULL DEFAULT 'queued',
            updated_at         INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_queued_launches_order ON queued_launches(queue_order ASC);
    `)
}

/** Next monotonic queue_order (1-based). Sync SELECT-then-upsert is safe because
 *  bun:sqlite calls are synchronous and launch() reaches here without an await
 *  gap (ensureReady resolves before placeQueued/persist). */
function nextQueueOrder(db: Database): number {
    const row = db.prepare("SELECT COALESCE(MAX(queue_order), 0) AS m FROM queued_launches").get() as { m: number } | undefined
    return (row?.m ?? 0) + 1
}

// ── Write ──

/** Upsert a pending-launch record. On conflict (same solverId re-persisted, e.g.
 *  a rehydrate relaunch of a still-on-disk record) the original queue_order and
 *  created_at are preserved — only the launch args refresh. Non-fatal: a DB
 *  hiccup never poisons the launch path. */
export function persistQueuedLaunch(rec: QueuedLaunchInput): void {
    try {
        const db = getDb()
        const now = Date.now()
        const order = nextQueueOrder(db)
        db.prepare(`
            INSERT INTO queued_launches
                (solver_id, prompt_name, task, solver_env, container_label,
                 autonomous_task_id, extra_binds, created_at, queue_order, status, updated_at)
            VALUES
                (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'queued', ?10)
            ON CONFLICT(solver_id) DO UPDATE SET
                prompt_name        = excluded.prompt_name,
                task               = excluded.task,
                solver_env         = excluded.solver_env,
                container_label    = excluded.container_label,
                autonomous_task_id = excluded.autonomous_task_id,
                extra_binds        = excluded.extra_binds,
                updated_at         = excluded.updated_at
                -- queue_order + created_at intentionally NOT overwritten: preserve
                -- the original FIFO position across a rehydrate re-persist.
        `).run(
            rec.solverId,
            rec.promptName,
            rec.task,
            rec.solverEnv ? JSON.stringify(rec.solverEnv) : null,
            rec.containerLabel ?? null,
            rec.autonomousTaskId ?? null,
            rec.extraBinds && rec.extraBinds.length ? JSON.stringify(rec.extraBinds) : null,
            rec.createdAt,
            order,
            now,
        )
    } catch (e) {
        console.warn("[queued-launch-store] persistQueuedLaunch failed (non-fatal):", e instanceof Error ? e.message : e)
    }
}

/** Remove a pending-launch record — called once the container is confirmed
 *  running (reconnect owns it) or on terminal launch failure. Non-fatal. */
export function clearQueuedLaunch(solverId: string): void {
    try {
        getDb().prepare("DELETE FROM queued_launches WHERE solver_id = ?1").run(solverId)
    } catch (e) {
        console.warn("[queued-launch-store] clearQueuedLaunch failed (non-fatal):", e instanceof Error ? e.message : e)
    }
}

// ── Read ──

function rowToRecord(row: any): QueuedLaunchRecord {
    return {
        solverId: row.solver_id,
        promptName: row.prompt_name,
        task: row.task,
        solverEnv: row.solver_env ? safeJson(row.solver_env) : undefined,
        containerLabel: row.container_label ?? undefined,
        autonomousTaskId: row.autonomous_task_id ?? undefined,
        extraBinds: row.extra_binds ? safeJson(row.extra_binds) : undefined,
        createdAt: row.created_at,
        queueOrder: row.queue_order,
    }
}

function safeJson(s: string): any {
    try { return JSON.parse(s) } catch { return null }
}

/** All pending-launch records in FIFO order (queue_order ascending). */
export function listQueuedLaunches(): QueuedLaunchRecord[] {
    try {
        const rows = db().prepare("SELECT * FROM queued_launches ORDER BY queue_order ASC").all() as any[]
        return rows.map(rowToRecord)
    } catch (e) {
        console.warn("[queued-launch-store] listQueuedLaunches failed (non-fatal):", e instanceof Error ? e.message : e)
        return []
    }
}

/** Count of pending records (used by tests / health). */
export function getQueuedLaunchCount(): number {
    try {
        const row = db().prepare("SELECT COUNT(*) AS n FROM queued_launches").get() as { n: number } | undefined
        return row?.n ?? 0
    } catch {
        return 0
    }
}

/** Wipe all records — test helper. */
export function clearAllQueuedLaunches(): void {
    try { getDb().exec("DELETE FROM queued_launches") } catch { /* ignore */ }
}

// `db` alias kept tiny and local so the read helpers read symmetrically with the
// write helpers (which use `getDb()` directly). Both resolve to the singleton.
function db(): Database { return getDb() }
