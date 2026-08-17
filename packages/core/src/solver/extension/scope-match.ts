// Scope-match 纯函数 — 在 solver 容器侧（core）复用 ui-pentest 的范围判定语义。
//
// core 不能 import ui-pentest（AGENTS.md：Types→Config→Service→Runtime→UI 单向依赖），
// 故从 packages/ui-pentest/src/autonomous/safety-guard.ts (checkTargetInScope /
// normalizeHost / extractIp / ipInCidr, ~lines 159-260) 复制等价实现。语义保持一致，
// 使得 orchestrator 注册的 AutoPentestScope（序列化为 TCH_SCOPE_JSON 注入容器环境）
// 与容器内 scope-guard 的越权判定口径完全对齐。
//
// 与 safety-guard.ts 的 AutoPentestScope 同形：source="target"|"enterprise"，
// targetHost + 可选 allowed/forbidden 域名/CIDR。

export interface IncidentScope {
    source: "target" | "enterprise"
    /** target 模式：归一化启动目标主机（与 operation.target 比较相等性/子域）。 */
    targetHost: string
    /** enterprise 模式：允许的域名（支持 *.example.com 前缀通配）。 */
    allowedDomains?: string[]
    /** enterprise 模式：允许的 IP/CIDR。 */
    allowedIPs?: string[]
    /** enterprise 模式：禁止的域名。 */
    forbiddenDomains?: string[]
    /** enterprise 模式：禁止的 IP/CIDR。 */
    forbiddenIPs?: string[]
    /**
     * target 模式：是否放行同根子域。undefined/true=宽放（targetHost 或其子域皆可）；
     * false=仅精确 hostname 匹配（安全中心切 hostname 宽度时收紧）。
     * enterprise 模式忽略此标志（仍走 forbidden-first allowlist）。
     */
    allowSubdomains?: boolean
}

export function normalizeHost(rawTarget: string): string {
    let s = rawTarget.trim().toLowerCase()
    // 剥协议
    s = s.replace(/^[a-z]+:\/\//, "")
    // 取 host:port 中的 host（剥 path/query/fragment）
    s = s.split("/")[0] ?? s
    s = s.split("?")[0] ?? s
    s = s.split("#")[0] ?? s
    // 剥端口
    s = s.split(":")[0] ?? s
    return s
}

/** 从 target（URL 或纯 host）中取首个 IPv4 字面量；取不到则原样返回。 */
export function extractIp(target: string): string {
    const m = target.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/)
    return m ? m[1] : target
}

/** IPv4 是否落在 CIDR 内（与 safety-guard.ipInCidr 同实现）。 */
export function ipInCidr(ip: string, cidr: string): boolean {
    try {
        const [cidrAddr, cidrBits] = cidr.split("/")
        if (!cidrAddr || !cidrBits) return false
        const ipParts = ip.split(".").map(Number)
        const cidrParts = cidrAddr.split(".").map(Number)
        if (ipParts.length !== 4 || cidrParts.length !== 4) return false
        if (ipParts.some(isNaN) || cidrParts.some(isNaN)) return false
        const ipNum = (ipParts[0]! << 24) | (ipParts[1]! << 16) | (ipParts[2]! << 8) | ipParts[3]!
        const cidrNum = (cidrParts[0]! << 24) | (cidrParts[1]! << 16) | (cidrParts[2]! << 8) | cidrParts[3]!
        const bits = parseInt(cidrBits, 10)
        if (!Number.isFinite(bits) || bits < 0 || bits > 32) return false
        const mask = bits === 0 ? 0 : ~((1 << (32 - bits)) - 1)
        return (ipNum & mask) === (cidrNum & mask)
    } catch {
        return false
    }
}

/**
 * 判定 rawTarget 是否落在 scope 内。语义镜像 safety-guard.checkTargetInScope：
 *  - target 模式：归一化目标主机相等或为其子域。
 *  - enterprise 模式：先禁名单（域/IP），再 allowlist。
 *
 * 空 target → 保守拒绝（避免无 target 的危险操作逃过范围校验）。
 */
export function checkTargetInScope(
    rawTarget: string,
    scope: IncidentScope,
): { allowed: boolean; reason: string } {
    if (!rawTarget) {
        return { allowed: false, reason: "操作未携带 target，无法判定授权范围" }
    }

    if (scope.source === "target") {
        const targetHost = normalizeHost(rawTarget)
        const scopeHost = scope.targetHost.toLowerCase()
        if (!targetHost || !scopeHost) {
            return { allowed: false, reason: "目标主机无法解析，保守拒绝" }
        }
        // allowSubdomains !== false：宽放（targetHost 或其子域皆命中）。
        // false（安全中心切 hostname 宽度时）：仅精确匹配，收紧到启动 target 的精确 host。
        const allowSub = scope.allowSubdomains !== false
        const allowed = allowSub
            ? (targetHost === scopeHost || targetHost.endsWith("." + scopeHost))
            : targetHost === scopeHost
        return allowed
            ? { allowed: true, reason: "目标与授权目标主机一致" }
            : { allowed: false, reason: `目标 ${targetHost} 超出授权目标 ${scopeHost}` }
    }

    // ── enterprise 模式 ──
    const target = rawTarget.toLowerCase()

    for (const forbidden of scope.forbiddenDomains ?? []) {
        if (target.includes(forbidden.replace(/^\*\./, ""))) {
            return { allowed: false, reason: `目标在禁止域名列表: ${forbidden}` }
        }
    }
    for (const cidr of scope.forbiddenIPs ?? []) {
        if (ipInCidr(extractIp(target), cidr)) {
            return { allowed: false, reason: `目标在禁止 IP 段: ${cidr}` }
        }
    }

    if ((scope.allowedDomains ?? []).length > 0) {
        let allowed = false
        for (const domain of scope.allowedDomains ?? []) {
            const pattern = domain.replace(/^\*\./, "")
            if (target.includes(pattern)) {
                allowed = true
                break
            }
        }
        if (!allowed) {
            return { allowed: false, reason: "目标不在企业允许域名列表" }
        }
    }

    if ((scope.allowedIPs ?? []).length > 0) {
        let allowed = false
        for (const cidr of scope.allowedIPs ?? []) {
            if (ipInCidr(extractIp(target), cidr)) {
                allowed = true
                break
            }
        }
        if (!allowed) {
            return { allowed: false, reason: "目标 IP 不在企业允许列表" }
        }
    }

    return { allowed: true, reason: "目标在企业授权范围内" }
}

/**
 * 从 settings.json 注入的 TCH_SCOPE_JSON 解析 IncidentScope。失败/缺失返回 null
 * （调用方据此跳过范围校验分支，不阻断 —— 不破坏非 pentest solver）。
 */
export function parseScopeFromEnv(env: string | undefined): IncidentScope | null {
    if (!env || !env.trim()) return null
    try {
        const parsed = JSON.parse(env) as IncidentScope
        if (parsed && (parsed.source === "target" || parsed.source === "enterprise") && typeof parsed.targetHost === "string") {
            return parsed
        }
        return null
    } catch {
        return null
    }
}
