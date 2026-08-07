// 逐工具人工审批闸门扩展 —— 把 proof HTML 的"授权内 upload_webshell → 弹审批 →
// DENY 不执行 / APPROVE 放行原冻结命令"路径接进真实 solver 工具调用。
//
// 机制：pi-coding-agent runner 对每个 tool_call handler 做 `await handler(event, ctx)`，
// 返回 `{block:true}` 才短路停。我们利用 host_bridge RPC 作为 hold/release 原语——
// `requestHostBridge("safety_check_request", params, 600_000)` 返回一个 Promise，
// 只在宿主通过 host_bridge_response 回复（runtime.ts handleHostBridgeRequest）才 resolve。
// 在 resolve 之前，这个 await 冻结整条 tool_call（agent 看到工具一直未返回结果，不会另起调用）。
// 宿主侧 handler（server.ts）调 safety-guard.checkOperation() → SSE→SafetyGatekeeper 弹窗→
// 人工 approve/deny/modify → 映射回 host_bridge_response，单次。
//
// 安全默认：IPC 失败/超时 → deny（不静默放行 critical 操作）。

import { appendFile } from "fs/promises"
import { join } from "path"
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent"
import { classifyToolCallForGate } from "./tool-classify"
import { requestHostBridge } from "../../challenge/host-bridge-client"

export interface ApprovalGateOptions {
    workspaceRoot: string
    /** "main" | "subagent" —— 透传给宿主用于审计/上下文。 */
    agentRole: "main" | "subagent"
}

/** 宿主侧 safety_check_request 回复体（server.ts 组装）。 */
interface SafetyHostBridgeResponse {
    /** "approved" | "denied" | "modified" —— deferred 归入 denied（无人放行即不执行）。 */
    decision: "approved" | "denied" | "modified"
    /** 修改后的命令（decision=modified 时有值，仅 bash 工具有意义）。 */
    modifiedCommand?: string
    /** 决策原因/审批人等，用于审计。 */
    reason?: string
    approver?: string
}

/** 审批往返超时。对齐 safety-guard confirmationTimeoutMs 默认 600s，避免 30s IPC 先超时误拒。 */
const APPROVAL_TIMEOUT_MS = 600_000

export function approvalGateExtension(options: ApprovalGateOptions): ExtensionFactory {
    const { workspaceRoot, agentRole } = options
    const auditLogPath = join(workspaceRoot, "audit.log")

    async function writeLog(line: string): Promise<void> {
        await appendFile(auditLogPath, line, "utf-8").catch(() => {})
    }

    return (pi) => {
        pi.on("tool_call", async (event) => {
            const toolName = event.toolName
            const input = (event.input ?? {}) as Record<string, unknown>

            const gate = classifyToolCallForGate(toolName, input)
            if (!gate.gate) {
                return // 只读/编排工具或未命中审批模式 → 放行
            }

            const solverId = process.env.TCH_SOLVER_ID?.trim() || "unknown"
            const command = typeof input.command === "string" ? input.command : ""
            const targetUrl = typeof input.target_url === "string" ? input.target_url : undefined
            const target =
                targetUrl ??
                (typeof input.path === "string" ? input.path : undefined) ??
                (command ? command.slice(0, 80) : undefined)

            const params = {
                toolName,
                // 冻结的原始 input 快照（apaproval-gate 不改它，approved 时用原样跑，单次）
                input,
                solverId,
                agentRole,
                target,
                classification: gate.classification,
                category: gate.category,
                reason: gate.reason,
            }

            await writeLog(
                `[${new Date().toISOString()}] APPROVAL_GATE_REQUEST tool=${toolName} role=${agentRole} solver=${solverId} classification=${gate.classification} category=${gate.category} target=${target ?? "-"}\n`,
            )

            let response: SafetyHostBridgeResponse
            try {
                response = await requestHostBridge<SafetyHostBridgeResponse>(
                    "safety_check_request",
                    params,
                    APPROVAL_TIMEOUT_MS,
                )
            } catch (error) {
                // IPC 失败/超时 → 安全默认 deny（不静默放行 critical）
                const reason = `审批 IPC 失败/超时，安全拒绝: ${error instanceof Error ? error.message : String(error)}`
                await writeLog(
                    `[${new Date().toISOString()}] APPROVAL_GATE_DENY_IPC tool=${toolName} role=${agentRole} solver=${solverId} reason=${reason}\n`,
                )
                pi.sendMessage(
                    {
                        customType: "approval-gate-deny",
                        content: [
                            {
                                type: "text",
                                text:
                                    `🚫 审批闸门：${toolName} 操作未能获得人工确认（IPC 失败/超时），已拒绝执行。\n` +
                                    `分类：${gate.classification}/${gate.category}\n原因：${reason}`,
                            },
                        ],
                        display: true,
                        details: { toolName, agentRole, solverId, classification: gate.classification, category: gate.category, ipcError: true },
                    },
                    { deliverAs: "steer" },
                )
                return { block: true, reason }
            }

            const decision = response?.decision
            await writeLog(
                `[${new Date().toISOString()}] APPROVAL_GATE_DECISION tool=${toolName} role=${agentRole} solver=${solverId} decision=${decision} approver=${response.approver ?? "-"} reason=${response.reason ?? "-"}\n`,
            )

            if (decision === "approved") {
                // 用原冻结 input 跑（单次：一个 request_id 只回复一次，无重放）
                return
            }

            if (decision === "modified" && typeof response.modifiedCommand === "string" && typeof input.command === "string") {
                // 原地改 command，放行修改后版本（对应 proof HTML 的 MODIFY 路径）
                input.command = response.modifiedCommand
                await writeLog(
                    `[${new Date().toISOString()}] APPROVAL_GATE_MODIFIED tool=${toolName} role=${agentRole} solver=${solverId} original=${JSON.stringify(command.slice(0, 200))} modified=${JSON.stringify(response.modifiedCommand.slice(0, 200))}\n`,
                )
                return
            }

            // denied / deferred / 未知 → 阻断
            const reason = `人工审批拒绝执行: ${response.reason ?? "denied"}${decision === "deferred" ? "（deferred 归入拒绝）" : ""}`
            pi.sendMessage(
                {
                    customType: "approval-gate-deny",
                    content: [
                        {
                            type: "text",
                            text:
                                `🚫 审批闸门：${toolName} 操作被人工拒绝，不执行。\n` +
                                `分类：${gate.classification}/${gate.category}\n原因：${response.reason ?? "用户拒绝执行"}`,
                        },
                    ],
                    display: true,
                    details: { toolName, agentRole, solverId, classification: gate.classification, category: gate.category, approver: response.approver },
                },
                { deliverAs: "steer" },
            )
            return { block: true, reason }
        })
    }
}
