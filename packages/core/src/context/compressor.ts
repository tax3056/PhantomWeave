// ── Dynamic Context Window Manager ──
// Prevents LLM token explosion from unbounded MemoryEntry growth.
// When total entries > COMPRESS_THRESHOLD (50), compresses old entries
// into a summary (kind: 'summary'), keeping last KEEP_RECENT (20) detailed.
//
// Compression is visible in Monitor SSE stream as:
//   [system] 上下文已压缩: 30 条旧记录 → 1 条摘要 (saved ~12k tokens)

import type { MemoryEntry } from "../challenge/manager"

export interface CompressorOptions {
    llmCall: (prompt: string) => Promise<string>
    appendMemory: (kind: "summary", content: string, refs?: string[]) => Promise<MemoryEntry>
    onCompress?: (oldCount: number, estimatedTokensSaved: number) => void
}

const COMPRESS_THRESHOLD = 50
const KEEP_RECENT = 20

export class ContextCompressor {
    private opts: CompressorOptions
    private lastCompressAt = 0
    private cooldownMs = 60000  // min 1 min between compressions

    constructor(opts: CompressorOptions) {
        this.opts = opts
    }

    /**
     * Check if compression is needed and run it.
     * Called before each LLM call in the solver loop.
     */
    async maybeCompress(entries: MemoryEntry[]): Promise<MemoryEntry[]> {
        if (entries.length <= COMPRESS_THRESHOLD) return entries

        const now = Date.now()
        if (now - this.lastCompressAt < this.cooldownMs) return entries
        this.lastCompressAt = now

        // Split: old entries to compress, recent entries to keep
        const toCompress = entries.slice(0, entries.length - KEEP_RECENT)
        const recent = entries.slice(-KEEP_RECENT)

        // Build compression prompt
        const findings = toCompress
            .filter(e => e.kind === "evidence" || e.kind === "fact")
            .map(e => `[${e.kind}] ${e.content.slice(0, 200)}`)
            .join("\n")

        const failures = toCompress
            .filter(e => e.kind === "failure")
            .map(e => `[failure] ${e.content.slice(0, 150)}`)
            .join("\n")

        const summaries = toCompress
            .filter(e => e.kind === "summary")
            .map(e => `[prev-summary] ${e.content.slice(0, 300)}`)
            .join("\n\n")

        const prompt = `你是一名渗透测试上下文摘要器。
压缩以下攻击过程中收集的信息，保留关键发现（IP、端口、漏洞类型、凭证线索、成功的攻击路径），丢弃无关日志。

## Findings & Facts
${findings || "(无)"}

## Failures
${failures || "(无)"}

## Previous Summaries
${summaries || "(无)"}

请用简洁中文生成一份上下文摘要，不超过 500 字。严格输出纯文本，不要 JSON。`

        try {
            const summary = await this.opts.llmCall(prompt)
            const estimatedTokens = toCompress.reduce((sum, e) => sum + e.content.length, 0) / 4  // rough estimate
            const saved = Math.round(estimatedTokens - summary.length / 4)

            // Store summary as kind: 'summary'
            await this.opts.appendMemory("summary",
                `[上下文压缩 · ${new Date().toLocaleString()}]\n` +
                `压缩了 ${toCompress.length} 条记录 (含 ${findings.split('\n').filter(Boolean).length} 发现, ${failures.split('\n').filter(Boolean).length} 失败)\n\n` +
                summary,
                toCompress.map(e => e.id).slice(0, 20)
            )

            this.opts.onCompress?.(toCompress.length, saved)

            // Return: only recent entries + new summary
            return recent
        } catch {
            // LLM call failed — keep everything, try again later
            return entries
        }
    }

    /** Estimate total tokens for a batch of entries */
    static estimateTokens(entries: MemoryEntry[]): number {
        return Math.round(entries.reduce((sum, e) => sum + e.content.length, 0) / 4)
    }
}
