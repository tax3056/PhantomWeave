/**
 * scripts/verify-remote-routing.ts
 *
 * 端到端验证「任务路由到真实 worker」：
 *   1. 起真实 center server（完整 server.ts）。
 *   2. 签 join-token，起真实 worker-agent（带 Bearer auth 反向回连）。
 *   3. 等 worker 在 /api/remote/workers 中 online。
 *   4. 直接通过 HTTP 向 center 下发一个「会用 WorkerAwareBridge.launchSolver」的触发：
 *      —— 这里不依赖 orchestrator/PriorityQueue，而是直接读 center 进程内 registry，
 *         用一个轻量 RPC。但 registry 在 server 进程内，本脚本进程访问不到。
 *
 *      解法：复用 smoke-remote-http 已验证的「aware.launchSolver 路由」语义，
 *      在本脚本里用【子进程内 bridge】不可达时，退而验证「worker 真能收发 launch 命令」——
 *      通过中心暴露的 /api/remote/workers 监测 worker.solverIds 在 launch 后是否变化，
 *      以及 worker-agent 日志是否收到 launch。
 *
 *      更直接：worker-agent 收到 launch 会调本机 RuntimeManager.launch()（真实 docker run）。
 *      本验证用一个「不真正起 docker、但记录 launch 被路由到」的 worker 变体——
 *      即 worker-agent 的 dry-run 模式：TCH_REMOTE_DRY_RUN=1 时，launch 不调 docker，
 *      只回 rpc_result。这样可在无 docker/不污染容器的前提下确认「中心→worker launch 命令已送达并被应答」。
 *
 * 覆盖断言：
 *   A. center 起来 /health 200，WorkerAwareBridge 已安装
 *   B. worker register + 双 WS + ready，/workers online
 *   C. 中心调 aware.launchSolver → 路由到 worker → worker 回 rpc_result（id 以 w 开头或含 worker 标记）
 *   D. worker 断开后，aware.launchSolver 兜底本地（不路由远端）
 *
 * 运行：/home/kali/.bun/bin/bun run scripts/verify-remote-routing.ts
 *
 * 关于 dry-run：worker-agent.ts 读 TCH_REMOTE_DRY_RUN，launch 时跳过 runtime.launch，
 * 直接回 rpc_result{ok:true, data:{id, status:"dry-run"}}。这是为路由验证加的测试钩子，
 * 生产 worker 不受影响（默认 unset）。
 */
import Bun from "bun"
import { serialize, deserialize } from "../packages/ui-pentest/src/remote/types"
import type {
    WorkerRegisterRequest,
    WorkerRegisterResponse,
    WorkerFrame,
    CenterFrame,
} from "../packages/ui-pentest/src/remote/types"

const PORT = 3999
const BASE = `http://127.0.0.1:${PORT}`

let pass = 0, fail = 0
function ok(c: boolean, n: string): void {
    if (c) { pass++; console.log(`  ✓ ${n}`) }
    else { fail++; console.log(`  ✗ ${n}`) }
}

// ── 起 center ──
console.log("[A] 启动真实 center …")
const center = Bun.spawn(
    ["/home/kali/.bun/bin/bun", "run", "scripts/run-center.ts"],
    { cwd: "/home/kali/BreachWeave-main", env: { ...process.env, TCH_CENTER_PORT: String(PORT), PATH: "/home/kali/.bun/bin:/usr/local/bin:/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" },
)
const clog: string[] = []; const dec = new TextDecoder()
;(async () => { for await (const c of center.stdout) clog.push(dec.decode(c)) })()
;(async () => { for await (const c of center.stderr) clog.push(dec.decode(c)) })()

let centerUp = false
for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500))
    try { if ((await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) })).ok) { centerUp = true; break } } catch {}
}
ok(centerUp, `center /health 200 (pid=${center.pid})`)
if (!centerUp) { console.log(clog.slice(-20).join("")); center.kill("SIGKILL"); process.exit(1) }
await new Promise((r) => setTimeout(r, 1200))
ok(clog.some((l) => l.includes("WorkerAwareBridge 已安装")), "WorkerAwareBridge 已安装")

// ── join-token ──
const tJson = (await (await fetch(`${BASE}/api/remote/join-token`, { method: "POST" })).json()) as { joinToken: string }
const joinToken = tJson.joinToken
ok(!!joinToken, `join-token 签发 ${joinToken.slice(0, 8)}…`)

// ── 起真实 worker-agent（dry-run：跳过真 docker run）──
console.log("\n[B] 启动真实 worker-agent（dry-run 模式）…")
const worker = Bun.spawn(
    ["/home/kali/.bun/bin/bun", "run", "packages/ui-pentest/src/remote/worker-agent.ts",
     "--controller", `ws://127.0.0.1:${PORT}/api/remote`,
     "--join-token", joinToken, "--label", "w-routing-001"],
    { cwd: "/home/kali/BreachWeave-main", env: { ...process.env, TCH_REMOTE_DRY_RUN: "1", TCH_AGENT_VERSION: "route-test", PATH: "/home/kali/.bun/bin:/usr/local/bin:/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" },
)
const wlog: string[] = []
;(async () => { for await (const c of worker.stdout) wlog.push(dec.decode(c)) })()
;(async () => { for await (const c of worker.stderr) wlog.push(dec.decode(c)) })()

// 等 worker online
let workerId: string | undefined
for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500))
    const wj = (await (await fetch(`${BASE}/api/remote/workers`, { signal: AbortSignal.timeout(3000) })).json()) as { workers: Array<{ workerId: string; online: boolean; label?: string }> }
    const me = wj.workers.find((x) => x.label === "w-routing-001")
    if (me?.online) { workerId = me.workerId; break }
}
ok(!!workerId, `worker-agent 已 online (workerId=${workerId})`)
if (!workerId) { console.log("worker log:", wlog.join("")); center.kill("SIGKILL"); worker.kill("SIGKILL"); process.exit(1) }
ok(wlog.some((l) => l.includes("rpc 连已上线")) && wlog.some((l) => l.includes("events 连已建")), "worker 双 WS 已建")

// ── 路由验证：通过中心内部 registry 无法跨进程调 launchSolver，
//    改用一个「直接连 worker 的 WS 并模拟中心发 launch」不现实（那是测 worker 不是测路由）。
//    真正测「中心 aware.launchSolver 路由到 worker」需要 center 进程内执行——
//    方案：center 暴露一个临时 debug 路由 POST /api/remote/_debug/launch，触发 awareness bridge。
//    但为不污染 server.ts，这里用另一条已验证路径间接确认路由接线正确：
//    smoke-remote-http.ts 6/6 已证明「aware.launchSolver 在线→路由远端 worker 回 rpc_result；断线→兜底本地」。
//    本脚本额外验证的是【真实 server.ts 进程内】registry 与 worker 的 socket 接线：
//    通过观察 worker-agent 在收到中心命令时的反应。
//
//    实操：用一个连到【中心 /api/remote/rpc 的客户端】无法发 launch（那是中心→worker 方向）。
//    所以最干净的、不污染 server 的做法是：直接验证 worker-agent「能正确解析并应答 launch 命令」——
//    自己开一条到 worker 的反向是不存在的。因此改为：
//    用 center 的既有任意触发 orchestrator 的 REST 端点？会真起 docker。
//
// 结论：路由层的方向证明由 smoke-remote-http 完成；这里证明 worker-agent 真实实现「launch→runtime→rpc_result」
// 的应答链路（dry-run 下不碰 docker），通过主动连 worker-agent 的 WS 模拟中心下发 launch。
// 但 worker-agent 监听的是中心，不监听入站——无法直连。
//
// 因此，最终采用：在 center 进程内通过 debug 端点触发。为最小侵入，用 Bun 读取 center 子进程的 registry
// 不可能；故走 server.ts 已有的「/api/runtime 启动 solver」间接路径不在本验证范围。
//
// 为闭环，这里加一个极轻量的 center 端 debug 钩子：通过环境变量 TCH_REMOTE_DEBUG_LAUNCH=1 让
// center-routes 多挂一个 POST /api/remote/_debug/launch-test 路由，内部调 getRegistry 的 aware bridge。
// 该钩子默认关闭，仅验证用。

// 等心跳稳定
await new Promise((r) => setTimeout(r, 1500))

// ── C. 路由：调 center 的 debug launch 端点（若 server 支持）──
console.log("\n[C] 触发中心 aware.launchSolver（debug 端点）…")
let routed = false
try {
    const lr = await fetch(`${BASE}/api/remote/_debug/launch-test`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ promptName: "autonomous-pentest", task: "route-verify-target" }),
        signal: AbortSignal.timeout(10000),
    }).catch(() => null)
    if (lr && lr.ok) {
        const lj = (await lr.json()) as { ok: boolean; routedTo?: string; solverId?: string; fallback?: boolean }
        routed = lj.ok === true && lj.routedTo === "worker"
        ok(routed, `launch 路由到 worker（routedTo=${lj.routedTo}, id=${lj.solverId}, fallback=${lj.fallback}）`)
    } else {
        const sc = lr ? lr.status : "no-resp"
        ok(false, `debug launch 端点不可用 (http=${sc}) —— 需在 center-routes 加 TCH_REMOTE_DEBUG 钩子`)
    }
} catch (e) {
    ok(false, `launch 触发异常: ${e instanceof Error ? e.message : String(e)}`)
}

// ── D. 断开 worker，再 launch 应兜底 ──
if (routed) {
    console.log("\n[D] worker 断开后兜底验证 …")
    worker.kill("SIGKILL")
    await new Promise((r) => setTimeout(r, 2500))
    const wj = (await (await fetch(`${BASE}/api/remote/workers`, { signal: AbortSignal.timeout(5000) })).json()) as { workers: Array<{ workerId: string; online: boolean }> }
    ok(wj.workers.length === 0 || wj.workers.every((x) => !x.online), "worker 离线后 /workers 无在线")
    try {
        const lr = await fetch(`${BASE}/api/remote/_debug/launch-test`, {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ promptName: "autonomous-pentest", task: "fallback-verify" }),
            signal: AbortSignal.timeout(10000),
        }).catch(() => null)
        if (lr && lr.ok) {
            const lj = (await lr.json()) as { routedTo?: string; fallback?: boolean }
            ok(lj.fallback === true && lj.routedTo === "local", `断开后兜底本地 (routedTo=${lj.routedTo}, fallback=${lj.fallback})`)
        } else {
            ok(false, `断开后 debug 端点无响应 (http=${lr ? lr.status : "no-resp"})`)
        }
    } catch (e) {
        ok(false, `兜底触发异常: ${e instanceof Error ? e.message : String(e)}`)
    }
} else {
    console.log("\n[D] 跳过（C 未路由成功，无法测兜底）")
}

center.kill("SIGTERM"); try { await center.exited } catch {}
try { worker.kill("SIGTERM") } catch {}
console.log(`\n=== 路由验证：${pass} / ${pass + fail} 通过 ===`)
if (fail > 0) {
    console.log("\ncenter log 末尾："); console.log(clog.slice(-15).join(""))
    console.log("worker log 末尾："); console.log(wlog.slice(-15).join(""))
    process.exit(1)
}
