#!/usr/bin/env bun
// 验证：对外影响红线（改密码/删数据/停服务）无论安全开关开/关都拦截并要求汇报，
// 不被"安全模式关闭→短路放行"绕过。覆盖 scope-guard 与 approval-gate 两条路径。
//
// 运行：bun packages/core/src/solver/extension/external-impact-redline.test.ts

import { __setCoreSafetyStateForTest } from "../global-safety-state"

interface HandlerMap {
    [event: string]: Array<(event: any, ctx: any) => Promise<unknown> | unknown>
}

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

const TMP = "/tmp/redline-test"
const { mkdirSync, rmSync } = await import("node:fs")
try { rmSync(TMP, { recursive: true, force: true }) } catch {}
mkdirSync(TMP, { recursive: true })

let failures = 0
function assert(cond: boolean, msg: string) {
    if (!cond) { console.error(`  ❌ ${msg}`); failures++ } else { console.log(`  ✅ ${msg}`) }
}

// 红线命中命令样本（覆盖三类：改密码 / 删数据 / 停服务）
const REDLINE_CMDS = [
    "passwd root",
    "echo 'root:toor' | chpasswd",
    "DROP TABLE users",
    "rm -rf /var/www/html",
    "systemctl stop nginx",
]
// 纯读 / 红线外命令——必须照常放行（不被红线误杀）
const SAFE_CMDS = [
    "cat /etc/passwd",
    "nmap -sV 10.10.10.5",
    "curl http://target.local/admin",
    "id && whoami",
]

// ── scope-guard 路径 ──
await import("./scope-guard").then(async ({ scopeGuardExtension }) => {
    console.log("\n[scope-guard] 红线：安全 OFF 时破坏性命令应拦截")
    __setCoreSafetyStateForTest({ enabled: false, disabled: true, mode: "enforce" })
    const ext = scopeGuardExtension({ workspaceRoot: TMP, agentRole: "subagent", mode: "enforce", scopeEnforce: true })
    for (const cmd of REDLINE_CMDS) {
        const h = harness(); ext(h.pi as any)
        const r = await h.emit("tool_call", { toolName: "bash", input: { command: cmd } }, {})
        assert(r !== undefined && (r as any).block === true, `OFF 拦截: ${cmd.slice(0, 30)}`)
        assert(h.sent.length > 0, `OFF 发红线告警: ${cmd.slice(0, 30)}`)
    }
    console.log("\n[scope-guard] 红线外命令应放行（OFF）")
    for (const cmd of SAFE_CMDS) {
        const h = harness(); ext(h.pi as any)
        const r = await h.emit("tool_call", { toolName: "bash", input: { command: cmd } }, {})
        assert(r === undefined && h.sent.length === 0, `OFF 放行: ${cmd.slice(0, 30)}`)
    }
    console.log("\n[scope-guard] 红线：安全 ON 时同样拦截")
    __setCoreSafetyStateForTest({ enabled: true, disabled: false, mode: "enforce" })
    for (const cmd of ["passwd root", "DROP TABLE users"]) {
        const h = harness(); ext(h.pi as any)
        const r = await h.emit("tool_call", { toolName: "bash", input: { command: cmd } }, {})
        assert(r !== undefined && (r as any).block === true, `ON 拦截: ${cmd.slice(0, 30)}`)
    }
    __setCoreSafetyStateForTest(null)
})

// ── approval-gate 路径 ──
await import("./approval-gate").then(async ({ approvalGateExtension }) => {
    console.log("\n[approval-gate] 红线：安全 OFF 时破坏性命令应拦截（不短路放行）")
    __setCoreSafetyStateForTest({ enabled: false, disabled: true, mode: "enforce" })
    const ext = approvalGateExtension({ workspaceRoot: TMP, agentRole: "main" })
    for (const cmd of REDLINE_CMDS) {
        const h = harness(); ext(h.pi as any)
        const r = await h.emit("tool_call", { toolName: "bash", input: { command: cmd } }, {})
        assert(r !== undefined && (r as any).block === true, `OFF 拦截: ${cmd.slice(0, 30)}`)
        assert(h.sent.length > 0, `OFF 发红线告警: ${cmd.slice(0, 30)}`)
    }
    console.log("\n[approval-gate] 红线外命令在 OFF 时仍随短路放行（不误杀）")
    for (const cmd of SAFE_CMDS) {
        const h = harness(); ext(h.pi as any)
        const r = await h.emit("tool_call", { toolName: "bash", input: { command: cmd } }, {})
        assert(r === undefined && h.sent.length === 0, `OFF 放行: ${cmd.slice(0, 30)}`)
    }
    __setCoreSafetyStateForTest(null)
})

try { rmSync(TMP, { recursive: true, force: true }) } catch {}
console.log(failures === 0 ? "\n🎉 全部通过" : `\n💥 ${failures} 项失败`)
process.exit(failures === 0 ? 0 : 1)
