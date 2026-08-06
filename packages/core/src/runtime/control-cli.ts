/**
 * tch-agent control — 保底操控入口 (emergency control plane)
 *
 * 当 Web 前端崩溃、无法访问，但宿主进程 / Docker 容器仍在运行时，
 * 通过 CLI 直接持有同一份 DaemonManager（单例），对 Solver / 容器做只读+控制操作。
 *
 * 关键点：DaemonManager.getInstance() 是进程级单例，但本 CLI 与 Web 服务
 * 是不同进程。因此：
 *   - list / report / logs  → 纯磁盘读取（~/.tch-agent/solvers），无需依附 Web 进程
 *   - stop / stop-all       → docker stop（直接调 docker CLI，对应容器仍在跑就可停）
 *   - send / abort          → 需要本 CLI 先 reconnect 到运行中容器，建立 attach 后下发 RPC
 *
 * 即便 Web 进程已死，只要容器没被销毁，本命令仍可：
 *   看清单、读会话报告、停止单个/全部、向运行中的 solver 下发指令或中止。
 */
import { Command } from "commander"
import { DaemonManager } from "../index"
import type { SolverInstance } from "./types"
import type { RpcCommand } from "../solver/rpc/rpc-types"
import { aggregateSolverSessionData, readProgressJournal, buildProgressReport, readMessagesFromSessionDir } from "./helpers"
import { solverSessionDir } from "./types"

interface ControlOptions {
    json?: boolean
    messageLimit?: string
}

function asErrorText(e: unknown): string {
    return e instanceof Error ? (e.stack || e.message) : String(e)
}

function truncate(text: string, max: number): string {
    if (text.length <= max) return text
    return text.slice(0, max) + ` …(+${text.length - max} chars)`
}

/** 按状态分组渲染 solver 清单（人读）。 */
function renderListPlain(solvers: SolverInstance[]): void {
    if (solvers.length === 0) {
        console.log("（当前没有 solver 记录）")
        return
    }
    const order: SolverInstance["status"][] = ["running", "idle", "starting", "stopping", "error", "stopped"]
    const byStatus = new Map<SolverInstance["status"], SolverInstance[]>()
    for (const s of solvers) {
        const arr = byStatus.get(s.status) ?? []
        arr.push(s)
        byStatus.set(s.status, arr)
    }
    console.log(`共 ${solvers.length} 个 solver：\n`)
    for (const status of order) {
        const arr = byStatus.get(status)
        if (!arr || arr.length === 0) continue
        console.log(`── [${status}] ${arr.length} ──`)
        for (const s of arr) {
            const ageMs = Date.now() - s.createdAt
            const ageMin = Math.round(ageMs / 60000)
            const task = truncate(s.task.replace(/\\n/g, " "), 60)
            const meta = [
                s.promptName && `prompt=${s.promptName}`,
                s.modelName && `model=${s.modelName}`,
                s.containerLabel && `label=${s.containerLabel}`,
                s.autonomousTaskId && `task=${s.autonomousTaskId}`,
                `${ageMin}m`,
            ].filter(Boolean).join(" ")
            const err = s.error ? `  ⚠ ${truncate(s.error, 80)}` : ""
            console.log(`  ${s.id}  ${s.name}  ${meta}`)
            console.log(`      ${task}${err}`)
        }
        console.log("")
    }
}

/** 唯一匹配前缀的 solver id，找不到或歧义时报错。 */
function resolveSolverId(solvers: SolverInstance[], query: string): SolverInstance {
    const q = query.trim()
    const exact = solvers.find((s) => s.id === q || s.name === q)
    if (exact) return exact
    const prefix = solvers.filter((s) => s.id.startsWith(q) || s.name.startsWith(q) || s.name.endsWith(`-${q}`))
    if (prefix.length === 1) return prefix[0]
    if (prefix.length === 0) throw new Error(`找不到匹配的 solver：${q}`)
    throw new Error(`solver 前缀歧义，匹配到 ${prefix.length} 个：${prefix.map((s) => s.id).join(", ")}。请用更长的前缀或完整 id。`)
}

/** 获取 runtime 单例并探测 Docker 是否可达。控制操作只依赖 daemon 可达，不依赖镜像就绪。 */
async function getRuntime() {
    const daemon = await DaemonManager.getInstance()
    const runtime = daemon.runtime
    // init 触发 solver binary 编译 + Docker 探测 + 镜像构建（后台）。控制命令只等 daemon 可达。
    // 用 ping 作为就绪探针：最多重试 30 次 × 200ms ≈ 6s，足够 detectDockerBin + ping 完成。
    let pingOk = false
    for (let i = 0; i < 30; i++) {
        pingOk = await runtime.ping().catch(() => false)
        if (pingOk) break
        // 首次若 dockerBin 未初始化，先调 init 让探测链跑起来（init 内部会 await ensureReady + detectDockerBin）
        if (i === 0) runtime.init().catch(() => {})
        await new Promise((r) => setTimeout(r, 200))
    }
    return runtime
}

export async function runControlCli(argv: string[]): Promise<void> {
    const program = new Command()
    program.name("tch-agent control").description("保底操控入口 — 前端崩溃/Docker 仍在时操纵平台").exitOverride()

    // ── list ──
    program
        .command("list")
        .description("列出所有 solver（含运行中 / 历史）")
        .option("--json", "输出 JSON")
        .action(async (opts: ControlOptions) => {
            const runtime = await getRuntime()
            // reconnectToRunningContainers 会把磁盘上有 startup.json、容器仍跑着的 solver 重新登记
            await runtime.reconnectToRunningContainers().catch(() => [])
            const all = await runtime.listAll()
            if (opts.json) {
                console.log(JSON.stringify(all, null, 2))
            } else {
                renderListPlain(all)
            }
        })

    // ── status ──
    program
        .command("status [solver]")
        .description("查看平台或某个 solver 的状态")
        .option("--json", "输出 JSON")
        .action(async (solver: string | undefined, opts: ControlOptions) => {
            const runtime = await getRuntime()
            await runtime.reconnectToRunningContainers().catch(() => [])
            if (solver) {
                const all = await runtime.listAll()
                const s = resolveSolverId(all, solver)
                if (opts.json) {
                    console.log(JSON.stringify(s, null, 2))
                } else {
                    console.log(`solver:   ${s.id}`)
                    console.log(`name:     ${s.name}`)
                    console.log(`status:   ${s.status}`)
                    console.log(`prompt:   ${s.promptName}`)
                    console.log(`model:    ${s.modelName ?? "-"}`)
                    console.log(`task:     ${s.task.replace(/\\n/g, " ")}`)
                    if (s.challengeId) console.log(`challenge: ${s.challengeId}`)
                    if (s.error) console.log(`error:    ${s.error}`)
                }
            } else {
                await runtime.init().catch(() => {})
                const ping = await runtime.ping().catch(() => false)
                const all = await runtime.listAll()
                const running = all.filter((s) => s.status === "running" || s.status === "idle").length
                console.log("=== 平台保底状态 ===")
                console.log(`docker ping:       ${ping ? "OK" : "UNREACHABLE"}`)
                console.log(`solver 总数:       ${all.length}`)
                console.log(`running/idle:      ${running}`)
                console.log(`配置目录:          ${daemon_config_dir_hint()}`)
                if (opts.json) {
                    console.log(JSON.stringify({ dockerPing: ping, total: all.length, running, solvers: all }, null, 2))
                }
            }
        })

    // ── stop ──
    program
        .command("stop <solver>")
        .description("停止指定 solver（优雅停止，保留归档）")
        .action(async (solver: string) => {
            const runtime = await getRuntime()
            await runtime.reconnectToRunningContainers().catch(() => [])
            const all = await runtime.listAll()
            const s = resolveSolverId(all, solver)
            console.log(`停止 solver ${s.id} (${s.name}) …`)
            await runtime.stopSolver(s.id)
            console.log("已停止。可用 `tch-agent control list` 复查。")
        })

    // ── stop-all ──
    program
        .command("stop-all")
        .description("停止全部 running/idle/starting solver")
        .action(async () => {
            const runtime = await getRuntime()
            await runtime.reconnectToRunningContainers().catch(() => [])
            await runtime.stopAll()
            console.log("已下发停止指令到全部运行中 solver。")
        })

    // ── abort ──
    program
        .command("abort <solver>")
        .description("中止某个 solver 当前正在进行的动作（下发 abort RPC）")
        .action(async (solver: string) => {
            await sendRpc(solver, { type: "abort" })
            console.log(`已向 ${solver} 下发 abort。`)
        })

    // ── send ──
    program
        .command("send <solver> <message...>")
        .description("向运行中 solver 下发一段提示/指令 (prompt RPC)")
        .action(async (solver: string, messageParts: string[]) => {
            const message = messageParts.join(" ")
            if (!message.trim()) throw new Error("message 不能为空")
            await sendRpc(solver, { type: "prompt", message })
            console.log(`已向 ${solver} 下发 prompt：${truncate(message, 120)}`)
        })

    // ── compact ──
    program
        .command("compact <solver>")
        .description("触发 solver 上下文压缩")
        .action(async (solver: string) => {
            await sendRpc(solver, { type: "compact" })
            console.log(`已向 ${solver} 下发 compact。`)
        })

    // ── report ──
    program
        .command("report <solver>")
        .description("输出某 solver 的会话聚合报告（工具调用 / 发现 / 证据）")
        .option("--json", "输出 JSON")
        .action(async (solver: string, opts: ControlOptions) => {
            const runtime = await getRuntime()
            await runtime.reconnectToRunningContainers().catch(() => [])
            const all = await runtime.listAll()
            const s = resolveSolverId(all, solver)
            const report = await aggregateSolverSessionData(s.id)
            if (!report) {
                console.log(`（solver ${s.id} 暂无会话数据）`)
                return
            }
            if (opts.json) {
                console.log(JSON.stringify(report, null, 2))
                return
            }
            console.log(`=== 会话报告：${s.id} ===`)
            console.log(`prompt:   ${report.init?.promptName ?? "-"}`)
            console.log(`task:     ${truncate(report.init?.task?.replace(/\\n/g, " ") ?? "", 200)}`)
            console.log(`消息数:   ${report.messageCount ?? "-"}`)
            console.log(`\n── 工具调用 (${report.toolCalls?.length ?? 0}) ──`)
            for (const tc of report.toolCalls ?? []) {
                console.log(`  ${tc.toolName}  ×${tc.callCount}`)
                for (const ex of tc.examples ?? []) {
                    console.log(`      in : ${truncate(ex.input, 100)}`)
                    if (ex.outputSnippet) console.log(`      out: ${truncate(ex.outputSnippet, 100)}`)
                }
            }
            if (report.assistantFindings?.length) {
                console.log(`\n── 助手发现 (${report.assistantFindings.length}) ──`)
                for (const f of report.assistantFindings.slice(0, 10)) {
                    console.log(`  • ${truncate(typeof f === "string" ? f : JSON.stringify(f), 160)}`)
                }
            }
        })

    // ── progress ──
    program
        .command("progress <solver>")
        .description("输出某 solver 的推进日志摘要")
        .action(async (solver: string) => {
            const runtime = await getRuntime()
            await runtime.reconnectToRunningContainers().catch(() => [])
            const all = await runtime.listAll()
            const s = resolveSolverId(all, solver)
            const journal = await readProgressJournal(s.id)
            if (journal.length === 0) {
                console.log(`（solver ${s.id} 暂无推进日志）`)
                return
            }
            const rep = buildProgressReport(s.id, journal)
            console.log(`=== 推进报告：${s.id} ===`)
            console.log(JSON.stringify(rep, null, 2))
        })

    // ── logs ──
    program
        .command("logs <solver>")
        .description("读取 solver 最近会话消息（文本）")
        .option("-n, --limit <n>", "条数", "20")
        .action(async (solver: string, opts: ControlOptions) => {
            const runtime = await getRuntime()
            await runtime.reconnectToRunningContainers().catch(() => [])
            const all = await runtime.listAll()
            const s = resolveSolverId(all, solver)
            const limit = opts.messageLimit ? parseInt(opts.messageLimit, 10) : parseInt(opts.limit ?? "20", 10)
            const dir = solverSessionDir(s.id)
            const session = await readMessagesFromSessionDir(dir, { limit: Number.isFinite(limit) ? limit : 20 })
            console.log(`=== 会话消息：${s.id}（最近 ${session.messages.length} 条）===`)
            for (const m of session.messages) {
                const role = (m as { role?: string }).role ?? "?"
                const content = (m as { content?: unknown }).content
                let text = ""
                if (Array.isArray(content)) {
                    text = (content as Array<{ text?: string; thinking?: string; type?: string }>)
                        .map((b) => b.text ?? b.thinking ?? `[${b.type ?? "block"}]`)
                        .filter(Boolean)
                        .join("\n")
                } else if (typeof content === "string") {
                    text = content
                }
                if (!text) continue
                console.log(`\n── [${role}] ──`)
                console.log(truncate(text, 1500))
            }
        })

    await program.parseAsync(argv, { from: "user" })
}

/** 解析 solver 并下发一条 RPC（先 reconnect 容器以建立 attach stdin）。 */
async function sendRpc(solverQuery: string, command: RpcCommand): Promise<void> {
    const runtime = await getRuntime()
    await runtime.reconnectToRunningContainers().catch(() => [])
    const all = await runtime.listAll()
    const s = resolveSolverId(all, solverQuery)
    if (s.status !== "running" && s.status !== "idle") {
        throw new Error(`solver ${s.id} 当前状态为 ${s.status}，无法下发指令（仅 running/idle 可接收）`)
    }
    runtime.sendCommand(s.id, command)
}

function daemon_config_dir_hint(): string {
    const home = process.env.HOME || process.env.USERPROFILE || "."
    return `${home}/.tch-agent`
}
