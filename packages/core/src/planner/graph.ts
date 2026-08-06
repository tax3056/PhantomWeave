// ── Supervisor Planner (LangGraph-style StateGraph) ──
// Replaces hardcoded sequential attack flow.
// Supervisor LLM node inspects EASM results → generates dynamic attack plan JSON.
// Plan is fed into Solver containers instead of fixed template.
//
// Does NOT change DaemonManager interface.
// Uses existing challenge.appendMemory() for evidence.

export interface ScanFinding {
    host: string
    port: number
    service: string
    version?: string
    fingerprint?: string
}

export interface SupervisorState {
    target: string
    scanType: "easm" | "lateral" | "full"
    // From EASM initial scan
    findings: ScanFinding[]
    // LLM-generated attack plan
    plan: AttackPlan | null
    // Execution results feed back into state
    completedTasks: PlannedTask[]
    // Reflection cycles
    reflectionNotes: string[]
    // Retry counters
    retryCount: number
    // Current phase
    phase: "triaging" | "planning" | "executing" | "reflecting" | "done" | "failed"
    // Error tracking
    errors: string[]
}

export interface AttackPlan {
    id: string
    generatedAt: string
    target: string
    summary: string
    tasks: PlannedTask[]
}

export interface PlannedTask {
    id: string
    agentType: string        // e.g. "recon", "vuln_scan", "exploit", "lateral", "exfil"
    description: string
    priority: number         // 1-10, lower = higher priority
    dependencies: string[]   // task IDs this one depends on
    tool: string             // primary tool to use
    toolArgs: Record<string, string>  // e.g. { target: "10.0.0.5", ports: "80,443" }
    expectedOutput: string   // what result should look like
    status: "pending" | "running" | "done" | "failed" | "skipped"
    retryCount: number
    score?: number           // from ScoreEngine
}

// ── Supervisor Prompt Template ──
export function buildSupervisorPrompt(findings: ScanFinding[], target: string): string {
    const sorted = [...findings].sort((a, b) => a.port - b.port)
    const summary = sorted.map(f =>
        `  ${f.host}:${f.port} — ${f.service}${f.version ? ` (${f.version})` : ""}${f.fingerprint ? ` [${f.fingerprint}]` : ""}`
    ).join("\n")

    return `你是攻击行动指挥官 (Supervisor Agent)。
根据以下扫描结果，为目标 **${target}** 生成一个结构化的攻击计划。

## 扫描结果
${summary || "(无开放端口/服务 — 建议对常用端口进行全扫描)"}

## 可用 Agent 类型
- recon: 子域名枚举、端口扫描、指纹识别、目录爆破、DNS查询
- vuln_scan: Nuclei模板扫描、SQL注入、XSS、SSRF、认证漏洞、IDOR
- exploit: PoC生成、RCE利用、文件上传、反序列化
- lateral: 凭证提取、PsExec、WMI、Kerberoasting、SMB Relay、BloodHound
- exfil: DNS隧道、HTTP外传
- persist: 计划任务持久化、SSH密钥植入、Webshell驻留
- report: 执行摘要、漏洞详情、攻击链路图

## 规划原则
1. 优先处理高危服务 (如 445/SMB → 立即横向移动, 3389/RDP → 凭证攻击)
2. Web 服务优先进行指纹识别再漏洞扫描
3. 同一主机的任务可并行
4. 每个任务指定工具和参数

请以严格 JSON 格式输出攻击计划，不要包含任何其他文本：
{
  "summary": "一句话描述总体策略",
  "tasks": [
    {
      "id": "task-1",
      "agentType": "recon",
      "description": "对80/443端口Web应用进行指纹识别",
      "priority": 1,
      "dependencies": [],
      "tool": "whatweb",
      "toolArgs": {"target": "http://${target}:80"},
      "expectedOutput": "技术栈、CMS版本、框架信息"
    }
  ]
}`
}

// ── Supervisor LLM Call ──
export interface SupervisorOptions {
    llmCall: (prompt: string) => Promise<string>  // injected LLM caller
    onPlanGenerated?: (plan: AttackPlan) => void
    onTaskProgress?: (taskId: string, status: string) => void
}

export async function runSupervisor(
    state: SupervisorState,
    opts: SupervisorOptions,
): Promise<SupervisorState> {
    if (state.phase === "done" || state.phase === "failed") return state

    // Phase 1: Triaging → build prompt → call LLM → parse plan
    if (state.phase === "triaging" || state.phase === "planning") {
        state.phase = "planning"
        const prompt = buildSupervisorPrompt(state.findings, state.target)
        try {
            const raw = await opts.llmCall(prompt)
            const plan = parsePlanFromLLM(raw)
            state.plan = plan
            state.phase = "executing"
            opts.onPlanGenerated?.(plan)
        } catch (e) {
            state.errors.push(`Supervisor plan generation failed: ${e instanceof Error ? e.message : String(e)}`)
            state.phase = "failed"
            return state
        }
    }

    // Phase 2: Execute tasks in dependency order
    if (state.phase === "executing") {
        const pending = state.plan?.tasks.filter(t => t.status === "pending" || t.status === "failed") ?? []
        if (pending.length === 0) {
            state.phase = "done"
            return state
        }

        // Pick next task whose dependencies are all done
        for (const task of pending) {
            const depsDone = task.dependencies.every(depId =>
                state.plan?.tasks.find(t => t.id === depId)?.status === "done"
            )
            if (!depsDone) continue

            if (task.retryCount >= 3) {
                task.status = "skipped"
                continue
            }

            task.status = "running"
            opts.onTaskProgress?.(task.id, "running")

            // Task execution happens in the Solver container — here we just
            // mark it as pending execution. The actual tool run is done by the Solver.
            // The Solver reads this plan JSON and executes tasks.
            task.status = "pending"  // Solver picks it up
        }

        // Check if all tasks are done or skipped
        const allDone = state.plan?.tasks.every(t =>
            t.status === "done" || t.status === "skipped"
        ) ?? true
        if (allDone) state.phase = "done"
    }

    return state
}

function parsePlanFromLLM(raw: string): AttackPlan {
    // Try to extract JSON from LLM response
    const cleaned = raw.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim()
    const jsonStart = cleaned.indexOf("{")
    const jsonEnd = cleaned.lastIndexOf("}") + 1
    if (jsonStart === -1 || jsonEnd <= jsonStart) {
        throw new Error("Supervisor LLM response contained no JSON")
    }
    const json = JSON.parse(cleaned.slice(jsonStart, jsonEnd))
    return {
        id: `plan-${Date.now()}`,
        generatedAt: new Date().toISOString(),
        target: "",
        summary: json.summary ?? "",
        tasks: (json.tasks ?? []).map((t: any, i: number) => ({
            id: t.id ?? `task-${i + 1}`,
            agentType: t.agentType ?? "recon",
            description: t.description ?? "",
            priority: t.priority ?? i + 1,
            dependencies: t.dependencies ?? [],
            tool: t.tool ?? "",
            toolArgs: t.toolArgs ?? {},
            expectedOutput: t.expectedOutput ?? "",
            status: "pending" as const,
            retryCount: 0,
        })),
    }
}

// ── EASM → Lateral bridge ──
// After EASM completes, this function determines whether
// high-value targets should trigger lateral movement.
export function buildLateralTrigger(
    easmFindings: ScanFinding[],
    scoreThreshold: number = 7,
): PlannedTask[] {
    const highValue = easmFindings.filter(f => {
        // SMB (445), RDP (3389), WinRM (5985/5986), SSH (22) → lateral candidates
        return (
            f.port === 445 || f.port === 3389 ||
            (f.port >= 5985 && f.port <= 5986) ||
            f.port === 22 || f.port === 135 ||
            (f.service?.toLowerCase().includes("smb") ?? false) ||
            (f.service?.toLowerCase().includes("rdp") ?? false)
        )
    })

    return highValue.map((f, i) => ({
        id: `lateral-auto-${i + 1}`,
        agentType: "lateral",
        description: `EASM发现高价值目标 ${f.host}:${f.port}(${f.service}) — 自动触发横向移动`,
        priority: i + 1,
        dependencies: [],
        tool: f.port === 445 ? "impacket-psexec" : f.port === 3389 ? "xfreerdp" : "ssh",
        toolArgs: { target: f.host, port: String(f.port) },
        expectedOutput: "获得内网访问权限或凭证",
        status: "pending",
        retryCount: 0,
        score: 8,  // high-value default
    }))
}
