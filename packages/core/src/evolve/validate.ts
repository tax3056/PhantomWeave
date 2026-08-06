// ── 验证 + 反哺层 Validate ──
// 这是自进化"真正变聪明"的一层。三件事：
// 1) 在线埋点：资产被 Solver 引用/贡献/失败时，更新 fitness
// 2) 影子验证 hook：在基线题集上回放新资产，算命中率
// 3) GC：低 fitness 资产归档淘汰（达尔文机制）
//
// 反哺数据基础：项目当前 Memory/Skill 被引用时尚无埋点，本层补上。
// 在线埋点对外暴露 recordAssetUse()，由 Solver/Observer 集成点调用。

import type { ConfigManager } from "../config/index"
import type { CandidateArtifact, EvolveAsset } from "./types"
import { getAsset, listAssets, updateAssetFitness, archiveAsset, resolveEvolveDir, listGlobalFacts, updateGlobalFactFitness, getAsset as readAsset } from "./store"
import { recordReference, recordContribution, recordFailure, recordShadowHitRate, shouldArchive, scoreFitness } from "./fitness"
import type { UnmountOptions } from "./mount"
import { unmountAsset } from "./mount"

// ── 在线埋点 API ──
// Solver / Observer 在以下集成点调用：
//   - Solver 激活某 skill/读取 memory → recordAssetUse(assetId, "reference")
//   - Solver 拿到 flag / 推进 attack chain → recordAssetUse(assetId, "contribution")
//   - 工具报错 / payload 失效 → recordAssetUse(assetId, "failure")

export type UsageKind = "reference" | "contribution" | "failure"

export async function recordAssetUse(opts: { dir?: string; assetId: string; kind: UsageKind }): Promise<EvolveAsset | undefined> {
    const root = resolveEvolveDir(opts.dir)
    return updateAssetFitness(root, opts.assetId, (current) => {
        switch (opts.kind) {
            case "reference":
                return recordReference(current)
            case "contribution":
                return recordContribution(current)
            case "failure":
                return recordFailure(current)
        }
    })
}

/** 全局事实池埋点（memory 类资产 = global fact） */
export async function recordFactUse(opts: { dir?: string; factId: string; kind: UsageKind }): Promise<void> {
    const root = resolveEvolveDir(opts.dir)
    await updateGlobalFactFitness(root, opts.factId, (current) => {
        switch (opts.kind) {
            case "reference":
                return recordReference(current)
            case "contribution":
                return recordContribution(current)
            case "failure":
                return recordFailure(current)
        }
    })
}

// ── 影子验证（offline replay） ──
// 思路：新资产挂载后，在一个小型"基线题集"上回放，对比命中率/耗时。
// 完整回放需要拉起 Solver，很重；这里提供 hook 接口，由上层
// （ui-pentest 的 evolve runner）实际驱动，core 只负责算分 + 回写。
//
// 影子验证契约：调用方跑完回放后，把"该资产在 N 道基线题里贡献的次数"
// 汇报给 recordShadowResult()，core 算出 hitRate 并回写 fitness。

export interface ShadowResult {
    assetId: string
    /** 基线题总数 */
    totalChallenges: number
    /** 该资产贡献（拿 flag / 推进链）的题数 */
    contributed: number
    /** 该资产被引用的题数 */
    referenced: number
    /** 该资产引发错误的题数 */
    failed: number
}

export async function recordShadowResult(opts: { dir?: string }, result: ShadowResult): Promise<EvolveAsset | undefined> {
    const root = resolveEvolveDir(opts.dir)
    const hitRate = result.totalChallenges > 0 ? result.contributed / result.totalChallenges : 0
    let asset = await updateAssetFitness(root, result.assetId, (current) => recordShadowHitRate(current, hitRate))
    // 叠加引用/贡献/失败计数
    if (result.referenced > 0) {
        asset = await updateAssetFitness(root, result.assetId, (current) => ({ ...current, references: current.references + result.referenced }))
    }
    if (result.contributed > 0) {
        asset = await updateAssetFitness(root, result.assetId, (current) => ({ ...current, contributions: current.contributions + result.contributed }))
    }
    if (result.failed > 0) {
        asset = await updateAssetFitness(root, result.assetId, (current) => ({ ...current, failures: current.failures + result.failed }))
    }
    // 重新算分
    if (asset) {
        asset = await updateAssetFitness(root, result.assetId, (current) => scoreFitness(current))
    }
    return asset
}

// ── GC：达尔文淘汰 ──
// 周期性扫描所有 mounted 资产，对 shouldArchive() 的资产执行卸载+归档。

export interface GcOptions extends UnmountOptions {
    /** 强制归档 score 低于此值的资产 */
    forceArchiveBelow?: number
    /** 只对指定 kind 做 GC */
    kind?: EvolveAsset["kind"]
}

export interface GcResult {
    archived: number
    survivors: number
    archivedIds: string[]
}

export async function runGc(opts: GcOptions): Promise<GcResult> {
    const root = resolveEvolveDir(opts.dir)
    const all = await listAssets(root)
    const candidates = opts.kind ? all.filter((a) => a.kind === opts.kind) : all
    const mounted = candidates.filter((a) => a.status === "mounted")

    // 先对每个资产重新评分（时间衰减）
    for (const asset of mounted) {
        await updateAssetFitness(root, asset.id, (current) => scoreFitness(current))
    }

    const refreshed = await listAssets(root)
    const refreshedMounted = (opts.kind ? refreshed.filter((a) => a.kind === opts.kind) : refreshed).filter((a) => a.status === "mounted")

    let archived = 0
    let survivors = 0
    const archivedIds: string[] = []

    for (const asset of refreshedMounted) {
        const forceBelow = opts.forceArchiveBelow
        const shouldDrop = (forceBelow !== undefined && asset.fitness.score < forceBelow) || shouldArchive(asset.fitness)
        if (shouldDrop) {
            await unmountAsset({ dir: opts.dir, configManager: opts.configManager }, asset.id, `fitness=${asset.fitness.score}`)
            archivedIds.push(asset.id)
            archived++
        } else {
            survivors++
        }
    }
    return { archived, survivors, archivedIds }
}

// ── 反哺：从成功 challenge 蒸馏成 Memory/Idea 资产 ──
// 当一个 challenge 成功拿 flag，其攻击链 + 关键 memory 可沉淀成全局资产，
// 供后续相似目标复用。这是"自我进化"的正反馈环。
//
// 这里提供 hook：调用方传入 challengeId + 成功证据，core 把它落成
// CandidateArtifact（kind=memory/idea, provenance.type=distilled-from-challenge），
// 走正常 govern→mount 流程。

export interface ChallengeReinforceInput {
    challengeId: string
    title: string
    /** 成功攻击链摘要（LLM 产物或调用方组装） */
    attackChainSummary: string
    /** 关键技术/payload */
    keyPayloads: Array<{ label: string; content: string }>
    /** 目标指纹（用于后续检索匹配） */
    targetFingerprints: string[]
    /** 蒸馏成 memory 还是 idea */
    asKind: "memory" | "idea"
}

export async function reinforceFromChallenge(opts: { dir?: string; configManager?: ConfigManager }, input: ChallengeReinforceInput): Promise<CandidateArtifact | undefined> {
    const root = resolveEvolveDir(opts.dir)
    const { saveCandidate, computeContentHash: _hash } = await import("./store")
    // 用 saveRawIngest 间接导入工具
    const { saveRawIngest } = await import("./store")

    // 1) 先落 raw（provenance = distilled-from-challenge）
    const rawContent = [
        `# Challenge ${input.challengeId} 成功攻击链反哺`,
        "",
        `## 攻击链摘要`,
        input.attackChainSummary,
        "",
        `## 关键技术/payload`,
        ...input.keyPayloads.map((p) => `### ${p.label}\n${p.content}`),
        "",
        `## 目标指纹`,
        input.targetFingerprints.join(", "),
    ].join("\n")

    const raw = await saveRawIngest(root, {
        provenance: {
            type: "distilled-from-challenge",
            source: `challenge:${input.challengeId}`,
            sourceKey: `challenge:${input.challengeId}:${input.title}`,
            contentHash: _hash(rawContent),
            fetchedAt: new Date().toISOString(),
        },
        title: input.title,
        rawContent,
    })

    // 2) 直接构造 candidate（跳过 LLM 蒸馏，因为内容已结构化）
    const AttackObjectiveLevel = (await import("../strategies/index")).AttackObjectiveLevel
    const target = input.asKind === "memory"
        ? { kind: "memory" as const, memoryKind: "evidence" as const, tags: input.targetFingerprints }
        : { kind: "idea" as const, objectiveLevel: AttackObjectiveLevel.CONFIRMED_VULN }

    const candidate = await saveCandidate(root, {
        rawId: raw.id,
        provenance: raw.provenance,
        kind: input.asKind,
        title: input.title,
        summary: `从 challenge ${input.challengeId} 成功经验反哺`,
        payload: input.asKind === "memory" ? rawContent : input.attackChainSummary,
        target,
        confidence: 0.8, // 成功经验置信度高
        suggestedPolicy: "auto", // 自身反哺信任度高，走 auto
        status: "distilled",
    })

    // 3) 自动喂给 govern（auto 策略 → 高置信 → staging）
    const { governCandidate } = await import("./govern")
    await governCandidate({ dir: opts.dir }, candidate)

    return candidate
}

// ── 重新评分全体（用于 UI 看板 / 周期任务） ──

export async function rescoreAll(opts: { dir?: string }): Promise<{ rescorded: number }> {
    const root = resolveEvolveDir(opts.dir)
    const all = await listAssets(root)
    for (const asset of all) {
        await updateAssetFitness(root, asset.id, (current) => scoreFitness(current))
    }
    // 全局事实也重算
    const facts = await listGlobalFacts(root)
    for (const fact of facts) {
        await updateGlobalFactFitness(root, fact.id, (current) => scoreFitness(current))
    }
    return { rescorded: all.length + facts.length }
}

export { archiveAsset, getAsset, readAsset }
