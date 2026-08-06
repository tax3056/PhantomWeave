// Strategy matcher — auto-selects the best strategy based on target fingerprint
import type { AttackStrategy, TargetFingerprint } from "./index"
import { STRATEGIES, getDefaultStrategy } from "./index"

export interface TargetInfo {
    url?: string
    hostname?: string
    ip?: string
    isInternal?: boolean
    techHints?: string[]        // detected tech stack keywords
    headers?: Record<string, string>
    bodySnippets?: string[]
}

// Match strategy for a given target fingerprint
export function matchStrategy(info: TargetInfo): AttackStrategy {
    // Internal network detection
    if (info.isInternal ?? false) {
        const internal = STRATEGIES["internal-network"]
        if (internal) return internal
    }

    // IP-based internal detection (10.x, 172.16-31.x, 192.168.x)
    if (info.ip) {
        const ipParts = info.ip.split(".").map(Number)
        if (ipParts[0] === 10 || (ipParts[0] === 172 && ipParts[1] >= 16 && ipParts[1] <= 31) || (ipParts[0] === 192 && ipParts[1] === 168)) {
            const internal = STRATEGIES["internal-network"]
            if (internal) return internal
        }
    }

    let hints = [...(info.techHints ?? []), ...(info.bodySnippets ?? [])].join(" ").toLowerCase()
    if (info.headers) {
        for (const [k, v] of Object.entries(info.headers)) {
            hints += ` ${k} ${v}`
        }
    }

    // Score each strategy against hints
    const scored: Array<{ strategy: AttackStrategy; score: number }> = []
    for (const strategy of Object.values(STRATEGIES)) {
        let score = 0
        for (const fp of strategy.targetFingerprints) {
            if (fp.isInternal && info.isInternal) score += 10
            if (fp.keywords) {
                for (const kw of fp.keywords) {
                    if (hints.includes(kw.toLowerCase())) score += 4
                }
            }
            if (fp.tech && hints.includes(fp.tech.toLowerCase())) score += 8
        }
        if (score > 0) scored.push({ strategy, score })
    }

    scored.sort((a, b) => b.score - a.score)

    if (scored.length > 0 && scored[0]!.score >= 8) {
        return scored[0]!.strategy
    }

    return getDefaultStrategy()
}

// Build a strategy-aware task prompt for a Solver
export function buildStrategyTaskPrompt(strategy: AttackStrategy, target: string, phaseIndex = 0): string {
    const phase = strategy.phases[phaseIndex] ?? strategy.phases[0]!
    const toolsList = phase.tools.length > 0 ? `工具：${phase.tools.join(", ")}` : ""
    const methodsList = phase.methods?.length ? `方法：${phase.methods.join(", ")}` : ""

    return [
        `[策略: ${strategy.name}]`,
        `[阶段: ${phase.name}]`,
        phase.description ? `目标: ${phase.description}` : "",
        `目标系统: ${target}`,
        toolsList,
        methodsList,
        strategy.phases.length > 1 ? `后续阶段: ${strategy.phases.slice(phaseIndex + 1).map(p => p.name).join(" → ")}` : "",
        `超时: ${Math.round(phase.timeoutMs / 60000)} 分钟`,
    ].filter(Boolean).join("\n")
}

// Get the next phase after current one
export function getNextPhase(strategy: AttackStrategy, currentPhaseIndex: number): number | null {
    if (currentPhaseIndex + 1 < strategy.phases.length) return currentPhaseIndex + 1
    return null
}
