// Attack chain node model — automatically derived from challenge memory/events
import { mkdir } from "fs/promises"
import { resolve } from "path"

export type AttackNodeType = "recon" | "exploit" | "lateral" | "privilege" | "persistence"

export interface AttackNode {
    id: string
    type: AttackNodeType
    target: string
    tool: string
    payload?: string
    result: string
    timestamp: number
    parentId?: string
}

export interface AttackChain {
    challengeId: string
    rootNode: AttackNode
    nodes: AttackNode[]
    edges: Array<{ from: string; to: string }>
    startedAt: number
    completedAt?: number
}

// Classify an event/tool into attack node type
export function classifyAttackNodeType(toolName: string, kind: string): AttackNodeType {
    const lower = `${toolName} ${kind}`.toLowerCase()
    if (lower.includes("scan") || lower.includes("probe") || lower.includes("enumerate") || lower.includes("spider") || lower.includes("dns") || lower.includes("wpscan")) return "recon"
    if (lower.includes("exploit") || lower.includes("sql") || lower.includes("xss") || lower.includes("upload") || lower.includes("rce") || lower.includes("command")) return "exploit"
    if (lower.includes("lateral") || lower.includes("pivot") || lower.includes("smb") || lower.includes("wmi") || lower.includes("ssh")) return "lateral"
    if (lower.includes("privilege") || lower.includes("escalat") || lower.includes("sudo") || lower.includes("suid")) return "privilege"
    if (lower.includes("persist") || lower.includes("backdoor") || lower.includes("webshell") || lower.includes("cron")) return "persistence"
    return "recon"
}

// Build an attack chain tree from memory entries + attempts
export function buildAttackChain(params: {
    challengeId: string
    memory: Array<{ id: string; kind: string; content: string; source?: string; created_at: string }>
    attempts: Array<{ solver_id: string; prompt_name: string; task: string; created_at: string }>
}): AttackChain | null {
    const { challengeId, memory, attempts } = params
    if (memory.length === 0 && attempts.length === 0) return null

    const nodes: AttackNode[] = []
    const now = Date.now()

    // Root node = entry point (from first attempt or challenge start)
    const firstAttempt = attempts[0]
    const rootNode: AttackNode = {
        id: `${challengeId}-root`,
        type: "recon",
        target: challengeId,
        tool: firstAttempt?.prompt_name ?? "entry",
        result: firstAttempt?.task ?? "渗透测试入口",
        timestamp: firstAttempt ? new Date(firstAttempt.created_at).getTime() : now,
    }
    nodes.push(rootNode)

    // Build nodes from evidence/fact memory entries
    let prevNodeId = rootNode.id
    for (const entry of memory) {
        const toolName = entry.source ?? "unknown"
        const nodeType = classifyAttackNodeType(toolName, entry.kind)
        const nodeId = `${challengeId}-${entry.id}`
        nodes.push({
            id: nodeId,
            type: nodeType,
            target: challengeId,
            tool: toolName,
            result: entry.content.slice(0, 200),
            timestamp: new Date(entry.created_at).getTime(),
            parentId: prevNodeId,
        })
        prevNodeId = nodeId
    }

    const edges = nodes.filter(n => n.parentId).map(n => ({ from: n.parentId!, to: n.id }))

    return {
        challengeId,
        rootNode,
        nodes,
        edges,
        startedAt: rootNode.timestamp,
        completedAt: nodes.length > 1 ? nodes[nodes.length - 1]!.timestamp : undefined,
    }
}

export function attackChainToMarkdown(chain: AttackChain): string {
    const lines = [`# Attack Chain: ${chain.challengeId}`, "", "```mermaid", "graph TD"]
    for (const edge of chain.edges) {
        const fromLabel = chain.nodes.find(n => n.id === edge.from)?.type ?? "?"
        const toLabel = chain.nodes.find(n => n.id === edge.to)?.type ?? "?"
        lines.push(`  ${edge.from.slice(0, 8)}[${fromLabel}] --> ${edge.to.slice(0, 8)}[${toLabel}]`)
    }
    lines.push("```", "")
    lines.push("## Nodes")
    for (const node of chain.nodes) {
        lines.push(`- **${node.type}** — ${node.tool}: ${node.result.slice(0, 80)}`)
    }
    return lines.join("\n")
}
