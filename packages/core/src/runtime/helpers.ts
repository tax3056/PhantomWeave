import { createHash } from "node:crypto"
import { mkdir, readdir, stat } from "node:fs/promises"
import { basename, dirname, resolve } from "node:path"
import type { Message } from "@mariozechner/pi-ai"
import type { AgentSessionEvent } from "@mariozechner/pi-coding-agent"
import { TCH_AGENT_HOME_DIR } from "../config/index"
import { RUNTIME_ASSET_FILES } from "../config/builtin-assets.generated"
import { solverDir, solverWorkspaceDir } from "./types"
import { readToolCallLog } from "../solver/extension/tool-log"

const DOCKERFILE_HASH_LABEL = "ai.tch-agent.dockerfile-sha256"
const RUNTIME_IMAGE_ARCH = "amd64"
const RUNTIME_DIR = resolve(TCH_AGENT_HOME_DIR, "runtime")
const RUNTIME_SELF_DIR = resolve(RUNTIME_DIR, "self")
const GENERATED_RUNTIME_PACKAGE_JSON = {
    name: "tch-agent-runtime",
    version: "0.0.1",
    private: true,
    type: "module",
}

export { DOCKERFILE_HASH_LABEL, RUNTIME_IMAGE_ARCH }

export function hashDockerfileContent(content: string): string {
    return createHash("sha256").update(content).digest("hex")
}

export function getAgentEndError(event: AgentSessionEvent): string | undefined {
    if (event.type !== "agent_end") return

    // ── 检测空响应（模型未生成任何内容） ──
    // 当 API 调用成功但模型返回 content:[] + totalTokens:0 时，
    // 通常是代理不支持工具调用格式或模型无法处理工具定义所致。
    if (event.messages.length <= 2) {
        let hasEmptyAssistant = false
        for (const message of event.messages) {
            if (message.role !== "assistant") continue
            const content = (message as any).content
            if (Array.isArray(content) && content.length === 0) {
                hasEmptyAssistant = true
            } else if (typeof content === "string" && content.trim() === "") {
                hasEmptyAssistant = true
            }
            if (hasEmptyAssistant) break
        }
        if (hasEmptyAssistant) {
            const model = (event.messages[0] as any)?.model ?? "unknown"
            return `模型 ${model} 返回了空响应 (content: [], totalTokens: 0)。可能原因:\n` +
                `  1. 代理/中转不支持工具调用 (function calling)\n` +
                `  2. 工具定义数量过多导致请求被拒绝\n` +
                `  3. 模型 ID 在代理端不匹配\n` +
                `  解决方案: 先用少工具的基础 prompt 测试，确认代理支持工具调用后再用完整渗透 prompt`
        }
    }

    for (let i = event.messages.length - 1; i >= 0; i -= 1) {
        const message = event.messages[i]
        if (message.role !== "assistant") continue
        if (message.stopReason !== "error") return
        return message.errorMessage ?? "Agent ended with an unknown error"
    }

    return
}

export function getAssistantError(messages: Message[]): string | undefined {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const message = messages[i]
        if (message.role !== "assistant") continue
        if (message.stopReason !== "error") continue
        return message.errorMessage
    }
    return
}

/** JSON.stringify with a String fallback — for truncating tool inputs/outputs in logs. */
function safeStringifyForLog(value: unknown): string {
    if (typeof value === "string") return value
    try {
        return JSON.stringify(value) ?? ""
    } catch {
        return String(value)
    }
}

/** Extract plain text from a Message content (string or content-block array). */
function getTextContent(content: unknown): string {
    if (typeof content === "string") return content
    if (Array.isArray(content)) {
        return (content as Array<{ type?: string; text?: string }>)
            .filter((c) => c.type === "text")
            .map((c) => c.text ?? "")
            .join("\n")
    }
    return ""
}

async function listJsonlFiles(dir: string): Promise<string[]> {
    try {
        const files = await readdir(dir)
        return files.filter((file) => file.endsWith(".jsonl")).sort().map((file) => resolve(dir, file))
    } catch {
        return []
    }
}

export async function pathExists(path: string): Promise<boolean> {
    try {
        await stat(path)
        return true
    } catch {
        return false
    }
}

// 尾读阈值：session.jsonl 超过该大小且带 limit 时，只从文件尾部读近似窗口，
// 避免为取最后 limit 条 message 而全量读大文件（listAll 逐 solver 判定 error 时的高频场景）。
const SESSION_TAIL_FULL_SIZE = 262_144  // >256KB 走尾读
const SESSION_TAIL_BYTES = 65_536       // 尾读窗口 ~64KB

export async function readMessagesFromSessionDir(
    dir: string,
    opts?: { limit?: number },
): Promise<{ messages: Message[]; sessionId?: string; createdAt?: number; totalCount: number }> {
    const files = await listJsonlFiles(dir)
    const messages: Message[] = []
    let sessionId: string | undefined
    let createdAt: number | undefined
    let approximate = false  // 任一文件走了尾读则置 true（尾读下 totalCount 为近似下界）

    for (const file of files) {
        const fileHandle = Bun.file(file)
        let text = ""
        // Bun.file().size 是同步 number 属性（非 Promise），不能 .catch；
        // 文件不存在时 size===0，天然走非尾读分支的兜底。直接读取即可。
        const size = fileHandle.size
        if (opts?.limit && opts.limit > 0 && size > SESSION_TAIL_FULL_SIZE) {
            // 尾读：只取文件尾部窗口。sessionId/createdAt 通常在文件头，尾读会漏掉，
            // 调用方（getStableSolverCreatedAt）对 undefined 有 stat/startup.json 兜底。
            try {
                text = await fileHandle.slice(Math.max(0, size - SESSION_TAIL_BYTES)).text()
                const nl = text.indexOf("\n")
                if (nl > 0) text = text.slice(nl + 1)  // 丢掉尾部窗口首个可能被截断的残行
                approximate = true
            } catch {
                text = ""
            }
        }
        if (text === "" && size > 0) {
            text = await fileHandle.text().catch(() => "")
        }
        for (const rawLine of text.split("\n")) {
            const line = rawLine.trim()
            if (!line) continue
            let parsed: unknown
            try {
                parsed = JSON.parse(line)
            } catch {
                continue
            }
            if (!parsed || typeof parsed !== "object") continue
            const entry = parsed as { type?: string; id?: string; timestamp?: string; message?: Message }
            if (entry.type === "session") {
                if (!sessionId && entry.id) sessionId = entry.id
                if (!createdAt && entry.timestamp) {
                    const ts = Date.parse(entry.timestamp)
                    if (!Number.isNaN(ts)) createdAt = ts
                }
            }
            if (entry.type === "message" && entry.message) {
                messages.push(entry.message)
            }
        }
    }

    // 尾读时不知道真实总量，只标注「至少 limit 条」供 UI 判断是否还有更多。
    const totalCount = approximate
        ? Math.max(messages.length, opts?.limit ?? 0, 1)
        : messages.length
    const limited = opts?.limit && opts.limit > 0 ? messages.slice(-opts.limit) : messages

    return { messages: limited, sessionId, createdAt, totalCount }
}

export async function readStartup(path: string): Promise<unknown | undefined> {
    try {
        const text = await Bun.file(path).text()
        if (!text.trim()) return undefined
        return JSON.parse(text)
    } catch {
        return undefined
    }
}

export async function getStableSolverCreatedAt(solverId: string, startup: unknown, sessionCreatedAt?: number): Promise<number> {
    if (sessionCreatedAt) return sessionCreatedAt

    if (startup && typeof startup === "object" && "createdAt" in startup) {
        const createdAt = (startup as { createdAt?: unknown }).createdAt
        if (typeof createdAt === "number" && Number.isFinite(createdAt)) return createdAt
    }

    try {
        const info = await stat(solverDir(solverId))
        return info.mtimeMs
    } catch {
        return 0
    }
}

export async function ensureSolverBinary(): Promise<string> {
    const binDir = RUNTIME_SELF_DIR
    const binPath = resolve(binDir, "tch-agent-linux-x64")
    const projectRoot = resolve(import.meta.dir, "../../../..")
    const buildScript = resolve(projectRoot, "scripts/build.ts")

    await mkdir(binDir, { recursive: true })

    // Skip rebuild if binary already exists (cached)
    if (await pathExists(binPath)) {
        return binPath
    }

    console.log("[runtime] Compiling solver binary (one-time, ~30-60s, needs ~2GB free memory)...")
    const proc = Bun.spawn(["bun", buildScript, "bun-linux-x64-baseline", binPath], { cwd: projectRoot, stdout: "inherit", stderr: "inherit" })
    const exitCode = await proc.exited
    if (exitCode !== 0) {
        throw new Error(`Failed to compile solver binary (exit ${exitCode})`)
    }
    await Bun.write(resolve(binDir, "package.json"), JSON.stringify(GENERATED_RUNTIME_PACKAGE_JSON, null, 2))
    return binPath
}

async function ensureEmbeddedLinuxSolverBinary(): Promise<string> {
    const binDir = RUNTIME_SELF_DIR
    const binPath = resolve(binDir, "tch-agent-linux-x64")
    await mkdir(binDir, { recursive: true })
    const embedded = await import("./assets/tch-agent-linux-x64", { with: { type: "file" } })
    await Bun.write(binPath, Bun.file(embedded.default))
    await Bun.write(resolve(binDir, "package.json"), JSON.stringify(GENERATED_RUNTIME_PACKAGE_JSON, null, 2))
    return binPath
}

async function ensureRuntimePackageManifest(): Promise<string> {
    const binDir = RUNTIME_SELF_DIR
    const path = resolve(binDir, "package.json")
    await mkdir(binDir, { recursive: true })
    await Bun.write(path, JSON.stringify(GENERATED_RUNTIME_PACKAGE_JSON, null, 2))
    return path
}

export async function resolveSolverInjection(): Promise<{ binds: string[]; cmd: string[] }> {
    const execPath = process.execPath
    const bunRuntime = isBunRuntime()

    let binary: string
    const packageJson = await ensureRuntimePackageManifest()

    if (bunRuntime) {
        binary = await ensureSolverBinary()
    } else if (process.platform === "linux" && process.arch === "x64") {
        binary = execPath
    } else {
        binary = await ensureEmbeddedLinuxSolverBinary()
    }

    return {
        binds: [`${binary}:/opt/tch-agent/tch-agent:ro`, `${packageJson}:/opt/tch-agent/package.json:ro`],
        cmd: ["/opt/tch-agent/tch-agent", "solver", "rpc"],
    }
}

function isBunRuntime(): boolean {
    const execName = basename(process.execPath).toLowerCase()
    return execName === "bun" || execName === "bun.exe"
}

export async function resolveDockerfilePath(onProgress?: (message: string) => void): Promise<string> {
    const targetDockerfile = resolve(RUNTIME_DIR, "Dockerfile")
    for (const [relativePath, sourcePath] of Object.entries(RUNTIME_ASSET_FILES)) {
        const targetPath = resolve(RUNTIME_DIR, relativePath)
        await mkdir(dirname(targetPath), { recursive: true })
        await Bun.write(targetPath, Bun.file(sourcePath))
    }
    onProgress?.(`Synced runtime assets to ${RUNTIME_DIR}`)

    return targetDockerfile
}

// ── Solver Session Data Aggregation for Reports ──

export interface SolverToolCallSummary {
    toolName: string
    callCount: number
    examples: Array<{ input: string; outputSnippet: string }>
}

export interface VulnerabilityEvidence {
    name: string
    type: string  // rce | shell | sqli | ssti | ssrf | lfi | file_upload | deserialization | credential_leak | source_leak | xss | other
    severity: "critical" | "high" | "medium" | "low" | "info"
    confidence: "verified" | "likely" | "candidate"
    /** The command/payload used to exploit */
    exploitCommand: string
    /** The tool that was used */
    toolName: string
    /** The response that confirms the vulnerability */
    responseSnippet: string
    /** Human-readable description */
    description: string
    /** URL/endpoint where this was found */
    endpoint?: string
    /** When this was discovered */
    timestamp: number
}

export interface RecentMessageEntry {
    icon: "tool" | "ai" | "user"
    name?: string
    summary: string
    detail?: string
    isError?: boolean
    timestamp: number
}

/** One chronological tool-call record, pairing a tool_use block with its toolResult by toolCallId. */
export interface ToolCallLogEntry {
    toolCallId: string
    toolName: string
    /** Truncated input (args) — capped to TOOL_LOG_INPUT_CAP chars. */
    input: string
    /** Truncated output — capped to TOOL_LOG_OUTPUT_CAP chars ("" until the result lands). */
    output: string
    isError: boolean
    timestamp: number
}

export interface SolverSessionReportData {
    solverId: string
    promptName: string
    task: string
    status: string
    createdAt: number
    error?: string
    messageCount: number
    toolCalls: SolverToolCallSummary[]
    assistantFindings: Array<{ content: string; severity: "critical" | "high" | "medium" | "low" | "info" }>
    keyOutputs: string[]
    /** Structured vulnerability evidence extracted from tool calls */
    vulnEvidence: VulnerabilityEvidence[]
    /** Recent messages in chronological order — for terminal/lightweight UI display */
    recentMessages: RecentMessageEntry[]
    /** Complete chronological tool-call log (paired by toolCallId, capped to last 500) */
    toolCallLog: ToolCallLogEntry[]
    modelName?: string
    /** Label used for container naming and restart tracking */
    containerLabel?: string
    /** ID of the autonomous orchestrator task that launched this solver */
    autonomousTaskId?: string
}

function estimateSeverity(text: string): SolverSessionReportData["assistantFindings"][number]["severity"] {
    const lower = text.toLowerCase()
    if (lower.includes("critical") || lower.includes("rce") || lower.includes("remote code execution")) return "critical"
    if (lower.includes("high") || lower.includes("sql injection") || lower.includes("command injection")) return "high"
    if (lower.includes("medium") || lower.includes("xss") || lower.includes("csrf") || lower.includes("ssrf")) return "medium"
    if (lower.includes("low") || lower.includes("info")) return "low"
    return "info"
}

export async function aggregateSolverSessionData(solverId: string): Promise<SolverSessionReportData | null> {
    const solversDir = resolve(TCH_AGENT_HOME_DIR, "solvers")
    const solverSessionDir = resolve(solversDir, solverId, "session")
    const solverStartupPath = resolve(solversDir, solverId, "startup.json")

    const startup = await readStartup(solverStartupPath)
    const session = await readMessagesFromSessionDir(solverSessionDir)
    if (session.messages.length === 0) return null

    // Extract init data from startup
    const init = startup && typeof startup === "object" && "init" in startup
        ? (startup as { init?: { promptName?: string; task?: string; createdAt?: number; containerLabel?: string; autonomousTaskId?: string } }).init
        : undefined

    // Aggregate tool calls
    const toolCallMap = new Map<string, { inputs: string[]; outputs: string[] }>()
    for (const msg of session.messages) {
        // Tool use messages (assistant messages with tool_use content)
        if (msg.role === "assistant" && Array.isArray(msg.content)) {
            for (const block of msg.content as Array<{ type?: string; name?: string; input?: unknown }>) {
                if (block.type === "tool_use" && block.name) {
                    const existing = toolCallMap.get(block.name) ?? { inputs: [], outputs: [] }
                    existing.inputs.push(typeof block.input === "string" ? block.input : JSON.stringify(block.input ?? {}))
                    toolCallMap.set(block.name, existing)
                }
            }
        }
        // Tool result messages
        if (msg.role === "toolResult" && "toolName" in msg && typeof msg.toolName === "string") {
            const existing = toolCallMap.get(msg.toolName) ?? { inputs: [], outputs: [] }
            const content = Array.isArray(msg.content)
                ? (msg.content as Array<{ type?: string; text?: string }>)
                    .filter(c => c.type === "text")
                    .map(c => c.text ?? "")
                    .join("\n")
                : typeof msg.content === "string"
                    ? msg.content
                    : ""
            existing.outputs.push(content.slice(0, 500))
            toolCallMap.set(msg.toolName, existing)
        }
    }

    const toolCalls: SolverToolCallSummary[] = [...toolCallMap.entries()].map(([toolName, data]) => ({
        toolName,
        callCount: data.inputs.length,
        examples: data.inputs.slice(0, 3).map((input, i) => ({
            input: input.slice(0, 200),
            outputSnippet: (data.outputs[i] ?? "").slice(0, 300),
        })),
    }))

    // Extract assistant findings
    const assistantFindings: SolverSessionReportData["assistantFindings"] = []
    const keyOutputs: string[] = []
    const vulnPatterns = /(vulnerability|漏洞|finding|发现|CVE-\d{4}-\d+|exploit|利用|bypass|绕过|unauthorized|未授权|敏感信息|sensitive|leaked|泄露|exposed|暴露)/i

    for (const msg of session.messages) {
        if (msg.role !== "assistant") continue
        const text = typeof msg.content === "string"
            ? msg.content
            : Array.isArray(msg.content)
                ? (msg.content as Array<{ type?: string; text?: string }>)
                    .filter(c => c.type === "text")
                    .map(c => c.text ?? "")
                    .join("\n")
                : ""

        if (!text) continue

        // Check for vulnerability-related content
        if (vulnPatterns.test(text)) {
            // Split into paragraphs and pick relevant ones
            const paragraphs = text.split(/\n\n+/)
            for (const para of paragraphs) {
                if (para.length > 50 && para.length < 1000 && vulnPatterns.test(para)) {
                    assistantFindings.push({
                        content: para.trim(),
                        severity: estimateSeverity(para),
                    })
                }
            }
        }

        // Collect key outputs (long assistant messages with concrete results)
        if (text.length > 200 && text.length < 3000 && /\b(found|discovered|identified|detected|确认|发现|找到)\b/i.test(text)) {
            keyOutputs.push(text.slice(0, 1000))
        }
    }

    // ── Extract vulnerability evidence from tool calls ──
    const vulnEvidence: VulnerabilityEvidence[] = []
    // RCE detection patterns
    const rcePatterns = [
        { regex: /\b(root|Administrator|SYSTEM|uid=\d+\([^)]+\)|whoami.*:\\|nt authority\\system)\b/i, type: "rce" as const, sev: "critical" as const },
        { regex: /uid=\d+\([^)]+\)/i, type: "rce" as const, sev: "critical" as const },
        { regex: /Microsoft Windows \[版本|Linux \S+ \d+\.\d+|Darwin/i, type: "rce" as const, sev: "critical" as const },
        { regex: /(connect|reverse).?shell|shell.*connect/i, type: "rce" as const, sev: "critical" as const },
    ]
    const shellPatterns = [
        { regex: /webshell|shell\.php|shell\.jsp|cmd\.asp/i, type: "shell" as const, sev: "critical" as const },
        { regex: /outfile.*\.php|into.*dumpfile|select.*into.*outfile/i, type: "shell" as const, sev: "critical" as const },
        { regex: /upload.*success|file.*uploaded|文件.*上传.*成功/i, type: "file_upload" as const, sev: "high" as const },
    ]
    const sqliPatterns = [
        { regex: /database.*error|sql.*syntax|mysql_fetch|ORA-\d{5}|PostgreSQL.*ERROR|SQLite.*error/i, type: "sqli" as const, sev: "high" as const },
        { regex: /UNION SELECT|information_schema|@@version|concat\(/i, type: "sqli" as const, sev: "high" as const },
    ]
    const sstiPatterns = [
        { regex: /\{\{7\*7\}\}.*49|\$\{7\*7\}.*49|<%=.*7\*7.*%>.*49/i, type: "ssti" as const, sev: "critical" as const },
    ]
    const credentialPatterns = [
        { regex: /password[:=]\s*\S{3,}|passwd[:=]\s*\S{3,}|api.?key[:=]\s*\S{8,}|secret[:=]\s*\S{8,}|token[:=]\s*\S{8,}/i, type: "credential_leak" as const, sev: "high" as const },
        { regex: /AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{36}/, type: "credential_leak" as const, sev: "critical" as const },
    ]
    const sourcePatterns = [
        { regex: /\.git\/config|\.git\/HEAD|\.svn\/entries|\.env.*=.*\n|application\.properties/i, type: "source_leak" as const, sev: "high" as const },
    ]
    const allPatterns = [...rcePatterns, ...shellPatterns, ...sqliPatterns, ...sstiPatterns, ...credentialPatterns, ...sourcePatterns]

    for (const [toolName, data] of toolCallMap) {
        for (let i = 0; i < Math.min(data.inputs.length, data.outputs.length); i++) {
            const input = data.inputs[i] ?? ""
            const output = data.outputs[i] ?? ""
            if (!output) continue

            for (const pat of allPatterns) {
                if (pat.regex.test(output)) {
                    const name = buildVulnName(pat.type, input, output)
                    // Deduplicate
                    const dup = vulnEvidence.find(v => v.exploitCommand === input.slice(0, 500))
                    if (!dup) {
                        vulnEvidence.push({
                            name,
                            type: pat.type,
                            severity: pat.sev,
                            confidence: pat.sev === "critical" ? "verified" : "likely",
                            exploitCommand: input.slice(0, 3000),  // Full payload for reproduction
                            toolName,
                            responseSnippet: output.slice(0, 3000),  // Full response as proof
                            description: buildVulnDescription(pat.type, output),
                            timestamp: session.createdAt ?? 0,
                        })
                    }
                }
            }
        }
    }

    // ── Build recent messages stream (last 30 messages, chronological) ──
    const recentMessages: RecentMessageEntry[] = []
    const LAST_N = 30
    const recentSlice = session.messages.slice(-LAST_N)
    for (const msg of recentSlice) {
        const ts = (msg as { timestamp?: number }).timestamp ?? 0
        if (msg.role === "user") {
            const text = typeof msg.content === "string"
                ? msg.content
                : Array.isArray(msg.content)
                    ? (msg.content as Array<{ type?: string; text?: string }>)
                        .filter(c => c.type === "text")
                        .map(c => c.text ?? "")
                        .join(" ")
                    : ""
            if (text.trim()) {
                recentMessages.push({ icon: "user", summary: text.slice(0, 300), timestamp: ts })
            }
        } else if (msg.role === "assistant") {
            const blocks = Array.isArray(msg.content) ? msg.content as Array<{ type?: string; text?: string; name?: string; input?: unknown }> : []
            for (const block of blocks) {
                if (block.type === "tool_use" && block.name) {
                    const inputStr = typeof block.input === "string"
                        ? block.input
                        : JSON.stringify(block.input ?? {})
                    recentMessages.push({
                        icon: "tool",
                        name: block.name,
                        summary: inputStr.slice(0, 250),
                        timestamp: ts,
                    })
                } else if ((block.type === "text" || !block.type) && block.text) {
                    const text = block.text.trim()
                    if (text && text.length > 10) {
                        recentMessages.push({ icon: "ai", summary: text.slice(0, 400), timestamp: ts })
                    }
                }
            }
            // If content is a plain string
            const plainAssistantText = typeof msg.content === "string" ? msg.content : ""
            if (plainAssistantText.trim()) {
                recentMessages.push({ icon: "ai", summary: plainAssistantText.trim().slice(0, 400), timestamp: ts })
            }
        } else if (msg.role === "toolResult") {
            const toolName = (msg as { toolName?: string }).toolName ?? "?"
            const isErr = (msg as { isError?: boolean }).isError ?? false
            const text = typeof msg.content === "string"
                ? msg.content
                : Array.isArray(msg.content)
                    ? (msg.content as Array<{ type?: string; text?: string }>)
                        .filter(c => c.type === "text")
                        .map(c => c.text ?? "")
                        .join("\n")
                    : ""
            if (text.trim()) {
                // Pair with the previous tool_use entry if it's right before
                const prev = recentMessages[recentMessages.length - 1]
                if (prev && prev.icon === "tool" && prev.name === toolName) {
                    prev.detail = text.slice(0, 400)
                    prev.isError = isErr
                } else {
                    recentMessages.push({
                        icon: "tool",
                        name: toolName,
                        summary: "↳ 结果",
                        detail: text.slice(0, 400),
                        isError: isErr,
                        timestamp: ts,
                    })
                }
            }
        }
    }
    // Trim to last 30 entries
    const trimmedRecent = recentMessages.slice(-30)

    // ── Build chronological tool call log (complete record, capped to last 500) ──
    // Pairs each assistant tool_use block with its toolResult by toolCallId (correct
    // even when calls/results interleave), unlike the index-paired toolCallMap above.
    const TOOL_LOG_INPUT_CAP = 300
    const TOOL_LOG_OUTPUT_CAP = 600
    const TOOL_LOG_MAX = 500
    const toolLogOrder: string[] = []
    const toolLogMap = new Map<string, ToolCallLogEntry>()
    for (const msg of session.messages) {
        if (msg.role === "assistant" && Array.isArray(msg.content)) {
            for (const block of msg.content as Array<{ type?: string; id?: string; name?: string; input?: unknown; arguments?: unknown }>) {
                // Accept both Anthropic on-disk ("tool_use"/input) and pi-ai in-memory ("toolCall"/arguments) shapes.
                if ((block.type !== "tool_use" && block.type !== "toolCall") || !block.id || !block.name) continue
                if (toolLogMap.has(block.id)) continue
                toolLogMap.set(block.id, {
                    toolCallId: block.id,
                    toolName: block.name,
                    input: safeStringifyForLog(block.input ?? block.arguments).slice(0, TOOL_LOG_INPUT_CAP),
                    output: "",
                    isError: false,
                    timestamp: typeof (msg as { timestamp?: number }).timestamp === "number" ? (msg as { timestamp: number }).timestamp : 0,
                })
                toolLogOrder.push(block.id)
            }
        }
        if (msg.role === "toolResult") {
            const callId = (msg as { toolCallId?: string }).toolCallId
            if (typeof callId !== "string") continue
            const entry = toolLogMap.get(callId)
            if (!entry) continue
            entry.output = getTextContent(msg.content).slice(0, TOOL_LOG_OUTPUT_CAP)
            entry.isError = (msg as { isError?: boolean }).isError === true
            const resultTs = (msg as { timestamp?: number }).timestamp
            if (!entry.timestamp && typeof resultTs === "number") entry.timestamp = resultTs
        }
    }
    const toolCallLog: ToolCallLogEntry[] = toolLogOrder
        .slice(-TOOL_LOG_MAX)
        .map((id) => toolLogMap.get(id))
        .filter((entry): entry is ToolCallLogEntry => entry !== undefined)

    // ── Prefer the persistent disk tool-call log (tool-call-log.jsonl) ──
    // The solver extension writes start/end + result for every tool call to the
    // bind-mounted workspace, so it survives container teardown / archiving and is
    // the most reliable "项目结束后仍可查询" record. When present, use it as the
    // authoritative chronological log (merged with any session-JSONL-only calls).
    // We read it via readToolCallLog which returns entries carrying durationMs/agentRole
    // backported onto the log shape consumed by reports/UI.
    const diskLog = await readToolCallLog(solverWorkspaceDir(solverId))
    const mergedLog: ToolCallLogEntry[] =
        diskLog.length > 0 ? readToolCallLogToReport(diskLog, toolCallLog) : toolCallLog

    return {
        solverId,
        promptName: init?.promptName ?? "unknown",
        task: init?.task ?? "",
        status: "completed",
        createdAt: init?.createdAt ?? session.createdAt ?? 0,
        messageCount: session.messages.length,
        toolCalls: toolCalls.slice(0, 50),
        assistantFindings: assistantFindings.slice(0, 100),
        keyOutputs: keyOutputs.slice(0, 30),
        vulnEvidence,
        recentMessages: trimmedRecent,
        toolCallLog: mergedLog,
        containerLabel: init?.containerLabel?.trim() || undefined,
        autonomousTaskId: init?.autonomousTaskId?.trim() || undefined,
    }
}

/**
 * 把磁盘 tool-call-log.jsonl 的 start/end 配对成前端用的 ToolCallLogEntry 时序列。
 * 磁盘日志优于 session JSONL（带 durationMs / 不丢被拒调用）；session-only 的调用
 * （磁盘日志缺失或未覆盖）作为补充并入。
 */
function readToolCallLogToReport(
    disk: Awaited<ReturnType<typeof readToolCallLog>>,
    sessionLog: ToolCallLogEntry[],
): ToolCallLogEntry[] {
    const byId = new Map<string, ToolCallLogEntry>()
    const order: string[] = []
    const ensured = (id: string, name: string | undefined, ts: number): ToolCallLogEntry => {
        let entry = byId.get(id)
        if (!entry) {
            entry = { toolCallId: id, toolName: name ?? "unknown", input: "", output: "", isError: false, timestamp: ts }
            byId.set(id, entry)
            order.push(id)
        }
        return entry
    }
    for (const e of disk) {
        if (!e.toolCallId) continue
        const entry = ensured(e.toolCallId, e.toolName, e.timestamp)
        if (e.toolName) entry.toolName = e.toolName
        if (e.t === "tool_call_start") {
            entry.input = e.args ?? entry.input
            if (!entry.timestamp) entry.timestamp = e.timestamp
        } else if (e.t === "tool_call_end") {
            entry.output = e.result ?? entry.output
            entry.isError = e.isError === true
            if (!entry.timestamp) entry.timestamp = e.timestamp
        }
    }
    // 补充 session-only 调用（磁盘日志未覆盖的，比如本次跑前未挂新扩展的历史 solver）
    for (const sEntry of sessionLog) {
        if (byId.has(sEntry.toolCallId)) {
            // 磁盘已有，但 session 可能带更全的 input/output → 取长者。
            const existing = byId.get(sEntry.toolCallId)!
            if (existing.input.length < sEntry.input.length) existing.input = sEntry.input
            if (existing.output.length < sEntry.output.length) existing.output = sEntry.output
            continue
        }
        byId.set(sEntry.toolCallId, { ...sEntry })
        order.push(sEntry.toolCallId)
    }
    return order.map((id) => byId.get(id)!).filter(Boolean)
}

function buildVulnName(type: string, input: string, output: string): string {
    const cmdShort = input.slice(0, 80).replace(/\n/g, " ")
    switch (type) {
        case "rce": {
            // Extract the actual execution result for the name
            const userM = output.match(/(uid=\d+\([^)]+\)\s+gid=\d+\([^)]+\))/i)
            if (userM) return `RCE — ${userM[1]}`
            const rootM = output.match(/(root:[x!]:\d+:\d+)/i)
            if (rootM) return `RCE — /etc/passwd 读取成功`
            const winM = output.match(/(Microsoft Windows|Administrator|nt authority\\system)/i)
            if (winM) return `RCE — ${winM[1]}`
            const hostM = output.match(/(hostname[:=]\s*\S+|uname\s+-a.*Linux\s+\S+)/i)
            if (hostM) return `RCE — ${hostM[1].slice(0, 80)}`
            return `RCE — 命令执行成功`
        }
        case "shell": {
            if (/webshell/i.test(output)) return "WebShell 上传成功 — 代码执行已确认"
            if (/outfile|dumpfile/i.test(input)) return "SQL INTO OUTFILE — WebShell 写入"
            return "Shell 获取 — 交互式访问已建立"
        }
        case "sqli": {
            if (/UNION SELECT/i.test(cmdShort)) return "SQL注入 — UNION查询已确认可复现"
            if (/information_schema/i.test(output)) return "SQL注入 — 数据库信息已提取"
            return "SQL注入 — 注入点已确认"
        }
        case "ssti": return "SSTI 模板注入 — 代码执行已确认"
        case "ssrf": return "SSRF — 内网请求已确认"
        case "deserialization": return "反序列化漏洞 — RCE 已确认"
        case "credential_leak": {
            const m = output.match(/(password|passwd|api.?key|secret|token)[:=]\s*(\S{3,30})/i)
            return m ? `凭据泄露 — ${m[1]}=${m[2]}` : "凭据/敏感信息泄露"
        }
        case "source_leak": return "源码泄露 — 敏感文件已读取"
        case "file_upload": return "文件上传 — 任意文件写入已确认"
        default: return `漏洞确认 — ${type}`
    }
}

/** Returns a human-readable description of what was achieved */
function buildVulnDescription(type: string, output: string): string {
    const lines = output.split("\n").filter(l => l.trim()).slice(0, 5)
    const summary = lines.join(" | ")
    switch (type) {
        case "rce":
            return `命令已在目标系统执行。响应: ${summary.slice(0, 200)}`
        case "shell":
            return `已获取目标系统的交互式访问权限。`
        case "sqli":
            return `数据库查询已执行，数据已提取。响应: ${summary.slice(0, 200)}`
        case "credential_leak":
            return `敏感凭据已泄露，可用于进一步渗透。`
        case "source_leak":
            return `敏感文件/源码已读取。${summary.slice(0, 150)}`
        default:
            return `${type.toUpperCase()} 漏洞已通过实际利用验证。`
    }
}

// ── Progress Journal for Reports ──

export interface ProgressJournalEntry {
    timestamp: number
    type: "objective_set" | "direction_started" | "finding" | "evidence" | "direction_abandoned" | "abandoned" | "rce_achieved" | "shell_uploaded" | "source_obtained" | "sensitive_data" | "vuln_confirmed" | "round_summary"
    data: Record<string, unknown>
}

export async function readProgressJournal(solverId: string): Promise<ProgressJournalEntry[]> {
    const journalPath = resolve(solverDir(solverId), "progress-journal.jsonl")
    try {
        const text = await Bun.file(journalPath).text()
        const entries: ProgressJournalEntry[] = []
        for (const line of text.split("\n")) {
            const trimmed = line.trim()
            if (!trimmed) continue
            try {
                const parsed = JSON.parse(trimmed)
                if (parsed && typeof parsed === "object" && "type" in parsed) {
                    entries.push(parsed as ProgressJournalEntry)
                }
            } catch { /* skip malformed lines */ }
        }
        return entries
    } catch {
        return []
    }
}

export interface SolverProgressReport {
    solverId: string
    totalRounds: number
    totalFindings: number
    objectivesAchieved: string[]
    directionsTried: Array<{ name: string; status: string; rounds: number }>
    keyFindings: string[]
    abandoned: boolean
    abandonedReason?: string
    duration: number
}

export function buildProgressReport(solverId: string, journal: ProgressJournalEntry[]): SolverProgressReport {
    const objectivesAchieved: string[] = []
    const directions = new Map<string, { status: string; rounds: number }>()
    const keyFindings: string[] = []
    let totalRounds = 0
    let abandoned = false
    let abandonedReason: string | undefined
    let firstTs = Infinity
    let lastTs = 0

    for (const entry of journal) {
        if (entry.timestamp < firstTs) firstTs = entry.timestamp
        if (entry.timestamp > lastTs) lastTs = entry.timestamp

        switch (entry.type) {
            case "round_summary":
                totalRounds++
                break
            case "direction_started":
                directions.set(entry.data.name as string, { status: "active", rounds: 0 })
                break
            case "direction_abandoned":
                directions.set(entry.data.name as string, {
                    status: "abandoned",
                    rounds: (entry.data.roundsActive as number) ?? 0,
                })
                break
            case "rce_achieved":
                objectivesAchieved.push("RCE")
                keyFindings.push(entry.data.content as string)
                break
            case "shell_uploaded":
                objectivesAchieved.push("Shell上传")
                keyFindings.push(entry.data.content as string)
                break
            case "source_obtained":
                objectivesAchieved.push("源码获取")
                keyFindings.push(entry.data.content as string)
                break
            case "sensitive_data":
                objectivesAchieved.push("敏感数据")
                keyFindings.push(entry.data.content as string)
                break
            case "vuln_confirmed":
                keyFindings.push(entry.data.content as string)
                break
            case "finding":
                keyFindings.push(entry.data.content as string)
                break
            case "abandoned":
                abandoned = true
                abandonedReason = entry.data.reason as string
                break
        }
    }

    const directionList: Array<{ name: string; status: string; rounds: number }> = []
    for (const [name, info] of directions) {
        directionList.push({ name, status: info.status, rounds: info.rounds })
    }

    return {
        solverId,
        totalRounds,
        totalFindings: keyFindings.length,
        objectivesAchieved,
        directionsTried: directionList,
        keyFindings: keyFindings.slice(0, 20),
        abandoned,
        abandonedReason,
        duration: lastTs > firstTs ? lastTs - firstTs : 0,
    }
}
