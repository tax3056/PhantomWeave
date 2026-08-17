/**
 * scripts/smoke-remote-http.ts — HTTP/WS 端到端冒烟（不起 docker、不起 CLI）
 *
 * 直接用 Bun.serve 起一个最小中心，挂上 remote 路由 + 假本地 bridge，
 * 然后用 fetch + WebSocket 当 worker，跑：
 *   join-token → register → 两条 ws 建立 → center /workers 看到 worker online → launch 路由远端
 *
 * 运行：bun run scripts/smoke-remote-http.ts
 * 仅本机进程，无需 docker。这等价于「worker 与 center 同机」的连接层验证。
 */
import Bun from "bun"

// 直接复用仓库模块（不走 @tch 别名，避免 cli commander 缺失）
import {
    getWorkerRegistry,
    buildWorkerAwareBridge,
    WorkerRegistry,
} from "../packages/ui-pentest/src/remote/worker-registry"
import {
    tryUpgradeRemoteWs,
    handleRemoteRegisterAsync,
    handleRemoteHttpRoute,
    onRemoteWsOpen,
    onRemoteWsMessage,
    onRemoteWsClose,
} from "../packages/ui-pentest/src/remote/center-routes"
import {
    serialize,
    deserialize,
} from "../packages/ui-pentest/src/remote/types"
import type {
    WorkerRegisterRequest,
    WorkerRegisterResponse,
    WorkerEvent,
    CenterFrame,
    WorkerFrame,
} from "../packages/ui-pentest/src/remote/types"
import type { RuntimeBridge } from "../packages/ui-pentest/src/autonomous/orchestrator"

let pass = 0, fail = 0
function ok(c: boolean, n: string): void { if (c) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n}`) } }

// 假本地 bridge（center 无 docker 时的兜底）
const localFake: RuntimeBridge = {
    launchSolver: async () => ({ id: "LOCAL-never", status: "running" }),
    getSolverStatus: async () => null,
    sendCommand: () => {},
    listSolvers: async () => [],
    getSolverBoard: undefined,
    getSolverReport: undefined,
}

// 注册表 + 装聚合 bridge —— 必须用单例 getWorkerRegistry()，与 center-routes 内部一致
const reg = getWorkerRegistry()
reg.localBridge = localFake
const aware = buildWorkerAwareBridge(localFake, reg)
reg.onSolverEvent = (_s, _e) => { /* 不接 SSE，记录到日志即可 */ }

// 广播依赖（center-routes 需要注入）
const deps = {
    broadcastSolverEvent: (_s: string, _e: unknown) => {},
    broadcastSolverDetails: (_s: string) => {},
}

// 起中心 HTTP+WS 服务（最小，仅 /api/remote/* + /health）
const server = Bun.serve({
    port: 4199,
    hostname: "127.0.0.1",
    async fetch(req, srv) {
        const url = new URL(req.url)
        if (url.pathname === "/health") return new Response("ok")
        if (url.pathname === "/api/remote/register" && req.method === "POST") {
            return handleRemoteRegisterAsync(req)
        }
        const r = handleRemoteHttpRoute(req)
        if (r) return r
        // ws 升级（rpc / events），鉴权在 tryUpgradeRemoteWs 内
        if (tryUpgradeRemoteWs(req, srv as unknown as Parameters<typeof tryUpgradeRemoteWs>[1], deps)) {
            return new Response("WebSocket upgrade failed", { status: 500 })
        }
        return new Response("not found", { status: 404 })
    },
    websocket: {
        open(ws) {
            onRemoteWsOpen(ws as unknown as Parameters<typeof onRemoteWsOpen>[0], deps)
        },
        message(ws, message) {
            const handled = onRemoteWsMessage(ws as never, message as never)
            // 非 remote ws：忽略
            void handled
        },
        close(ws) {
            onRemoteWsClose(ws as never)
        },
    } as never,
})
console.log(`[center] 监听 ${server.hostname}:${server.port}`)

async function main() {
    await new Promise((r) => setTimeout(r, 300))

    // 1. 生成 join-token
    const tRes = await fetch("http://127.0.0.1:4199/api/remote/join-token", { method: "POST" })
    const { joinToken } = (await tRes.json()) as { joinToken: string }
    ok(joinToken?.length > 10, `join-token 已签发: ${joinToken.slice(0, 8)}…`)

    // 2. register（REST）
    const regBody: WorkerRegisterRequest = {
        joinToken,
        label: "w-host-001",
        capabilities: { os: "linux", arch: "x64", dockerOk: true },
    }
    const regRes = await fetch("http://127.0.0.1:4199/api/remote/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: serialize(regBody),
    })
    const identity = (await regRes.json()) as WorkerRegisterResponse
    ok(identity.ok === true && !!identity.identity, `register 成功 workerId=${identity.identity?.workerId}`)
    if (!identity.identity) throw new Error("register 失败，中止")
    const wkKey = identity.identity.workerKey

    // 3. 两条 ws 回连（Bun 的 WebSocket 支持第二参 headers，传 Bearer workerKey 鉴权）
    const authHeaders = { authorization: `Bearer ${wkKey}` }
    const rpcWs = new WebSocket(`ws://127.0.0.1:4199/api/remote/rpc`, { headers: authHeaders } as never)
    rpcWs.binaryType = "arraybuffer"
    const evWs = new WebSocket(`ws://127.0.0.1:4199/api/remote/events`, { headers: authHeaders } as never)
    evWs.binaryType = "arraybuffer"
    void evWs

    // 等待 rpc ws 上线，发出 ready（伪造：没真起 worker-agent，直接发 ready 帧）
    await new Promise<void>((resolve) => {
        rpcWs.addEventListener("open", () => {
            const readyFrame: WorkerFrame = {
                seq: 1,
                ev: { type: "ready", workerId: identity.identity!.workerId, capabilities: regBody.capabilities, cpu: 0, memTotal: 16_000_000_000, memUsed: 4_000_000_000 },
            }
            rpcWs.send(serialize(readyFrame))
            resolve()
        })
        rpcWs.addEventListener("error", (e) => { console.error(`rpc ws err: ${String(e)}`) })
    })
    ok(true, "rpc ws 已上线并发出 ready")

    // 「假 worker」：收到 center 的 launch 命令 → 回 rpc_result（带假 solver id）
    rpcWs.addEventListener("message", (ev: MessageEvent) => {
        try {
            const text = typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)
            const f = deserialize<CenterFrame>(text)
            if (f.cmd.kind === "launch") {
                // 回声 center 生成的 solverId
                const reply: WorkerFrame = {
                    seq: 2,
                    ev: { type: "rpc_result", requestId: f.cmd.requestId, ok: true, data: { id: f.cmd.task.solverId, status: "running" } },
                }
                rpcWs.send(serialize(reply))
            }
        } catch {}
    })

    // 4. /workers 应看到在线 worker（ready 帧已让 isRpcReady + capabilities 就绪）
    await new Promise((r) => setTimeout(r, 200))
    const wRes = await fetch("http://127.0.0.1:4199/api/remote/workers")
    const wJson = (await wRes.json()) as { workers: Array<{ workerId: string; online: boolean; solverIds: string[] }> }
    const me = wJson.workers.find((x) => x.workerId === identity.identity?.workerId)
    ok(me?.online === true, `/workers 看到 worker online (workerId=${me?.workerId})`)

    // 5. 用聚合 bridge launchSolver —— 应路由到 worker（rpc ws 在线）
    await new Promise((r) => setTimeout(r, 100))
    try {
        const launched = await Promise.race([
            aware.launchSolver("autonomous-pentest", "smoke target"),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error("launch(timeout5s)")), 5000)),
        ])
        ok(typeof launched.id === "string" && launched.id.startsWith("w"), `launch 路由到 worker (id=${launched.id})`)
    } catch (e) {
        ok(false, `launch 路由到 worker 失败: ${e instanceof Error ? e.message : String(e)}`)
    }

    // 6. 反向兜底验证：断开 worker rpc ws 后，launch 应回退本地
    try { rpcWs.close() } catch {}
    await new Promise((r) => setTimeout(r, 400))
    try {
        const fallback = await Promise.race([
            aware.launchSolver("autonomous-pentest", "fallback target"),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error("fallback(timeout5s)")), 5000)),
        ])
        ok(fallback.id === "LOCAL-never", `worker 断开后兜底本地 (id=${fallback.id})`)
    } catch (e) {
        ok(false, `兜底本地失败: ${e instanceof Error ? e.message : String(e)}`)
    }

    server.stop(true)
    console.log(`\n=== HTTP/WS 冒烟通过 ${pass} / ${pass + fail} ===`)
    if (fail > 0) process.exit(1)
}

main().catch((e) => {
    console.error("冒烟失败:", e)
    server.stop(true)
    process.exit(1)
})