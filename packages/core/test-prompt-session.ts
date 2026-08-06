// 验证 pentest prompt 的完整 resolvePromptSession 路径（createSolverSession 实际调用的入口）
import { ConfigManager } from "./src/config/index"

async function main() {
    const config = await ConfigManager.getInstance()
    for (const name of ["pentest", "autonomous-pentest"]) {
        console.log(`\n[prompt:${name}] resolving session options...`)
        try {
            const opts = await config.resolvePromptSession(name, [])
            if (!opts) {
                console.log(`  → null (prompt not found)`)
                continue
            }
            const m = opts.model as any
            console.log(`  model.id      :`, m?.id)
            console.log(`  model.api     :`, m?.api)
            console.log(`  model.baseUrl :`, m?.baseUrl)
            console.log(`  model.provider:`, m?.provider)
            console.log(`  model.reason  :`, m?.reasoning)
            console.log(`  model.compat  :`, JSON.stringify(m?.compat ?? null))
            console.log(`  systemPrompt  :`, opts.systemPrompt ? `${String(opts.systemPrompt).length} chars` : "(none)")
            console.log(`  tools         :`, (opts.tools as any[] | undefined)?.length ?? 0, "tools")
            console.log(`  extensions    :`, (opts.extensions as any[] | undefined)?.length ?? 0, "factories")
            console.log(`  → OK (session can be created)`)
        } catch (e) {
            console.log(`  → ERROR:`, e instanceof Error ? e.message : String(e))
        }
    }
}

main().catch((e) => { console.error(e); process.exit(1) })
