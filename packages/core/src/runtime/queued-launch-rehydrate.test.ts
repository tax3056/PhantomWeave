import { describe, expect, mock, test, beforeEach } from "bun:test"
import { RuntimeManager } from "./runtime"
import type { ConfigManager } from "../config/index"
import type { SolverInstance } from "./types"
import {
    persistQueuedLaunch,
    clearQueuedLaunch,
    listQueuedLaunches,
    getQueuedLaunchCount,
    clearAllQueuedLaunches,
} from "./queued-launch-store"

/** Minimal constructor: RuntimeManager() works offline; it only touches Docker
 *  on demand (launch/stop/cleanup). Returns a runtime whose async reloadFromConfig
 *  has resolved (so maxRunning reflects the mocked hostSettings.maxRunningSolvers). */
async function makeRuntime(maxRunning = 4): Promise<RuntimeManager> {
    const config = {
        getHostSettings: async () => ({ runtime: { maxRunningSolvers: maxRunning }, challenge: {}, planner: {} }),
    } as unknown as ConfigManager
    const runtime = new RuntimeManager(config, [])
    await (runtime as unknown as { ready: Promise<void> }).ready
    return runtime
}

function internals(runtime: RuntimeManager) {
    return runtime as unknown as {
        solvers: Map<string, SolverInstance>
        rehydrateInFlight: boolean
        waitForImageReady: (timeoutMs?: number) => Promise<boolean>
    }
}

// Each runtime.tsv file lives at ~/.tch-agent/queued-launches.db. Tests share this
// single on-disk ledger (Bun's single-process sqlite is synchronous & exclusive),
// so wipe it before each test to keep them independent.
beforeEach(() => {
    clearAllQueuedLaunches()
})

describe("queued-launch ledger persistence across restart", () => {
    test("persistQueuedLaunch + listQueuedLaunches round-trips the launch args", () => {
        persistQueuedLaunch({
            solverId: "aabbcc01",
            promptName: "pentest",
            task: "scan 10.0.0.5",
            solverEnv: { TCH_MODEL_PREF_ID: "gpt-x", PHANTOM_PROXY_HOST: "127.0.0.1" },
            containerLabel: "easm",
            autonomousTaskId: "task-7",
            extraBinds: ["/root/source:ro"],
            createdAt: 1000,
        })
        const records = listQueuedLaunches()
        expect(records.length).toBe(1)
        const r = records[0]
        expect(r.solverId).toBe("aabbcc01")
        expect(r.promptName).toBe("pentest")
        expect(r.task).toBe("scan 10.0.0.5")
        expect(r.solverEnv?.TCH_MODEL_PREF_ID).toBe("gpt-x")
        expect(r.containerLabel).toBe("easm")
        expect(r.autonomousTaskId).toBe("task-7")
        expect(r.extraBinds).toEqual(["/root/source:ro"])
        expect(r.createdAt).toBe(1000)
        expect(r.queueOrder).toBe(1)
    })

    test("listQueuedLaunches returns records in FIFO order (queueOrder ascending)", () => {
        persistQueuedLaunch({ solverId: "first", promptName: "p", task: "t1", createdAt: 1000 })
        persistQueuedLaunch({ solverId: "second", promptName: "p", task: "t2", createdAt: 1000 })
        persistQueuedLaunch({ solverId: "third", promptName: "p", task: "t3", createdAt: 1000 })

        const records = listQueuedLaunches()
        expect(records.map((r) => r.solverId)).toEqual(["first", "second", "third"])
        // queueOrder is monotonic 1,2,3 even though createdAt collides.
        expect(records.map((r) => r.queueOrder)).toEqual([1, 2, 3])
    })

    test("clearQueuedLaunch removes a single record; clearAll wipes the ledger", () => {
        persistQueuedLaunch({ solverId: "keep", promptName: "p", task: "t", createdAt: 1 })
        persistQueuedLaunch({ solverId: "drop", promptName: "p", task: "t", createdAt: 2 })
        expect(getQueuedLaunchCount()).toBe(2)

        clearQueuedLaunch("drop")
        expect(getQueuedLaunchCount()).toBe(1)
        expect(listQueuedLaunches()[0].solverId).toBe("keep")

        clearAllQueuedLaunches()
        expect(getQueuedLaunchCount()).toBe(0)
    })

    test("re-persist (ON CONFLICT) preserves the original FIFO queueOrder", () => {
        persistQueuedLaunch({ solverId: "a", promptName: "p", task: "t-a", createdAt: 1000 })
        persistQueuedLaunch({ solverId: "b", promptName: "p", task: "t-b", createdAt: 1000 })
        // Re-persist a with updated launch args (e.g. a rehydrate re-relaunch).
        persistQueuedLaunch({ solverId: "a", promptName: "p", task: "t-a-updated", createdAt: 1000 })

        const records = listQueuedLaunches()
        expect(records.map((r) => r.solverId)).toEqual(["a", "b"])
        // a stays first (queueOrder preserved), task text was refreshed.
        expect(records[0].task).toBe("t-a-updated")
        expect(records[0].queueOrder).toBe(1)
        expect(records[1].queueOrder).toBe(2)
    })

    test("rehydrateQueuedLaunches skips solvers already tracked by reconnect", async () => {
        const runtime = await makeRuntime(4)
        const rt = internals(runtime)
        // Simulate reconnect having already re-claimed a solver with this id.
        rt.solvers.set("already-claimed", {
            id: "already-claimed", containerId: "x", name: "x",
            promptName: "pentest", task: "x", status: "running", createdAt: 1,
        })
        persistQueuedLaunch({ solverId: "already-claimed", promptName: "pentest", task: "x", createdAt: 1000 })
        // Stub waitForImageReady true so the skip logic is reached without Docker.
        rt.waitForImageReady = async () => true

        const res = await runtime.rehydrateQueuedLaunches()
        expect(res.skipped).toBe(1)
        expect(res.rehydrated).toBe(0)
        // The stale ledger entry for an already-tracked solver is cleared.
        expect(getQueuedLaunchCount()).toBe(0)
    })

    test("rehydrateQueuedLaunches defers (no-op) when image never becomes ready", async () => {
        const runtime = await makeRuntime(4)
        const rt = internals(runtime)
        persistQueuedLaunch({ solverId: "deferred", promptName: "pentest", task: "x", createdAt: 1000 })
        // Force image-not-ready; the ledger must survive untouched for a later retry.
        rt.waitForImageReady = async () => false

        const res = await runtime.rehydrateQueuedLaunches()
        expect(res.rehydrated).toBe(0)
        expect(res.skipped).toBe(0)
        expect(getQueuedLaunchCount()).toBe(1) // entry retained for next restart
    })

    test("rehydrateQueuedLaunches is re-entrant — a concurrent call is a no-op", async () => {
        const runtime = await makeRuntime(4)
        const rt = internals(runtime)
        rt.waitForImageReady = async () => true
        rt.rehydrateInFlight = true // simulate a call already in flight

        const res = await runtime.rehydrateQueuedLaunches()
        expect(res.rehydrated).toBe(0)
        expect(res.skipped).toBe(0)
    })
})
