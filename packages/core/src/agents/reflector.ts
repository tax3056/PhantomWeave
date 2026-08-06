// ── Reflection & Retry Executor ──
// Captures tool stderr / empty results → feeds to LLM for diagnosis
// Retries with modified parameters (max 3 retries)
// All failures written to shared memory as kind: 'failure'

import type { MemoryEntry } from "../challenge/manager"

export interface ReflectionInput {
    toolName: string
    toolArgs: Record<string, string>
    stdout: string
    stderr: string
    exitCode: number
    target: string
}

export interface ReflectionOutput {
    insight: string           // Failure analysis
    alternative: string       // Suggested alternative action
    modifiedArgs?: Record<string, string>  // Modified tool parameters for retry
    shouldRetry: boolean      // Whether retry is worthwhile
}

export interface ReflectionOptions {
    llmCall: (prompt: string) => Promise<string>
    maxRetries?: number       // default 3
    onRetry?: (attempt: number, insight: string) => void
    onGiveUp?: (reason: string) => void
    // Called to store failure in shared memory
    appendMemory: (kind: "failure", content: string, refs?: string[]) => Promise<MemoryEntry>
}

// ── Reflection Prompt ──
function buildReflectionPrompt(input: ReflectionInput, attempt: number): string {
    return `你是一名渗透测试工具的故障诊断专家。

工具执行失败，需要你分析原因并给出替代方案（第 ${attempt}/3 次尝试）。

## 工具信息
- 工具名: ${input.toolName}
- 参数: ${JSON.stringify(input.toolArgs)}
- 目标: ${input.target}
- 退出码: ${input.exitCode}

## 标准输出 (stdout)
${input.stdout || "(空)"}

## 错误输出 (stderr)
${input.stderr || "(空)"}

## 分析要求
1. 判断失败根因（网络/权限/参数错误/目标防御/工具bug）
2. 如果可通过修改参数重试，给出修改后的参数
3. 如果不值得重试（如目标确实不存在），标记 shouldRetry: false

请以严格 JSON 格式输出，不要包含其他文本：
{
  "insight": "失败原因分析",
  "alternative": "建议的替代方案",
  "modifiedArgs": { "key": "new_value" },
  "shouldRetry": true
}`
}

// ── Reflector ──
export class Reflector {
    private opts: ReflectionOptions
    private retries = 0

    constructor(opts: ReflectionOptions) {
        this.opts = opts
    }

    get maxRetries(): number { return this.opts.maxRetries ?? 3 }
    get attempts(): number { return this.retries }

    async reflect(input: ReflectionInput): Promise<ReflectionOutput> {
        this.retries++

        // If already exceeded max retries, don't bother calling LLM
        if (this.retries > this.maxRetries) {
            const reason = `已超过最大重试次数 (${this.maxRetries})`
            await this.opts.appendMemory("failure",
                `[EXHAUSTED] ${input.toolName} on ${input.target} failed after ${this.maxRetries} retries\n` +
                `Last stderr: ${input.stderr.slice(0, 500)}`,
                [input.target]
            )
            this.opts.onGiveUp?.(reason)
            return { insight: reason, alternative: "放弃此目标", shouldRetry: false }
        }

        // Store failure in shared memory
        await this.opts.appendMemory("failure",
            `[RETRY ${this.retries}/${this.maxRetries}] ${input.toolName} on ${input.target}\n` +
            `Args: ${JSON.stringify(input.toolArgs)}\n` +
            `Exit: ${input.exitCode}\n` +
            `Stderr: ${input.stderr.slice(0, 300)}`,
            [input.target]
        )

        // Call LLM for analysis
        const prompt = buildReflectionPrompt(input, this.retries)
        try {
            const raw = await this.opts.llmCall(prompt)
            const output = parseReflection(raw)
            this.opts.onRetry?.(this.retries, output.insight)
            return output
        } catch {
            // LLM call itself failed — still try to retry with basic param tweaks
            const fallback = this.fallbackReflection(input)
            this.opts.onRetry?.(this.retries, fallback.insight)
            return fallback
        }
    }

    private fallbackReflection(input: ReflectionInput): ReflectionOutput {
        const args = { ...input.toolArgs }

        if (input.stderr.includes("permission denied") || input.stderr.includes("access denied")) {
            return { insight: "权限不足（可能需要更高权限的凭证或 sudo）", alternative: "尝试使用不同凭据或提权后重试", modifiedArgs: args, shouldRetry: false }
        }
        if (input.stderr.includes("timeout") || input.stderr.includes("timed out")) {
            args["timeout"] = String(Number(args["timeout"] ?? 30) * 2)
            return { insight: "连接超时（网络延迟或防火墙）", alternative: "增加超时时间、尝试 -Pn 跳过主机发现", modifiedArgs: { ...args, "-Pn": "" }, shouldRetry: true }
        }
        if (input.stderr.includes("filtered") || input.stderr.includes("Host seems down")) {
            return { insight: "端口被过滤或主机不可达", alternative: "使用 -Pn 参数跳过主机发现", modifiedArgs: { ...args, "-Pn": "" }, shouldRetry: true }
        }
        if (input.stdout === "" && input.exitCode === 0) {
            return { insight: "工具正常退出但无输出（目标无响应或结果为空）", alternative: "扩展扫描范围或使用不同工具", modifiedArgs: args, shouldRetry: true }
        }

        return { insight: `工具异常退出 (exit=${input.exitCode})`, alternative: "调整参数后重试", modifiedArgs: args, shouldRetry: this.retries < this.maxRetries }
    }

    reset() { this.retries = 0 }
}

function parseReflection(raw: string): ReflectionOutput {
    const cleaned = raw.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim()
    const jsonStart = cleaned.indexOf("{")
    const jsonEnd = cleaned.lastIndexOf("}") + 1
    if (jsonStart === -1 || jsonEnd <= jsonStart) {
        return { insight: "LLM 返回无效响应", alternative: "使用默认参数重试", shouldRetry: true }
    }
    const json = JSON.parse(cleaned.slice(jsonStart, jsonEnd))
    return {
        insight: json.insight ?? "未知原因",
        alternative: json.alternative ?? "重试",
        modifiedArgs: json.modifiedArgs,
        shouldRetry: json.shouldRetry ?? true,
    }
}
