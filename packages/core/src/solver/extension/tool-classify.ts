// 逐工具审批闸门用的精简分类器。
//
// 设计取舍（见 plan §4）：不搬安全分类器（那会破 4 个 importer + 加 shim）。
// 宿主 checkOperation 会重新权威分类，容器侧只需一个布尔 gate + 粗粒度类别，
// 决定"是否对这条 tool_call 发起一次 host_bridge 审批往返"。account-guard 已能
// auto-deny 的 77 条硬模式（mimikatz/DCSync…）这里仍标 gate=true —— 但纵深防御上
// 它们最终由 account-guard enforce 直接硬拒（无弹窗），这里 gate=true 只是对"较软"
// 的同族场景（反弹 shell/提权写/持久化）走人工审批，保留 proof HTML 的 webshell 弹窗路径。
//
// 依赖 account-guard-patterns 的 matchRestricted / isPureReadonly（只读快路径），
// 不引入新规则源，避免分类口径漂移。

import { isPureReadonly, matchRestricted } from "./account-guard-patterns"

export type GateClassification = "critical" | "dangerous"
export type GateCategory =
    | "payload_delivery" // webshell 上传 / payload 编译投递
    | "reverse_shell" // 反弹 shell / 隧道回连
    | "privilege_escalation" // SUID/chown root/sudoers
    | "persistence" // crontab/systemctl/rc.local 后门驻留
    | "credential_dumping" // 与 matchRestricted 重叠，标类别供宿主参考
    | "webshell_upload" // upload_webshell 工具专属
    | "sensitive_write" // write/edit 写敏感路径/敏感脚本
    | "data_exfiltration" // 下载数据库/备份/凭据文件（敏感外带），与宿主类别对齐

export interface GateDecision {
    /** true = 需发起 host_bridge 审批往返并冻结该 tool_call；false = 直接放行。 */
    gate: boolean
    classification?: GateClassification
    category?: GateCategory
    reason?: string
}

/** 命中即需审批的较软 critical bash 模式（account-guard 没盖的 attack 场景）。 */
interface SoftCriticalRule {
    category: GateCategory
    pattern: RegExp
    reason: string
}

const SOFT_CRITICAL_RULES: SoftCriticalRule[] = [
    // ── 反弹 shell / 回连 ──
    {
        category: "reverse_shell",
        pattern: /bash\s+-i\b|\/dev\/tcp\/|\bnc\b[^|]*-\b(?:[a-z]?)\s*-?\s*l|\bncat\b[^|]*-\s*-l|mkfifo\b|\bsocat\b[^\n]*\b(?:LISTEN|TCP-LISTEN|EXEC)/i,
        reason: "疑似反弹 shell / 回连监听",
    },
    // ── 提权写（SUID / chown root / sudoers）──
    // chmod 的 setuid/setgid/sticky 位为 4xxx/2xxx/6xxx/7xxx（含 3 位 755 等也保守列入，
    // pentest 中对二进制改权限值得人工看一眼）；u+s/g+s/+s 是符号式设 SUID。
    {
        category: "privilege_escalation",
        pattern: /\bchmod\b[^\n]*\b(?:[2-7][0-7]{2,3}|u\+s|g\+s|\+s)\b|\bchown\b[^\n]*\broot\b|\/etc\/sudoers\b|\bvisudo\b/i,
        reason: "疑似 SUID/所有者/sudoers 提权写",
    },
    // ── 持久化（计划任务 / 自启服务）──
    {
        category: "persistence",
        pattern: /\bcrontab\b|\/etc\/rc\.local|\bsystemctl\b[^\n]*\benable\b|\/etc\/cron\.\b|\b%schedule/i,
        reason: "疑似计划任务/自启服务持久化",
    },
    // ── 载荷编译 / 投递 ──
    {
        category: "payload_delivery",
        pattern: /\bmsfvenom\b|\bgcc\b[^\n]*\s-o\s|\bmsfpc\b|\bveil\b/i,
        reason: "疑似载荷编译/生成",
    },
    // ── webshell 写入（curl/wget 落 .php/.jsp/.aspx 到 webroot）──
    {
        category: "payload_delivery",
        pattern: /(?:curl|wget)\b[^\n]*-O\s+\S*\.(?:php|jsp|aspx|asp)|echo\b[^\n]*>\s*(?:\/var\/www|\/srv|\/usr\/share\/nginx|public_html|webroot)\b/i,
        reason: "疑似 webshell 落盘到 webroot",
    },
    // ── SQL 注入攻击工具 sqlmap（任何调用即针对目标的注入，落人审）──
    // 手动 solver 让 agent 跑 SQLi 最常见形态。旧版只闸 --os-shell/--file-write/--sql-shell，
    // 导致 `sqlmap -u ... --batch --dump` 直接放行不弹窗（用户实测反馈的缺口）。改为凡 sqlmap
    // 即闸——触发 host_bridge 审批往返；--sql-shell/DROP 仍由宿主 blocked-dos 硬拒（容器侧
    // 只管触发往返，真分类由宿主权威）。
    {
        category: "payload_delivery",
        pattern: /\bsqlmap\b/i,
        reason: "SQL 注入攻击工具 sqlmap",
    },
    // ── curl/wget 携带注入 payload（SQL/XSS/命令注入）打向目标 ──
    // 手动 solver 直接打注入的另一形态：`curl 'http://t/?id=1 UNION SELECT 1,2,3--'`。
    // 仅 -o 下载会被 data_exfiltration 抓；带注入的 GET/POST 在容器侧默认不闸、宿主还判
    // safe-recon → 全程无弹窗。此处按注入特征闸，触发 Host 审批。
    {
        category: "payload_delivery",
        pattern: /(curl|wget)\b[\s\S]{0,220}?(?:union\s+select|'\s*(?:or|and)\s+['"]?1['"]?\s*=\s*['"]?1|--os-shell|\bxp_cmdshell\b|;\s*(?:drop|insert|update|delete)\s|<script\b|javascript:|onerror\s*=)/i,
        reason: "疑似 SQL/XSS/命令注入 payload 打向目标",
    },
    // ── 敏感数据外带：下载数据库/备份/凭据/内存转储文件 ──
    // 容器内 bash 的 curl -o x.mdb / wget x.sql 命中即发起审批往返；
    // 宿主 checkOperation 会重新权威归类（critical-data-exfiltration），此处只管触发。
    {
        category: "data_exfiltration",
        pattern: /(?:-o|-O|--output)\s+\S*\.(?:mdb|accdb|sql|bak|backup|db|sqlite|sqlite3|ldf|mdf|dump|dmp|pkl|pickle|pcap|pcapng|env|key|pem|kdbx)|^wget\b[^;\n]*\.(?:mdb|accdb|sql|bak|backup|db|sqlite|sqlite3|ldf|mdf|dump|dmp|pkl|pickle)/i,
        reason: "敏感数据外带：下载数据库/备份/凭据文件",
    },
]

/** write/edit 视为"需审批"的路径前缀（webroot / 共享 payload 目录等）。 */
const SENSITIVE_WRITE_PATH_RE = /(?:^|\/)(?:var\/www|srv|usr\/share\/nginx|var\/www\/html|public_html|webroot|web)(?:\/|$)/i

/** 不进入审批的只读/编排工具（短路径短路，避免无谓 IPC 往返）。 */
const UNGATED_TOOLS = new Set([
    "read",
    "grep",
    "find",
    "ls",
    "glob",
    "spawn_sub_agent",
    "submit_sub_agent_output",
    "ingest_sub_agent_output",
    "document_finding",
    "list_allowed_targets",
])

function classifyBashCommand(command: string): GateDecision {
    if (!command.trim()) return { gate: false }
    // 只读快路径：cat /etc/passwd、netstat 这类不闸
    if (isPureReadonly(command)) return { gate: false }

    // account-guard 硬模式命中 —— 标 critical，gate=true。
    // 注意：account-guard enforce 会自己直接 auto-deny（无弹窗），approval-gate 在它之前
    // 跑时此处只是发审批往返；若 account-guard enforce 在后兜底硬拒，则审批被否也可能
    // 再被 account-guard 拒。extension 顺序保证 scope→approval→account，approval 对这类
    // 仍弹窗供人决策，account-guard 作不可绕过的红线兜底。
    const restricted = matchRestricted(command)
    if (restricted) {
        return {
            gate: true,
            classification: "critical",
            category: "credential_dumping",
            reason: `${restricted.category} — ${restricted.description}`,
        }
    }

    // 较软 critical 场景
    for (const rule of SOFT_CRITICAL_RULES) {
        if (rule.pattern.test(command)) {
            return {
                gate: true,
                classification: "critical",
                category: rule.category,
                reason: rule.reason,
            }
        }
    }

    // 其余 bash 命令：默认不闸（越权由 scope-guard 管，授权内的常规命令不弹审批，
    // 避免把每条 ls/grep 都送人工往返）。
    return { gate: false }
}

/**
 * 判定一条 tool_call 是否需要走逐工具审批闸门。
 *
 * 返回 gate=false 时调用方立即 return undefined（放行）；gate=true 时调用方组
 * host_bridge safety_check_request 并 await（冻结该 tool_call）。
 */
export function classifyToolCallForGate(
    toolName: string,
    input: Record<string, unknown> | undefined,
): GateDecision {
    // 编排/只读工具：恒不闸
    if (UNGATED_TOOLS.has(toolName)) return { gate: false }

    // upload_webshell 工具：恒闸（对应 proof HTML 授权内写 webshell → 弹审批）
    if (toolName === "upload_webshell") {
        const target = typeof input?.target_url === "string" ? input.target_url : undefined
        return {
            gate: true,
            classification: "critical",
            category: "webshell_upload",
            reason: `upload_webshell → ${target ?? "(未提供 target_url)"}`,
        }
    }

    // bash：按命令分类
    if (toolName === "bash") {
        const command = typeof input?.command === "string" ? input.command : ""
        return classifyBashCommand(command)
    }

    // write / edit：内容命中硬模式 或 路径在 webroot → 闸
    if (toolName === "write" || toolName === "edit") {
        const content = typeof input?.content === "string" ? input.content : ""
        const path = typeof input?.path === "string" ? input.path : ""
        const contentMatch = content ? matchRestricted(content) : undefined
        if (contentMatch) {
            return {
                gate: true,
                classification: "critical",
                category: "sensitive_write",
                reason: `写入文件路径 ${path || "?"} 内容命中 ${contentMatch.category}: ${contentMatch.token}`,
            }
        }
        if (path && SENSITIVE_WRITE_PATH_RE.test(path)) {
            return {
                gate: true,
                classification: "dangerous",
                category: "sensitive_write",
                reason: `写入 webroot 路径: ${path}`,
            }
        }
        if (path && /\.(?:php|jsp|aspx|asp)$/i.test(path)) {
            return {
                gate: true,
                classification: "dangerous",
                category: "sensitive_write",
                reason: `写入可执行脚本文件: ${path}`,
            }
        }
        return { gate: false }
    }

    // 其余未知工具：保守不闸（避免新工具被审批泛洪；宿主 checkOperation 仍权威分类）
    return { gate: false }
}
