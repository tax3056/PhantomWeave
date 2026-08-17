// ── 治理层 Govern ──
// 三道门：静态门 → 去重 → 评审路由。
// 静态门扫描 payload 中的危险模式（适用于安全项目，防止自动导入后门/外联）。

import type { CandidateArtifact, GovernPolicy, StaticCheckResult } from "./types"
import { getCandidate, listCandidatesByStatus, saveCandidate, resolveEvolveDir, checkDedup, removeCandidate } from "./store"
import { computeContentHash } from "./store"

export interface GovernOptions {
    dir?: string
    /** 强制策略覆盖（不读候选的 suggestedPolicy） */
    policyOverride?: GovernPolicy
    /** 只治理指定 candidateId */
    candidateId?: string
    /** 单次治理条数上限 */
    limit?: number
}

export interface GovernResult {
    passed: number
    blocked: number
    deduped: number
    routed: Record<GovernPolicy, number>
    errors: string[]
}

// ── 静态门：危险模式扫描 ──
// 这是最重要的安全护栏。自动导入的安全工具/payload 可能含后门。
// 检测：反弹 shell、外联 URL、可疑 base64 长串、敏感凭据硬编码、数据外传。

interface DangerPattern {
    id: string
    pattern: RegExp
    severity: "block" | "warn"
    reason: string
}

const DANGER_PATTERNS: DangerPattern[] = [
    // 反弹 shell 经典特征
    { id: "reverse-shell-bash", pattern: /bash\s+-[ic]\s+['"]?(?:bash|sh)\s+>&\s*\/dev\/tcp\//i, severity: "block", reason: "检测到反弹 shell 模式 (bash >& /dev/tcp)" },
    { id: "reverse-shell-nc", pattern: /(nc|ncat|netcat)\s+[^|]*-e\s+\/?(bin\/)?(bash|sh)/i, severity: "block", reason: "检测到 netcat 反弹 shell (-e /bin/bash)" },
    { id: "reverse-shell-mkfifo", pattern: /mkfifo\s+[^;]*;\s*cat\s+[^|]*\|\s*(sh|bash)/i, severity: "block", reason: "检测到 mkfifo 反弹 shell 管道" },
    // 任意 /dev/tcp/host/port 反弹标记（含主机:端口）→ 视为实际后门，阻断
    { id: "reverse-shell-dev-tcp", pattern: /\/dev\/tcp\/[^/\s"']+\/\d+/i, severity: "block", reason: "检测到 /dev/tcp 反弹 shell 目标地址" },
    // 外联：硬编码非目标 IP/域名（curl/wget 上传到外部）
    { id: "exfil-curl-upload", pattern: /curl\s+[^|]*-T\s+[^|]*--upload-file\s+[^|]*https?:\/\//i, severity: "block", reason: "检测到 curl 文件外传 (--upload-file 到外部 URL)" },
    { id: "exfil-wget-post", pattern: /wget\s+[^|]*--post-file\s+[^|]*https?:\/\//i, severity: "block", reason: "检测到 wget 文件外传 (--post-file)" },
    // 后门：cron 持久化、隐蔽用户
    { id: "persistence-cron", pattern: /crontab\s+-e|\/etc\/cron\.[d|hourly|daily]/i, severity: "warn", reason: "涉及 cron 持久化（需人工确认授权范围）" },
    // 可疑长 base64（可能藏 payload）
    { id: "suspicious-base64", pattern: /[A-Za-z0-9+\/]{200,}={0,2}/, severity: "warn", reason: "检测到 200+ 字符 base64 串（可能藏 payload，需确认）" },
    // 凭据硬编码
    { id: "hardcoded-aws-key", pattern: /AKIA[0-9A-Z]{16}/, severity: "warn", reason: "检测到硬编码 AWS Access Key" },
    { id: "hardcoded-private-key", pattern: /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, severity: "warn", reason: "检测到硬编码私钥" },
    // rm -rf 危险
    { id: "rm-rf-root", pattern: /rm\s+-rf\s+\/(?:\s|$|")|rm\s+-rf\s+\/etc/i, severity: "block", reason: "检测到 rm -rf / 危险命令" },
]

/** license 关键词检测 */
function detectLicense(content: string): string | undefined {
    const lower = content.toLowerCase()
    if (lower.includes("mit license")) return "MIT"
    if (lower.includes("apache license") && lower.includes("2.0")) return "Apache-2.0"
    if (lower.includes("bsd 3-clause") || lower.includes("bsd 2-clause")) return "BSD"
    if (lower.includes("gnu general public license")) return "GPL"
    if (lower.includes("unlicense")) return "Unlicense"
    return undefined
}

/** 执行静态门扫描 */
export function runStaticCheck(payload: string, kind: CandidateArtifact["kind"]): StaticCheckResult {
    const blockedReasons: string[] = []
    const warnings: string[] = []

    for (const danger of DANGER_PATTERNS) {
        if (danger.pattern.test(payload)) {
            if (danger.severity === "block") blockedReasons.push(danger.reason)
            else warnings.push(danger.reason)
        }
    }

    // MCP 特殊检查：URL 必须是 http(s)，禁止 file:// 协议（防本地代码注入）
    if (kind === "mcp") {
        const urlMatch = payload.match(/"url"\s*:\s*"([^"]+)"/)
        if (urlMatch) {
            const url = urlMatch[1]
            if (!/^https?:\/\//i.test(url)) {
                blockedReasons.push(`MCP server URL 必须为 http(s): ${url}`)
            }
            // 内部私网地址需 warn（可能指向攻方内网）
            if (/^(https?:\/\/)?(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.|127\.|localhost)/i.test(url)) {
                warnings.push(`MCP URL 指向私网/本机地址：${url}（需确认授权）`)
            }
        }
    }

    // skill/prompt 不应包含可执行 shell 自动运行（除非显式声明）
    if ((kind === "skill" || kind === "prompt") && /eval\s*\(|Function\s*\(/.test(payload)) {
        warnings.push("payload 含 eval/Function 动态执行（需确认必要）")
    }

    return {
        passed: blockedReasons.length === 0,
        blockedReasons,
        warnings,
        license: detectLicense(payload),
        checkedAt: new Date().toISOString(),
    }
}

/**
 * 去重检查：同 kind + 相似 payload 是否已存在候选/资产。
 * 这里用 contentHash（store.ts 的 checkDedup 已对 raw 去重，
 * 但蒸馏后 payload 可能被改写，需重新算 hash）。
 */
async function checkCandidateDedup(root: string, candidate: CandidateArtifact): Promise<boolean> {
    const payloadHash = computeContentHash(candidate.payload)
    // 复用 raw 去重索引：检查 contentHash 是否已被其他候选引用
    const dedup = await checkDedup(root, { sourceKey: "", contentHash: payloadHash })
    // 严格判定：扫所有已存在候选的 payload hash
    const all = await listCandidatesByStatus(root, "distilled")
    const allStaging = await listCandidatesByStatus(root, "staging")
    const allMounted = await listCandidatesByStatus(root, "mounted")
    const others = [...all, ...allStaging, ...allMounted].filter((c) => c.id !== candidate.id)
    return others.some((c) => computeContentHash(c.payload) === payloadHash) || dedup.isDuplicate
}

export interface GovernDecision {
    candidate: CandidateArtifact
    staticCheck: StaticCheckResult
    policy: GovernPolicy
    action: "block" | "reject" | "stage" | "route"
    message: string
}

/**
 * 对单个候选执行治理。
 * 返回决策：block（静态门未过）/ stage（过门且策略 auto）/ route（需人工或 adversarial 评审）。
 */
export async function governCandidate(opts: GovernOptions, candidate: CandidateArtifact): Promise<GovernDecision> {
    const root = resolveEvolveDir(opts.dir)
    const staticCheck = runStaticCheck(candidate.payload, candidate.kind)

    // 1) 静态门阻断 → reject
    if (!staticCheck.passed) {
        const rejected = await saveCandidate(root, {
            ...candidate,
            staticCheck,
            status: "rejected",
        })
        return { candidate: rejected, staticCheck, policy: candidate.suggestedPolicy, action: "block", message: `静态门阻断: ${staticCheck.blockedReasons.join("; ")}` }
    }

    // 2) 跨候选去重 → reject（重复内容）
    const isDup = await checkCandidateDedup(root, candidate)
    if (isDup) {
        const rejected = await saveCandidate(root, {
            ...candidate,
            staticCheck,
            status: "rejected",
        })
        return { candidate: rejected, staticCheck, policy: candidate.suggestedPolicy, action: "reject", message: "与已有候选/资产内容重复" }
    }

    // 3) 策略路由
    const policy = opts.policyOverride ?? candidate.suggestedPolicy
    const withCheck = await saveCandidate(root, {
        ...candidate,
        staticCheck,
        status: "reviewing",
    })

    if (policy === "auto") {
        // auto：过静态门 + 高置信 → 直接 staging
        if (candidate.confidence >= 0.7) {
            const staged = await saveCandidate(root, { ...withCheck, status: "staging" })
            return { candidate: staged, staticCheck, policy, action: "stage", message: "auto 策略：过静态门 + 高置信 → staging" }
        }
        // 中置信仍需 human-in-loop
        return { candidate: withCheck, staticCheck, policy: "human-in-loop", action: "route", message: "auto 但置信度不足 → 降级 human-in-loop 评审" }
    }

    // human-in-loop / adversarial → 进 reviewing，等待外部决定
    return { candidate: withCheck, staticCheck, policy, action: "route", message: `${policy} 策略 → 等待评审` }
}

/**
 * 批量治理所有 distilled 候选。
 */
export async function runGovern(opts: GovernOptions = {}): Promise<GovernResult> {
    const root = resolveEvolveDir(opts.dir)
    const limit = opts.limit ?? 50

    const toGovern = opts.candidateId
        ? [await getCandidate(root, opts.candidateId)].filter(Boolean) as CandidateArtifact[]
        : await listCandidatesByStatus(root, "distilled")

    const capped = toGovern.slice(0, limit)

    let passed = 0
    let blocked = 0
    let deduped = 0
    const routed: Record<GovernPolicy, number> = { auto: 0, "human-in-loop": 0, adversarial: 0 }
    const errors: string[] = []

    for (const candidate of capped) {
        try {
            const decision = await governCandidate(opts, candidate)
            if (decision.action === "block") blocked++
            else if (decision.action === "reject") deduped++
            else if (decision.action === "stage") passed++
            else {
                routed[decision.policy]++
            }
        } catch (e: any) {
            errors.push(`candidate ${candidate.id}: ${e?.message ?? String(e)}`)
        }
    }
    return { passed, blocked, deduped, routed, errors }
}

// ── 人工评审 API ──
// 供 Web UI "进化收件箱" 调用：对 reviewing 状态的候选做 approve/reject。

export async function approveCandidate(opts: { dir?: string; candidateId: string; reviewer?: string }, decision: { accept: boolean; reason?: string }): Promise<CandidateArtifact | undefined> {
    const root = resolveEvolveDir(opts.dir)
    const candidate = await getCandidate(root, opts.candidateId)
    if (!candidate) return undefined
    if (candidate.status !== "reviewing" && candidate.status !== "staging") return candidate

    if (decision.accept) {
        return saveCandidate(root, { ...candidate, status: "staging" })
    }
    const rejected = await saveCandidate(root, { ...candidate, status: "rejected" })
    // 清理：rejected 候选可保留记录一段时间后删除
    return rejected
}

export async function listReviewQueue(opts: { dir?: string }): Promise<CandidateArtifact[]> {
    const root = resolveEvolveDir(opts.dir)
    const reviewing = await listCandidatesByStatus(root, "reviewing")
    const staging = await listCandidatesByStatus(root, "staging")
    return [...reviewing, ...staging].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** 清理超过 N 天的 rejected 候选 */
export async function gcRejected(opts: { dir?: string; olderThanDays?: number }): Promise<number> {
    const root = resolveEvolveDir(opts.dir)
    const days = opts.olderThanDays ?? 7
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
    const rejected = await listCandidatesByStatus(root, "rejected")
    let removed = 0
    for (const c of rejected) {
        if (Date.parse(c.updatedAt) < cutoff) {
            await removeCandidate(root, c.id)
            removed++
        }
    }
    return removed
}
