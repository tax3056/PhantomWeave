#!/usr/bin/env bun
// 验证：安全模式关闭时，三个 core guard（scope/approval/account）整体放行、不阻断、不弹窗。
// 覆盖之前在 enforce 下会被硬拦的命令（越权 nmap、mimikatz、webshell 闸）。
//
// 运行：bun packages/core/src/solver/extension/guard-disabled-bypass.test.ts

import { __setCoreSafetyStateForTest } from "../global-safety-state"

interface HandlerMap {
    [event: string]: Array<(event: any, ctx: any) => Promise<unknown> | unknown>
}

// 加载三个 extension（须在注入 disabled 状态前），用 harness 驱动 tool_call。
function harness() {
    const handlers: HandlerMap = {}
    const sent: unknown[] = []
    return {
        pi: {
            on(event: string, handler: (event: any, ctx: any) => unknown) {
                handlers[event] ??= []
                handlers[event].push(handler)
            },
            sendMessage(m: unknown) { sent.push(m) },
        },
        async emit(event: string, evt: any, ctx: any): Promise<unknown> {
            for (const h of handlers[event] ?? []) {
                const r = await h(evt, ctx)
                if (r !== undefined) return r
            }
            return undefined
        },
        sent,
    }
}

// 注入测试用的 TCH_SCOPE_JSON / SOLVER_ID 环境。
// 用合法 target 模式 scope（source+targetHost 必填，否则 parseScopeFromEnv 返回 null、越权分支不生效）。
// target.local 为授权 host，nmap 一个 out-of-scope 主机即触发 scope-guard 越权硬阻断（safety ON 时）。
process.env.TCH_SCOPE_JSON = JSON.stringify({
    source: "target",
    targetHost: "target.local",
    allowSubdomains: true,
})
process.env.TCH_SOLVER_ID = "test-solver"

const TMP = "/tmp/guard-bypass-test"
const { mkdirSync, rmSync } = await import("node:fs")
try { rmSync(TMP, { recursive: true, force: true }) } catch {}
mkdirSync(TMP, { recursive: true })

let failures = 0
function assert(cond: boolean, msg: string) {
    if (!cond) { console.error(`  ❌ ${msg}`); failures++ } else { console.log(`  ✅ ${msg}`) }
}

await import("./scope-guard").then(async ({ scopeGuardExtension }) => {
    console.log("\n[scope-guard] 安全模式 OFF：越权 nmap 应放行")
    __setCoreSafetyStateForTest({ enabled: false, disabled: true, mode: "enforce" })
    const ext = scopeGuardExtension({ workspaceRoot: TMP, agentRole: "subagent", mode: "enforce", scopeEnforce: true })
    const h = harness(); ext(h.pi as any)
    // out-of-scope 主机（非 target.local / 其子域）→ safety ON 时 scope-guard 越权硬阻断；关闭后放行
    const r = await h.emit("tool_call", { toolName: "bash", input: { command: "nmap 999.999.999.5" } }, {})
    assert(r === undefined, "越权 nmap 返回 undefined（放行，未 block）")
    assert(h.sent.length === 0, "未发送任何告警/steer 消息")
    __setCoreSafetyStateForTest({ enabled: true, disabled: false, mode: "enforce" })
    const r2 = await h.emit("tool_call", { toolName: "bash", input: { command: "nmap 999.999.999.5" } }, {})
    assert(r2 !== undefined && (r2 as any).block === true, "安全模式 ON：越权 nmap 恢复硬阻断")
    __setCoreSafetyStateForTest(null)
})

await import("./account-guard").then(async ({ accountGuardExtension }) => {
    console.log("\n[account-guard] 安全模式 OFF：mimikatz 红线应放行")
    __setCoreSafetyStateForTest({ enabled: false, disabled: true, mode: "enforce" })
    const ext = accountGuardExtension({ workspaceRoot: TMP, mode: "enforce", agentRole: "main" })
    const h = harness(); ext(h.pi as any)
    const r = await h.emit("tool_call", { toolName: "bash", input: { command: "mimikatz sekurlsa::logonpasswords" } }, {})
    assert(r === undefined, "mimikatz 返回 undefined（放行）")
    assert(h.sent.length === 0, "未发账号安全审计告警")
    __setCoreSafetyStateForTest(null)
})

await import("./approval-gate").then(async ({ approvalGateExtension }) => {
    console.log("\n[approval-gate] 安全模式 OFF：upload_webshell 应不发 IPC 往返、不弹窗")
    __setCoreSafetyStateForTest({ enabled: false, disabled: true, mode: "enforce" })
    const ext = approvalGateExtension({ workspaceRoot: TMP, agentRole: "main" })
    const h = harness(); ext(h.pi as any)
    const r = await h.emit("tool_call", { toolName: "upload_webshell", input: { target_url: "http://target.local/x.php" } }, {})
    assert(r === undefined, "upload_webshell 返回 undefined（放行，未 block）")
    assert(h.sent.length === 0, "未发审批 gate deny 消息")
    __setCoreSafetyStateForTest(null)
})

try { rmSync(TMP, { recursive: true, force: true }) } catch {}
delete process.env.TCH_SCOPE_JSON
delete process.env.TCH_SOLVER_ID

console.log(failures === 0 ? "\n🎉 全部通过" : `\n💥 ${failures} 项失败`)
process.exit(failures === 0 ? 0 : 1)
