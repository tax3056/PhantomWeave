import { appendFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import type { ExtensionFactory } from "@mariozechner/pi-coding-agent"

/**
 * Persistent Tool-Call Log (磁盘留痕)
 *
 * 背景：工具调用记录不仅要实时可看，还要在项目结束后仍能查询。SSE / 内存快照
 * 只活到容器销毁。真正的持久真相源是 workspace 下的 `tool-call-log.jsonl`：
 *   - workspace 目录被 bind-mount 到容器 → 文件落在宿主机 `~/.tch-agent/solvers/<id>/workspace/`，
 *     即使容器销毁 / solver 归档也保留。
 *   - 每一条工具调用 append 一行 JSON：toolCallId / toolName / 输入 / 输出 / isError / 时间 / 耗时。
 *   - 覆盖 tool_execution_start 与 tool_execution_end（含阻塞/被拒的空结果），
 *     toolCallId 一致 → 前端聚合 / report 端可无损配对。
 *
 * 与 aggregateSolverSessionData（session JSONL）互补：本扩展不依赖会话 JSONL 的
 * 存在，直接在工具执行生命周期即时落盘，是最稳的磁盘证据。
 */

export interface ToolLogEntry {
    t: "tool_call_start" | "tool_call_end"
    toolCallId?: string
    toolName?: string
    /** 输入参数（截断，见 inputCap） */
    args?: string
    /** 输出文本（截断，见 outputCap） */
    result?: string
    /** end 是否错误 */
    isError?: boolean
    /** start 到 end 的耗时 ms */
    durationMs?: number
    agentRole?: string
    timestamp: number
}

export interface ToolCallLogOptions {
    workspaceRoot: string
    agentRole?: "main" | "subagent" | string
    inputCap?: number
    outputCap?: number
}

const DEFAULT_INPUT_CAP = 500
const DEFAULT_OUTPUT_CAP = 2000
const TOOL_LOG_FILE = "tool-call-log.jsonl"

function toIso(ts: number): string {
    return new Date(ts).toISOString()
}

function stringifyArgs(value: unknown, cap: number): string {
    if (value == null) return ""
    const raw = typeof value === "string" ? value : (JSON.stringify(value) ?? "")
    return raw.length > cap ? `${raw.slice(0, cap)}…(+${raw.length - cap})` : raw
}

/** 从 tool_execution_end 的 result payload 提取可读文本，截断到 cap。 */
function extractResultText(value: unknown, cap: number): string {
    if (value == null) return ""
    // pi-ai 常见 shape: { content: [{type:"text", text}] }
    if (typeof value === "object" && "content" in (value as Record<string, unknown>)) {
        const content = (value as { content?: unknown }).content
        return joinContent(content, cap)
    }
    if (Array.isArray(value)) return joinContent(value, cap)
    if (typeof value === "string") return value.length > cap ? `${value.slice(0, cap)}…` : value
    try {
        const raw = JSON.stringify(value)
        return raw.length > cap ? `${raw.slice(0, cap)}…` : raw
    } catch {
        return String(value).slice(0, cap)
    }
}

function joinContent(content: unknown, cap: number): string {
    if (!Array.isArray(content)) return ""
    const text = content
        .filter((c): c is { type?: string; text?: string } => !!c && typeof c === "object")
        .map((c) => (c.type === "text" || !c.type ? (c.text ?? "") : JSON.stringify(c)))
        .join("\n")
    return text.length > cap ? `${text.slice(0, cap)}…` : text
}

export function toolCallLogExtension(options: ToolCallLogOptions): ExtensionFactory {
    const workspaceRoot = options.workspaceRoot
    const agentRole = options.agentRole ?? "main"
    const inputCap = options.inputCap ?? DEFAULT_INPUT_CAP
    const outputCap = options.outputCap ?? DEFAULT_OUTPUT_CAP
    const logPath = join(workspaceRoot, TOOL_LOG_FILE)

    // Best-effort 落盘：append 失败绝不影响 solver 主流程。
    async function appendLog(entry: ToolLogEntry): Promise<void> {
        try {
            await mkdir(workspaceRoot, { recursive: true })
            await appendFile(logPath, JSON.stringify({ ts: toIso(entry.timestamp), ...entry }) + "\n", "utf-8")
        } catch {
            // 静默降级：工具日志记录失败不影响执行
        }
    }

    const startedAt = new Map<string, number>()

    return (pi) => {
        pi.on("tool_execution_start", async (event) => {
            const now = Date.now()
            startedAt.set(event.toolCallId, now)
            await appendLog({
                t: "tool_call_start",
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                args: stringifyArgs(event.args, inputCap),
                agentRole,
                timestamp: now,
            })
        })

        pi.on("tool_execution_end", async (event) => {
            const now = Date.now()
            const start = startedAt.get(event.toolCallId)
            startedAt.delete(event.toolCallId)
            await appendLog({
                t: "tool_call_end",
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                result: extractResultText(event.result, outputCap),
                isError: event.isError === true,
                durationMs: start && start > 0 ? now - start : undefined,
                agentRole,
                timestamp: now,
            })
        })
    }
}

/** 从磁盘读取某 solver 的持久工具调用日志，按 toolCallId 配对成时序记录。 */
export async function readToolCallLog(workspaceRoot: string): Promise<ToolLogEntry[]> {
    const logPath = join(workspaceRoot, TOOL_LOG_FILE)
    let text: string
    try {
        text = await Bun.file(logPath).text()
    } catch {
        return []
    }
    const entries: ToolLogEntry[] = []
    for (const line of text.split("\n")) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
            const parsed = JSON.parse(trimmed)
            if (parsed && typeof parsed === "object" && "t" in parsed && "timestamp" in parsed) {
                entries.push(parsed as ToolLogEntry)
            }
        } catch {
            /* skip malformed lines */
        }
    }
    return entries
}
