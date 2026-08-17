import { join } from "path"
import { defineTool } from "@mariozechner/pi-coding-agent"
import type { Static } from "@sinclair/typebox"
import { Type } from "@sinclair/typebox"

// document_finding_code — code-audit 专属成果落盘工具。
//
// 与 document_finding 的区别：document_finding 绑定了 pentest 子 agent 循环的前置校验
// （source_artifact 必须落在 sub-agents/ 下、hypothesis 必须已过 ingest），代码审计场景
// 没有这些概念，直接调用会抛错。这里提供一个 schema 与 HTTP 层 CodeAuditFinding 对齐的
// 轻量版：无 source_artifact / hypothesis 前置，组织上独立，不触碰 pentest 链路。
//
// 落盘：findings.ndjson（追加）+ findings.md（去重重建），与 pentest-workspace 同路径。
// 修 document-finding.ts 会污染 C1 成果同步 → 新建本工具，绝不改源文件。

const DocumentFindingCodeParams = Type.Object({
    category: Type.String({ description: "漏洞类，如 sqli / xss / ssrf / cmd-injection" }),
    severity: Type.Enum({ critical: "critical", high: "high", medium: "medium", low: "low", info: "info" }),
    cwe: Type.Optional(Type.String({ description: "CWE id，如 CWE-89" })),
    file: Type.String({ description: "相对当前工作区的文件路径，如 src/auth/login.ts" }),
    line: Type.Integer({ description: "缺陷所在行号（1-based）" }),
    source: Type.String({ description: "证据片段，格式 <file>:<line>: <该行内容>。反幻觉铁律：无此字段的 finding 无效" }),
    description: Type.String({ description: "缺陷一句话描述" }),
    verdict: Type.Enum({ confirmed: "confirmed", rejected: "rejected", plausible: "plausible" }, { description: "verify 结果" }),
    confidence: Type.Optional(Type.Enum({ rule: "rule", taint: "taint", llm: "llm" }, { description: "证据来源", default: "llm" })),
    remediation: Type.Optional(Type.String({ description: "修复建议（描述方向，不改代码）" })),
    taint_path: Type.Optional(Type.Array(Type.String(), { description: "source 行 → sink 行的关键中间节点" })),
    notes: Type.Optional(Type.String({ description: "补充说明" })),
})

export type DocumentFindingCodeInput = Static<typeof DocumentFindingCodeParams>

interface FindingRecord {
    kind: string
    category: string
    severity: "critical" | "high" | "medium" | "low" | "info"
    cwe?: string
    file: string
    line: number
    source: string
    description: string
    verdict: "confirmed" | "rejected" | "plausible"
    confidence: "rule" | "taint" | "llm"
    remediation?: string
    taint_path?: string[]
    notes?: string
    timestamp: string
}

function dedupKey(record: Pick<FindingRecord, "file" | "line" | "category">): string {
    return `${record.file}\n${record.line}\n${record.category}`
}

function renderFinding(record: FindingRecord): string {
    return `## ${record.severity.toUpperCase()}: ${record.category} — ${record.file}:${record.line}

- **场景**: ${record.description}
- **source**: ${record.source}
- **verdict**: ${record.verdict} (${record.confidence})
- **cwe**: ${record.cwe ?? "—"}
- **taint_path**: ${(record.taint_path ?? []).join(" → ") || "—"}
- **remediation**: ${record.remediation ?? "—"}
- **notes**: ${record.notes ?? "—"}
- **timestamp**: ${record.timestamp}
`
}

function renderFindingsMarkdown(records: FindingRecord[]): string {
    if (records.length === 0) {
        return "# 代码审计发现 (Code Audit)\n\n<!-- 由 document_finding_code 工具追加 -->\n"
    }
    return `# 代码审计发现 (Code Audit)

<!-- 由 document_finding_code 工具追加 -->

${records.map((record) => renderFinding(record)).join("\n")}
`
}

function parseNdjson(content: string): FindingRecord[] {
    return content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
            try {
                return JSON.parse(line) as FindingRecord
            } catch {
                return
            }
        })
        .filter((record): record is FindingRecord => Boolean(record))
}

export const documentFindingCodeTool = defineTool({
    name: "document_finding_code",
    label: "Document Finding (Code Audit)",
    description: "Record a code-audit finding into findings.ndjson and rebuild findings.md in the current workspace. Requires a source evidence field (file:line) for every finding — no source, no finding.",
    promptSnippet: "document_finding_code: record a code vulnerability finding with file:line source evidence",
    parameters: DocumentFindingCodeParams,
    async execute(_toolCallId, params: DocumentFindingCodeInput, _signal, _onUpdate, ctx) {
        const findingsNdjsonFile = Bun.file(join(ctx.cwd, "findings.ndjson"))
        const existingContent = await findingsNdjsonFile.text().catch(() => "")
        const records = parseNdjson(existingContent)
        const index = new Map<string, FindingRecord>(records.map((record) => [dedupKey(record), record]))

        const record: FindingRecord = {
            ...params,
            taint_path: params.taint_path ?? [],
            timestamp: new Date().toISOString(),
        }

        index.set(dedupKey(record), record)

        // findings.md 重建：去掉旧的 document_finding_code 渲染段，改用统一渲染。
        // 注意：document_finding（pentest）也会写 findings.md，两者同文件。
        // 这里若要与 pentest 的 findings.md 共存会有冲突。为避免污染，code-audit 用独立文件名。
        await Bun.write(findingsNdjsonFile, `${existingContent}${JSON.stringify(record)}\n`)

        const mdPath = join(ctx.cwd, "findings-code.md")
        await Bun.write(mdPath, renderFindingsMarkdown([...index.values()]))

        return {
            content: [{ type: "text", text: `已记录 code 审计 finding: ${record.category} at ${record.file}:${record.line} (${record.verdict})` }],
            details: {
                category: record.category,
                severity: record.severity,
                file: record.file,
                line: record.line,
                verdict: record.verdict,
                findings_ndjson_path: "findings.ndjson",
                findings_md_path: "findings-code.md",
            },
        }
    },
})