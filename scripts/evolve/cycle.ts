#!/usr/bin/env bun
// evolve 一键跑周期 CLI
// 用法：
//   bun scripts/evolve/cycle.ts                    # 一键跑全周期（内置源 + GC）
//   bun scripts/evolve/cycle.ts --no-builtin        # 不注册内置源
//   bun scripts/evolve/cycle.ts --no-gc             # 不跑 GC
//   bun scripts/evolve/cycle.ts --model-pref <id>   # 指定蒸馏模型
//   bun scripts/evolve/cycle.ts --dry-run           # 只看 stats，不跑周期
//
// 蒸馏模型优先级：--model-pref > TCH_EVOLVE_DISTILL_MODEL_PREF env > 第一个 model-pref
// 环境变量 GITHUB_TOKEN 提升采集限额。

import { ConfigManager, runEvolveCycleFromConfig, evolve } from "../../packages/core/src/index"

function parseArgs(argv: string[]): Record<string, string | boolean> {
    const out: Record<string, string | boolean> = {}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]!
        if (a.startsWith("--")) {
            const key = a.slice(2)
            const next = argv[i + 1]
            if (next !== undefined && !next.startsWith("--")) {
                out[key] = next
                i++
            } else {
                out[key] = true
            }
        }
    }
    return out
}

async function main() {
    const args = parseArgs(process.argv.slice(2))
    const config = await ConfigManager.getInstance()

    // dry-run：只报当前统计
    if (args["dry-run"] === true) {
        const root = evolve.resolveEvolveDir()
        const stats = await evolve.computeStats(root)
        console.log("[evolve] 当前统计：", JSON.stringify(stats, null, 2))
        const queue = await evolve.listReviewQueue({ dir: undefined })
        console.log(`[evolve] 待评审候选：${queue.length} 条`)
        const assets = await evolve.listAssets(root)
        console.log(`[evolve] 已挂载资产：${assets.length} 条（active=${stats.activeAssets}）`)
        return
    }

    const modelPrefId = (args["model-pref"] as string) || process.env.TCH_EVOLVE_DISTILL_MODEL_PREF
    const initBuiltin = args["no-builtin"] !== true
    const runGcAtEnd = args["no-gc"] !== true

    console.log("[evolve] 启动自进化周期", {
        modelPrefId: modelPrefId ?? "(auto first)",
        initBuiltin,
        runGcAtEnd,
        githubToken: process.env.GITHUB_TOKEN ? "set" : "unset",
    })

    const result = await runEvolveCycleFromConfig({
        config,
        modelPrefId,
        initBuiltin,
        runGcAtEnd,
    })

    console.log("\n[evolve] 周期完成", { durationMs: result.durationMs })
    console.log("  采集   :", result.ingest)
    console.log("  蒸馏   :", { distilled: result.distill.distilled, skipped: result.distill.skipped, errors: result.distill.errors })
    console.log("  治理   :", result.govern)
    console.log("  挂载   :", { mounted: result.mount.mounted, skipped: result.mount.skipped, errors: result.mount.errors })
    if (result.gc) console.log("  GC    :", result.gc)
    console.log("  统计  :", result.stats)

    // 若有 staging/reviewing 待评审，提示
    const queue = await evolve.listReviewQueue({ dir: undefined })
    if (queue.length > 0) {
        console.log(`\n[evolve] ⚠ 有 ${queue.length} 条候选待人工评审（进 Web UI 进化中心 /api/evolve/queue）`)
    }
}

main().catch((e) => {
    console.error("[evolve] fatal:", e)
    process.exit(1)
})
