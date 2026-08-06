import { defineTool } from "@mariozechner/pi-coding-agent"
import type { Static } from "@sinclair/typebox"
import { Type } from "@sinclair/typebox"
import { requestHostBridge } from "../../challenge/host-bridge-client"

// ── SRC 漏洞上报工具 ──
//
// 企业 SRC 模式下，Solver 在"点到即止"验证一个漏洞后，调用本工具把结构化
// 漏洞信息上报到宿主。宿主侧 handler（ui-pentest/server.ts 注册）会：
//   1. 用 BoundaryChecker 校验目标/操作是否在企业边界内
//   2. 落盘到该公司的 vulnerabilities 目录
//   3. 更新对应任务 findingsCount
//
// 本工具只负责把数据通过 host-bridge 发出去，不做任何边界判定 —— 判定在宿主。
// 这样即使在容器内被绕过，宿主仍是唯一可信的落盘入口。

const Severity = Type.Union([
    Type.Literal("critical"),
    Type.Literal("high"),
    Type.Literal("medium"),
    Type.Literal("low"),
    Type.Literal("info"),
])

const SRCSubmitVulnerabilityParams = Type.Object({
    type: Type.String({
        description: "漏洞类型，需与企业 SRC 收录标准对齐，如 SQL注入 / XSS跨站脚本 / 越权访问 / 命令执行/RCE 等",
    }),
    target: Type.String({ description: "受影响的目标域名/主机/IP" }),
    endpoint: Type.Optional(Type.String({ description: "受影响的端点或 URL 路径，如 /api/login" })),
    description: Type.String({ description: "漏洞描述：成因、影响范围" }),
    severity: Severity,
    poc: Type.String({
        description: "点到即止的安全 PoC，仅证明危害存在，不含深度利用",
    }),
    request: Type.Optional(Type.String({ description: "完整复现请求包（HTTP raw）" })),
    response: Type.Optional(Type.String({ description: "关键响应片段，用于证明危害" })),
    harm_proof: Type.String({
        description: "危害证明：一句话说明点到即止的验证结果，如「响应延迟 3 秒，确认时间盲注；未读取/修改/删除数据」",
    }),
    recommendation: Type.String({ description: "修复建议" }),
    accepted_match: Type.Optional(
        Type.String({
            description: "该漏洞匹配企业 SRC 收录标准中的哪一条（类型名或条款），便于宿主审核",
        }),
    ),
})

type SRCSubmitVulnerabilityInput = Static<typeof SRCSubmitVulnerabilityParams>

export const srcSubmitVulnerabilityTool = defineTool({
    name: "src_submit_vulnerability",
    label: "SRC Submit Vulnerability",
    description:
        "企业 SRC 模式：上报一个已「点到即止」验证的漏洞到宿主，宿主在企业边界内做合规校验并落盘。只上报匹配企业收录标准的漏洞；不在收录范围的仅做简要备注，不调用本工具。",
    promptSnippet:
        "src_submit_vulnerability: 上报一个已验证的 SRC 漏洞（含 PoC/请求/响应/危害证明/修复建议），由宿主校验边界后落盘",
    parameters: SRCSubmitVulnerabilityParams,
    async execute(_toolCallId, params: SRCSubmitVulnerabilityInput) {
        const payload = {
            type: params.type.trim(),
            target: params.target.trim(),
            endpoint: params.endpoint?.trim() || undefined,
            description: params.description.trim(),
            severity: params.severity,
            poc: params.poc.trim(),
            request: params.request?.trim() || undefined,
            response: params.response?.trim() || undefined,
            harmProof: params.harm_proof.trim(),
            recommendation: params.recommendation.trim(),
            acceptedMatch: params.accepted_match?.trim() || undefined,
        }
        if (!payload.type || !payload.target) {
            return {
                content: [{ type: "text", text: "上报失败：type 和 target 必填" }],
                details: { ok: false, error: "type and target are required" },
            }
        }

        const details = await requestHostBridge<{
            ok: boolean
            vulnerability?: Record<string, unknown>
            error?: string
            rejected?: boolean
        }>("src_submit_vulnerability", payload)

        if (details.ok && details.vulnerability) {
            const id = String(details.vulnerability.id ?? "")
            return {
                content: [
                    {
                        type: "text",
                        text: `✅ 漏洞已上报并通过边界校验，ID: ${id}\n类型: ${payload.type} | 等级: ${payload.severity} | 目标: ${payload.target}`,
                    },
                ],
                details,
            }
        }
        if (details.rejected) {
            return {
                content: [
                    {
                        type: "text",
                        text: `⚠ 漏洞上报被宿主拒绝（未通过企业边界校验）：${details.error ?? "目标或操作不在授权范围内"}`,
                    },
                ],
                details,
            }
        }
        return {
            content: [{ type: "text", text: `漏洞上报失败：${details.error ?? "未知错误"}` }],
            details,
        }
    },
})

// ── SRC 边界查询工具 ──
//
// 让 Solver 在启动后能主动拉取当前企业的边界配置（允许域名、禁止测试类型、
// 收录漏洞类型、硬约束等），用于在挖掘过程中自检，避免越界。
// 返回的是压缩后的边界摘要，足够 Solver 决策即可。

const SRCGetBoundaryParams = Type.Object({})
type SRCGetBoundaryInput = Static<typeof SRCGetBoundaryParams>

export const srcGetBoundaryTool = defineTool({
    name: "src_get_boundary",
    label: "SRC Get Boundary",
    description:
        "企业 SRC 模式：拉取当前任务所属企业的挖掘边界配置（允许域名、禁止测试类型、收录漏洞类型、硬约束、测试时间窗口），用于挖掘过程中自检避免越界。",
    promptSnippet: "src_get_boundary: 拉取当前企业 SRC 边界约束（允许域、收录类型、硬约束、时间窗口）",
    parameters: SRCGetBoundaryParams,
    async execute(_toolCallId, _params: SRCGetBoundaryInput) {
        const details = await requestHostBridge<{
            name?: string
            allowedDomains?: string[]
            forbiddenDomains?: string[]
            forbiddenTestTypes?: string[]
            acceptedVulnTypes?: string[]
            maxDepth?: string
            testTimeWindows?: { start: string; end: string }
            hardConstraints?: Record<string, unknown>
            error?: string
        }>("src_get_boundary", {})

        if (details.error) {
            return { content: [{ type: "text", text: `边界查询失败：${details.error}` }], details }
        }

        const accepted = details.acceptedVulnTypes ?? []
        const allowed = details.allowedDomains ?? []
        const forbidden = details.forbiddenTestTypes ?? []
        const hc = details.hardConstraints ?? {}
        const tw = details.testTimeWindows
        const lines: string[] = [`## 企业 SRC 边界 — ${details.name ?? "(unknown)"}`]
        if (allowed.length > 0) lines.push(`- 允许测试域: ${allowed.join(", ")}`)
        else lines.push("- 允许测试域: 未限制（仍需遵守收录标准）")
        if ((details.forbiddenDomains ?? []).length > 0) lines.push(`- 禁止测试域: ${(details.forbiddenDomains ?? []).join(", ")}`)
        if (accepted.length > 0) lines.push(`- 收录漏洞类型: ${accepted.join(", ")}`)
        else lines.push("- 收录漏洞类型: 通用策略")
        if (forbidden.length > 0) lines.push(`- 禁止测试类型: ${forbidden.join(", ")}`)
        if (tw) lines.push(`- 测试时间窗口: ${tw.start}—${tw.end}`)
        lines.push(`- 测试深度: ${details.maxDepth ?? "medium"}`)
        lines.push(`- 写文件: ${hc.noWriteFile ? "禁止" : "允许"} | 修改数据: ${hc.noModifyData ? "禁止" : "允许"} | 删除数据: ${hc.noDeleteData ? "禁止" : "允许"}`)
        lines.push(`- 提权: ${hc.noPrivilegeEscalation ? "禁止" : "允许"} | 持久化: ${hc.noPersistence ? "禁止" : "允许"} | 请求上限: ${String(hc.maxRequestsPerMinute ?? "?")}/min`)
        lines.push("")
        lines.push("核心原则：点到即止，只证明危害存在，不进行深度利用。目标/操作不在上述范围时立即停止。")

        return { content: [{ type: "text", text: lines.join("\n") }], details }
    },
})

export const srcTools = [srcSubmitVulnerabilityTool, srcGetBoundaryTool]

export const srcToolNames = new Set(srcTools.map((tool) => tool.name))
