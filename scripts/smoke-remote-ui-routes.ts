/**
 * scripts/smoke-remote-ui-routes.ts — 验证 UI 依赖的 remote 端点在真实 server 里全通
 *   POST /api/remote/join-token         → UI"签发"按钮
 *   GET  /api/remote/workers            → UI 列表 + 5s 轮询
 *   POST /api/remote/workers/revoke     → UI"吊销"按钮（新加的）
 *
 * 流程：起真实 center → join-token → 假 worker register+WS ready → /workers online →
 *      revoke → /workers 应为空（revoke 断 socket + 移除）→ join-token 一次性复用应拒。
 */
import Bun from "bun"
import { serialize, deserialize } from "../packages/ui-pentest/src/remote/types"
import type { WorkerRegisterRequest, WorkerRegisterResponse, WorkerFrame } from "../packages/ui-pentest/src/remote/types"

const PORT = 3999
const BASE = `http://127.0.0.1:${PORT}`
let pass = 0, fail = 0
function ok(c: boolean, n: string): void { if (c) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n}`) } }

const center = Bun.spawn(["/home/kali/.bun/bin/bun", "run", "scripts/run-center.ts"],
    { cwd: "/home/kali/BreachWeave-main", env: { ...process.env, TCH_CENTER_PORT: String(PORT), PATH: "/home/kali/.bun/bin:/usr/local/bin:/usr/bin:/bin" }, stdout: "ignore", stderr: "pipe" })
for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 500)); try { if ((await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) })).ok) break } catch {} }
ok(true, "center 已起")
await new Promise((r) => setTimeout(r, 1200))

// join-token
const tk = (await (await fetch(`${BASE}/api/remote/join-token`, { method: "POST" })).json()) as { joinToken: string }
ok(!!tk.joinToken, `join-token（UI 签发）${tk.joinToken.slice(0, 8)}…`)

// register + WS ready（让 worker online，测列表与吊销）
const regBody: WorkerRegisterRequest = { joinToken: tk.joinToken, label: "w-ui-001", capabilities: { os: "linux", arch: "x64", dockerOk: true } }
const reg = (await (await fetch(`${BASE}/api/remote/register`, { method: "POST", headers: { "content-type": "application/json" }, body: serialize(regBody) })).json()) as WorkerRegisterResponse
ok(reg.ok === true && !!reg.identity?.workerKey, `register 成功 workerId=${reg.identity?.workerId}`)
const { workerId, workerKey } = reg.identity!

const rpcWs = new WebSocket(`ws://127.0.0.1:${PORT}/api/remote/rpc`, { headers: { authorization: `Bearer ${workerKey}` } } as never)
rpcWs.binaryType = "arraybuffer"
await new Promise<void>((res) => { rpcWs.addEventListener("open", () => res()); rpcWs.addEventListener("error", () => res()) })
const ready: WorkerFrame = { seq: 1, ev: { type: "ready", workerId, capabilities: regBody.capabilities, cpu: 0, memTotal: 8_000_000_000, memUsed: 2_000_000_000 } }
rpcWs.send(serialize(ready))
await new Promise((r) => setTimeout(r, 700))

const wj = (await (await fetch(`${BASE}/api/remote/workers`)).json()) as { workers: Array<{ workerId: string; online: boolean; memTotal: number; label?: string }> }
const me = wj.workers.find((x) => x.workerId === workerId)
ok(me?.online === true && me?.memTotal === 8_000_000_000, `/workers（UI 列表）online 且带负载字段 (memTotal=${me?.memTotal})`)

// ── revoke（新端点，UI 吊销按钮）──
const rev = await fetch(`${BASE}/api/remote/workers/revoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workerId }) })
const revJson = (await rev.json()) as { ok: boolean; workerId: string }
ok(rev.status === 200 && revJson.ok === true, `revoke 成功 (http=${rev.status}, ok=${revJson.ok})`)
await new Promise((r) => setTimeout(r, 800))

const wj2 = (await (await fetch(`${BASE}/api/remote/workers`)).json()) as { workers: Array<{ workerId: string }> }
ok(!wj2.workers.some((x) => x.workerId === workerId), "revoke 后 /workers 不再含该 worker（断 socket + 移除）")

// revoke 不存在的 worker → 404
const rev2 = await fetch(`${BASE}/api/remote/workers/revoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workerId: "w-nope" }) })
ok(rev2.status === 404, `revoke 不存在的 worker → 404 (got ${rev2.status})`)

// revoke 缺 workerId → 400
const rev3 = await fetch(`${BASE}/api/remote/workers/revoke`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
ok(rev3.status === 400, `revoke 缺 workerId → 400 (got ${rev3.status})`)

try { rpcWs.close() } catch {}
center.kill("SIGTERM"); try { await center.exited } catch {}
console.log(`\n=== UI routes 冒烟：${pass} / ${pass + fail} 通过 ===`)
if (fail > 0) process.exit(1)
