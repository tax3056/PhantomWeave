// ── evolve 与项目现有架构的接线层 ──
// 把 evolve 五层闭环接到 ConfigManager / ChallengeManager。
// 不改 evolve 核心，只在此做"拼装"：
//   - createDistillOptionsFromConfig: 从 ConfigManager 拿 model + apiKey，组装蒸馏配置
//   - injectGlobalFactsForChallenge: 新 challenge 启动时按指纹注入全局事实池 → challenge memory
//   - reinforceChallengeOnFinish: challenge 成功结束时把攻击链反哺成 evolve candidate
//   - runEvolveCycleFromConfig: 一键跑全周期（供 cron / UI / CLI 调用）

import type { ConfigManager } from "../config/index"
import type { Model, Api } from "@mariozechner/pi-ai"
import { runEvolveCycle } from "./index"
import { resolveEvolveDir, searchGlobalFacts, recordFactUse, reinforceFromChallenge } from "./index"
import type { EvolveCycleOptions, EvolveCycleResult, GlobalFactEntry } from "./index"
import type { AttackChain } from "../challenge/attack-chain"

// ── P0：蒸馏配置拼装 ──

export interface DistillOptionsResolved {
    model?: Model<Api>
    apiKeyResolver?: (model: Model<Api>) => string | undefined
}

/**
 * 从 ConfigManager 解析出蒸馏用的 model + apiKeyResolver。
 * 用便宜模型蒸馏、强模型 review 的策略由调用方选 modelPrefId 决定。
 */
export async function createDistillOptionsFromConfig(config: ConfigManager, modelPrefId?: string): Promise<DistillOptionsResolved> {
    if (!modelPrefId) {
        const prefs = await config.listModelPrefs()
        if (prefs.length === 0) return {}
        modelPrefId = prefs[0]!.id
    }
    const { model } = await config.resolveModelPref(modelPrefId)
    const apiKeyResolver = (m: Model<Api>): string | undefined => {
        // apiKeyResolver 是同步签名；从 model.provider 取 runtimeProvider 再查 key。
        const provider = (m as { provider?: string }).provider
        if (!provider) return undefined
        return config.getApiKeyValue(provider)
    }
    return { model, apiKeyResolver }
}

// ── P1：全局事实池注入 challenge memory ──
// 新 challenge 启动时，按目标指纹检索 evolve facts，命中即注入该 challenge 的 memory。
// 项目原有 memory 是 per-challenge，无全局池；进化产物靠此跨 challenge 复用。
//
// challenge 参数注入 ChallengeMemoryInserter（解耦 memory.ts 直接依赖），
// 实际由 ChallengeManager.addMemory 实现。

export interface ChallengeMemoryInserter {
    addMemory: (challengeId: string, input: { kind: "fact" | "evidence" | "hint"; content: string; refs?: string[]; source?: string }) => Promise<unknown>
}

export interface FactInjectResult {
    injected: number
    facts: Array<{ id: string; title: string; matchedFingerprint: string }>
}

export async function injectGlobalFactsForChallenge(
    _config: ConfigManager,
    challenge: ChallengeMemoryInserter,
    challengeId: string,
    fingerprints: string[],
    opts?: { dir?: string; maxPerChallenge?: number },
): Promise<FactInjectResult> {
    if (fingerprints.length === 0) return { injected: 0, facts: [] }
    const root = resolveEvolveDir(opts?.dir)
    const max = opts?.maxPerChallenge ?? 5
    const facts = await searchGlobalFacts(root, fingerprints).then((list: GlobalFactEntry[]) => list.slice(0, max))

    const injected: Array<{ id: string; title: string; matchedFingerprint: string }> = []
    for (const fact of facts) {
        const matched = fact.targetFingerprints.find((fp: string) =>
            fingerprints.some((q) => fp.toLowerCase() === q.toLowerCase() || fp.toLowerCase().includes(q.toLowerCase())),
        )
        const source = `evolve:fact:${fact.id}${matched ? ` (${matched})` : ""}`
        try {
            await challenge.addMemory(challengeId, {
                kind: fact.kind,
                content: fact.content,
                refs: fact.tags,
                source,
            })
            // 注入即视为一次 reference 埋点
            await recordFactUse({ dir: opts?.dir, factId: fact.id, kind: "reference" })
            injected.push({ id: fact.id, title: fact.content.slice(0, 50), matchedFingerprint: matched ?? "" })
        } catch {
            // 注入失败跳过
        }
    }
    return { injected: injected.length, facts: injected }
}

// ── P2：challenge 成功反哺 ──
// 在 finishChallenge 里调用：把成功的攻击链 + 关键 memory 蒸馏成 evolve candidate，
// provenance.type = distilled-from-challenge，走 auto → staging → mount 正反馈环。

export interface ChallengeFinishReinforceInput {
    challengeId: string
    challengeTitle?: string
    attackChainSummary: string
    keyPayloads: Array<{ label: string; content: string }>
    targetFingerprints: string[]
    asKind?: "memory" | "idea"
}

export async function reinforceChallengeOnFinish(
    config: ConfigManager,
    input: ChallengeFinishReinforceInput,
    opts?: { dir?: string },
): Promise<{ candidateId?: string; skipped?: string }> {
    try {
        const candidate = await reinforceFromChallenge(
            { dir: opts?.dir, configManager: config },
            {
                challengeId: input.challengeId,
                title: input.challengeTitle ?? `Challenge ${input.challengeId} 攻击链`,
                attackChainSummary: input.attackChainSummary,
                keyPayloads: input.keyPayloads,
                targetFingerprints: input.targetFingerprints,
                asKind: input.asKind ?? "memory",
            },
        )
        return { candidateId: candidate?.id }
    } catch (e: any) {
        return { skipped: `reinforce failed: ${e?.message ?? e}` }
    }
}

/** 从 AttackChain 提取反哺所需的摘要 + 关键 payload（供 finishChallenge 调用方组装） */
export function summarizeAttackChainForReinforce(chain: AttackChain | null, challengeId: string): {
    attackChainSummary: string
    keyPayloads: Array<{ label: string; content: string }>
} {
    if (!chain) {
        return { attackChainSummary: `(challenge ${challengeId} 无可提取攻击链)`, keyPayloads: [] }
    }
    const summary = chain.nodes
        .map((n, i) => `${i + 1}. [${n.type}] ${n.target} — ${n.result}`)
        .join("\n")
    const keyPayloads = chain.nodes
        .filter((n) => n.payload && n.payload.trim().length > 0)
        .slice(0, 5)
        .map((n) => ({ label: `${n.type}/${n.tool}`, content: n.payload!.slice(0, 300) }))
    return { attackChainSummary: summary, keyPayloads }
}

// ── P3：一键跑全周期（cron / UI / CLI 共用） ──

export interface RunCycleFromConfigOptions {
    config: ConfigManager
    dir?: string
    /** 蒸馏用 model-pref 短 ID；省略取第一个 */
    modelPrefId?: string
    initBuiltin?: boolean
    runGcAtEnd?: boolean
    ingestLimit?: number
    distillLimit?: number
    governLimit?: number
    mountLimit?: number
    /** 自定义 LLM 调用（覆盖 model 解析） */
    llmCall?: (prompt: string) => Promise<string>
}

/**
 * 从 ConfigManager 拼装蒸馏配置后跑 runEvolveCycle。
 * 若提供 llmCall 则直接用（不解析 model）。
 */
export async function runEvolveCycleFromConfig(opts: RunCycleFromConfigOptions): Promise<EvolveCycleResult> {
    const cycleOpts: EvolveCycleOptions = {
        dir: opts.dir,
        configManager: opts.config,
        initBuiltin: opts.initBuiltin ?? true,
        runGcAtEnd: opts.runGcAtEnd ?? false,
        ingestLimit: opts.ingestLimit,
        distillLimit: opts.distillLimit,
        governLimit: opts.governLimit,
        mountLimit: opts.mountLimit,
    }

    if (opts.llmCall) {
        cycleOpts.distill = { llmCall: opts.llmCall }
    } else {
        const resolved = await createDistillOptionsFromConfig(opts.config, opts.modelPrefId)
        if (resolved.model) {
            cycleOpts.distill = { model: resolved.model, apiKeyResolver: resolved.apiKeyResolver }
        }
    }
    return runEvolveCycle(cycleOpts)
}
