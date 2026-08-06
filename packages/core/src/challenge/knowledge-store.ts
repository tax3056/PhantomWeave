// Knowledge store — persists attack chains for reuse across challenges
import { mkdir, readFile, writeFile, readdir, rm } from "fs/promises"
import { resolve } from "path"
import type { AttackChain } from "./attack-chain"

function knowledgeDir(): string {
    const home = process.env.HOME || process.env.USERPROFILE || "."
    return resolve(home, ".tch-agent", "knowledge")
}

function chainPath(challengeId: string): string {
    return resolve(knowledgeDir(), `${challengeId}.json`)
}

export interface KnowledgeChainRecord {
    challengeId: string
    chain: AttackChain
    tags: string[]
    successRate: number
    savedAt: string
    targetType?: string
}

// Save a completed attack chain
export async function saveKnowledgeChain(params: {
    challengeId: string
    chain: AttackChain
    tags?: string[]
    successRate?: number
    targetType?: string
}): Promise<void> {
    await mkdir(knowledgeDir(), { recursive: true })
    const record: KnowledgeChainRecord = {
        challengeId: params.challengeId,
        chain: params.chain,
        tags: params.tags ?? [],
        successRate: params.successRate ?? 0,
        targetType: params.targetType,
        savedAt: new Date().toISOString(),
    }
    await writeFile(chainPath(params.challengeId), JSON.stringify(record, null, 2))
}

// List all saved knowledge chains
export async function listKnowledgeChains(): Promise<KnowledgeChainRecord[]> {
    try {
        await mkdir(knowledgeDir(), { recursive: true })
        const files = await readdir(knowledgeDir())
        const records: KnowledgeChainRecord[] = []
        for (const f of files) {
            if (!f.endsWith(".json")) continue
            try {
                const text = await readFile(resolve(knowledgeDir(), f), "utf-8")
                records.push(JSON.parse(text) as KnowledgeChainRecord)
            } catch { /* skip corrupt files */ }
        }
        return records.sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime())
    } catch {
        return []
    }
}

// Get a single chain
export async function getKnowledgeChain(challengeId: string): Promise<KnowledgeChainRecord | null> {
    try {
        const text = await readFile(chainPath(challengeId), "utf-8")
        return JSON.parse(text) as KnowledgeChainRecord
    } catch {
        return null
    }
}

// Delete a chain
export async function deleteKnowledgeChain(challengeId: string): Promise<void> {
    try { await rm(chainPath(challengeId)) } catch { /* ignore */ }
}

// Search chains by tag or targetType
export async function searchKnowledgeChains(query: {
    tag?: string
    targetType?: string
    minSuccessRate?: number
}): Promise<KnowledgeChainRecord[]> {
    const all = await listKnowledgeChains()
    return all.filter(c => {
        if (query.tag && !c.tags.includes(query.tag)) return false
        if (query.targetType && c.targetType !== query.targetType) return false
        if (query.minSuccessRate && c.successRate < query.minSuccessRate) return false
        return true
    })
}
