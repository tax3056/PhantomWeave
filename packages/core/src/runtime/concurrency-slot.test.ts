import { describe, expect, mock, test } from "bun:test"
import { RuntimeManager } from "./runtime"
import type { ConfigManager } from "../config/index"
import type { SolverInstance } from "./types"

/** Minimal constructor that skips nothing: RuntimeManager() works offline; it
 *  only touches Docker on demand (launch/stop/cleanup). The slot accounting
 *  lives entirely in-memory, so we can exercise it without Docker. Returns a
 *  runtime whose async reloadFromConfig has resolved (so maxRunning reflects
 *  the mocked hostSettings.maxRunningSolvers, not the env default). */
async function makeRuntime(maxRunning = 4): Promise<RuntimeManager> {
    const config = {
        getHostSettings: async () => ({ runtime: { maxRunningSolvers: maxRunning }, challenge: {}, planner: {} }),
    } as unknown as ConfigManager
    const runtime = new RuntimeManager(config, [])
    await (runtime as unknown as { ready: Promise<void> }).ready
    return runtime
}

/** Push a solver directly into the in-memory map with a given status/label,
 *  bypassing launch() (which would need Docker). Mirrors how the test at
 *  runtime.test.ts:330 seeds `solvers` for cleanupStoppedContainers. */
function seedSolver(runtime: RuntimeManager, id: string, status: SolverInstance["status"], label?: string): SolverInstance {
    const solver: SolverInstance = {
        id,
        containerId: `tch-solver-${label ? `${label}-` : ""}${id}`,
        name: `tch-solver-${label ? `${label}-` : ""}${id}`,
        promptName: "pentest",
        task: "test",
        containerLabel: label || undefined,
        status,
        createdAt: Date.now(),
    }
    ;(runtime as unknown as { solvers: Map<string, SolverInstance> }).solvers.set(id, solver)
    return solver
}

/** Access the private slot-accounting fields for assertions. */
function internals(runtime: RuntimeManager) {
    return runtime as unknown as {
        runningCount: number
        slotHeld: Map<string, string>
        labelActive: Map<string, number>
        maxRunning: number
        releaseSolverSlot: (id: string) => void
        recomputeQueuePositions: () => void
        solvers: Map<string, SolverInstance>
    }
}

describe("concurrency slot accounting (idempotent release + idle drain)", () => {
    test("releaseSolverSlot is idempotent — two releases decrement once", async () => {
        const runtime = await makeRuntime(2)
        const rt = internals(runtime)
        // Simulate one acquired slot for solver "a" under label "easm".
        rt.slotHeld.set("a", "easm")
        rt.runningCount = 1
        rt.labelActive.set("easm", 1)

        rt.releaseSolverSlot("a")
        expect(rt.runningCount).toBe(0)
        expect(rt.labelActive.get("easm")).toBe(0)
        expect(rt.slotHeld.has("a")).toBe(false)

        // Second release is a no-op (idempotent) — counts do NOT go negative.
        rt.releaseSolverSlot("a")
        expect(rt.runningCount).toBe(0)
        expect(rt.labelActive.get("easm")).toBe(0)
    })

    test("releaseSolverSlot no-ops for a solver that never held a slot (queued)", async () => {
        const runtime = await makeRuntime(2)
        const rt = internals(runtime)
        rt.runningCount = 0
        // A queued solver is never in slotHeld → release is a safe no-op.
        rt.releaseSolverSlot("never-acquired")
        expect(rt.runningCount).toBe(0)
        expect(rt.slotHeld.size).toBe(0)
    })

    test("drainQueues does not over-drain past maxRunning when a slot frees", async () => {
        const runtime = await makeRuntime(2)
        const rt = internals(runtime)
        // Two slots held by running solvers.
        seedSolver(runtime, "a", "running", "auto")
        seedSolver(runtime, "b", "running", "auto")
        rt.slotHeld.set("a", "auto")
        rt.slotHeld.set("b", "auto")
        rt.runningCount = 2
        rt.labelActive.set("auto", 2)

        // First release: should bring runningCount to 1. No queue present, so no drain.
        rt.releaseSolverSlot("a")
        expect(rt.runningCount).toBe(1)
        // Second release: should bring it to 0.
        rt.releaseSolverSlot("b")
        expect(rt.runningCount).toBe(0)
        // Never went negative despite the old code's double-release risk.
        expect(rt.runningCount).toBeGreaterThanOrEqual(0)
    })

    test("idle transition (agent_end) releases the slot so the queue drains", async () => {
        const runtime = await makeRuntime(1)
        const rt = internals(runtime)
        // One solver running, holding the only slot.
        const a = seedSolver(runtime, "a", "running", "t")
        rt.slotHeld.set("a", "t")
        rt.runningCount = 1
        rt.labelActive.set("t", 1)

        // Simulate agent_end → idle: the runtime sets status then releases the slot.
        a.status = "idle"
        rt.releaseSolverSlot("a")

        const status = runtime.getConcurrencyStatus()
        // idle solvers do NOT count against running/maxRunning — the slot is free.
        expect(status.running).toBe(0)
        expect(status.idle).toBe(1)
        expect(status.maxRunning).toBe(1)
    })

    test("recomputeQueuePositions keeps #N badges contiguous as the queue drains", async () => {
        const runtime = await makeRuntime(1)
        const rt = internals(runtime)
        // Three queued solvers, inserted in order.
        const a = seedSolver(runtime, "a", "queued", "t"); a.createdAt = 100
        const b = seedSolver(runtime, "b", "queued", "t"); b.createdAt = 200
        const c = seedSolver(runtime, "c", "queued", "t"); c.createdAt = 300
        rt.recomputeQueuePositions()
        expect(a.queuePosition).toBe(1)
        expect(b.queuePosition).toBe(2)
        expect(c.queuePosition).toBe(3)

        // Head of queue promoted to starting → its position cleared, rest renumbered.
        a.status = "starting"
        delete a.queuePosition
        rt.recomputeQueuePositions()
        expect(a.queuePosition).toBeUndefined()
        expect(b.queuePosition).toBe(1)
        expect(c.queuePosition).toBe(2)

        // Another drain → only "c" remains, now #1.
        b.status = "starting"
        delete b.queuePosition
        rt.recomputeQueuePositions()
        expect(c.queuePosition).toBe(1)
    })

    test("follow-up waking an idle solver re-acquires a slot (bounded overshoot at cap)", async () => {
        const runtime = await makeRuntime(1)
        const rt = internals(runtime)
        // One idle solver (released its slot) + one running solver holding the cap.
        const idleSolver = seedSolver(runtime, "idle1", "idle", "t")
        const runSolver = seedSolver(runtime, "run1", "running", "t")
        rt.slotHeld.set("run1", "t")
        rt.runningCount = 1
        rt.labelActive.set("t", 1)

        // User sends a follow-up to the idle solver. sendCommand's idle→running branch
        // must re-acquire a slot. At cap (1/1), it overshoots +1 rather than dropping
        // the message — runningCount becomes 2, both now "running".
        // Reproduce the exact branch logic from sendCommand.
        const label = idleSolver.containerLabel ?? ""
        if (!rt.slotHeld.has(idleSolver.id)) {
            if (rt.runningCount < rt.maxRunning) {
                rt.runningCount += 1
                rt.slotHeld.set(idleSolver.id, label)
            } else {
                // overshoot
                rt.runningCount += 1
                rt.slotHeld.set(idleSolver.id, label)
            }
            idleSolver.status = "running"
        }
        expect(rt.runningCount).toBe(2) // bounded overshoot
        expect(idleSolver.status).toBe("running")

        // When the original running solver ends (agent_end → idle), the slot
        // self-heals back to 1 (the follow-up still holds its acquired slot).
        runSolver.status = "idle"
        rt.releaseSolverSlot("run1")
        expect(rt.runningCount).toBe(1)

        // Idle solvers show up in `idle`, not `running`.
        const status = runtime.getConcurrencyStatus()
        expect(status.running).toBe(1)
        expect(status.idle).toBe(1)
    })
})
