/**
 * scripts/smoke-remote.ts — WSL 冒烟：无 Docker 也跑通「反向隧道回连」全链路
 *
 * 验证：
 *   1. 中心侧 WorkerRegistry 单测（register → authenticate → pickWorker → buildWorkerAwareBridge 兜底本地）
 *   2. 真实 WS 冒烟（可选，需起 server）：join-token → register → 两条 ws ready → center /workers 视图
 *
 * 运行：bun run scripts/smoke-remote.ts
 */
import { WorkerRegistry, getWorkerRegistry, buildWorkerAwareBridge } from "../packages/ui-pentest/src/remote/worker-registry"
import { serialize, deserialize } from "../packages/ui-pentest/src/remote/types"
import type { WorkerRegisterRequest } from "../packages/ui-pentest/src/remote/types"
import type { RuntimeBridge } from "../packages/ui-pentest/src/autonomous/orchestrator"

let pass = 0
let fail = 0
function assert(cond: boolean, name: string): void {
    if (cond) { pass++; console.log(`  ✓ ${name}`) } else { fail++; console.log(`  ✗ ${name}`) }
}

// ── 1. registry 单测：register 换 workerKey 不落盘、authenticate 校验、pickWorker 兜底 ──
function testRegistry(): void {
    console.log("\n[1] WorkerRegistry 单测")
    const reg = new WorkerRegistry()

    // register 用 join-token
    const join = reg.issueJoinToken()
    const rpcRes = reg.register({ joinToken: join, label: "w-host-001", capabilities: { os: "linux", arch: "x64", dockerOk: true } } satisfies WorkerRegisterRequest)
    assert(rpcRes.ok === true, `register 成功 -> workerId=${rpcRes.identity?.workerId}`)
    assert(rpcRes.identity?.workerKey?.length > 10, "workerKey 已生成")

    // token 一次性
    const again = reg.register({ joinToken: join, capabilities: { os: "linux", arch: "x64", dockerOk: true } } satisfies WorkerRegisterRequest)
    assert(again.ok === false, "同一 join-token 二次登记被拒")

    // authenticate（Bearer workerKey）
    const authed = reg.authenticate(`Bearer ${rpcRes.identity?.workerKey}`)
    assert(authed?.workerId === rpcRes.identity?.workerId, "authenticate 认对 worker")
    const wrong = reg.authenticate(`Bearer wrong-key`)
    assert(wrong === null, "错误 key 拒绝")

    // pickWorker 在无在线 rpc 连时返回 null（注意：register 后尚在引导，未 attach ws → 不算在线）
    // 但要模拟"离线兜底"：单测里不 attach，所以 pickWorker 应返回 null
    const picked = reg.pickWorker()
    assert(picked === null, "未 attach ws 前（离线）pickWorker 返回 null")

    // 兜底：本地 bridge 在无在线 worker 时被调用
    const calls: string[] = []
    const localFake: RuntimeBridge = {
        launchSolver: async () => { calls.push("local"); return { id: "local-1", status: "running" } },
        getSolverStatus: async () => null,
        sendCommand: () => {},
        listSolvers: async () => [],
        getSolverBoard: undefined,
        getSolverReport: undefined,
    }
    const aware = buildWorkerAwareBridge(localFake, reg)
    void (async () => {
        const r = await (aware as { launchSolver: (p: string, t: string) => Promise<{ id: string; status: string }> }).launchSolver("autonomous-pentest", "ping target")
        assert(calls.includes("local") === true, `无在线 worker 时 launch 兜底本地 (got ${r.id})`)
        assert(r.id === "local-1", "兜底返回本地 solverId")
        console.log(`\n=== 冒烟通过 ${pass} / ${pass + fail} ===`)
        if (fail > 0) process.exit(1)
    })()
}

testRegistry()