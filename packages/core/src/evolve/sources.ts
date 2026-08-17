// ── 源摩表：采集源注册 ──
// 每个源是一个 { id, fetch, toRaw }。
// fetch 拉取增量条目，toRaw 把条目转成 RawIngest 输入。
// 这样新增源只需注册一条，不动核心流水线。

import type { RawIngest } from "./types"
import { computeContentHash } from "./store"
import { resolveEvolveDir, saveRawIngest } from "./store"
import { getProvenanceFetchAt } from "./ingest-util"

export interface IngestItem {
    title: string
    content: string
    url: string
    /** 该源的稳定 key（release tag / item guid），去重用 */
    sourceKey: string
    fetchedAt?: string
}

export interface EvolveSource {
    id: string
    type: RawIngest["provenance"]["type"]
    /** 增量拉取。limit 限制本次条数；返回空数组表示无新内容 */
    fetch: (opts: { limit?: number; since?: string }) => Promise<IngestItem[]>
}

const sources = new Map<string, EvolveSource>()

export function registerSource(source: EvolveSource): void {
    sources.set(source.id, source)
}

export function listSources(): EvolveSource[] {
    return [...sources.values()]
}

export function getSource(id: string): EvolveSource | undefined {
    return sources.get(id)
}

export function removeSource(id: string): void {
    sources.delete(id)
}

/** 把 IngestItem 转成 RawIngest 并落库（含去重） */
export async function ingestItem(root: string, source: EvolveSource, item: IngestItem): Promise<RawIngest | { deduped: true }> {
    // fetchedAt 只算一次：item 无 fetchedAt 时 getProvenanceFetchAt 取 new Date()，
    // 若在 saveRawIngest 和比较处各算一次会得到不同毫秒 → 误判为"非新增"（deduped）。
    const fetchedAt = getProvenanceFetchAt(item.fetchedAt)
    const contentHash = computeContentHash(item.content)
    const raw = await saveRawIngest(root, {
        provenance: {
            type: source.type,
            source: item.url,
            sourceKey: item.sourceKey,
            contentHash,
            fetchedAt,
        },
        title: item.title,
        rawContent: item.content,
    })
    // saveRawIngest 内部已做去重，命中重复会返回已存在记录（其 fetchedAt 是旧值）。
    // 若返回记录的 fetchedAt 与本次不一致 → 命中已有记录 → 视为去重。
    if (raw.provenance.fetchedAt !== fetchedAt) {
        return { deduped: true }
    }
    return raw
}

/**
 * 跑一次采集：遍历所有注册源，拉增量入库。
 * 默认每个源 limit 20 条。
 */
export async function runIngestOnce(opts?: { dir?: string; limit?: number }): Promise<{ ingested: number; deduped: number; errors: string[] }> {
    const root = resolveEvolveDir(opts?.dir)
    const limit = opts?.limit ?? 20
    let ingested = 0
    let deduped = 0
    const errors: string[] = []

    for (const source of sources.values()) {
        try {
            const items = await source.fetch({ limit })
            for (const item of items) {
                const result = await ingestItem(root, source, item)
                if ("deduped" in result) deduped++
                else ingested++
            }
        } catch (e: any) {
            errors.push(`source ${source.id}: ${e?.message ?? String(e)}`)
        }
    }
    return { ingested, deduped, errors }
}
