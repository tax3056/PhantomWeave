// ── 蒸馏层 Distill ──
// 把 RawIngest 喂给 LLM，让其分类成结构化 CandidateArtifact。
// 遵循项目代码风格：注入式 LLM 依赖（参考 reflector.ts 的 llmCall 模式），
// 不直接耦合 ConfigManager，由调用方注入 model + apiKeyResolver。

import type { Model, Api, Context } from "@mariozechner/pi-ai"
import { completeSimple } from "@mariozechner/pi-ai"
import type { CandidateArtifact, RawIngest, ArtifactKind, ArtifactTarget, GovernPolicy } from "./types"
import { saveCandidate, resolveEvolveDir, listRawIngests, getRawIngest } from "./store"
import { slugify, truncate } from "./ingest-util"

export interface DistillOptions {
    /** 注入式 LLM 调用；若提供则忽略 model/apiKeyResolver */
    llmCall?: (prompt: string) => Promise<string>
    /** 否则用 completeSimple(model, context, { apiKey }) */
    model?: Model<Api>
    /** 解析 model 对应 provider 的 API key（由 ConfigManager 注入） */
    apiKeyResolver?: (model: Model<Api>) => string | undefined
    dir?: string
    /** 蒸馏置信度阈值，低于此值标记低置信（仍入库，治理层会更严） */
    minConfidence?: number
    /** 单次蒸馏条数上限 */
    limit?: number
    /** 只蒸馏指定 rawId */
    rawId?: string
}

export interface DistillResult {
    distilled: number
    skipped: number
    errors: string[]
    candidates: CandidateArtifact[]
}

// ── Distill Prompt ──
// 要求 LLM 严格 JSON 输出，分类 + 落点 + 置信度 + 建议策略。

function buildDistillPrompt(raw: RawIngest): string {
    return `你是 BreachWeave 自进化体系的蒸馏器。判断以下采集内容能否转化为本平台的可复用资产，并输出严格 JSON。

## 平台扩展点
- skill: 一套渗透方法/排查流程，落为 SKILL.md（YAML frontmatter 含 name/description/tags + Markdown 正文）
- prompt: Agent 系统提示词，落为 prompts/*.md
- mcp: MCP 服务器配置（HTTP URL + lifecycle）
- memory: 可复用事实/证据/技巧（fact/evidence/hint）
- idea: 值得尝试的攻击方向（objectiveLevel: recon/exploit/post-exploit/report）

## 采集内容
标题：${raw.title}
来源：${raw.provenance.type} → ${raw.provenance.source}
正文（前 4000 字符）：
${truncate(raw.rawContent, 4000)}

## 输出要求
严格 JSON，不要任何额外文本、不要 markdown 代码块包裹：
{
  "kind": "skill" | "prompt" | "mcp" | "memory" | "idea",
  "title": "简短资产标题（<=80字符）",
  "summary": "一句话说明这个资产解决什么问题（<=200字符）",
  "payload": "挂载内容正文。skill→SKILL.md 全文（含 frontmatter）；prompt→系统提示正文；mcp→JSON 配置字符串；memory→事实正文；idea→方向描述",
  "target": { ... },
  "confidence": 0.0~1.0,
  "suggestedPolicy": "auto" | "human-in-loop" | "adversarial"
}

target 结构按 kind：
- skill: { "kind":"skill", "skillName":"kebab-case", "description":"...", "tags":["..."] }
- prompt: { "kind":"prompt", "promptName":"kebab-case", "meta": {} }
- mcp: { "kind":"mcp", "serverName":"...", "serverConfig": {"url":"http://...","lifecycle":"always"} }
- memory: { "kind":"memory", "memoryKind":"fact"|"evidence"|"hint", "tags":["..."] }
- idea: { "kind":"idea", "objectiveLevel":1 } (1=源码/2=Shell/3=敏感数据/4=确认漏洞/5=侦察)

判断原则：
1. 如果内容只是新闻/公告/无技术细节 → kind="idea" 且 confidence<0.3，或直接跳过（输出 {"skip":true}）
2. 有明确可执行的方法/payload/配置 → skill 或 memory，confidence 视完整性
3. 涉及新 MCP server 配置 → mcp
4. 涉及命令注入/外联/数据外传等风险 → suggestedPolicy 必须为 "adversarial" 或 "human-in-loop"
5. payload 必须可直接挂载，不要占位符`
}

interface DistillLLMOutput {
    skip?: boolean
    kind?: ArtifactKind
    title?: string
    summary?: string
    payload?: string
    target?: ArtifactTarget
    confidence?: number
    suggestedPolicy?: GovernPolicy
}

function parseDistillOutput(raw: string): DistillLLMOutput {
    const cleaned = raw.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim()
    const start = cleaned.indexOf("{")
    const end = cleaned.lastIndexOf("}") + 1
    if (start === -1 || end <= start) return {}
    try {
        return JSON.parse(cleaned.slice(start, end)) as DistillLLMOutput
    } catch {
        return {}
    }
}

async function callLLM(opts: DistillOptions, prompt: string): Promise<string> {
    if (opts.llmCall) return opts.llmCall(prompt)
    if (!opts.model) throw new Error("distill: either llmCall or model must be provided")
    const context: Context = {
        systemPrompt: "You are a strict JSON-producing distillation engine. Output only JSON.",
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    }
    const apiKey = opts.apiKeyResolver?.(opts.model)
    const result = await completeSimple(opts.model, context, apiKey ? { apiKey } : undefined)
    // completeSimple 返回 AssistantMessage，取 text
    const text = result.content
        .filter((c): c is { type: "text"; text: string } => c.type === "text")
        .map((c) => c.text)
        .join("")
        .trim()
    return text
}

/**
 * 蒸馏单个 RawIngest → CandidateArtifact 并落库（status=distilled）。
 */
export async function distillRaw(opts: DistillOptions, raw: RawIngest): Promise<CandidateArtifact | { skipped: true; reason: string }> {
    const prompt = buildDistillPrompt(raw)
    const llmRaw = await callLLM(opts, prompt)
    const parsed = parseDistillOutput(llmRaw)

    if (parsed.skip || !parsed.kind || !parsed.payload || !parsed.target) {
        return { skipped: true, reason: parsed.skip ? "LLM 判定无可蒸馏内容" : "LLM 输出缺失字段" }
    }

    // skill/prompt 名规范化
    let target = parsed.target
    if (target.kind === "skill" && target.skillName) {
        target = { ...target, skillName: slugify(target.skillName) || slugify(parsed.title ?? raw.title) }
    }
    if (target.kind === "prompt" && target.promptName) {
        target = { ...target, promptName: slugify(target.promptName) || slugify(parsed.title ?? raw.title) }
    }

    const minConfidence = opts.minConfidence ?? 0.3
    const confidence = typeof parsed.confidence === "number" ? Math.max(0, Math.min(1, parsed.confidence)) : 0.3
    // 低置信度强制升级策略
    const suggestedPolicy: GovernPolicy = confidence < minConfidence ? "human-in-loop" : parsed.suggestedPolicy ?? "human-in-loop"

    const root = resolveEvolveDir(opts.dir)
    const candidate = await saveCandidate(root, {
        rawId: raw.id,
        provenance: raw.provenance,
        kind: parsed.kind,
        title: truncate(parsed.title ?? raw.title, 80),
        summary: truncate(parsed.summary ?? "", 200),
        payload: parsed.payload,
        target,
        confidence,
        suggestedPolicy,
        status: "distilled",
    })
    return candidate
}

/**
 * 批量蒸馏：取所有 raw（或指定 rawId），逐条蒸馏。
 * 已有候选的 raw 不重复蒸馏（通过 rawId 去重）。
 */
export async function runDistill(opts: DistillOptions): Promise<DistillResult> {
    const root = resolveEvolveDir(opts.dir)
    const minConfidence = opts.minConfidence ?? 0.3
    const limit = opts.limit ?? 30

    const raws = opts.rawId ? [await getRawIngest(root, opts.rawId)].filter(Boolean) as RawIngest[] : await listRawIngests(root)

    // 哪些 raw 已有候选？简单办法：列出所有候选的 rawId 集合
    const { listCandidates } = await import("./store")
    const existing = await listCandidates(root)
    const distilledRawIds = new Set(existing.map((c) => c.rawId))

    const toDistill = raws.filter((r) => !distilledRawIds.has(r.id)).slice(0, limit)

    const candidates: CandidateArtifact[] = []
    let distilled = 0
    let skipped = 0
    const errors: string[] = []

    for (const raw of toDistill) {
        try {
            const result = await distillRaw({ ...opts, minConfidence }, raw)
            if ("skipped" in result) {
                skipped++
            } else {
                candidates.push(result)
                distilled++
            }
        } catch (e: any) {
            errors.push(`raw ${raw.id}: ${e?.message ?? String(e)}`)
        }
    }
    return { distilled, skipped, errors, candidates }
}
