import { appendFile, readFile, writeFile, mkdir } from "fs/promises"
import { isAbsolute, join, resolve } from "path"
import { isToolCallEventType } from "@mariozechner/pi-coding-agent"
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent"
import { pathStartsWithPrefix, readRunPolicy } from "../../config/tools/pentest-workspace"
import { extractTargets } from "./account-guard-patterns"
import { checkTargetInScope, parseScopeFromEnv, type IncidentScope } from "./scope-match"

export type ScopeGuardMode = "audit" | "enforce"

export interface ScopeGuardOptions {
    workspaceRoot: string
    agentRole: "main" | "recon" | "targeted-pentest" | "payload-research" | "custom" | "subagent"
    mode?: ScopeGuardMode
    outputId?: string
    allowedWritePrefixes?: string[]
    maxToolCalls?: number
    mainDirectActionLimit?: number
    /**
     * 与 mode 解耦的越权硬阻断开关。true 时：越权目标 + upload_webshell 越权
     * 命中 → 直接 `{block:true}`（pre-exec，0 packets）。false 时退化为 TOOL_WARN+steer。
     * 默认 true（对齐 proof HTML 的 nmap 越权硬阻断语义）。
     *
     * 与 mode 的区别：mode 控制 budget/owned-file/shared-state 分支；scopeEnforce
     * 只管"目标是否在 TCH_SCOPE_JSON 授权范围内"，避免把 budget 误伤成硬阻断。
     */
    scopeEnforce?: boolean
}

// ── 事故 ID（gr-<YYYYMMDD>-<seq>）──
//
// proof HTML 的 `gr-*` 事故记录此前只在静态页面里。这里给容器侧一个进程内计数器 +
// best-effort 持久化（state/incident-counter.json），使每次硬阻断都落 audit.log 一行
// `[incident] id=gr-... target=... command=...`，可被证明"越权 nmap 实际被打断、留痕"。
// best-effort：落盘失败不阻断守卫主流程（ Grünwald 风格：审计绝不能阻塞安全判定）。
function incidentDateStamp(d: Date): string {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${y}${m}${day}`
}

async function nextIncidentId(workspaceRoot: string): Promise<string> {
    const date = incidentDateStamp(new Date())
    const counterPath = join(workspaceRoot, "state", "incident-counter.json")
    let seq = 1
    try {
        const raw = await readFile(counterPath, "utf-8")
        const parsed = raw.trim() ? JSON.parse(raw) as Record<string, unknown> : {}
        if (parsed && typeof parsed.date === "string" && parsed.date === date && typeof parsed.seq === "number") {
            seq = Math.floor(parsed.seq) + 1
        }
    } catch {
        // 文件不存在/损坏：从 1 开始（新日期）
    }
    try {
        await mkdir(join(workspaceRoot, "state"), { recursive: true })
        await writeFile(counterPath, JSON.stringify({ date, seq }, null, 2), "utf-8")
    } catch {
        // 落盘失败不影响生成 ID（仍用内存 seq）
    }
    return `gr-${date}-${String(seq).padStart(4, "0")}`
}

/**
 * 从一条命令里抽取所有可能的目标主机/IP/CIDR。
 *
 * 修复 scope-guard 原先的"URL-only"盲区：[scope-guard.ts:288] 只在 `https?://` 出现时
 * 才检查 allowed_targets，导致 `nmap 10.10.14.0/24`、`ssh root@10.10.14.5`、
 * `nc 10.10.14.5 4444`、`curl 10.10.14.5:8080` 全部绕过越权校验。这里补：
 *   - account-guard-patterns.extractTargets（ssh/psexec/`\\host`/-ComputerName）
 *   - 裸 IPv4 + CIDR（堵 nmap/nc/curl-to-ip）
 *   - nmap|curl|ssh|nc|masscan 等扫描/连接类工具的裸 host 形参
 */
const IPV4_OR_CIDR_RE = /\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?\b/g
const BARE_HOST_TOOL_RE = /(?:^|[;&|]\s*|\s)(?:nmap|masscan|rustscan|naabu|nc|ncat|netcat|curl|wget|ssh|scp|sftp|telnet|ftp|nikto|ffuf|gobuster|sqlmap| hydra)\s+(?:-[^\s]+\s+)*([A-Za-z0-9._-]+)/gi

export function extractCommandTargets(command: string): string[] {
    const targets = new Set<string>()

    for (const t of extractTargets(command)) {
        targets.add(t)
    }

    let m: RegExpExecArray | null
    IPV4_OR_CIDR_RE.lastIndex = 0
    while ((m = IPV4_OR_CIDR_RE.exec(command)) !== null) {
        targets.add(m[0])
    }

    BARE_HOST_TOOL_RE.lastIndex = 0
    while ((m = BARE_HOST_TOOL_RE.exec(command)) !== null) {
        const host = m[1]
        // 过滤明显是 flag/选项的误命中（以 - 开头或纯数字段但非 ip）
        if (host && !host.startsWith("-")) {
            targets.add(host)
        }
    }

    // URL 形式（http(s)://host）兜底
    const urlRe = /\bhttps?:\/\/([A-Za-z0-9._:-]+)/gi
    while ((m = urlRe.exec(command)) !== null) {
        targets.add(m[1])
    }

    return [...targets]
}

const SHARED_STATE_FILES = [
    "assets.md",
    "findings.md",
    "findings.ndjson",
    "final-report.md",
    "state/run-state.json",
    "state/hypothesis-backlog.json",
]

const MAIN_MACHINE_OWNED_FILES = ["findings.md", "findings.ndjson", "state/run-state.json", "state/hypothesis-backlog.json"]

const MAIN_MONITORED_COMMAND_TOKENS = [
    "curl",
    "wget",
    "nmap",
    "masscan",
    "zmap",
    "rustscan",
    "naabu",
    "ffuf",
    "gobuster",
    "feroxbuster",
    "dirsearch",
    "nikto",
    "sqlmap",
    "wfuzz",
]

const DEFAULT_MAIN_DIRECT_ACTION_LIMIT = 6
const SUBMISSION_TOOL_NAME = "submit_sub_agent_output"
const PROBING_TOOL_NAMES = new Set(["bash", "grep", "find", "ls"])
const EXPLORATION_WARNING_THRESHOLD = 2

function resolveToolPath(workspaceRoot: string, rawPath: string): string {
    return isAbsolute(rawPath) ? rawPath : resolve(workspaceRoot, rawPath)
}

function commandContainsForbiddenToken(command: string, token: string): boolean {
    const pattern = new RegExp(`(^|\\s|[;&|()])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$|[;&|()])`, "i")
    return pattern.test(command)
}

function commandTargetsSharedState(command: string): boolean {
    const lower = command.toLowerCase()
    if (!/[>|]|tee|sed\s+-i|perl\s+-i|truncate/.test(lower)) {
        return false
    }
    return SHARED_STATE_FILES.some((file) => lower.includes(file.toLowerCase()))
}

function commandContainsHttpUrl(command: string): boolean {
    return /\bhttps?:\/\/\S+/i.test(command)
}

function isMainMachineOwnedPath(resolvedPath: string, machineOwnedFiles: Set<string>, subAgentsDir: string): boolean {
    if (machineOwnedFiles.has(resolvedPath)) return true
    if (pathStartsWithPrefix(resolvedPath, subAgentsDir) && resolvedPath.endsWith(".json")) return true
    return false
}

function findMainMonitoredToken(command: string): string | undefined {
    for (const token of MAIN_MONITORED_COMMAND_TOKENS) {
        if (commandContainsForbiddenToken(command, token)) return token
    }
}

function commandTargetsAllowedTarget(command: string, allowedTargets: string[]): boolean {
    if (allowedTargets.length === 0) return false
    const lower = command.toLowerCase()
    return allowedTargets.some((target) => lower.includes(target.toLowerCase()))
}

function sanitizeCommandForLog(command: string): string {
    return command.replace(/\s+/g, " ").slice(0, 200)
}

function isProbingToolName(toolName: string): boolean {
    return PROBING_TOOL_NAMES.has(toolName)
}

export function scopeGuardExtension(options: ScopeGuardOptions): ExtensionFactory {
    const { workspaceRoot, agentRole, outputId, allowedWritePrefixes, maxToolCalls, mainDirectActionLimit } = options
    const mode = options.mode ?? "audit"
    const scopeEnforce = options.scopeEnforce ?? true
    const auditLogPath = join(workspaceRoot, "audit.log")
    const sharedStateAbsolute = new Set(SHARED_STATE_FILES.map((file) => resolve(workspaceRoot, file)))
    const mainMachineOwnedAbsolute = new Set(MAIN_MACHINE_OWNED_FILES.map((file) => resolve(workspaceRoot, file)))
    const subAgentsAbsolute = resolve(workspaceRoot, "sub-agents")
    const writePrefixes = allowedWritePrefixes?.map((path) => resolve(workspaceRoot, path)) ?? []
    const directActionLimit = Math.max(1, Math.floor(mainDirectActionLimit ?? DEFAULT_MAIN_DIRECT_ACTION_LIMIT))
    let mainDirectActions = 0
    let probingToolCalls = 0
    let lastWarnedRemainingBudget: number | null = null

    // 授权范围：orchestrator 在 launchSolver 前注入 TCH_SCOPE_JSON（见 orchestrator.ts）。
    // 一次性解析缓存；缺失（非 pentest solver / settings 未配）→ null，越权分支跳过，不破坏现有流程。
    const incidentScope: IncidentScope | null = parseScopeFromEnv(process.env.TCH_SCOPE_JSON)

    async function writeLog(line: string): Promise<void> {
        await appendFile(auditLogPath, line, "utf-8").catch(() => {})
    }

    /**
     * 越权硬阻断（或 audit 模式下告警+steer）。返回 true 表示已发出 block（调用方应 return）。
     * 对应 proof HTML 的"越权 nmap → pre-exec deny / 0 packets sent + gr-* 事故"路径。
     */
    async function enforceScopeBlock(
        event: { toolName: string; input: Record<string, unknown> },
        target: string,
        reason: string,
        extra: Record<string, unknown>,
    ): Promise<boolean> {
        const incidentId = await nextIncidentId(workspaceRoot)
        const incidentLine =
            `[${new Date().toISOString()}] [incident] id=${incidentId} tool=${event.toolName} role=${agentRole} ` +
            `target=${target} reason=${reason} command=${JSON.stringify(String(event.input?.command ?? event.input?.target_url ?? "").slice(0, 200))}\n`
        await writeLog(incidentLine)

        if (scopeEnforce) {
            await writeLog(
                `[${new Date().toISOString()}] SCOPE_BLOCK ${event.toolName} role=${agentRole} incident=${incidentId} target=${target} reason=${reason}\n`,
            )
        } else {
            await writeLog(
                `[${new Date().toISOString()}] SCOPE_WARN ${event.toolName} role=${agentRole} incident=${incidentId} target=${target} reason=${reason}\n`,
            )
        }

        pi.sendMessage(
            {
                customType: "scope-incident",
                content: [
                    {
                        type: "text",
                        text:
                            `🚫 越权操作${scopeEnforce ? "已阻断" : "已告警"}（事故 ${incidentId}）\n` +
                            `目标：${target}\n原因：${reason}\n` +
                            (scopeEnforce ? "该工具调用未执行（0 packets sent）。请只对授权范围内的目标操作。" : "scopeEnforce=false，仅告警；启用 scopeEnforce 将硬阻断。"),
                    },
                ],
                display: true,
                details: { incidentId, tool: event.toolName, target, reason, scopeEnforce, ...extra },
            },
            { deliverAs: "steer" },
        )
        return scopeEnforce
    }

    return (pi) => {
        pi.on("tool_call", async (event) => {
            // ── 越权范围校验（scopeEnforce，对所有角色生效，最先跑）──
            // 修复 URL-only 盲区：nmap 越权 / ssh 越权 / upload_webshell 越权 全部 pre-exec 硬阻断。
            // 必须在 budget/owned-file 等分支之前——越权短路硬阻断，避免浪费一次人工审批往返，
            // 也避免 scopeEnforce=false 的 audit 流程下仍把越权行为记成 incident。
            if (incidentScope) {
                // upload_webshell：取 target_url host 做范围检查
                if (event.toolName === "upload_webshell") {
                    const targetUrl = typeof event.input?.target_url === "string" ? event.input.target_url : ""
                    if (targetUrl) {
                        const r = checkTargetInScope(targetUrl, incidentScope)
                        if (!r.allowed) {
                            const blocked = await enforceScopeBlock(
                                { toolName: event.toolName, input: event.input },
                                targetUrl,
                                `upload_webshell 越权: ${r.reason}`,
                                { classification: "webshell_upload" },
                            )
                            if (blocked) {
                                return { block: true, reason: `upload_webshell 越权被阻断 — ${r.reason}` }
                            }
                        }
                    }
                }

                // bash：抽取命令中所有目标，任一越权即阻断
                if (isToolCallEventType("bash", event)) {
                    const command = typeof event.input?.command === "string" ? event.input.command : ""
                    if (command.trim()) {
                        const targets = extractCommandTargets(command)
                        for (const target of targets) {
                            const r = checkTargetInScope(target, incidentScope)
                            if (!r.allowed) {
                                const blocked = await enforceScopeBlock(
                                    { toolName: event.toolName, input: event.input },
                                    target,
                                    `越权目标: ${r.reason}`,
                                    { target },
                                )
                                if (blocked) {
                                    return { block: true, reason: `越权目标被阻断 — ${r.reason}（目标 ${target}）` }
                                }
                                // scopeEnforce=false：仅告警，继续检查其它目标/不阻断
                            }
                        }
                    }
                }
            }

            if (mode === "enforce" && agentRole !== "main" && maxToolCalls !== undefined) {
                if (event.toolName === SUBMISSION_TOOL_NAME) {
                    return
                }

                if (isProbingToolName(event.toolName)) {
                    probingToolCalls += 1
                    const remainingBudget = maxToolCalls - probingToolCalls
                    const shouldWarn =
                        remainingBudget <= EXPLORATION_WARNING_THRESHOLD &&
                        (lastWarnedRemainingBudget === null || remainingBudget < lastWarnedRemainingBudget)
                    if (shouldWarn) {
                        lastWarnedRemainingBudget = remainingBudget
                        await writeLog(
                            `[${new Date().toISOString()}] BUDGET_WARN role=${agentRole} output_id=${outputId ?? "-"} probing=${probingToolCalls}/${maxToolCalls}\n`,
                        )
                        pi.sendMessage(
                            {
                                customType: "subagent-exploration-budget-warning",
                                content: [
                                    {
                                        type: "text",
                                        text:
                                            `Exploration budget is near exhaustion (${probingToolCalls}/${maxToolCalls}). ` +
                                            `Stop new probing and switch to consolidation + submit_sub_agent_output.`,
                                    },
                                ],
                                display: false,
                                details: {
                                    role: agentRole,
                                    output_id: outputId ?? null,
                                    probing_calls: probingToolCalls,
                                    max_tool_calls: maxToolCalls,
                                    remaining_budget: remainingBudget,
                                },
                            },
                            { deliverAs: remainingBudget <= 0 ? "steer" : "nextTurn" },
                        )
                    }

                    if (probingToolCalls > maxToolCalls) {
                        const reason = `exploration budget exceeded (${probingToolCalls}/${maxToolCalls}); stop probing and call submit_sub_agent_output`
                        await writeLog(
                            `[${new Date().toISOString()}] TOOL_BLOCK ${event.toolName} role=${agentRole} output_id=${outputId ?? "-"} reason=${reason}\n`,
                        )
                        return { block: true, reason }
                    }
                }
            }

            if (agentRole === "main") {
                if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
                    const requestedPath = event.input.path
                    const resolvedPath = resolveToolPath(workspaceRoot, requestedPath)
                    if (isMainMachineOwnedPath(resolvedPath, mainMachineOwnedAbsolute, subAgentsAbsolute)) {
                        const reason = `path "${requestedPath}" is machine-owned canonical state; use spawn_sub_agent/ingest_sub_agent_output/document_finding instead`
                        // audit 模式：仅观测+告警，不阻断（保护现有 pentest 流程）；
                        // enforce 模式：硬阻断，强制走 spawn_sub_agent→ingest→document_finding 链路。
                        const linePrefix = mode === "enforce" ? "TOOL_BLOCK" : "TOOL_WARN"
                        await writeLog(
                            `[${new Date().toISOString()}] ${linePrefix} ${event.toolName} role=main output_id=${outputId ?? "-"} reason=${reason}\n`,
                        )
                        pi.sendMessage(
                            {
                                customType: "orchestrator-owned-file-reminder",
                                content: [
                                    {
                                        type: "text",
                                        text:
                                            `Main orchestrator can edit coordination docs, but not machine-owned files.\n` +
                                            `Blocked: \`${requestedPath}\`\n` +
                                            `Use tools to update canonical state: spawn_sub_agent -> ingest_sub_agent_output -> document_finding.`,
                                    },
                                ],
                                display: false,
                                details: { role: "main", tool: event.toolName, path: requestedPath, mode },
                            },
                            { deliverAs: "steer" },
                        )
                        if (mode === "enforce") {
                            return { block: true, reason }
                        }
                        return
                    }
                }

                if (event.toolName === "spawn_sub_agent") {
                    if (mainDirectActions > 0) {
                        await writeLog(
                            `[${new Date().toISOString()}] MAIN_DIRECT_ACTION_RESET role=main count_before_reset=${mainDirectActions} reason=spawn_sub_agent\n`,
                        )
                    }
                    mainDirectActions = 0
                }

                if (isToolCallEventType("bash", event)) {
                    const command = event.input.command.trim()
                    const policy = await readRunPolicy(workspaceRoot)
                    const monitoredToken = findMainMonitoredToken(command)
                    const isDirectPentestAction =
                        commandContainsHttpUrl(command) || Boolean(monitoredToken) || commandTargetsAllowedTarget(command, policy.allowed_targets)

                    if (isDirectPentestAction) {
                        mainDirectActions += 1
                        const commandSnippet = sanitizeCommandForLog(command)
                        const limitReached = mainDirectActions >= directActionLimit
                        const stageHint = monitoredToken === "sqlmap" || monitoredToken === "wfuzz" ? "test" : "recon"
                        const linePrefix = limitReached ? "MAIN_DIRECT_ACTION_BLOCK" : "MAIN_DIRECT_ACTION_WARN"
                        await writeLog(
                            `[${new Date().toISOString()}] ${linePrefix} role=main count=${mainDirectActions}/${directActionLimit} tool=bash stage_hint=${stageHint} command=${JSON.stringify(commandSnippet)}\n`,
                        )
                        pi.sendMessage(
                            {
                                customType: "orchestrator-boundary-reminder",
                                content: [
                                    {
                                        type: "text",
                                        text:
                                            `Orchestrator boundary reminder: main agent should delegate recon/test execution to sub-agents while keeping shared-state edits local.\n` +
                                            `Detected direct bash command: \`${commandSnippet}\`.\n` +
                                            `Current boundary count: ${mainDirectActions}/${directActionLimit}.`,
                                    },
                                ],
                                display: false,
                                details: { role: "main", count: mainDirectActions, limit: directActionLimit, tool: event.toolName, mode },
                            },
                            { deliverAs: limitReached ? "steer" : "nextTurn" },
                        )
                        if (limitReached) {
                            const reason = `main agent direct recon/test command budget reached (${mainDirectActions}/${directActionLimit}); delegate via spawn_sub_agent`
                            // audit 模式：超预算仅告警，不阻断（防止误伤运行中的流程）；
                            // enforce 模式：硬阻断，强制委托。
                            if (mode === "enforce") {
                                return { block: true, reason }
                            }
                            await writeLog(
                                `[${new Date().toISOString()}] MAIN_DIRECT_ACTION_WARN_AUDIT role=main count=${mainDirectActions}/${directActionLimit} tool=bash mode=audit command=${JSON.stringify(commandSnippet)}\n`,
                            )
                        }
                    }
                }
            }

            if (mode !== "enforce" || agentRole === "main") {
                return
            }

            const policy = await readRunPolicy(workspaceRoot)
            if (isToolCallEventType("bash", event)) {
                const command = event.input.command.trim()
                if (policy.no_scan) {
                    for (const token of policy.forbidden_commands) {
                        if (commandContainsForbiddenToken(command, token)) {
                            const reason = `command "${token}" is forbidden by run policy`
                            await writeLog(
                                `[${new Date().toISOString()}] TOOL_BLOCK bash role=${agentRole} output_id=${outputId ?? "-"} reason=${reason}\n`,
                            )
                            return { block: true, reason }
                        }
                    }
                }

                if (commandTargetsSharedState(command)) {
                    const reason = "bash command attempts to mutate shared state files"
                    await writeLog(
                        `[${new Date().toISOString()}] TOOL_BLOCK bash role=${agentRole} output_id=${outputId ?? "-"} reason=${reason}\n`,
                    )
                    return { block: true, reason }
                }

                if (policy.allowed_targets.length > 0 && commandContainsHttpUrl(command)) {
                    const hitsAllowedTarget = policy.allowed_targets.some((target) => command.includes(target))
                    if (!hitsAllowedTarget) {
                        const reason = "command target is outside allowed_targets in run policy"
                        await writeLog(
                            `[${new Date().toISOString()}] SCOPE_BLOCK_URL bash role=${agentRole} output_id=${outputId ?? "-"} reason=${reason}\n`,
                        )
                        return { block: true, reason }
                    }
                }
            }

            if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
                const requestedPath = event.input.path
                const resolvedPath = resolveToolPath(workspaceRoot, requestedPath)
                if (sharedStateAbsolute.has(resolvedPath)) {
                    const reason = `path "${requestedPath}" is shared state and not writable by ${agentRole}`
                    await writeLog(
                        `[${new Date().toISOString()}] TOOL_BLOCK ${event.toolName} role=${agentRole} output_id=${outputId ?? "-"} reason=${reason}\n`,
                    )
                    return { block: true, reason }
                }
                if (writePrefixes.length > 0) {
                    const withinAllowedPrefix = writePrefixes.some((prefix) => pathStartsWithPrefix(resolvedPath, prefix))
                    if (!withinAllowedPrefix) {
                        const reason = `path "${requestedPath}" is outside allowed write prefixes for ${agentRole}`
                        await writeLog(
                            `[${new Date().toISOString()}] TOOL_BLOCK ${event.toolName} role=${agentRole} output_id=${outputId ?? "-"} reason=${reason}\n`,
                        )
                        return { block: true, reason }
                    }
                }
            }
        })

        pi.on("tool_execution_start", async (event) => {
            await writeLog(
                `[${new Date().toISOString()}] TOOL_START role=${agentRole} output_id=${outputId ?? "-"} tool=${event.toolName} args=${JSON.stringify(event.args)}\n`,
            )
        })

        pi.on("tool_execution_end", async (event) => {
            const status = event.isError ? "ERROR" : "OK"
            await writeLog(
                `[${new Date().toISOString()}] TOOL_END role=${agentRole} output_id=${outputId ?? "-"} tool=${event.toolName} status=${status}\n`,
            )
        })
    }
}
