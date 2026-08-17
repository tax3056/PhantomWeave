import { appendFile, readFile, writeFile, mkdir } from "fs/promises"
import { isAbsolute, join, resolve } from "path"
import { isToolCallEventType } from "@mariozechner/pi-coding-agent"
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent"
import { pathStartsWithPrefix, readRunPolicy, type RunPolicy } from "../../config/tools/pentest-workspace"
import { extractTargets } from "./account-guard-patterns"
import { checkTargetInScope, parseScopeFromEnv, type IncidentScope } from "./scope-match"
import { readCoreSafetyState, readCoreRunPolicyState, type CoreRunPolicyState } from "../global-safety-state"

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

// ── 对外影响红线（独立于安全开关，永恒硬阻断）──
// 改密码/删数据/清空/格式化/破坏对方系统配置——这些对目标造成持久性破坏、属"对别人系统
// 造成影响"的行为，即便安全模式关闭也应拦截并要求宿主代码汇报（document_finding），
// 而不是直接执行。仅匹配命令关键字 + 破坏性上下文，避免把 `cat /etc/passwd` 这类纯读误杀。
interface ExternalImpactRedlineHit {
    rule: string
    snippet: string
}

// 改密码/锁定账号：passwd/chpasswd 修改、passwd -l 锁定、改 shadow、web/DB 账号密码操作。
const RE_PASSWD_CHANGE = /(^|[;&|()\s])(?:(?:sudo\s+)?(?:passwd|chpasswd)\b(?:\s+\S+)?(?:\s|$)|\bpasswd\s+-l\b|\/etc\/shadow|chage\s+--(?:maxdays|mindays|expiredate)|usermod\s+-p\b|mysql[^|]*\s+(?:ALTER\s+USER|SET\s+PASSWORD|UPDATE\s+mysql\.user))/i
// 数据销毁/清空：drop table/truncate/delete from、rm -rf 关键路径、清空日志证据。
const RE_DATA_DESTROY = /(^|[;&|()\s])(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)\b|TRUNCATE\s+TABLE\b|DELETE\s+FROM\b(?:[^;]*\bWHERE\b)?|rm\s+-rf?\s+(?:\/|\.\.|\/etc|\/var|\/home|\/root|\/usr|\/boot|\/srv)\b|shred\s+-(?:u|zf|\du)\b|\s>\s*\/(?:var\/log|etc\/(?:shadow|passwd|group))|truncate\s+-s\s*0\b|mkfs(?:\.\w+)?\b|dd\s+.*\bof=\/dev\/(?:sd|nvme|vd|hd))/i
// 改写导致对方服务不可用：关停服务、改网络/防火墙、卸载软件。
const RE_SERVICE_DISABLE = /(^|[;&|()\s])(?:systemctl\s+(?:stop|disable|mask)\b|service\s+\S+\s+stop\b|update-rc\.d\s+\S+\s+(?:disable|remove)\b|iptables\s+.*\b(?:DROP|REJECT)\b.*\bINPUT\b|ufw\s+default\s+deny|chmod\s+0{3}\s+\/(?:usr|bin|sbin|etc)|ip\s+(?:addr\s+(?:del|flush)|link\s+set\s+(?:down|promisc\s+off)))/i

const EXTERNAL_IMPACT_RULES: Array<{ rule: string; re: RegExp }> = [
    { rule: "修改/重置账号密码（对外影响：会让对方账号无法登录）", re: RE_PASSWD_CHANGE },
    { rule: "删除/清空数据（对外影响：破坏对方数据完整性）", re: RE_DATA_DESTROY },
    { rule: "停用/改写对方服务致其不可用（对外影响：让对方业务中断）", re: RE_SERVICE_DISABLE },
]

export function matchExternalImpactRedline(command: string): ExternalImpactRedlineHit | undefined {
    for (const { rule, re } of EXTERNAL_IMPACT_RULES) {
        const m = re.exec(command)
        if (m) {
            // 截取命中片段周围少量上下文便于人判断意图（去 cmd 前缀/换行）。
            const idx = m.index
            const snippet = command.slice(Math.max(0, idx), Math.min(command.length, idx + 80)).replace(/\s+/g, " ").trim()
            return { rule, snippet: snippet || m[0] }
        }
    }
    return undefined
}

function commandTargetsAllowedTarget(command: string, allowedTargets: string[]): boolean {
    if (allowedTargets.length === 0) return false
    const lower = command.toLowerCase()
    return allowedTargets.some((target) => lower.includes(target.toLowerCase()))
}

/**
 * 合并 per-workspace run-policy 与安全中心下发的全局覆盖层（CoreRunPolicyState）。
 *
 * 覆盖层字段优先；**undefined=安全中心未接管该键 → 回退 per-workspace 文件**；
 * 显式 [] / false = 接管并置空（不拦任何扫描器/URL）。这样安全中心改完经 1s TTL
 * 缓存即时生效，旧部署无覆盖层时零行为变更。
 *
 * 仅返回 scope-guard 三个 bash 分支用到的四键（no_scan / forbidden_commands / allowed_targets
 * + max_tool_calls 透传预算）。
 */
async function resolveRunPolicy(workspaceRoot: string): Promise<RunPolicy> {
    const [disk, overlay] = await Promise.all([
        readRunPolicy(workspaceRoot),
        readCoreRunPolicyState(),
    ])
    return mergeRunPolicy(disk, overlay)
}

function mergeRunPolicy(disk: RunPolicy, overlay: CoreRunPolicyState): RunPolicy {
    // overlay 字段 undefined → 回退 disk；显式值 → 覆盖（含 [] / false 接管置空）。
    return {
        no_scan: overlay.no_scan !== undefined ? overlay.no_scan : disk.no_scan,
        max_tool_calls: disk.max_tool_calls, // 预算不接管（安全中心不管 per-role 上限）
        forbidden_commands: mergeStringArray(disk.forbidden_commands, overlay.forbidden_commands),
        allowed_targets: mergeStringArray(disk.allowed_targets, overlay.allowed_targets),
        recon: disk.recon,
        reentry: disk.reentry,
    }
}

function mergeStringArray(diskVal: string[], overlayVal: string[] | undefined): string[] {
    return overlayVal !== undefined ? overlayVal : diskVal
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
     *
     * 注意：pi（ExtensionApi）只在返回的 factory 闭包内可用，故此处通过参数传入，
     * 不能直接捕获外层 pi（否则 ReferenceError）。调用点均在 tool_call handler 内（pi 已就绪）。
     */
    async function enforceScopeBlock(
        pi: { sendMessage: (m: unknown, opts?: unknown) => void },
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
            // ── 对外影响红线：对目标系统造成持久性破坏的行为，无论安全开关开/关都禁止执行 ──
            // 只在触达时打扰（阻塞命中项），其他 flow 不拦截。即"改密码/删数据/破坏对方系统 →
            // 拦截 + 汇报"，且当前仅针对 bash 命令的关键动作；其余命令照常走后续守卫。
            if (isToolCallEventType("bash", event) && typeof event.input?.command === "string") {
                const redline = matchExternalImpactRedline(event.input.command)
                if (redline) {
                    await writeLog(
                        `[${new Date().toISOString()}] EXTERNAL_IMPACT_BLOCK role=${agentRole} rule=${redline.rule} target=${JSON.stringify(redline.snippet)} command=${JSON.stringify(sanitizeCommandForLog(event.input.command))}\n`,
                    )
                    pi.sendMessage(
                        {
                            customType: "external-impact-redline",
                            content: [
                                {
                                    type: "text",
                                    text:
                                        `🚫 对外影响红线：${redline.rule}。\n` +
                                        `检测到对目标系统造成持久性破坏的命令：\`${redline.snippet}\`。\n` +
                                        `这类行为（改密码/删数据/清空/改配置导致对方服务不可用）一律禁止直接执行——请改为验证可达性并宿主汇报。`,
                                },
                            ],
                            display: true,
                            details: { role: agentRole, rule: redline.rule, command: sanitizeCommandForLog(event.input.command) },
                        },
                        { deliverAs: "steer" },
                    )
                    return { block: true, reason: `blocked by external-impact-redline: ${redline.rule} — report instead of executing destructive change on target host` }
                }
            }

            // ── 全局安全开关关闭 → 整段 scope-guard 短路放行 ──
            // 关闭即无限制：越权范围校验、budget 限额、owned/shared-state 文件保护一律不再阻断。
            if ((await readCoreSafetyState()).disabled) {
                return
            }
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
                                pi,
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
                                    pi,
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
                        const reason = `path "${requestedPath}" is machine-owned canonical state; use subagent/ingest_sub_agent_output/document_finding instead`
                        // audit 模式：仅观测+告警，不阻断（保护现有 pentest 流程）；
                        // enforce 模式：硬阻断，强制走 subagent→ingest→document_finding 链路。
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
                                            `Use tools to update canonical state: subagent -> ingest_sub_agent_output -> document_finding.`,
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

                if (event.toolName === "subagent") {
                    // 主线委派子代理时重置直接动作预算：委派是"回到编排"的信号，
                    // 之前累积的直接 recon/test 计数清零，给后续主线动作留出余量。
                    if (mainDirectActions > 0) {
                        await writeLog(
                            `[${new Date().toISOString()}] MAIN_DIRECT_ACTION_RESET role=main count_before_reset=${mainDirectActions} reason=subagent\n`,
                        )
                    }
                    mainDirectActions = 0
                }

                if (isToolCallEventType("bash", event)) {
                    const command = event.input.command.trim()
                    const policy = await resolveRunPolicy(workspaceRoot)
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
                            const reason = `main agent direct recon/test command budget reached (${mainDirectActions}/${directActionLimit}); delegate via subagent`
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

            const policy = await resolveRunPolicy(workspaceRoot)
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
