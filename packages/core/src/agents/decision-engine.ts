/**
 * Decision Engine — autonomous pentest progress tracking and decision-making.
 *
 * Tracks solver progress, enforces the evaluate-select-reflect cycle,
 * and triggers smart abandonment when directions yield no results.
 */

import type { SolverInstance } from "../runtime/types"

// ── Objective Hierarchy ──

export enum ObjectiveLevel {
    /** RCE or source code obtained */
    RCE_SOURCE = 1,
    /** Shell uploaded or persistence established */
    SHELL = 2,
    /** Sensitive data, credentials, tokens */
    SENSITIVE_DATA = 3,
    /** Confirmed vulnerability (SQLi, SSTI, SSRF, etc.) */
    CONFIRMED_VULN = 4,
    /** Reconnaissance and fingerprinting */
    RECON = 5,
}

export function objectiveLabel(level: ObjectiveLevel): string {
    switch (level) {
        case ObjectiveLevel.RCE_SOURCE: return "RCE/源码"
        case ObjectiveLevel.SHELL: return "Shell/持久化"
        case ObjectiveLevel.SENSITIVE_DATA: return "敏感数据"
        case ObjectiveLevel.CONFIRMED_VULN: return "漏洞确认"
        case ObjectiveLevel.RECON: return "信息收集"
    }
}

// ── Direction / Technique Tracking ──

export interface DirectionRecord {
    name: string
    objectiveLevel: ObjectiveLevel
    startedAt: number
    roundsActive: number
    roundsSinceLastEvidence: number
    evidencesFound: string[]
    status: "active" | "stale" | "abandoned" | "succeeded"
    abandonedReason?: string
}

export interface FindingEntry {
    type: string
    severity: "critical" | "high" | "medium" | "low" | "info"
    content: string
    timestamp: number
    objectiveLevel: ObjectiveLevel
}

// ── Progress Tracker ──

export interface ProgressTracker {
    solverId: string
    startTime: number
    lastProgressTime: number
    totalRounds: number
    roundsSinceLastFinding: number
    roundsSinceLastEvidence: number
    currentObjective: ObjectiveLevel
    highestObjectiveAchieved: ObjectiveLevel
    currentDirection?: DirectionRecord
    directions: DirectionRecord[]
    findings: FindingEntry[]
    rceAchieved: boolean
    shellUploaded: boolean
    sourceCodeObtained: boolean
    sensitiveDataObtained: boolean
    confirmedVulns: string[]
    shouldAbandon: boolean
    abandonReason?: string
}

export function createProgressTracker(solverId: string): ProgressTracker {
    return {
        solverId,
        startTime: Date.now(),
        lastProgressTime: Date.now(),
        totalRounds: 0,
        roundsSinceLastFinding: 0,
        roundsSinceLastEvidence: 0,
        currentObjective: ObjectiveLevel.RECON,
        highestObjectiveAchieved: ObjectiveLevel.RECON,
        directions: [],
        findings: [],
        rceAchieved: false,
        shellUploaded: false,
        sourceCodeObtained: false,
        sensitiveDataObtained: false,
        confirmedVulns: [],
        shouldAbandon: false,
    }
}

// ── Decision Engine ──

export interface DecisionResult {
    action: "continue" | "switch_direction" | "escalate" | "abandon" | "report"
    reason: string
    suggestedDirections?: string[]
    steeredMessage?: string
    progressSummary: string
}

export class DecisionEngine {
    private trackers = new Map<string, ProgressTracker>()

    getTracker(solverId: string): ProgressTracker | undefined {
        return this.trackers.get(solverId)
    }

    ensureTracker(solverId: string): ProgressTracker {
        let tracker = this.trackers.get(solverId)
        if (!tracker) {
            tracker = createProgressTracker(solverId)
            this.trackers.set(solverId, tracker)
        }
        return tracker
    }

    /** Call before each observer review round to advance counters */
    advanceRound(solverId: string): ProgressTracker {
        const t = this.ensureTracker(solverId)
        t.totalRounds++
        t.roundsSinceLastFinding++
        t.roundsSinceLastEvidence++
        if (t.currentDirection) {
            t.currentDirection.roundsActive++
            t.currentDirection.roundsSinceLastEvidence++
        }
        return t
    }

    /** Call when a finding is confirmed */
    recordFinding(solverId: string, finding: FindingEntry): ProgressTracker {
        const t = this.ensureTracker(solverId)
        t.findings.push(finding)
        t.roundsSinceLastFinding = 0
        t.lastProgressTime = Date.now()

        if (finding.objectiveLevel < t.highestObjectiveAchieved) {
            t.highestObjectiveAchieved = finding.objectiveLevel
        }

        if (t.currentDirection) {
            t.currentDirection.roundsSinceLastEvidence = 0
            t.currentDirection.evidencesFound.push(finding.content.slice(0, 200))
        }

        switch (finding.type) {
            case "rce": t.rceAchieved = true; break
            case "shell": t.shellUploaded = true; break
            case "source_code": t.sourceCodeObtained = true; break
            case "sensitive_data": t.sensitiveDataObtained = true; break
            case "vuln":
                if (!t.confirmedVulns.includes(finding.content)) {
                    t.confirmedVulns.push(finding.content)
                }
                break
        }

        return t
    }

    /** Call when any new evidence is found (even if not a confirmed vuln) */
    recordEvidence(solverId: string): ProgressTracker {
        const t = this.ensureTracker(solverId)
        t.roundsSinceLastEvidence = 0
        t.lastProgressTime = Date.now()
        if (t.currentDirection) {
            t.currentDirection.roundsSinceLastEvidence = 0
        }
        return t
    }

    /** Start tracking a new direction */
    startDirection(solverId: string, name: string, objectiveLevel: ObjectiveLevel): ProgressTracker {
        const t = this.ensureTracker(solverId)
        // Mark previous direction
        if (t.currentDirection) {
            if (t.currentDirection.roundsSinceLastEvidence >= 10) {
                t.currentDirection.status = "abandoned"
                t.currentDirection.abandonedReason = `超过${t.currentDirection.roundsSinceLastEvidence}轮无进展`
            } else if (t.currentDirection.status === "active") {
                t.currentDirection.status = "stale"
            }
        }
        // Start new
        const dir: DirectionRecord = {
            name,
            objectiveLevel,
            startedAt: Date.now(),
            roundsActive: 0,
            roundsSinceLastEvidence: 0,
            evidencesFound: [],
            status: "active",
        }
        t.directions.push(dir)
        t.currentDirection = dir
        t.currentObjective = objectiveLevel
        return t
    }

    /** Mark current direction as succeeded */
    markDirectionSucceeded(solverId: string): void {
        const t = this.ensureTracker(solverId)
        if (t.currentDirection) {
            t.currentDirection.status = "succeeded"
        }
    }

    /** Evaluate current state and decide next action */
    evaluate(solverId: string): DecisionResult {
        const t = this.ensureTracker(solverId)
        const timeSinceStart = (Date.now() - t.startTime) / 60000 // minutes
        const timeSinceProgress = (Date.now() - t.lastProgressTime) / 60000

        // Mission success conditions
        if (t.rceAchieved || t.sourceCodeObtained) {
            return {
                action: "report",
                reason: `最高目标已达成: RCE=${t.rceAchieved}, 源码=${t.sourceCodeObtained}`,
                progressSummary: this.buildProgressSummary(t),
            }
        }

        if (t.shellUploaded && !t.rceAchieved) {
            return {
                action: "escalate",
                reason: "已上传Shell，应尝试提权获取RCE",
                suggestedDirections: ["privilege-escalation", "credential-theft", "lateral-movement"],
                progressSummary: this.buildProgressSummary(t),
            }
        }

        if (t.sensitiveDataObtained && !t.rceAchieved && !t.shellUploaded) {
            return {
                action: "escalate",
                reason: "已获取敏感数据/凭据，应尝试利用获得Shell或RCE",
                suggestedDirections: ["credential-reuse", "lateral-movement", "authenticated-exploit"],
                progressSummary: this.buildProgressSummary(t),
            }
        }

        // Abandonment checks
        if (t.currentDirection && t.currentDirection.roundsSinceLastEvidence >= 12) {
            t.currentDirection.status = "abandoned"
            t.currentDirection.abandonedReason = `超过12轮无新证据`
            return {
                action: "switch_direction",
                reason: `方向"${t.currentDirection.name}"已${t.currentDirection.roundsSinceLastEvidence}轮无进展，强制切换`,
                suggestedDirections: this.suggestAlternatives(t),
                progressSummary: this.buildProgressSummary(t),
            }
        }

        if (t.currentDirection && t.currentDirection.roundsSinceLastEvidence >= 6) {
            return {
                action: "switch_direction",
                reason: `方向"${t.currentDirection.name}"已${t.currentDirection.roundsSinceLastEvidence}轮无明显进展，建议准备切换`,
                suggestedDirections: this.suggestAlternatives(t),
                progressSummary: this.buildProgressSummary(t),
                steeredMessage: `【决策提示】当前方向"${t.currentDirection.name}"已${t.currentDirection.roundsSinceLastEvidence}轮无实质性进展。请评估：这条路线还能否推进？如果可以，还缺什么信息？如果不能，下一个方向是什么？`,
            }
        }

        // Global abandonment
        const staleDirections = t.directions.filter(d => d.status === "abandoned").length
        if (staleDirections >= 3 && t.highestObjectiveAchieved >= ObjectiveLevel.CONFIRMED_VULN && !t.rceAchieved && !t.sourceCodeObtained) {
            return {
                action: "abandon",
                reason: `已尝试${staleDirections}个方向均无突破，建议产出阶段性报告后止损`,
                progressSummary: this.buildProgressSummary(t),
            }
        }

        if (t.totalRounds >= 40 && !t.rceAchieved && !t.shellUploaded && !t.sourceCodeObtained) {
            return {
                action: "abandon",
                reason: `已执行${t.totalRounds}轮，未达成Level 1-2目标，建议产出报告后放弃`,
                progressSummary: this.buildProgressSummary(t),
            }
        }

        if (timeSinceStart > 45 && !t.rceAchieved && !t.shellUploaded && !t.sourceCodeObtained) {
            return {
                action: "abandon",
                reason: `已花费${Math.round(timeSinceStart)}分钟，未达成Level 1-2目标`,
                progressSummary: this.buildProgressSummary(t),
            }
        }

        // Progression: no vulns found yet, still at recon
        if (t.highestObjectiveAchieved >= ObjectiveLevel.RECON && t.roundsSinceLastFinding >= 8 && t.confirmedVulns.length === 0) {
            return {
                action: "escalate",
                reason: "信息收集已完成但未发现漏洞，建议尝试更深层扫描",
                suggestedDirections: ["parameter-discovery", "api-fuzzing", "js-analysis", "subdomain-enum"],
                progressSummary: this.buildProgressSummary(t),
            }
        }

        // Default: continue
        return {
            action: "continue",
            reason: this.buildStatusLine(t),
            progressSummary: this.buildProgressSummary(t),
        }
    }

    /** Build a concise status line */
    buildStatusLine(t: ProgressTracker): string {
        const parts: string[] = []
        parts.push(`目标:${objectiveLabel(t.currentObjective)}`)
        parts.push(`轮次:${t.totalRounds}`)
        parts.push(`发现:${t.findings.length}个`)
        if (t.currentDirection) {
            parts.push(`方向:${t.currentDirection.name}(${t.currentDirection.roundsSinceLastEvidence}R无证)`)
        }
        return parts.join(" ")
    }

    /** Build a human-readable progress summary */
    buildProgressSummary(t: ProgressTracker): string {
        const lines: string[] = []
        lines.push(`Solver ${t.solverId}: ${t.totalRounds}轮, ${t.findings.length}个发现`)
        lines.push(`最高成果: ${objectiveLabel(t.highestObjectiveAchieved)}`)
        if (t.rceAchieved) lines.push("✅ RCE已达成")
        if (t.sourceCodeObtained) lines.push("✅ 源码已获取")
        if (t.shellUploaded) lines.push("✅ Shell已上传")
        if (t.sensitiveDataObtained) lines.push("✅ 敏感数据已获取")
        if (t.confirmedVulns.length > 0) lines.push(`已确认漏洞: ${t.confirmedVulns.join(", ")}`)

        if (t.directions.length > 0) {
            lines.push(`尝试方向:`)
            for (const d of t.directions) {
                const icon = d.status === "succeeded" ? "✅" : d.status === "active" ? "🔄" : d.status === "stale" ? "⏸️" : "❌"
                lines.push(`  ${icon} ${d.name}: ${d.status} (${d.roundsActive}R, ${d.evidencesFound.length}证据)${d.abandonedReason ? ` — ${d.abandonedReason}` : ""}`)
            }
        }

        return lines.join("\n")
    }

    /** Suggest alternative directions based on what's been tried */
    suggestAlternatives(t: ProgressTracker): string[] {
        const tried = new Set(t.directions.map(d => d.name.toLowerCase()))
        const allDirections = [
            "web-exploit", "api-attack", "auth-bypass", "injection-testing",
            "source-code-exfil", "config-leak", "file-upload-exploit",
            "ssti-exploit", "deserialization-attack", "ssrf-exploit",
            "lateral-movement", "privilege-escalation", "credential-theft",
            "js-analysis", "subdomain-enum", "cloud-metadata",
            "memory-shell", "log-poisoning", "sql-to-rce",
        ]
        return allDirections.filter(d => !tried.has(d)).slice(0, 5)
    }

    /** Remove a tracker (solver stopped) */
    removeTracker(solverId: string): void {
        this.trackers.delete(solverId)
    }
}

// ── Singleton ──

let _instance: DecisionEngine | undefined

export function getDecisionEngine(): DecisionEngine {
    if (!_instance) _instance = new DecisionEngine()
    return _instance
}
