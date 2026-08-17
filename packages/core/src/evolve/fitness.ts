// ── fitness 评分引擎 ──
// 达尔文淘汰的核心算子。输入 fitness 计数，输出 score。
// 评分模型：基础分 = 贡献权重 - 失败惩罚；影子命中率作为乘数；
// 长期未被引用则指数衰减（防止僵尸资产长期占位）。

import type { Fitness } from "./types"

const DEFAULT_INITIAL_FITNESS: Fitness = {
    references: 0,
    contributions: 0,
    failures: 0,
    noveltyHits: 0,
    intrinsicReward: 0,
    score: 0.5, // 新资产起步分 0.5，中性
}

export function createInitialFitness(): Fitness {
    return { ...DEFAULT_INITIAL_FITNESS }
}

/**
 * 计算 fitness.score。
 * - contribution: 每次贡献 +0.15（上限 1.0 来自贡献）
 * - reference: 每次引用 +0.02（上限 0.3）
 * - failure: 每次 -0.1
 * - shadowHitRate: 作为乘数 (0.5 ~ 1.2)
 * - noveltyHits: 好奇心命中每次 +0.05（上限 0.3）——好奇心引擎埋点
 * - intrinsicReward: 内在奖励加成 +0~0.2（钳到上限）——高 novelty 资产加分
 * - 衰减：超过 14 天未引用，每 7 天 ×0.9
 */
export function scoreFitness(fitness: Fitness, now: Date = new Date()): Fitness {
    let base = 0.5
    base += Math.min(fitness.contributions * 0.15, 1.0)
    base += Math.min(fitness.references * 0.02, 0.3)
    base -= fitness.failures * 0.1
    // 好奇心维度：被选中探索的次数 + 累积内在奖励
    base += Math.min((fitness.noveltyHits ?? 0) * 0.05, 0.3)
    base += Math.min(fitness.intrinsicReward ?? 0, 0.2)

    // 影子命中率乘数
    if (typeof fitness.shadowHitRate === "number") {
        const multiplier = 0.5 + fitness.shadowHitRate * 0.7 // 0.5 ~ 1.2
        base *= multiplier
    }

    // 时间衰减
    if (fitness.lastReferencedAt) {
        const lastRef = Date.parse(fitness.lastReferencedAt)
        if (Number.isFinite(lastRef)) {
            const daysSince = (now.getTime() - lastRef) / (1000 * 60 * 60 * 24)
            if (daysSince > 14) {
                const decaySteps = Math.floor((daysSince - 14) / 7)
                base *= Math.pow(0.9, decaySteps)
            }
        }
    }

    const score = Math.max(0, Math.min(1, base))
    return {
        ...fitness,
        score: Math.round(score * 1000) / 1000,
        scoredAt: now.toISOString(),
    }
}

/** 适应度存活阈值：低于此值 → 归档候选 */
export const SURVIVE_THRESHOLD = 0.1

export function shouldArchive(fitness: Fitness): boolean {
    return fitness.score < SURVIVE_THRESHOLD && fitness.references === 0 && fitness.contributions === 0
}

/** 引用埋点：每次被 Solver 读取/激活调用 */
export function recordReference(fitness: Fitness): Fitness {
    const next: Fitness = {
        ...fitness,
        references: fitness.references + 1,
        lastReferencedAt: new Date().toISOString(),
    }
    return scoreFitness(next)
}

/** 贡献埋点：推动了 attack chain / 拿 flag */
export function recordContribution(fitness: Fitness): Fitness {
    const next: Fitness = {
        ...fitness,
        contributions: fitness.contributions + 1,
        lastReferencedAt: new Date().toISOString(),
    }
    return scoreFitness(next)
}

/** 失败埋点：引发错误或无效 */
export function recordFailure(fitness: Fitness): Fitness {
    const next: Fitness = {
        ...fitness,
        failures: fitness.failures + 1,
    }
    return scoreFitness(next)
}

/** 影子验证回写 */
export function recordShadowHitRate(fitness: Fitness, hitRate: number): Fitness {
    const next: Fitness = {
        ...fitness,
        shadowHitRate: Math.max(0, Math.min(1, hitRate)),
    }
    return scoreFitness(next)
}
