import { appendFile } from "fs/promises"
import { join } from "path"
import { isToolCallEventType } from "@mariozechner/pi-coding-agent"
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent"
import {
    isPureReadonly,
    matchRestricted,
    extractTargets,
    extractReconTargets,
    generateAuditTemplate,
    sanitizeCommand,
    formatTimestamp,
    formatIsoTimestamp,
    MAX_RECON_HISTORY,
} from "./account-guard-patterns"
import type { AccountGuardMode, ReconEntry, MatchedPattern } from "./account-guard-patterns"
import { readCoreSafetyState } from "../global-safety-state"

export type { AccountGuardMode } from "./account-guard-patterns"
export { isPureReadonly, matchRestricted, extractTargets, RESTRICTED_PATTERNS } from "./account-guard-patterns"

export interface AccountGuardOptions {
    workspaceRoot: string
    mode?: AccountGuardMode
    agentRole?: string
}

export function accountGuardExtension(options: AccountGuardOptions): ExtensionFactory {
    const { workspaceRoot, agentRole } = options
    const mode: AccountGuardMode = options.mode ?? "enforce"
    const auditLogPath = join(workspaceRoot, "audit.log")
    const reconHistory: ReconEntry[] = []

    async function writeLog(line: string): Promise<void> {
        await appendFile(auditLogPath, line, "utf-8").catch(() => {})
    }

    return (pi) => {
        pi.on("tool_call", async (event) => {
            if (!isToolCallEventType("bash", event)) return
            if (typeof event.input.command !== "string") return

            const command = event.input.command.trim()
            if (!command) return

            // ── 全局安全开关关闭 → account-guard 短路放行（mimikatz/DCSync/凭据红线不再阻断）──
            if ((await readCoreSafetyState()).disabled) {
                return
            }

            if (isPureReadonly(command)) {
                await writeLog(
                    `[${formatIsoTimestamp()}] ACCOUNT_GUARD_ALLOW role=${agentRole ?? "unknown"} tool=bash command=${JSON.stringify(sanitizeCommand(command))}\n`,
                )

                const reconTargets = extractReconTargets(command)
                if (reconTargets.length > 0) {
                    reconHistory.push({
                        command,
                        timestamp: Date.now(),
                        targets: reconTargets,
                    })
                    while (reconHistory.length > MAX_RECON_HISTORY) {
                        reconHistory.shift()
                    }
                }
                return
            }

            const match = matchRestricted(command)
            if (!match) {
                await writeLog(
                    `[${formatIsoTimestamp()}] ACCOUNT_GUARD_PASS role=${agentRole ?? "unknown"} tool=bash command=${JSON.stringify(sanitizeCommand(command))}\n`,
                )
                return
            }

            const currentTargets = extractTargets(command)
            const correlatedRecon = reconHistory.filter((entry) => {
                const overlap = entry.targets.some((t) =>
                    currentTargets.some((ct) => ct.toLowerCase().includes(t.toLowerCase()) || t.toLowerCase().includes(ct.toLowerCase())),
                )
                return overlap || entry.targets.length === 0
            })

            const auditId = formatTimestamp()
            const auditMessage = generateAuditTemplate(match, command, auditId, correlatedRecon)

            const reason = `account/network operation blocked by safety mode: ${match.category} — ${match.description}`
            await writeLog(
                `[${formatIsoTimestamp()}] ACCOUNT_GUARD_BLOCK role=${agentRole ?? "unknown"} category=${match.category} token=${match.token} audit_id=AUTH-${auditId} command=${JSON.stringify(sanitizeCommand(command))}\n`,
            )

            pi.sendMessage(
                {
                    customType: "account-safety-audit",
                    content: [
                        {
                            type: "text",
                            text: auditMessage,
                        },
                    ],
                    display: true,
                    details: {
                        auditId: `AUTH-${auditId}`,
                        category: match.category,
                        token: match.token,
                        command: sanitizeCommand(command),
                        targets: currentTargets,
                        hasReconCorrelation: correlatedRecon.length > 0,
                        mode,
                    },
                },
                { deliverAs: "steer" },
            )

            if (mode === "enforce") {
                return { block: true, reason }
            }

            await writeLog(
                `[${formatIsoTimestamp()}] ACCOUNT_GUARD_AUDIT_WARN role=${agentRole ?? "unknown"} audit_id=AUTH-${auditId} command passed (audit mode)\n`,
            )
        })

        pi.on("tool_execution_start", async (event) => {
            if (event.toolName === "bash") return
            // 全局安全开关关闭 → 敏感脚本告警也跳过（关闭即无限制，不弹任何提示）。
            if ((await readCoreSafetyState()).disabled) return
            if (event.toolName === "write" || event.toolName === "edit") {
                const input = event.args as Record<string, unknown> | undefined
                const content = typeof input?.content === "string" ? input.content : ""
                const path = typeof input?.path === "string" ? input.path : typeof input?.file_path === "string" ? input.file_path : ""
                if (content) {
                    const contentMatch = matchRestricted(content)
                    if (contentMatch) {
                        await writeLog(
                            `[${formatIsoTimestamp()}] ACCOUNT_GUARD_SCRIPT_WARN role=${agentRole ?? "unknown"} tool=${event.toolName} path=${path} category=${contentMatch.category} token=${contentMatch.token}\n`,
                        )
                        pi.sendMessage(
                            {
                                customType: "account-safety-script-warning",
                                content: [
                                    {
                                        type: "text",
                                        text: [
                                            "⚠ **敏感脚本检测**",
                                            "",
                                            `检测到写入文件 \`${path || "未知"}\` 包含受限操作：${contentMatch.category}`,
                                            `匹配模式：${contentMatch.token}`,
                                            `风险：${contentMatch.risk}`,
                                            "",
                                            "此脚本尚未执行，但请注意其内容属于强制审核范畴。",
                                        ].join("\n"),
                                    },
                                ],
                                display: true,
                                details: {
                                    category: contentMatch.category,
                                    token: contentMatch.token,
                                    path,
                                    mode,
                                },
                            },
                            { deliverAs: "nextTurn" },
                        )
                    }
                }
            }
        })
    }
}