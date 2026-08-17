import { createAgentSession, SessionManager } from "@mariozechner/pi-coding-agent"
import type { AgentSession, CreateAgentSessionOptions, ExtensionFactory } from "@mariozechner/pi-coding-agent"
import { mkdir } from "node:fs/promises"
import { ConfigManager } from "../config/index"
import type { PromptFile } from "../config/prompts/index"
import type { SolverInitPayload } from "./rpc/rpc-types"
import { solverDir, solverSessionDir, solverWorkspaceDir } from "../runtime/types"
import { challengeObserverExtension } from "./extension/challenge-observer/index"
import { pentestCompactionExtension } from "./extension/pentest-compaction"
import { scopeGuardExtension } from "./extension/scope-guard"
import type { ScopeGuardMode } from "./extension/scope-guard"
import { accountGuardExtension } from "./extension/account-guard"
import { approvalGateExtension } from "./extension/approval-gate"
import { largeToolResultExtension } from "./extension/large-tool-result"
import { toolCallLogExtension } from "./extension/tool-log"
import { readRunPolicy } from "../config/tools/pentest-workspace"

export interface SolverSession {
    session: AgentSession
    sessionDir: string
    workspaceDir: string
}

export interface SubagentSession {
    session: AgentSession
    baseDir: string
    sessionDir: string
    workspaceDir: string
}

export type SolverStartupDebugValue = string | number | boolean | null | undefined | SolverStartupDebugValue[] | { [key: string]: SolverStartupDebugValue }

export interface SolverStartupSnapshot {
    createdAt: number
    init: SolverInitPayload
    prompt: PromptFile
    paths: { solverDir: string; sessionDir: string; workspaceDir: string }
    sessionOptions: SolverStartupDebugValue
}

export interface SubagentStartupSnapshot {
    createdAt: number
    init: { promptName: string; task: string; parentToolCallId?: string; step?: number }
    prompt: PromptFile
    paths: { subagentDir: string; sessionDir: string; workspaceDir: string }
    sessionOptions: SolverStartupDebugValue
}

function readInjectedPath(name: string): string | undefined {
    const value = process.env[name]?.trim()
    return value ? value : undefined
}

export function buildSolverStartupSnapshot(
    init: SolverInitPayload,
    prompt: PromptFile,
    sessionOpts: CreateAgentSessionOptions,
    paths: { solverDir: string; sessionDir: string; workspaceDir: string },
): SolverStartupSnapshot {
    return {
        createdAt: Date.now(),
        init,
        prompt,
        paths,
        sessionOptions: sanitizeForDebug(sessionOpts),
    }
}

export function buildSubagentStartupSnapshot(
    promptName: string,
    task: string,
    parentToolCallId: string | undefined,
    step: number | undefined,
    prompt: PromptFile,
    sessionOpts: CreateAgentSessionOptions,
    paths: { subagentDir: string; sessionDir: string; workspaceDir: string },
): SubagentStartupSnapshot {
    return {
        createdAt: Date.now(),
        init: { promptName, task, parentToolCallId, step },
        prompt,
        paths,
        sessionOptions: sanitizeForDebug(sessionOpts),
    }
}

function sanitizeForDebug(value: unknown, depth = 0): SolverStartupDebugValue {
    if (value == null) return value
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value
    if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`
    if (depth >= 4) return `[${value.constructor?.name || "Object"}]`

    if (Array.isArray(value)) {
        return value.map((item) => sanitizeForDebug(item, depth + 1))
    }

    if (typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
        if (entries.length === 0) return `[${value.constructor?.name || "Object"}]`

        return Object.fromEntries(entries.map(([key, item]) => [key, sanitizeForDebug(item, depth + 1)]))
    }

    return String(value)
}

/**
 * Create an AgentSession configured for a solver.
 * Resolves prompt config, prepares directories, returns the session.
 * Caller is responsible for sending prompts and disposing.
 */
export async function createSolverSession(init: SolverInitPayload): Promise<SolverSession> {
    const config = await ConfigManager.getInstance()

    const workspaceDir = readInjectedPath("TCH_SOLVER_WORKSPACE") ?? solverWorkspaceDir(init.solverId)
    const sessionDir = readInjectedPath("TCH_SOLVER_SESSION_DIR") ?? solverSessionDir(init.solverId)
    const baseDir = readInjectedPath("TCH_SOLVER_BASE_DIR") ?? solverDir(init.solverId)
    const startupPath = readInjectedPath("TCH_SOLVER_STARTUP_PATH") ?? `${baseDir}/startup.json`
    await mkdir(baseDir, { recursive: true })
    await mkdir(sessionDir, { recursive: true })
    await mkdir(workspaceDir, { recursive: true })

    const prompt = await config.getPrompt(init.promptName)
    if (!prompt) {
        throw new Error(`prompt not found: ${init.promptName}`)
    }
    if (prompt.meta.isSubagent) {
        throw new Error(`subagent prompt cannot be started as solver: ${init.promptName}`)
    }

    const observerEnabled = prompt.meta.observerEnabled === true
    // 用户可在启动容器时通过 TCH_MODEL_PREF_ID 指定要用的模型配置（覆盖 prompt 默认 model）。
    const envModelPrefId = process.env.TCH_MODEL_PREF_ID?.trim()
    const promptModel = typeof prompt.meta.model === "string" && prompt.meta.model.trim() ? prompt.meta.model.trim() : undefined
    // 观察者模型优先跟随所选的主模型；若未显式设 observerModel 则与主模型一致。
    const observerModel = typeof prompt.meta.observerModel === "string" && prompt.meta.observerModel.trim() ? prompt.meta.observerModel.trim() : (envModelPrefId || promptModel)

    const hostSettings = await config.getHostSettings()
    // 安全开关默认关闭：只有 settings.json 显式写 tch.safety.enabled=true 才挂载守卫（审批/红线/越权阻断）。
    // 缺省不挂 → 用户给任务即直接执行，不再被"操作未审批/未授权 id"拦截。
    // 想重新开闸：在「安全模式」页把 enabled 切到 true（即时生效，无需重启容器）。
    const safetyMode = hostSettings.safety?.enabled === true ? (hostSettings.safety?.mode ?? "enforce") : undefined

    // 主求解器 scopeGuard 的 budget/owned-file 分支用 audit 模式（仅观测+告警，不阻断，保护现有流程）；
    // 但越权范围（scopeEnforce）独立于 mode——由 safetyMode==="enforce" 决定，enforce 时越权 nmap/ssh/
    // upload_webshell pre-exec 硬阻断（proof HTML 路径）。审批闸（approvalGate）对所有门槛类危险操作弹人工确认。
    // 扩展顺序：scopeGuard（越权短路在前）→ approvalGate（剩余门槛类弹审批）→ accountGuard（红线兜底）。
    const mainScopeGuardMode: ScopeGuardMode = "audit"
    const mainScopeEnforce = safetyMode === "enforce"
    const extensions = [
        // 工具调用记录（磁盘留痕）：最先挂载，确保任何工具调用——即使是后续扩展
        // 阻断/拒绝的——都在 tool-call-log.jsonl 落一行 start/end。workspace 被
        // bind-mount，容器销毁后仍可查询。详见 extension/tool-log.ts。
        toolCallLogExtension({ workspaceRoot: workspaceDir, agentRole: "main" }),
        largeToolResultExtension({ workspaceRoot: workspaceDir }),
        challengeObserverExtension({ observerEnabled, observerModel }),
        scopeGuardExtension({ workspaceRoot: workspaceDir, agentRole: "main", mode: mainScopeGuardMode, scopeEnforce: mainScopeEnforce }),
        ...(safetyMode ? [approvalGateExtension({ workspaceRoot: workspaceDir, agentRole: "main" })] : []),
        pentestCompactionExtension(),
        ...(safetyMode ? [accountGuardExtension({ workspaceRoot: workspaceDir, mode: safetyMode, agentRole: "main" })] : []),
    ]

    const sessionOpts = await config.resolvePromptSession(init.promptName, extensions)
    if (!sessionOpts) {
        throw new Error(`prompt not found: ${init.promptName}`)
    }
    const startupSnapshot = buildSolverStartupSnapshot(init, prompt, sessionOpts, {
        solverDir: baseDir,
        sessionDir,
        workspaceDir,
    })
    await Bun.write(startupPath, JSON.stringify(startupSnapshot, null, 2))

    const { session } = await createAgentSession({
        ...sessionOpts,
        cwd: workspaceDir,
        sessionManager: SessionManager.create(workspaceDir, sessionDir),
    })
    await session.bindExtensions({})

    return { session, sessionDir, workspaceDir }
}

export async function createSubagentSession(promptName: string, task: string): Promise<SubagentSession> {
    const solverWorkspace = process.env.TCH_SOLVER_WORKSPACE?.trim()
    if (!solverWorkspace) {
        throw new Error("TCH_SOLVER_WORKSPACE is required for subagent sessions")
    }

    const config = await ConfigManager.getInstance()
    const prompt = await config.getPrompt(promptName)
    if (!prompt) {
        throw new Error(`prompt not found: ${promptName}`)
    }
    if (prompt.meta.isSubagent !== true) {
        throw new Error(`prompt is not a subagent: ${promptName}`)
    }

    const baseDir = process.cwd()
    const sessionDir = `${baseDir}/session`
    const workspaceDir = solverWorkspace
    const parentToolCallId = process.env.TCH_SUBAGENT_PARENT_TOOL_CALL_ID?.trim() || undefined
    const stepValue = process.env.TCH_SUBAGENT_STEP?.trim()
    const step = stepValue && Number.isFinite(Number(stepValue)) ? Number(stepValue) : undefined
    await mkdir(baseDir, { recursive: true })
    await mkdir(sessionDir, { recursive: true })
    await mkdir(workspaceDir, { recursive: true })

    const hostSettings = await config.getHostSettings()
    // 安全开关默认关闭（同主 solver）：只有显式 enabled=true 才挂守卫，否则直接执行。
    const safetyMode = hostSettings.safety?.enabled === true ? (hostSettings.safety?.mode ?? "enforce") : undefined

    // 子 agent scopeGuard 的 budget/owned-file 分支用 enforce 模式 + 探索预算（按 run-policy.max_tool_calls[role]）。
    // promptName → 角色映射：subagent prompt 名通常为 recon/targeted-pentest/payload-research/custom。
    // 读取 run-policy 拿到该角色的 max_tool_calls；读不到则不设上限（maxToolCalls undefined → 跳过预算块）。
    // scopeEnforce 始终 true（子 agent 是实际执行命令的角色，越权必须硬阻断）。
    // 扩展顺序同主 solver：scopeGuard → approvalGate → accountGuard。
    const subagentScopeGuardMode: ScopeGuardMode = "enforce"
    const policyRole = (promptName as string).trim() as "recon" | "targeted-pentest" | "payload-research" | "custom"
    let subagentMaxToolCalls: number | undefined
    try {
        const policy = await readRunPolicy(workspaceDir)
        subagentMaxToolCalls = policyRole ? policy.max_tool_calls[policyRole] : undefined
    } catch {
        // run-policy 尚未初始化（非 pentest 子 agent 场景）→ 不强制预算
    }

    const extensionFactories: ExtensionFactory[] = [
        // 子 agent 工具调用同样落盘到主 workspace 的 tool-call-log.jsonl（agentRole="subagent"），
        // 这样主 solver 的工具调用记录里也能看到子 agent 执行的细节。
        toolCallLogExtension({ workspaceRoot: workspaceDir, agentRole: "subagent" }),
        largeToolResultExtension({ workspaceRoot: workspaceDir }),
        pentestCompactionExtension(),
        scopeGuardExtension({
            workspaceRoot: workspaceDir,
            agentRole: "subagent",
            mode: subagentScopeGuardMode,
            scopeEnforce: true,
            ...(subagentMaxToolCalls !== undefined ? { maxToolCalls: subagentMaxToolCalls } : {}),
        }),
        ...(safetyMode ? [approvalGateExtension({ workspaceRoot: workspaceDir, agentRole: "subagent" })] : []),
        ...(safetyMode ? [accountGuardExtension({ workspaceRoot: workspaceDir, mode: safetyMode, agentRole: "subagent" })] : []),
    ]

    const sessionOpts = await config.resolvePromptSession(promptName, extensionFactories)
    if (!sessionOpts) {
        throw new Error(`prompt not found: ${promptName}`)
    }

    const startupSnapshot = buildSubagentStartupSnapshot(promptName, task, parentToolCallId, step, prompt, sessionOpts, {
        subagentDir: baseDir,
        sessionDir,
        workspaceDir,
    })
    await Bun.write(`${baseDir}/startup.json`, JSON.stringify(startupSnapshot, null, 2))

    const { session } = await createAgentSession({
        ...sessionOpts,
        cwd: workspaceDir,
        sessionManager: SessionManager.create(workspaceDir, sessionDir),
    })
    await session.bindExtensions({})

    return { session, baseDir, sessionDir, workspaceDir }
}
