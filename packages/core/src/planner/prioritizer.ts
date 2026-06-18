// ── Vulnerability Score Engine ──
// Scores findings from shared memory (MemoryEntry of kind "evidence")
// Uses CVSS severity, reachability, and lateral movement potential.
//
// High-score findings (Score > 7) auto-trigger lateral movement workflows.

export interface ScoredFinding {
    id: string
    content: string
    severity: string       // critical | high | medium | low
    cvssScore: number      // 0-10
    host: string           // target host/IP
    port?: number
    service?: string
    reachability: number   // 0-1: how exposed is this?
    criticality: number    // 0-1: how critical is the asset?
    score: number          // weighted final score
    recommendedAction: "exploit" | "lateral" | "report" | "monitor"
}

// ── Scoring Formula ──
// Score = CVSS * 0.4 + Reachability * 10 * 0.3 + Criticality * 10 * 0.3
// Max = 10

const WEIGHTS = { cvss: 0.4, reachability: 0.3, criticality: 0.3 }

export class ScoreEngine {
    /**
     * Score a single finding
     */
    static score(finding: {
        id: string
        content: string
        severity: string
        host: string
        port?: number
        service?: string
        isInternetFacing?: boolean
        isDomainController?: boolean
        hasCredentials?: boolean
    }): ScoredFinding {
        const cvssScore = ScoreEngine.cvssFromSeverity(finding.severity)
        const reachability = ScoreEngine.computeReachability(finding)
        const criticality = ScoreEngine.computeCriticality(finding)
        const score = cvssScore * WEIGHTS.cvss + reachability * 10 * WEIGHTS.reachability + criticality * 10 * WEIGHTS.criticality

        let recommendedAction: ScoredFinding["recommendedAction"] = "monitor"
        if (score >= 8) recommendedAction = "exploit"
        else if (score >= 6) recommendedAction = "lateral"
        else if (score >= 4) recommendedAction = "report"

        return {
            id: finding.id,
            content: finding.content,
            severity: finding.severity,
            cvssScore,
            host: finding.host,
            port: finding.port,
            service: finding.service,
            reachability: Math.round(reachability * 100) / 100,
            criticality: Math.round(criticality * 100) / 100,
            score: Math.round(score * 100) / 100,
            recommendedAction,
        }
    }

    /**
     * Score multiple findings — return sorted by score descending
     */
    static rank(findings: Array<{
        id: string; content: string; severity: string
        host: string; port?: number; service?: string
        isInternetFacing?: boolean; isDomainController?: boolean; hasCredentials?: boolean
    }>): ScoredFinding[] {
        return findings
            .map(f => ScoreEngine.score(f))
            .sort((a, b) => b.score - a.score)
    }

    /**
     * Get only findings that should trigger lateral movement
     */
    static getLateralCandidates(ranked: ScoredFinding[], threshold = 7): ScoredFinding[] {
        return ranked.filter(f => f.score >= threshold && f.recommendedAction !== "monitor")
    }

    static cvssFromSeverity(severity: string): number {
        switch (severity.toLowerCase()) {
            case "critical": return 9.5
            case "high": return 7.5
            case "medium": return 5.0
            case "low": return 2.5
            default: return 1.0
        }
    }

    static computeReachability(finding: {
        isInternetFacing?: boolean; port?: number; service?: string
    }): number {
        let score = 0.3  // default low

        if (finding.isInternetFacing === true) score += 0.5
        if (finding.port && [80, 443, 8080, 8443].includes(finding.port)) score += 0.1  // web
        if (finding.port && [22, 3389, 445, 135, 5985, 5986].includes(finding.port)) score += 0.2  // mgmt

        return Math.min(score, 1.0)
    }

    static computeCriticality(finding: {
        isDomainController?: boolean; hasCredentials?: boolean; service?: string
    }): number {
        let score = 0.3  // default

        if (finding.isDomainController === true) score += 0.5
        if (finding.hasCredentials === true) score += 0.3
        if (finding.service?.toLowerCase().includes("domain") ?? false) score += 0.2

        return Math.min(score, 1.0)
    }
}
