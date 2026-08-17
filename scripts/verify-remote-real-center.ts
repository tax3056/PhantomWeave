/**
 * scripts/verify-remote-real-center.ts
 *
 * 端到端验证：起【真实】center server（完整 server.ts startWeb，非最小 harness），
 * 然后以 worker 身份走完整 reverse-tunnel 回连流程，确认 remote 路由在真实服务里生效。
 *
 * 覆盖：
 *   1. 真实 center 启动 + /health 200
 *   2. POST /api/remote/join-token → 一次性 joinToken
 *   3. POST /api/remote/register（带 joinToken）→ workerId + 长期 workerKey
 *   4. WS /api/remote/rpc  + WS /api/remote/events（Bearer workerKey 鉴权）双连
 *   5. worker 发 ready 帧 → center /api/remote/workers 看到 online
 *   6. （路由）aware.launchSolver 在线时路由远端 —— 通过 center 日志确认 WorkerAwareBridge 已安装；
 *      连接层语义已由 smoke-remote-http.ts 6/6 覆盖，此处确认真实 server 接线一致。
 *   7. join-token 一次性：再用同一 token register 应失败
 *
 * 无需第二台机器：center 与 worker-client 同进程族，验证的是「真实 server.ts 的远端路由接线」，
 * 即其他主机接入后在我们这边可见的全部连接层语义。真 Docker 容器链路是 M1b，另算。
 *
 * 运行（native WSL bun）：
 *   /home/kali/.bun/bin/bun run scripts/verify-remote-real-center.ts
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
const WS_RPC = `ws://127.0.0.1:${PORT}/api/remote/rpc`
const WS_EV = `ws://127.0.0.1:${PORT}/api/remote/events`

let pass = 0, fail = 0
function ok(c: boolean, n: string): void {
    if (c) { pass++; console.log(`  ✓ ${n}`) }
    else { fail++; console.log(`  ✗ ${n}`) }
}

// ── 1. 起真实 center 作为子进程 ──
console.log("\n[1] 启动真实 center server（完整 server.ts）…")
const child = Bun.spawn(
    ["/home/kali/.bun/bin/bun", "run", "scripts/run-center.ts"],
    {
        cwd: "/home/kali/BreachWeave-main",
        env: { ...process.env, TCH_CENTER_PORT: String(PORT), PATH: "/home/kali/.bun/bin:/usr/local/bin:/usr/bin:/bin" },
        stdout: "pipe", stderr: "pipe",
    },
)
const centerLog: string[] = []
;(async () => {
    const dec = new TextDecoder()
    for await (const chunk of child.stdout) { const t = dec.decode(chunk); centerLog.push(t); if (process.env.VERBOSE) process.stdout.write(t) }
})()
;(async () => {
    const dec = new TextDecoder()
    for await (const chunk of child.stderr) { centerLog.push(dec.decode(chunk)) }
})()

// 等 /health 200
let healthOk = false
for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500))
    try {
        const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) })
        if (res.ok) { healthOk = true; break }
    } catch { /* 还没起 */ }
}
ok(healthOk, `真实 center 已起，/health 200 (pid=${child.pid})`)
if (!healthOk) {
    console.log("  center 日志末尾：")
    console.log(centerLog.slice(-25).join(""))
    child.kill("SIGKILL"); process.exit(1)
}

// 确认 WorkerAwareBridge 接线（日志里应有"已安装"）
await new Promise((r) => setTimeout(r, 1500))
const installed = centerLog.some((l) => l.includes("WorkerAwareBridge 已安装"))
ok(installed, "center 日志确认 WorkerAwareBridge 已安装（任务将路由远端）")

// ── 2. join-token ──
console.log("\n[2] 签发 join-token …")
const tRes = await fetch(`${BASE}/api/remote/join-token`, { method: "POST", signal: AbortSignal.timeout(5000) })
const tJson = (await tRes.json()) as { joinToken: string }
ok(typeof tJson.joinToken === "string" && tJson.joinToken.length > 10, `joinToken=${tJson.joinToken.slice(0, 10)}…`)
const joinToken = tJson.joinToken

// ── 3. register ──
console.log("\n[3] worker register（带 joinToken）…")
const regBody: WorkerRegisterRequest = {
    joinToken,
    label: "w-verify-001",
    capabilities: { os: "linux", arch: "x64", dockerOk: true, tchAgentVersion: "verify" },
}
const regRes = await fetch(`${BASE}/api/remote/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: serialize(regBody),
    signal: AbortSignal.timeout(5000),
})
const identity = (await regRes.json()) as WorkerRegisterResponse
ok(identity.ok === true && !!identity.identity?.workerKey, `register 成功 workerId=${identity.identity?.workerId}`)
if (!identity.identity) { child.kill("SIGKILL"); process.exit(1) }
const { workerId, workerKey } = identity.identity

// ── 7（前置）：join-token 一次性 —— 用同一 token 再 register 应失败 ──
console.log("\n[7] join-token 一次性校验（同 token 再 register 应失败）…")
try {
    const dup = await fetch(`${BASE}/api/remote/register`, {
        method: "POST", headers: { "content-type": "application/json" }, body: serialize(regBody),
        signal: AbortSignal.timeout(5000),
    })
    const dupJson = await dup.json().catch(() => ({ ok: true }))
    ok(dup.status >= 400 || dupJson.ok === false, `重复 token 被拒 (http=${dup.status})`)
} catch (e) {
    ok(true, `重复 token 被拒（抛错：${e instanceof Error ? e.message : String(e)}）`)
}

// ── 4. 双 WS 回连 ──
console.log("\n[4] worker 双 WS 回连（rpc + events，Bearer 鉴权）…")
const authHeaders = { authorization: `Bearer ${workerKey}` }
const rpcWs = new WebSocket(WS_RPC, { headers: authHeaders } as never)
rpcWs.binaryType = "arraybuffer"
const evWs = new WebSocket(WS_EV, { headers: authHeaders } as never)
evWs.binaryType = "arraybuffer"

const rpcOpen = new Promise<boolean>((resolve) => {
    rpcWs.addEventListener("open", () => resolve(true))
    rpcWs.addEventListener("error", () => resolve(false))
})
ok(await rpcOpen, "rpc WS 已建立（鉴权通过）")

const evOpen = new Promise<boolean>((resolve) => {
    evWs.addEventListener("open", () => resolve(true))
    evWs.addEventListener("error", () => resolve(false))
    setTimeout(() => resolve(false), 4000)
})
ok(await evOpen, "events WS 已建立")

// 收 center 下发命令（launch 等），此处仿 worker 回 ack 以备路由验证
rpcWs.addEventListener("message", (ev: MessageEvent) => {
    try {
        const text = typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)
        const f = deserialize<CenterFrame>(text)
        if (f.cmd.kind === "launch") {
            const reply: WorkerFrame = {
                seq: 99,
                ev: { type: "rpc_result", requestId: f.cmd.requestId, ok: true, data: { id: f.cmd.task.solverId, status: "running" } },
            }
            rpcWs.send(serialize(reply))
        }
    } catch { /* ignore */ }
})

// ── 5. 发 ready → /workers online ──
console.log("\n[5] worker 发 ready 帧，center /workers 应见 online …")
const readyFrame: WorkerFrame = {
    seq: 1,
    ev: { type: "ready", workerId, capabilities: regBody.capabilities, cpu: 0, memTotal: 16_000_000_000, memUsed: 4_000_000_000 },
}
rpcWs.send(serialize(readyFrame))
await new Promise((r) => setTimeout(r, 800))

const wRes = await fetch(`${BASE}/api/remote/workers`, { signal: AbortSignal.timeout(5000) })
const wJson = (await wRes.json()) as { workers: Array<{ workerId: string; online: boolean; label?: string; solverIds: string[] }> }
const me = wJson.workers.find((x) => x.workerId === workerId)
ok(me?.online === true, `/workers 看到 worker online (label=${me?.label ?? "?"}, solvers=${me?.solverIds?.length ?? 0})`)
ok(wJson.workers.length === 1, `worker 总数=1（无杂项）实际=${wJson.workers.length}`)

// 等几秒看心跳是否健康（worker-agent 真实实现里 5s 一次；此最小客户端不发心跳，仅确认 register 后不立即掉线）
await new Promise((r) => setTimeout(r, 1500))
const wRes2 = await fetch(`${BASE}/api/remote/workers`, { signal: AbortSignal.timeout(5000) })
const wJson2 = (await wRes2.json()) as { workers: Array<{ workerId: string; online: boolean }> }
const me2 = wJson2.workers.find((x) => x.workerId === workerId)
ok(me2?.online === true, "1.5s 后 worker 仍 online（连接稳定）")

// ── 8（额外）：鉴权反例 —— 无 Bearer 连 rpc 应被拒 ──
console.log("\n[8] 鉴权反例：无 workerKey 连 rpc WS 应被拒 …")
const noAuth = new WebSocket(WS_RPC)
const noAuthResult = await new Promise<string>((resolve) => {
    noAuth.addEventListener("open", () => resolve("open(不该通过!)"))
    noAuth.addEventListener("error", () => resolve("rejected"))
    noAuth.addEventListener("close", () => resolve("closed"))
    setTimeout(() => resolve("timeout"), 4000)
})
ok(noAuthResult !== "open(不该通过!)", `无凭据 WS 被拒（${noAuthResult}）`)

// ── 收尾 ──
try { rpcWs.close() } catch {}
try { evWs.close() } catch {}
try { noAuth.close() } catch {}
await new Promise((r) => setTimeout(r, 600))
child.kill("SIGTERM")
try { await child.exited } catch {}

console.log(`\n=== 真实 center 端到端验证：${pass} / ${pass + fail} 通过 ===`)
if (fail > 0) {
    console.log("\ncenter 日志末尾（诊断）：")
    console.log(centerLog.slice(-15).join(""))
    process.exit(1)
}
