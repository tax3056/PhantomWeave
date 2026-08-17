// ── 自进化体系持久化层 ──
// 全部基于文件系统 JSON，沿用项目 Bun.file + 临时文件原子写风格
// （参考 challenge/memory.ts 与 store.ts 的 atomicWriteJson/withDirectoryLock）。
//
// 存储：~/.tch-agent/evolve/
//   ├── raw/             采集原始内容（每条一文件）
//   ├── candidates/      蒸馏后的候选产物（每条一文件）
//   ├── assets/          已挂载资产 registry（每条一文件，含 fitness）
//   ├── facts/           全局事实池（memory 类跨任务复用）
//   ├── provenance.idx.json  sourceKey → id 去重索引
//   └── stats.json       统计缓存（可重算）

import { mkdir, readdir, rename, rm } from "fs/promises"
import { dirname, join, resolve } from "path"
import { TCH_AGENT_HOME_DIR } from "../config/index"
import type {
    CandidateArtifact,
    EvolveAsset,
    EvolveStats,
    Fitness,
    GlobalFactEntry,
    Provenance,
    RawIngest,
} from "./types"

export const DEFAULT_EVOLVE_DIR = resolve(TCH_AGENT_HOME_DIR, "evolve")

export function resolveEvolveDir(dir?: string): string {
    const fromEnv = process.env.TCH_EVOLVE_DIR?.trim()
    if (fromEnv) return fromEnv
    return dir ?? DEFAULT_EVOLVE_DIR
}

function nowIso(): string {
    return new Date().toISOString()
}

function createId(prefix: string): string {
    return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
}

function isDirectoryExistsError(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "EEXIST"
}

export async function readJsonFile<T>(path: string): Promise<T | undefined> {
    const file = Bun.file(path)
    if (!(await file.exists())) return
    try {
        return (await file.json()) as T
    } catch {
        return
    }
}

export async function atomicWriteJson(path: string, data: unknown): Promise<void> {
    const tmpPath = `${path}.tmp-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
    await mkdir(dirname(path), { recursive: true })
    await Bun.write(tmpPath, JSON.stringify(data, null, 2))
    await rename(tmpPath, path)
}

async function withDirectoryLock<T>(lockDir: string, action: () => Promise<T>): Promise<T> {
    const startedAt = Date.now()
    const timeoutMs = 5000
    const staleMs = 60_000
    while (true) {
        try {
            await mkdir(lockDir)
            break
        } catch (error) {
            if (!isDirectoryExistsError(error)) throw error
            const lockMeta = await readJsonFile<{ created_at?: string }>(join(lockDir, "lock-meta.json"))
            const lockCreatedAt = lockMeta?.created_at ? Date.parse(lockMeta.created_at) : Number.NaN
            const lockAge = Number.isFinite(lockCreatedAt) ? Date.now() - lockCreatedAt : Number.NaN
            if (Number.isFinite(lockAge) && lockAge > staleMs) {
                await rm(lockDir, { recursive: true, force: true })
                continue
            }
            if (Date.now() - startedAt > timeoutMs) {
                throw new Error(`evolve lock timeout: ${lockDir}`)
            }
            await Bun.sleep(25)
        }
    }
    await Bun.write(join(lockDir, "lock-meta.json"), JSON.stringify({ created_at: nowIso(), pid: process.pid }, null, 2))
    try {
        return await action()
    } finally {
        await rm(lockDir, { recursive: true, force: true })
    }
}

// ── 目录结构 ──

function rawDir(root: string) {
    return join(root, "raw")
}
function candidatesDir(root: string) {
    return join(root, "candidates")
}
function assetsDir(root: string) {
    return join(root, "assets")
}
function factsDir(root: string) {
    return join(root, "facts")
}
function provenanceIndexPath(root: string) {
    return join(root, "provenance.idx.json")
}
function statsPath(root: string) {
    return join(root, "stats.json")
}

export async function ensureEvolveDirs(root: string): Promise<void> {
    await mkdir(root, { recursive: true })
    // locks/ 必须先于 withDirectoryLock 调用存在，否则
    // mkdir(.../locks/asset-X.lock)（非 recursive）因父目录缺失抛 ENOENT（非 EEXIST）→ GC fatal。
    for (const sub of [rawDir(root), candidatesDir(root), assetsDir(root), factsDir(root), join(root, "locks")]) {
        await mkdir(sub, { recursive: true })
    }
}

async function listJson<T>(dir: string): Promise<T[]> {
    let files: string[] = []
    try {
        files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort()
    } catch {
        return []
    }
    const items = await Promise.all(files.map((f) => readJsonFile<T>(join(dir, f))))
    // readJsonFile returns T | undefined；过滤掉 undefined
    return items.filter((item) => item !== undefined) as T[]
}

// ── Provenance 去重索引 ──
// sourceKey（如 GitHub release tag）+ contentHash 双重去重。

interface ProvenanceIndex {
    bySourceKey: Record<string, string> // sourceKey → rawId
    byContentHash: Record<string, string[]> // contentHash → rawIds
}

async function readProvenanceIndex(root: string): Promise<ProvenanceIndex> {
    const existing = await readJsonFile<ProvenanceIndex>(provenanceIndexPath(root))
    if (existing) return existing
    return { bySourceKey: {}, byContentHash: {} }
}

async function writeProvenanceIndex(root: string, index: ProvenanceIndex): Promise<void> {
    await atomicWriteJson(provenanceIndexPath(root), index)
}

/** 内容指纹：Murmur hash of normalized content */
export function computeContentHash(content: string): string {
    const normalized = content.trim().replace(/\s+/g, " ").toLowerCase()
    return Bun.hash(normalized).toString(16)
}

export interface DedupResult {
    isDuplicate: boolean
    existingRawId?: string
}

/** 检查 sourceKey 与 contentHash 是否已存在 */
export async function checkDedup(root: string, provenance: Pick<Provenance, "sourceKey" | "contentHash">): Promise<DedupResult> {
    const index = await readProvenanceIndex(root)
    if (provenance.sourceKey && index.bySourceKey[provenance.sourceKey]) {
        return { isDuplicate: true, existingRawId: index.bySourceKey[provenance.sourceKey] }
    }
    const hashMatches = index.byContentHash[provenance.contentHash] ?? []
    if (hashMatches.length > 0) {
        return { isDuplicate: true, existingRawId: hashMatches[0] }
    }
    return { isDuplicate: false }
}

// ── Raw Ingest CRUD ──

export async function saveRawIngest(root: string, raw: Omit<RawIngest, "id" | "ingestedAt">): Promise<RawIngest> {
    await ensureEvolveDirs(root)
    const dedup = await checkDedup(root, raw.provenance)
    if (dedup.isDuplicate) {
        const existing = await readJsonFile<RawIngest>(join(rawDir(root), `${dedup.existingRawId}.json`))
        if (existing) return existing
    }
    const record: RawIngest = {
        id: createId("raw"),
        ...raw,
        ingestedAt: nowIso(),
    }
    await atomicWriteJson(join(rawDir(root), `${record.id}.json`), record)

    // 更新索引
    const index = await readProvenanceIndex(root)
    if (raw.provenance.sourceKey) index.bySourceKey[raw.provenance.sourceKey] = record.id
    const hashList = index.byContentHash[raw.provenance.contentHash] ?? []
    hashList.push(record.id)
    index.byContentHash[raw.provenance.contentHash] = hashList
    await writeProvenanceIndex(root, index)

    return record
}

export async function listRawIngests(root: string): Promise<RawIngest[]> {
    return listJson<RawIngest>(rawDir(root))
}

export async function getRawIngest(root: string, id: string): Promise<RawIngest | undefined> {
    return readJsonFile<RawIngest>(join(rawDir(root), `${id}.json`))
}

// ── Candidate CRUD ──

export async function saveCandidate(root: string, candidate: Omit<CandidateArtifact, "id" | "createdAt" | "updatedAt"> & { id?: string }): Promise<CandidateArtifact> {
    await ensureEvolveDirs(root)
    const now = nowIso()
    const existing = candidate.id ? await readJsonFile<CandidateArtifact>(join(candidatesDir(root), `${candidate.id}.json`)) : undefined
    const record: CandidateArtifact = {
        ...candidate,
        id: candidate.id ?? createId("cand"),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    }
    await atomicWriteJson(join(candidatesDir(root), `${record.id}.json`), record)
    return record
}

export async function listCandidates(root: string): Promise<CandidateArtifact[]> {
    return listJson<CandidateArtifact>(candidatesDir(root))
}

export async function getCandidate(root: string, id: string): Promise<CandidateArtifact | undefined> {
    return readJsonFile<CandidateArtifact>(join(candidatesDir(root), `${id}.json`))
}

export async function listCandidatesByStatus(root: string, status: CandidateArtifact["status"]): Promise<CandidateArtifact[]> {
    const all = await listCandidates(root)
    return all.filter((c) => c.status === status)
}

export async function removeCandidate(root: string, id: string): Promise<void> {
    await rm(join(candidatesDir(root), `${id}.json`), { force: true })
}

// ── Asset CRUD（挂载后的资产 + fitness） ──

export async function saveAsset(root: string, asset: Omit<EvolveAsset, "updatedAt"> & { updatedAt?: string }): Promise<EvolveAsset> {
    await ensureEvolveDirs(root)
    const now = nowIso()
    const record: EvolveAsset = {
        ...asset,
        updatedAt: now,
    }
    await atomicWriteJson(join(assetsDir(root), `${record.id}.json`), record)
    return record
}

export async function listAssets(root: string): Promise<EvolveAsset[]> {
    return listJson<EvolveAsset>(assetsDir(root))
}

export async function getAsset(root: string, id: string): Promise<EvolveAsset | undefined> {
    return readJsonFile<EvolveAsset>(join(assetsDir(root), `${id}.json`))
}

export async function listAssetsByKind(root: string, kind: EvolveAsset["kind"]): Promise<EvolveAsset[]> {
    const all = await listAssets(root)
    return all.filter((a) => a.kind === kind)
}

/**
 * 原子更新 asset fitness（并发安全）。
 * 验证反哺层、在线埋点都走这里。
 */
export async function updateAssetFitness(root: string, assetId: string, updater: (current: Fitness) => Fitness): Promise<EvolveAsset | undefined> {
    await ensureEvolveDirs(root)
    return withDirectoryLock(join(root, "locks", `asset-${assetId}.lock`), async () => {
        const asset = await getAsset(root, assetId)
        if (!asset) return undefined
        const nextFitness = updater(asset.fitness)
        const next: EvolveAsset = {
            ...asset,
            fitness: nextFitness,
            updatedAt: nowIso(),
        }
        await atomicWriteJson(join(assetsDir(root), `${assetId}.json`), next)
        return next
    })
}

/**
 * 归档资产：保留记录，从扩展点移除（调用方负责卸载）。
 */
export async function archiveAsset(root: string, assetId: string): Promise<EvolveAsset | undefined> {
    const asset = await getAsset(root, assetId)
    if (!asset) return undefined
    const next: EvolveAsset = {
        ...asset,
        status: "archived",
        updatedAt: nowIso(),
    }
    await atomicWriteJson(join(assetsDir(root), `${assetId}.json`), next)
    return next
}

// ── Global Fact Pool（memory 类跨任务复用） ──

export async function saveGlobalFact(root: string, fact: Omit<GlobalFactEntry, "id" | "createdAt" | "updatedAt"> & { id?: string }): Promise<GlobalFactEntry> {
    await ensureEvolveDirs(root)
    const now = nowIso()
    const existing = fact.id ? await readJsonFile<GlobalFactEntry>(join(factsDir(root), `${fact.id}.json`)) : undefined
    const record: GlobalFactEntry = {
        ...fact,
        id: fact.id ?? createId("fact"),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    }
    await atomicWriteJson(join(factsDir(root), `${record.id}.json`), record)
    return record
}

export async function listGlobalFacts(root: string): Promise<GlobalFactEntry[]> {
    return listJson<GlobalFactEntry>(factsDir(root))
}

/**
 * 按目标指纹检索全局事实（命中即注入到 challenge memory）。
 * fitness.score 越高优先。
 */
export async function searchGlobalFacts(root: string, fingerprints: string[]): Promise<GlobalFactEntry[]> {
    const all = await listGlobalFacts(root)
    const matched = all.filter((f) => f.targetFingerprints.some((fp) => fingerprints.some((q) => fp.toLowerCase() === q.toLowerCase() || fp.toLowerCase().includes(q.toLowerCase()))))
    return matched.sort((a, b) => b.fitness.score - a.fitness.score)
}

export async function updateGlobalFactFitness(root: string, factId: string, updater: (current: Fitness) => Fitness): Promise<GlobalFactEntry | undefined> {
    await ensureEvolveDirs(root)
    return withDirectoryLock(join(root, "locks", `fact-${factId}.lock`), async () => {
        const file = Bun.file(join(factsDir(root), `${factId}.json`))
        if (!(await file.exists())) return undefined
        const fact = (await file.json()) as GlobalFactEntry
        const next: GlobalFactEntry = {
            ...fact,
            fitness: updater(fact.fitness),
            updatedAt: nowIso(),
        }
        await atomicWriteJson(join(factsDir(root), `${factId}.json`), next)
        return next
    })
}

// ── 统计 ──

export async function computeStats(root: string): Promise<EvolveStats> {
    const [raws, candidates, assets] = await Promise.all([listRawIngests(root), listCandidates(root), listAssets(root)])
    // 存活阈值：score < 0.1 且引用过 0 视为不活跃
    const SURVIVE_THRESHOLD = 0.1
    return {
        raw: raws.length,
        candidates: candidates.length,
        staging: candidates.filter((c) => c.status === "staging").length,
        mounted: assets.filter((a) => a.status === "mounted").length,
        archived: assets.filter((a) => a.status === "archived").length,
        rejected: candidates.filter((c) => c.status === "rejected").length,
        totalAssets: assets.length,
        activeAssets: assets.filter((a) => a.fitness.score >= SURVIVE_THRESHOLD).length,
    }
}

export async function saveStatsCache(root: string, stats: EvolveStats): Promise<void> {
    await atomicWriteJson(statsPath(root), stats)
}

export async function loadStatsCache(root: string): Promise<EvolveStats | undefined> {
    return readJsonFile<EvolveStats>(statsPath(root))
}
