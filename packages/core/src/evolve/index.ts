// ── 自进化体系公共 API ──
// 出口聚合。对应五层闭环：Ingest → Distill → Govern → Mount → Validate。
// runEvolveCycle() 把五层串成一个完整周期，供 cron / 手动触发。

import type { ConfigManager } from "../config/index"
import type { Model, Api } from "@mariozechner/pi-ai"
import type { CandidateArtifact, EvolveAsset, EvolveStats, GlobalFactEntry, RawIngest } from "./types"

// 类型 re-export
export type {
    ArtifactKind,
    ArtifactStatus,
    ArtifactTarget,
    CandidateArtifact,
    EvolveAsset,
    EvolveStats,
    Fitness,
    GlobalFactEntry,
    GovernPolicy,
    Provenance,
    ProvenanceType,
    RawIngest,
    StaticCheckResult,
} from "./types"

// 存储 + 源
export {
    DEFAULT_EVOLVE_DIR,
    resolveEvolveDir,
    ensureEvolveDirs,
    saveRawIngest,
    listRawIngests,
    getRawIngest,
    saveCandidate,
    listCandidates,
    getCandidate,
    listCandidatesByStatus,
    removeCandidate,
    saveAsset,
    listAssets,
    getAsset,
    listAssetsByKind,
    updateAssetFitness,
    archiveAsset,
    saveGlobalFact,
    listGlobalFacts,
    searchGlobalFacts,
    updateGlobalFactFitness,
    computeStats,
    saveStatsCache,
    loadStatsCache,
    computeContentHash,
    checkDedup,
} from "./store"

// 源注册
export { registerSource, listSources, getSource, removeSource, runIngestOnce, ingestItem } from "./sources"
export type { EvolveSource, IngestItem } from "./sources"
export {
    initBuiltinSources,
    resetBuiltinSources,
    createGitHubSource,
    createCtfWriteupSource,
    createCveFeedSource,
} from "./builtin-sources"
export type { GitHubRelease, GitHubSourceConfig, CtfWriteupItem } from "./builtin-sources"

// 蒸馏
export { runDistill, distillRaw } from "./distill"
export type { DistillOptions, DistillResult } from "./distill"

// 治理
export {
    runGovern,
    governCandidate,
    runStaticCheck,
    approveCandidate,
    listReviewQueue,
    gcRejected,
} from "./govern"
export type { GovernOptions, GovernResult, GovernDecision } from "./govern"

// 挂载
export { mountCandidate, runMount, unmountAsset, rollbackAsset } from "./mount"
export type { MountOptions, MountResult, UnmountOptions } from "./mount"

// 验证 + 反哺
export {
    recordAssetUse,
    recordFactUse,
    recordShadowResult,
    runGc,
    reinforceFromChallenge,
    rescoreAll,
} from "./validate"
export type { UsageKind, ShadowResult, ChallengeReinforceInput, GcOptions, GcResult } from "./validate"

// fitness
export {
    createInitialFitness,
    scoreFitness,
    shouldArchive,
    recordReference as fitnessRecordReference,
    recordContribution as fitnessRecordContribution,
    recordFailure as fitnessRecordFailure,
    recordShadowHitRate as fitnessRecordShadowHitRate,
    SURVIVE_THRESHOLD,
} from "./fitness"
import { scoreFitness, shouldArchive } from "./fitness"

// ── 接线层（把 evolve 接到 ConfigManager / ChallengeManager） ──
export {
    createDistillOptionsFromConfig,
    injectGlobalFactsForChallenge,
    reinforceChallengeOnFinish,
    summarizeAttackChainForReinforce,
    runEvolveCycleFromConfig,
} from "./integration"
export type {
    DistillOptionsResolved,
    ChallengeMemoryInserter,
    FactInjectResult,
    ChallengeFinishReinforceInput,
    RunCycleFromConfigOptions,
} from "./integration"

// ── 完整进化周期 ──
// 一次 runEvolveCycle = 采集 → 蒸馏 → 治理 → 挂载 → GC。
// 验证层（在线埋点）由 Solver 运行时持续触发，不在此周期内。
// 影子验证由上层按需触发（成本高）。

export interface EvolveCycleOptions {
    dir?: string
    configManager: ConfigManager
    /** 蒸馏用模型（或自定义 llmCall） */
    distill?: {
        model?: Model<Api>
        apiKeyResolver?: (model: Model<Api>) => string | undefined
        llmCall?: (prompt: string) => Promise<string>
    }
    /** 每阶段条数上限 */
    ingestLimit?: number
    distillLimit?: number
    governLimit?: number
    mountLimit?: number
    /** 是否在本周期末尾跑 GC */
    runGcAtEnd?: boolean
    /** GC force archive 阈值 */
    gcForceArchiveBelow?: number
    /** 是否注册内置源（默认 true） */
    initBuiltin?: boolean
}

export interface EvolveCycleResult {
    ingest: { ingested: number; deduped: number; errors: string[] }
    distill: { distilled: number; skipped: number; errors: string[] }
    govern: { passed: number; blocked: number; deduped: number; routed: Record<string, number>; errors: string[] }
    mount: { mounted: number; skipped: number; errors: string[] }
    gc?: { archived: number; survivors: number; archivedIds: string[] }
    stats: EvolveStats
    durationMs: number
}

/**
 * 跑一个完整自进化周期。
 * 默认注册内置源 → 采集 → 蒸馏 → 治理 → 挂载 →（可选）GC。
 * 任何阶段失败不中断后续阶段（尽量推进）。
 */
export async function runEvolveCycle(opts: EvolveCycleOptions): Promise<EvolveCycleResult> {
    const startedAt = Date.now()
    if (opts.initBuiltin !== false) {
        const { initBuiltinSources } = await import("./builtin-sources")
        initBuiltinSources()
    }

    // 1) 采集
    const { runIngestOnce } = await import("./sources")
    const ingestResult = await runIngestOnce({ dir: opts.dir, limit: opts.ingestLimit }).catch((e: any) => ({
        ingested: 0,
        deduped: 0,
        errors: [`ingest fatal: ${e?.message ?? e}`],
    }))

    // 2) 蒸馏
    const { runDistill } = await import("./distill")
    const distillResult = opts.distill
        ? await runDistill({
              dir: opts.dir,
              limit: opts.distillLimit,
              model: opts.distill.model,
              apiKeyResolver: opts.distill.apiKeyResolver,
              llmCall: opts.distill.llmCall,
          }).catch((e: any) => ({ distilled: 0, skipped: 0, errors: [`distill fatal: ${e?.message ?? e}`], candidates: [] as CandidateArtifact[] }))
        : { distilled: 0, skipped: 0, errors: ["distill skipped: no model/llmCall provided"], candidates: [] as CandidateArtifact[] }

    // 3) 治理
    const { runGovern } = await import("./govern")
    const governResult = await runGovern({ dir: opts.dir, limit: opts.governLimit }).catch((e: any) => ({
        passed: 0,
        blocked: 0,
        deduped: 0,
        routed: {} as Record<string, number>,
        errors: [`govern fatal: ${e?.message ?? e}`],
    }))

    // 4) 挂载
    const { runMount } = await import("./mount")
    const mountResult = await runMount({ dir: opts.dir, configManager: opts.configManager, limit: opts.mountLimit }).catch((e: any) => ({
        mounted: 0,
        skipped: 0,
        errors: [`mount fatal: ${e?.message ?? e}`],
        assets: [] as EvolveAsset[],
    }))

    // 5) GC（可选）
    let gcResult: { archived: number; survivors: number; archivedIds: string[] } | undefined
    if (opts.runGcAtEnd) {
        const { runGc } = await import("./validate")
        gcResult = await runGc({ dir: opts.dir, configManager: opts.configManager, forceArchiveBelow: opts.gcForceArchiveBelow }).catch((e: any) => ({
            archived: 0,
            survivors: 0,
            archivedIds: [],
            _fatal: `gc fatal: ${e?.message ?? e}`,
        }))
    }

    // 6) 统计
    const { computeStats, saveStatsCache, resolveEvolveDir } = await import("./store")
    const stats = await computeStats(resolveEvolveDir(opts.dir))
    await saveStatsCache(resolveEvolveDir(opts.dir), stats)

    return {
        ingest: ingestResult,
        distill: distillResult,
        govern: governResult as EvolveCycleResult["govern"],
        mount: mountResult,
        gc: gcResult,
        stats,
        durationMs: Date.now() - startedAt,
    }
}
