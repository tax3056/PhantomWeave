import { DaemonManager } from "../../core/src/index"
import { TunnelManager } from "../../core/src/tunnel/manager"
import { ARCHIVE_SOLVERS_DIR, solverSessionDir, solverDir } from "../../core/src/runtime/types"
import { readSolverBoardSnapshot } from "../../core/src/solver/board-store"
import { aggregateSolverSessionData, readProgressJournal, buildProgressReport } from "../../core/src/runtime/helpers"
import type { AgentSessionEvent } from "@mariozechner/pi-coding-agent"
import { CHALLENGE_ENV_CHALLENGE_ID } from "../../core/src/challenge/env"
import { buildChallengeAttackTimeline } from "../../core/src/challenge/attack-timeline"
import { buildChallengeStatsOverview } from "../../core/src/challenge/stats"
import { cp, mkdir, mkdtemp, rm, stat } from "fs/promises"
import { tmpdir } from "os"
import { resolve } from "path"
import index from "./index.html"

export interface WebServerOptions {
    hostname?: string
    port?: number
}

function formatError(error: unknown): string {
    return error instanceof Error ? error.stack || error.message : String(error)
}

function logBackgroundError(scope: string, error: unknown) {
    console.error(`[web:${scope}]`, formatError(error))
}

function runInBackground(scope: string, task: Promise<unknown>) {
    task.catch((error) => {
        logBackgroundError(scope, error)
    })
}

function errorResponse(message: string, status = 500) {
    return Response.json({ error: message }, { status })
}

function createProgressLogger() {
    let active = false

    return {
        log(message: string) {
            if (!process.stdout.isTTY) {
                console.log(message)
                return
            }

            const text = message.replace(/\s+/g, " ").trim()
            if (!text) return

            active = true
            process.stdout.write(`\r\x1b[2K${text}`)

            if (
                text.startsWith("Image ") ||
                text.startsWith("ERROR:") ||
                text.startsWith("Synced runtime Dockerfile")
            ) {
                process.stdout.write("\n")
                active = false
            }
        },
        flush() {
            if (!process.stdout.isTTY) return
            if (!active) return
            process.stdout.write("\n")
            active = false
        },
    }
}

function sanitizeExportNamePart(value: string, fallback: string): string {
    const normalized = value
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, "")
    return normalized || fallback
}

function buildChallengeArchiveBaseName(challengeId: string): string {
    return `challenge-${sanitizeExportNamePart(challengeId, "unknown")}-solver-sessions`
}

function buildSessionFolderName(index: number, solverId: string, promptName?: string): string {
    const order = `${index}`.padStart(2, "0")
    const prompt = sanitizeExportNamePart(promptName ?? "", "solver")
    const solver = sanitizeExportNamePart(solverId, `solver-${order}`)
    return `${order}-${prompt}-${solver}`
}

async function isDirectory(path: string): Promise<boolean> {
    try {
        return (await stat(path)).isDirectory()
    } catch {
        return false
    }
}

async function resolveSolverSessionPath(solverId: string): Promise<string | undefined> {
    const activePath = solverSessionDir(solverId)
    if (await isDirectory(activePath)) return activePath

    const archivedPath = resolve(ARCHIVE_SOLVERS_DIR, solverId, "session")
    if (await isDirectory(archivedPath)) return archivedPath

    return
}

async function buildChallengeSolverSessionArchive(
    challengeId: string,
    attempts: Array<{ solver_id: string; prompt_name: string }>,
): Promise<{ fileName: string; stream: ReadableStream<Uint8Array> }> {
    const seenSolverIds = new Set<string>()
    const entries: Array<{ solverId: string; promptName?: string; sessionPath: string }> = []

    for (const attempt of attempts) {
        const solverId = attempt.solver_id.trim()
        if (!solverId || seenSolverIds.has(solverId)) continue
        seenSolverIds.add(solverId)

        const sessionPath = await resolveSolverSessionPath(solverId)
        if (!sessionPath) continue

        entries.push({
            solverId,
            promptName: attempt.prompt_name?.trim() || undefined,
            sessionPath,
        })
    }

    if (entries.length === 0) {
        throw new Error(`no solver sessions found for challenge "${challengeId}"`)
    }

    const tempRoot = await mkdtemp(resolve(tmpdir(), "tch-challenge-session-export-"))
    const archiveBaseName = buildChallengeArchiveBaseName(challengeId)
    const stagingDir = resolve(tempRoot, archiveBaseName)
    await mkdir(stagingDir, { recursive: true })

    for (const [index, entry] of entries.entries()) {
        await cp(entry.sessionPath, resolve(stagingDir, buildSessionFolderName(index + 1, entry.solverId, entry.promptName)), {
            recursive: true,
            force: true,
        })
    }

    const proc = Bun.spawn(["zip", "-rq", "-", archiveBaseName], {
        cwd: tempRoot,
        stdout: "pipe",
        stderr: "pipe",
    })
    if (!proc.stdout) {
        await rm(tempRoot, { recursive: true, force: true })
        throw new Error("zip stdout pipe unavailable")
    }

    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            const reader = proc.stdout.getReader()
            try {
                while (true) {
                    const result = await reader.read()
                    if (result.done) break
                    if (result.value) controller.enqueue(result.value)
                }

                const exitCode = await proc.exited
                if (exitCode !== 0) {
                    const stderr = (await new Response(proc.stderr ?? "").text()).trim()
                    throw new Error(stderr || `zip failed with exit ${exitCode}`)
                }

                controller.close()
            } catch (error) {
                controller.error(error)
            } finally {
                reader.releaseLock()
                await rm(tempRoot, { recursive: true, force: true })
            }
        },
        async cancel() {
            proc.kill()
            await rm(tempRoot, { recursive: true, force: true })
        },
    })

    return {
        fileName: `${archiveBaseName}.zip`,
        stream,
    }
}

export async function startWeb(options: WebServerOptions) {
    const { hostname = "127.0.0.1", port = 3000 } = options
    const daemon = await DaemonManager.getInstance()
    const config = daemon.config
    const containers = daemon.runtime
    const progress = createProgressLogger()

    // 登记隧道目标：真实 App 的监听地址（loopback）。
    // 之后 UI/CLI 的 --tunnel 与 /api/tunnel/* 都通过 TunnelManager 操作同一条隧道。
    const tunnelManager = TunnelManager.getInstance()
    tunnelManager.bindTarget(hostname, port)

    // Start the HTTP server first so the Web UI is accessible immediately.
    // The solver runtime image build (which can take 10–30 min on slow networks)
    // runs in the background and runtime-dependent endpoints will report
    // "initializing" until it completes.
    const encoder = new TextEncoder()
    let runtimeReady = false
    let runtimeInitError: string | null = null

    // Kick off runtime init in background — do NOT await it here
    const runtimeInitPromise = containers.init(progress.log).then(() => {
        runtimeReady = true
        progress.flush()
        daemon.challenge.startSyncLoop()
    }).catch((error) => {
        runtimeInitError = error instanceof Error ? error.message : String(error)
        console.error("[web] runtime init failed:", runtimeInitError)
        progress.flush()
    })
    const runtimeSubscribers = new Set<ReadableStreamDefaultController<Uint8Array>>()
    const solverSubscribers = new Map<string, Set<ReadableStreamDefaultController<Uint8Array>>>()
    const challengeTimelineSubscribers = new Map<string, Set<ReadableStreamDefaultController<Uint8Array>>>()
    const challengeTimelineBroadcastTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const SSE_KEEPALIVE_MS = 5000

    function encodeSse(event: string, data: unknown) {
        return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }

    function closeController(controller: ReadableStreamDefaultController<Uint8Array>) {
        try {
            controller.close()
        } catch {
            // ignore already closed streams
        }
    }

    function safeEnqueue(
        controller: ReadableStreamDefaultController<Uint8Array>,
        frame: Uint8Array,
        onFailure?: () => void,
    ): boolean {
        try {
            controller.enqueue(frame)
            return true
        } catch (error) {
            onFailure?.()
            logBackgroundError("sse-enqueue", error)
            closeController(controller)
            return false
        }
    }

    function openSse(req: Request, onStart: (controller: ReadableStreamDefaultController<Uint8Array>) => void, onClose: (controller: ReadableStreamDefaultController<Uint8Array>) => void) {
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                onStart(controller)
                safeEnqueue(controller, encoder.encode(": connected\n\n"), () => onClose(controller))
                const timer = setInterval(() => {
                    safeEnqueue(controller, encoder.encode(": keepalive\n\n"), () => {
                        clearInterval(timer)
                        onClose(controller)
                    })
                }, SSE_KEEPALIVE_MS)
                req.signal.addEventListener(
                    "abort",
                    () => {
                        clearInterval(timer)
                        onClose(controller)
                        closeController(controller)
                    },
                    { once: true },
                )
            },
        })

        return new Response(stream, {
            headers: {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                Connection: "keep-alive",
            },
        })
    }

    async function pushRuntimeSnapshot(controller: ReadableStreamDefaultController<Uint8Array>) {
        safeEnqueue(controller, encodeSse("status", { docker: await containers.ping(), solvers: containers.list().length }), () => runtimeSubscribers.delete(controller))
        safeEnqueue(controller, encodeSse("solvers", await containers.listAll()), () => runtimeSubscribers.delete(controller))
    }

    async function resolveSolverDetailsPayload(solverId: string) {
        const details = await containers.getDetails(solverId)
        if (!details) return

        const sessionPath = await resolveSolverSessionPath(solverId)
        let board: Awaited<ReturnType<typeof readSolverBoardSnapshot>> = { memory: [], ideas: [] }
        if (sessionPath) {
            try {
                board = await readSolverBoardSnapshot(sessionPath)
            } catch (error) {
                logBackgroundError(`solver-board-read:${solverId}`, error)
            }
        }

        return {
            ...details,
            memory: board.memory,
            ideas: board.ideas,
        }
    }

    async function buildAttackTimelinePayload(challengeId: string) {
        const [memory, ideas, attempts, submissions, statsResult] = await Promise.all([
            daemon.challenge.listMemory(challengeId),
            daemon.challenge.listIdeas(challengeId),
            daemon.challenge.listAttemptLogs(challengeId),
            daemon.challenge.listSubmissionLogs(challengeId),
            daemon.challenge.refreshStats(challengeId),
        ])
        return buildChallengeAttackTimeline({
            challengeId,
            memory,
            ideas,
            attempts,
            submissions,
            solverStats: statsResult.solver_stats,
        })
    }

    async function pushSolverDetails(controller: ReadableStreamDefaultController<Uint8Array>, solverId: string) {
        const details = await resolveSolverDetailsPayload(solverId)
        safeEnqueue(controller, encodeSse("details", details ?? { id: solverId, notFound: true }), () => {
            const subscribers = solverSubscribers.get(solverId)
            subscribers?.delete(controller)
            if (subscribers && subscribers.size === 0) solverSubscribers.delete(solverId)
        })
    }

    async function broadcastRuntimeSnapshot() {
        if (runtimeSubscribers.size === 0) return
        const statusFrame = encodeSse("status", { docker: await containers.ping(), solvers: containers.list().length })
        const solversFrame = encodeSse("solvers", await containers.listAll())
        for (const controller of [...runtimeSubscribers]) {
            safeEnqueue(controller, statusFrame, () => runtimeSubscribers.delete(controller))
            safeEnqueue(controller, solversFrame, () => runtimeSubscribers.delete(controller))
        }
    }

    async function broadcastSolverDetails(solverId: string) {
        const subscribers = solverSubscribers.get(solverId)
        if (!subscribers || subscribers.size === 0) return
        const frame = encodeSse("details", (await resolveSolverDetailsPayload(solverId)) ?? { id: solverId, notFound: true })
        for (const controller of [...subscribers]) {
            safeEnqueue(controller, frame, () => {
                subscribers.delete(controller)
                if (subscribers.size === 0) solverSubscribers.delete(solverId)
            })
        }
    }

    async function resolveChallengeIdForSolver(solverId: string): Promise<string | undefined> {
        const solver = containers.get(solverId) ?? (await containers.listAll()).find((item) => item.id === solverId)
        return solver?.challengeId?.trim() || undefined
    }

    async function broadcastChallengeTimeline(challengeId: string) {
        const subscribers = challengeTimelineSubscribers.get(challengeId)
        if (!subscribers || subscribers.size === 0) return
        const frame = encodeSse("snapshot", await buildAttackTimelinePayload(challengeId))
        for (const controller of [...subscribers]) {
            safeEnqueue(controller, frame, () => {
                subscribers.delete(controller)
                if (subscribers.size === 0) challengeTimelineSubscribers.delete(challengeId)
            })
        }
    }

    async function pushChallengeTimeline(controller: ReadableStreamDefaultController<Uint8Array>, challengeId: string) {
        safeEnqueue(controller, encodeSse("snapshot", await buildAttackTimelinePayload(challengeId)), () => {
            const subscribers = challengeTimelineSubscribers.get(challengeId)
            subscribers?.delete(controller)
            if (subscribers?.size === 0) challengeTimelineSubscribers.delete(challengeId)
        })
    }

    async function broadcastChallengeTimelineForSolver(solverId: string) {
        const challengeId = await resolveChallengeIdForSolver(solverId)
        if (!challengeId) return
        if (challengeTimelineBroadcastTimers.has(challengeId)) return
        const timer = setTimeout(() => {
            challengeTimelineBroadcastTimers.delete(challengeId)
            runInBackground(`broadcast-challenge-timeline:${challengeId}`, broadcastChallengeTimeline(challengeId))
        }, 500)
        challengeTimelineBroadcastTimers.set(challengeId, timer)
    }

    function broadcastSolverEvent(solverId: string, event: AgentSessionEvent) {
        const subscribers = solverSubscribers.get(solverId)
        if (!subscribers || subscribers.size === 0) return
        const frame = encodeSse("agent_event", event)
        for (const controller of [...subscribers]) {
            safeEnqueue(controller, frame, () => {
                subscribers.delete(controller)
                if (subscribers.size === 0) solverSubscribers.delete(solverId)
            })
        }
    }

    /** 向 solver 的 SSE 订阅者广播实时日志 */
    function broadcastSolverLog(solverId: string, logLine: string) {
        const subscribers = solverSubscribers.get(solverId)
        if (!subscribers || subscribers.size === 0) return
        const frame = encodeSse("log", { timestamp: Date.now(), text: logLine })
        for (const controller of [...subscribers]) {
            safeEnqueue(controller, frame, () => {
                subscribers.delete(controller)
                if (subscribers.size === 0) solverSubscribers.delete(solverId)
            })
        }
    }

    // ── Hook into RuntimeManager to broadcast startup logs in real-time ──
    containers.onSolverLog((solverId, line) => {
        broadcastSolverLog(solverId, line)
    })

    containers.onEvent((solverId, event) => {
        runInBackground("broadcast-runtime-snapshot", broadcastRuntimeSnapshot())
        broadcastSolverEvent(solverId, event)
        runInBackground(`broadcast-challenge-timeline:${solverId}`, broadcastChallengeTimelineForSolver(solverId))
        // 每个重要 agent 事件也当日志广播，方便用户追踪
        if (event.type === "agent_start") {
            broadcastSolverLog(solverId, "🤖 Agent session started")
        } else if (event.type === "agent_end") {
            const msgs = (event as any).messages as any[] | undefined
            const lastMsg = msgs && msgs.length > 0 ? msgs[msgs.length - 1] : null
            const model = lastMsg && (lastMsg as any).model ? ` (model: ${(lastMsg as any).model})` : ""
            broadcastSolverLog(solverId, `🏁 Agent ended${model}`)
            runInBackground(`broadcast-solver-details:${solverId}`, broadcastSolverDetails(solverId))
        } else if (event.type === "turn_start") {
            broadcastSolverLog(solverId, "↻ Turn started — waiting for model response...")
        } else if (event.type === "turn_end") {
            const results = (event as any).toolResults as any[] | undefined
            const toolNames = results ? [...new Set(results.map((r: any) => r.toolName).filter(Boolean))] : []
            broadcastSolverLog(solverId, `✓ Turn completed${toolNames.length > 0 ? ` — tools called: [${toolNames.join(", ")}]` : ""}`)
        }
    })

    const server = Bun.serve({
        hostname,
        port,
        idleTimeout: 30,
        routes: {
            "/": index,

            // ── API Keys ──
            "/api/config/api-keys": {
                GET() {
                    return Response.json(config.listApiKeys())
                },
                async POST(req) {
                    const { provider, key } = await req.json()
                    config.setApiKey(provider, key)
                    return Response.json({ ok: true })
                },
                async DELETE(req) {
                    const { provider } = await req.json()
                    config.removeApiKey(provider)
                    return Response.json({ ok: true })
                },
            },

            // ── Providers ──
            "/api/config/providers": {
                async GET() {
                    return Response.json(await config.listProviderPrefs())
                },
                async POST(req) {
                    const entry = await req.json()
                    const result = await config.addProviderPref(entry)
                    return Response.json(result)
                },
                async DELETE(req) {
                    const { id } = await req.json()
                    await config.removeProviderPref(id)
                    return Response.json({ ok: true })
                },
                async PATCH(req) {
                    const { id, ...patch } = await req.json()
                    const result = await config.updateProviderPref(id, patch)
                    return Response.json(result ?? { id })
                },
            },

            // ── Models ──
            "/api/config/models": {
                GET() {
                    return Response.json(config.listAllModels())
                },
            },

            // ── Provider Models ──
            "/api/config/provider-models": {
                async GET() {
                    return Response.json(await config.listConfiguredModels())
                },
                async POST(req) {
                    const { provider, model } = await req.json()
                    await config.addModelToProvider(provider, model)
                    return Response.json({ ok: true })
                },
                async DELETE(req) {
                    const { provider, modelId } = await req.json()
                    await config.removeModelFromProvider(provider, modelId)
                    return Response.json({ ok: true })
                },
            },

            // ── Model Prefs (用户偏好) ──
            "/api/config/model-prefs": {
                async GET() {
                    return Response.json(await config.listModelPrefs())
                },
                async POST(req) {
                    const entry = await req.json()
                    const result = await config.addModelPref(entry)
                    return Response.json(result)
                },
                async DELETE(req) {
                    const { id } = await req.json()
                    await config.removeModelPref(id)
                    return Response.json({ ok: true })
                },
            },

            // ── Test Model ──
            "/api/config/test-model": {
                async POST(req) {
                    const { id } = await req.json()
                    console.log(`[test-model] id=${id}`)
                    const result = await config.testModel(id)
                    console.log(`[test-model] result:`, JSON.stringify(result))
                    return Response.json(result)
                },
            },

            // ── Skills ──
            "/api/config/skills": {
                GET() {
                    return Response.json(
                        config.listSkills().map((s) => ({
                            name: s.name,
                            description: s.description,
                            filePath: s.filePath,
                        })),
                    )
                },
                async POST(req) {
                    const formData = await req.formData()
                    const file = formData.get("file") as File | null
                    if (!file) return Response.json({ error: "missing file" }, { status: 400 })
                    const buffer = await file.arrayBuffer()
                    try {
                        const result = await config.addSkillFromZip(buffer)
                        return Response.json(result)
                    } catch (e: any) {
                        return Response.json({ error: e.message }, { status: 400 })
                    }
                },
                async DELETE(req) {
                    const { name } = await req.json()
                    await config.removeSkill(name)
                    return Response.json({ ok: true })
                },
            },

            "/api/config/skills-git": {
                async POST(req) {
                    const { url } = await req.json()
                    if (!url) return Response.json({ error: "missing url" }, { status: 400 })
                    try {
                        const result = await config.addSkillFromGit(url)
                        return Response.json(result)
                    } catch (e: any) {
                        return Response.json({ error: e.message }, { status: 400 })
                    }
                },
            },

            "/api/config/skills/:name/content": {
                async GET(req) {
                    const name = new URL(req.url).pathname.split("/").at(-2)
                    if (!name) return Response.json({ error: "missing name" }, { status: 400 })
                    const skill = config.getSkill(decodeURIComponent(name))
                    if (!skill?.filePath) return Response.json({ error: "not found" }, { status: 404 })
                    const content = await Bun.file(skill.filePath).text()
                    return Response.json({ content })
                },
            },

            // ── Payloads（共享 payload 库：webshell / 反序列化 gadget chain）──
            "/api/config/payloads": {
                async GET() {
                    return Response.json(await config.listPayloads())
                },
                async POST(req) {
                    const formData = await req.formData()
                    const file = formData.get("file") as File | null
                    if (!file) return Response.json({ error: "missing file" }, { status: 400 })
                    const buffer = await file.arrayBuffer()
                    try {
                        const result = await config.addPayload(file.name, buffer)
                        return Response.json(result)
                    } catch (e: any) {
                        return Response.json({ error: e.message }, { status: 400 })
                    }
                },
                async DELETE(req) {
                    const { name } = await req.json()
                    try {
                        await config.removePayload(name)
                        return Response.json({ ok: true })
                    } catch (e: any) {
                        return Response.json({ error: e.message }, { status: 400 })
                    }
                },
            },

            "/api/config/payloads/:name/content": {
                async GET(req) {
                    const name = new URL(req.url).pathname.split("/").at(-2)
                    if (!name) return Response.json({ error: "missing name" }, { status: 400 })
                    try {
                        const filePath = config.getPayloadPath(decodeURIComponent(name))
                        const file = Bun.file(filePath)
                        if (!(await file.exists())) return Response.json({ error: "not found" }, { status: 404 })
                        return new Response(file)
                    } catch (e: any) {
                        return Response.json({ error: e.message }, { status: 400 })
                    }
                },
            },

            // ── Prompts ──
            "/api/config/prompts": {
                async GET(req) {
                    const type = new URL(req.url).searchParams.get("type")
                    if (type === "agent") return Response.json(await config.listAgentPrompts())
                    if (type === "subagent") return Response.json(await config.listSubagentPrompts())
                    return Response.json({ error: "missing or invalid type" }, { status: 400 })
                },
                async POST(req) {
                    const prompt = await req.json()
                    await config.setPrompt(prompt)
                    return Response.json({ ok: true })
                },
                async DELETE(req) {
                    const { name } = await req.json()
                    await config.removePrompt(name)
                    return Response.json({ ok: true })
                },
            },

            // ── Tools ──
            "/api/config/tools": {
                GET() {
                    return Response.json(config.listTools())
                },
            },

            // ── Tunnel (一键内网穿透) ──
            "/api/tunnel/status": {
                GET() {
                    return Response.json(tunnelManager.getStatus())
                },
            },
            "/api/tunnel/start": {
                async POST(req) {
                    const body = (await req.json().catch(() => ({}))) as {
                        subdomain?: string
                        token?: string
                        proxyPort?: number
                    }
                    try {
                        const status = await tunnelManager.start({
                            subdomain: typeof body.subdomain === "string" ? body.subdomain.trim() || undefined : undefined,
                            credentialRaw: typeof body.token === "string" ? body.token.trim() || undefined : undefined,
                            proxyPort: typeof body.proxyPort === "number" ? body.proxyPort : undefined,
                        })
                        return Response.json(status)
                    } catch (err) {
                        return Response.json({
                            state: "idle",
                            error: err instanceof Error ? err.message : String(err),
                        }, { status: 500 })
                    }
                },
            },
            "/api/tunnel/stop": {
                async POST() {
                    const status = await tunnelManager.stop()
                    return Response.json(status)
                },
            },

            // ── Host Settings (runtime/challenge) ──
            "/api/config/host-settings": {
                async GET() {
                    return Response.json(await config.getHostSettings())
                },
                async POST(req) {
                    const patch = await req.json()
                    const settings = await config.setHostSettings(patch)
                    await daemon.reloadFromConfig()
                    return Response.json(settings)
                },
            },
            "/api/config/host-planner-prompt": {
                async GET() {
                    const prompt = await config.getChallengePlannerPrompt()
                    if (!prompt) {
                        return Response.json({ error: "challenge planner prompt not found" }, { status: 404 })
                    }
                    return Response.json(prompt)
                },
                async POST(req) {
                    const body = (await req.json().catch(() => ({}))) as { content?: string; model?: string }
                    const prompt = await config.setChallengePlannerPrompt(String(body.content ?? ""), typeof body.model === "string" ? body.model : undefined)
                    return Response.json(prompt)
                },
            },

            "/api/challenges": {
                async GET() {
                    return Response.json(await daemon.challenge.listChallengesSafe("challenge-api:web"))
                },
                async POST(req) {
                    const hostSettings = await config.getHostSettings()
                    if (hostSettings.challenge.mockEnabled !== true) {
                        return Response.json({ error: "manual challenge add is only available when mock mode is enabled" }, { status: 400 })
                    }

                    const body = (await req.json()) as Record<string, unknown>
                    const flags = Array.isArray(body.flags) ? body.flags.map((item) => String(item)).filter((item) => item.trim().length > 0) : []
                    const entrypoint = Array.isArray(body.entrypoint)
                        ? body.entrypoint.map((item) => String(item)).filter((item) => item.trim().length > 0)
                        : null
                    const rawId = String(body.id ?? "").trim()
                    const id = rawId.startsWith("mock-") ? rawId : `mock-${rawId}`
                    const challenge = await daemon.challenge.createChallenge({
                        id,
                        title: String(body.title ?? ""),
                        difficulty: String(body.difficulty ?? ""),
                        description: String(body.description ?? ""),
                        level: Number(body.level ?? 0),
                        total_score: Number(body.total_score ?? 0),
                        total_got_score: Number(body.total_got_score ?? 0),
                        flag_count: flags.length,
                        flag_got_count: Number(body.flag_got_count ?? 0),
                        hint_viewed: body.hint_viewed === true,
                        hint_content: String(body.hint_content ?? "").trim() || null,
                        instance_status: "stopped",
                        entrypoint,
                        flags,
                    })
                    return Response.json(challenge)
                },
            },
            "/api/challenges/stats-overview": {
                async GET() {
                    const challenges = await daemon.challenge.listChallengesSafe("challenge-api:stats-overview")
                    const entries = await Promise.all(
                        challenges.map(async (challenge) => {
                            const [statsResult, submissions] = await Promise.all([
                                daemon.challenge.refreshStats(challenge.id),
                                daemon.challenge.listSubmissionLogs(challenge.id),
                            ])
                            return {
                                challenge,
                                stats: statsResult.stats,
                                solver_stats: statsResult.solver_stats,
                                submissions,
                            }
                        }),
                    )
                    return Response.json(buildChallengeStatsOverview(entries))
                },
            },
            "/api/challenges/:id/attack-timeline": {
                async GET(req) {
                    const challengeId = req.params.id
                    const challenge = await daemon.challenge.getChallenge(challengeId)
                    if (!challenge) {
                        return Response.json({ error: "challenge not found" }, { status: 404 })
                    }
                    return Response.json(await buildAttackTimelinePayload(challengeId))
                },
            },
            "/api/challenges/:id/attack-timeline/stream": {
                async GET(req) {
                    const challengeId = req.params.id
                    const challenge = await daemon.challenge.getChallenge(challengeId)
                    if (!challenge) {
                        return Response.json({ error: "challenge not found" }, { status: 404 })
                    }
                    return openSse(
                        req,
                        (controller) => {
                            const subscribers = challengeTimelineSubscribers.get(challengeId) ?? new Set<ReadableStreamDefaultController<Uint8Array>>()
                            subscribers.add(controller)
                            challengeTimelineSubscribers.set(challengeId, subscribers)
                            runInBackground(`push-challenge-timeline:${challengeId}`, pushChallengeTimeline(controller, challengeId))
                        },
                        (controller) => {
                            const subscribers = challengeTimelineSubscribers.get(challengeId)
                            subscribers?.delete(controller)
                            if (subscribers?.size === 0) challengeTimelineSubscribers.delete(challengeId)
                        },
                    )
                },
            },
            "/api/challenges/:id": {
                async GET(req) {
                    const challengeId = req.params.id
                    const challenge = await daemon.challenge.getChallenge(challengeId)
                    if (!challenge) {
                        return Response.json({ error: "challenge not found" }, { status: 404 })
                    }
                    const [memory, ideas, attempts, submissions, solvers, statsResult] = await Promise.all([
                        daemon.challenge.listMemory(challengeId),
                        daemon.challenge.listIdeas(challengeId),
                        daemon.challenge.listAttemptLogs(challengeId),
                        daemon.challenge.listSubmissionLogs(challengeId),
                        containers.listAll(),
                        daemon.challenge.refreshStats(challengeId),
                    ])
                    return Response.json({
                        challenge,
                        memory,
                        ideas,
                        attempts,
                        submissions,
                        stats: statsResult.stats,
                        solver_stats: statsResult.solver_stats,
                        solvers: solvers.filter((solver) => solver.challengeId === challengeId),
                    })
                },
            },
            "/api/challenges/:id/solver-sessions.zip": {
                async GET(req) {
                    try {
                        const challengeId = req.params.id
                        const challenge = await daemon.challenge.getChallenge(challengeId)
                        if (!challenge) {
                            return Response.json({ error: "challenge not found" }, { status: 404 })
                        }

                        const attempts = await daemon.challenge.listAttemptLogs(challengeId)
                        const archive = await buildChallengeSolverSessionArchive(challengeId, attempts)
                        return new Response(archive.stream, {
                            headers: {
                                "Cache-Control": "no-store",
                                "Content-Disposition": `attachment; filename="${archive.fileName}"`,
                                "Content-Type": "application/zip",
                            },
                        })
                    } catch (error) {
                        const message = error instanceof Error ? error.message : String(error)
                        const status = message.startsWith("no solver sessions found") ? 404 : 500
                        return errorResponse(message, status)
                    }
                },
            },
            "/api/challenges/:id/memory": {
                async POST(req) {
                    try {
                        const body = (await req.json().catch(() => ({}))) as {
                            kind?: "fact" | "evidence" | "failure" | "note" | "hint"
                            content?: string
                            refs?: string[]
                            source?: string
                        }
                        const entry = await daemon.challenge.appendMemory({
                            challengeId: req.params.id,
                            kind: body.kind ?? "note",
                            content: body.content ?? "",
                            refs: Array.isArray(body.refs) ? body.refs : [],
                            source: body.source?.trim() || "challenge-ui",
                        })
                        return Response.json(entry)
                    } catch (error) {
                        return errorResponse(error instanceof Error ? error.message : String(error), 500)
                    }
                },
            },
            "/api/challenges/:id/memory/:entryId": {
                async PATCH(req) {
                    try {
                        const body = (await req.json().catch(() => ({}))) as {
                            kind?: "fact" | "evidence" | "failure" | "note" | "hint"
                            content?: string
                            refs?: string[]
                            source?: string
                        }
                        const entry = await daemon.challenge.updateMemory(req.params.id, req.params.entryId, {
                            kind: body.kind,
                            content: body.content,
                            refs: Array.isArray(body.refs) ? body.refs : body.refs === undefined ? undefined : [],
                            source: body.source,
                        })
                        return Response.json(entry)
                    } catch (error) {
                        return errorResponse(error instanceof Error ? error.message : String(error), 500)
                    }
                },
                async DELETE(req) {
                    try {
                        const entry = await daemon.challenge.deleteMemory(req.params.id, req.params.entryId)
                        return Response.json(entry)
                    } catch (error) {
                        return errorResponse(error instanceof Error ? error.message : String(error), 500)
                    }
                },
            },
            "/api/challenges/:id/ideas": {
                async POST(req) {
                    try {
                        const body = (await req.json().catch(() => ({}))) as {
                            content?: string
                            status?: "pending" | "testing" | "verified" | "failed" | "skipped"
                            result?: string
                        }
                        const result = await daemon.challenge.addIdea(req.params.id, {
                            content: body.content ?? "",
                            status: body.status,
                            result: body.result,
                        })
                        return Response.json(result)
                    } catch (error) {
                        return errorResponse(error instanceof Error ? error.message : String(error), 500)
                    }
                },
            },
            "/api/challenges/:id/ideas/:ideaId": {
                async PATCH(req) {
                    try {
                        const body = (await req.json().catch(() => ({}))) as {
                            content?: string
                            status?: "pending" | "testing" | "verified" | "failed" | "skipped"
                            result?: string
                        }
                        const item = await daemon.challenge.updateIdea(req.params.id, req.params.ideaId, {
                            content: body.content,
                            status: body.status,
                            result: body.result,
                        })
                        return Response.json(item)
                    } catch (error) {
                        return errorResponse(error instanceof Error ? error.message : String(error), 500)
                    }
                },
                async DELETE(req) {
                    try {
                        const item = await daemon.challenge.deleteIdea(req.params.id, req.params.ideaId)
                        return Response.json(item)
                    } catch (error) {
                        return errorResponse(error instanceof Error ? error.message : String(error), 500)
                    }
                },
            },
            "/api/challenges/:id/solvers": {
                async POST(req) {
                    try {
                        if (!runtimeReady) {
                            return Response.json({ error: runtimeInitError ?? "Runtime is still initializing, please wait..." }, { status: 503 })
                        }
                        const body = (await req.json().catch(() => ({}))) as { promptName?: string }
                        if (!body.promptName?.trim()) {
                            return Response.json({ error: "missing promptName" }, { status: 400 })
                        }
                        const solver = await daemon.challenge.launchSolver(req.params.id, body.promptName)
                        runInBackground("launch-challenge-solver:runtime-snapshot", broadcastRuntimeSnapshot())
                        runInBackground(`launch-challenge-solver:details:${solver.id}`, broadcastSolverDetails(solver.id))
                        ;(async () => {
                            await new Promise(r => setTimeout(r, 3000))
                            runInBackground("launch-challenge-solver:runtime-snapshot+3s", broadcastRuntimeSnapshot())
                            runInBackground(`launch-challenge-solver:details+3s:${solver.id}`, broadcastSolverDetails(solver.id))
                        })().catch(() => {})
                        return Response.json(solver)
                    } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e)
                        return Response.json({ error: msg }, { status: 500 })
                    }
                },
            },

            // ── MCP Servers ──
            "/api/config/mcp": {
                GET() {
                    return Response.json(config.listMcpServers())
                },
                async POST(req) {
                    const { name, server } = await req.json()
                    await config.addMcpServer(name, server)
                    return Response.json({ ok: true })
                },
                async DELETE(req) {
                    const { name } = await req.json()
                    await config.removeMcpServer(name)
                    return Response.json({ ok: true })
                },
                async PATCH(req) {
                    const { name, server, newName } = await req.json()
                    if (newName && newName !== name) {
                        await config.renameMcpServer(name, newName)
                    }
                    if (server) {
                        await config.updateMcpServer(newName || name, server)
                    }
                    return Response.json({ ok: true })
                },
            },

            "/api/config/mcp-probe": {
                async POST(req) {
                    const { name, server } = await req.json()
                    try {
                        if (server) {
                            const result = await config.probeMcpDraftServer(server, name ?? "draft")
                            return Response.json(result)
                        }
                        const result = name ? await config.probeMcpServer(name) : await config.probeAllMcpServers()
                        return Response.json(result)
                    } catch (e: any) {
                        return Response.json({ error: e.message }, { status: 500 })
                    }
                },
            },

            "/api/config/mcp-settings": {
                GET() {
                    return Response.json(config.getMcpSettings() ?? {})
                },
                async POST(req) {
                    const settings = await req.json()
                    await config.setMcpSettings(settings)
                    return Response.json({ ok: true })
                },
            },

            // ── Built-in Reference ──
            "/api/config/built-in/providers": {
                GET() {
                    return Response.json(config.listBuiltInProviders())
                },
            },
            "/api/config/built-in/protocols": {
                GET() {
                    return Response.json(config.listSupportedProtocols())
                },
            },
            "/api/config/built-in/models/:provider": {
                GET(req) {
                    const provider = req.params.provider
                    try {
                        const models = config.listBuiltInModels(provider as any)
                        return Response.json(models)
                    } catch {
                        return Response.json([])
                    }
                },
            },
            "/api/config/built-in/model-lookup": {
                GET(req) {
                    const url = new URL(req.url)
                    const api = url.searchParams.get("api")?.trim()
                    const modelId = url.searchParams.get("modelId")?.trim()
                    if (!api || !modelId) return Response.json(null)
                    const model = config.findBuiltInModelByApiAndId(api, modelId)
                    return Response.json(model ?? null)
                },
            },
            "/api/config/discover-models/:provider": {
                async GET(req) {
                    const provider = req.params.provider
                    try {
                        const models = await config.discoverModels(provider)
                        return Response.json(models)
                    } catch (error) {
                        console.error(`[config:discover-models:${provider}]`, formatError(error))
                        const message = error instanceof Error ? error.message : String(error)
                        return Response.json({ error: message }, { status: 500 })
                    }
                },
            },

            // ── AI 接入增强：一键导入 / 批量添加 / 模型快速切换 / 健康看板 ──

            "/api/config/quick-import": {
                async POST(req) {
                    const body = (await req.json().catch(() => ({}))) as {
                        raw?: string
                        name?: string
                        protocol?: string
                        baseUrl?: string
                        apiKey?: string
                        headers?: Record<string, string>
                        compat?: Record<string, unknown>
                        models?: string[]
                        bindPromptName?: string
                        bindModelIndex?: number
                    }
                    try {
                        const result = await config.quickImport(body)
                        console.log(
                            `[config:quick-import] provider=${result.providerId ?? "(rejected)"} models=${result.modelResults.length}` +
                                (result.boundPrompt ? ` bound→${result.boundPrompt}` : ""),
                        )
                        return Response.json(result)
                    } catch (error) {
                        console.error("[config:quick-import]", formatError(error))
                        const message = error instanceof Error ? error.message : String(error)
                        return Response.json({ error: message }, { status: 400 })
                    }
                },
            },

            "/api/config/model-prefs/batch": {
                async POST(req) {
                    const body = (await req.json().catch(() => ({}))) as { entries?: import("../../core/src/config/providers/types").ModelConfigEntry[] }
                    const entries = Array.isArray(body.entries) ? body.entries : []
                    try {
                        const results = await config.batchAddModelPrefs(entries)
                        const added = results.filter((r) => !r.rejected).length
                        console.log(`[config:model-prefs:batch] ${added}/${results.length} added`)
                        return Response.json({ results })
                    } catch (error) {
                        console.error("[config:model-prefs:batch]", formatError(error))
                        const message = error instanceof Error ? error.message : String(error)
                        return Response.json({ error: message }, { status: 400 })
                    }
                },
            },

            "/api/config/prompt-model": {
                async POST(req) {
                    const body = (await req.json().catch(() => ({}))) as { name?: string; model?: string }
                    const name = typeof body.name === "string" ? body.name.trim() : ""
                    if (!name) return Response.json({ error: "missing prompt name" }, { status: 400 })
                    try {
                        const prompt = await config.setPromptModel(name, body.model)
                        if (!prompt) return Response.json({ ok: true })
                        return Response.json(prompt)
                    } catch (error) {
                        console.error("[config:prompt-model]", formatError(error))
                        const message = error instanceof Error ? error.message : String(error)
                        return Response.json({ error: message }, { status: 400 })
                    }
                },
            },

            "/api/config/test-provider": {
                async POST(req) {
                    const body = (await req.json().catch(() => ({}))) as { id?: string }
                    const id = typeof body.id === "string" ? body.id.trim() : ""
                    if (!id) return Response.json({ error: "missing provider id" }, { status: 400 })
                    try {
                        const result = await config.testProvider(id)
                        console.log(`[config:test-provider] ${result.name ?? id}: ok=${result.ok} latency=${result.latencyMs}ms models=${result.modelCount ?? "-"}`)
                        return Response.json(result)
                    } catch (error) {
                        console.error("[config:test-provider]", formatError(error))
                        const message = error instanceof Error ? error.message : String(error)
                        return Response.json({ providerId: id, ok: false, latencyMs: 0, error: message }, { status: 500 })
                    }
                },
            },

            "/api/config/test-providers": {
                async GET() {
                    try {
                        const results = await config.testAllProviders()
                        return Response.json(results)
                    } catch (error) {
                        console.error("[config:test-providers]", formatError(error))
                        const message = error instanceof Error ? error.message : String(error)
                        return Response.json({ error: message }, { status: 500 })
                    }
                },
            },

            // ── Containers ──
            "/api/runtime/status": {
                async GET() {
                    if (!runtimeReady) {
                        return Response.json({ docker: false, solvers: 0, initializing: true, initError: runtimeInitError })
                    }
                    const docker = await containers.ping()
                    return Response.json({ docker, solvers: containers.list().length })
                },
            },
            "/api/runtime/solvers": {
                async GET() {
                    const solvers = await containers.listAll()
                    // Sort: running first, stopped/error last
                    const STATUS_ORDER: Record<string, number> = { running: 0, starting: 1, stopping: 2, stopped: 3, error: 4 }
                    solvers.sort((a: { status: string }, b: { status: string }) => {
                        const orderA = STATUS_ORDER[a.status] ?? 99
                        const orderB = STATUS_ORDER[b.status] ?? 99
                        return orderA - orderB
                    })
                    return Response.json(solvers)
                },
                async POST(req) {
                    if (!runtimeReady) {
                        return Response.json({ error: runtimeInitError ?? "Runtime is still initializing, please wait..." }, { status: 503 })
                    }
                    const { promptName, task, env } = await req.json()
                    if (!promptName) return Response.json({ error: "missing promptName" }, { status: 400 })
                    if (!task) return Response.json({ error: "missing task" }, { status: 400 })
                    try {
                        // Validate prompt exists before starting container
                        const prompt = await config.getPrompt(promptName)
                        if (!prompt) return Response.json({ error: "prompt not found" }, { status: 404 })
                        if (prompt.meta.isSubagent) return Response.json({ error: "subagent prompt cannot be started as solver" }, { status: 400 })

                        const requestSolverEnv = env && typeof env === "object" ? (env as Record<string, string>) : {}
                        const solver = await containers.launch(promptName, task, requestSolverEnv)
                        const challengeId = requestSolverEnv[CHALLENGE_ENV_CHALLENGE_ID]?.trim()
                        if (challengeId) {
                            await daemon.challenge.appendAttemptLog({
                                challengeId,
                                solverId: solver.id,
                                promptName,
                                task,
                            })
                        }
                        // 立即广播一次
                        runInBackground("launch-runtime-solver:runtime-snapshot", broadcastRuntimeSnapshot())
                        runInBackground(`launch-runtime-solver:details:${solver.id}`, broadcastSolverDetails(solver.id))
                        // 延迟二次广播：确保模型开始产生事件后 UI 能拿到最新状态
                        // solver 启动后模型需要 ~1-3s 才开始推理，立即广播只能看到 "running"
                        ;(async () => {
                            await new Promise(r => setTimeout(r, 3000))
                            runInBackground("launch-runtime-solver:runtime-snapshot+3s", broadcastRuntimeSnapshot())
                            runInBackground(`launch-runtime-solver:details+3s:${solver.id}`, broadcastSolverDetails(solver.id))
                        })().catch(() => {})
                        return Response.json(solver)
                    } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e)
                        return Response.json({ error: msg }, { status: 500 })
                    }
                },
            },
            "/api/runtime/stream": {
                GET(req) {
                    return openSse(
                        req,
                        (controller) => {
                            runtimeSubscribers.add(controller)
                            runInBackground("push-runtime-snapshot", pushRuntimeSnapshot(controller))
                        },
                        (controller) => {
                            runtimeSubscribers.delete(controller)
                        },
                    )
                },
            },
            "/api/runtime/solvers/:id": {
                async GET(req) {
                    const solver = await resolveSolverDetailsPayload(req.params.id)
                    if (!solver) return Response.json({ error: "not found" }, { status: 404 })
                    return Response.json(solver)
                },
                async DELETE(req) {
                    try {
                        const solver = containers.get(req.params.id) ?? (await containers.listAll()).find((item) => item.id === req.params.id)
                        if (!solver) return Response.json({ error: "not found" }, { status: 404 })

                        if (solver.status === "starting" || solver.status === "running" || solver.status === "stopping") {
                            await containers.stopSolver(req.params.id)
                        } else {
                            await containers.deleteSolver(req.params.id)
                        }

                        runInBackground("delete-runtime-solver:runtime-snapshot", broadcastRuntimeSnapshot())
                        runInBackground(`delete-runtime-solver:details:${req.params.id}`, broadcastSolverDetails(req.params.id))
                        return Response.json({ ok: true })
                    } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e)
                        const status = msg.includes("still running") ? 400 : 500
                        return Response.json({ error: msg }, { status })
                    }
                },
            },
            "/api/runtime/solvers/:id/stream": {
                GET(req) {
                    const solverId = req.params.id
                    return openSse(
                        req,
                        (controller) => {
                            const subscribers = solverSubscribers.get(solverId) ?? new Set<ReadableStreamDefaultController<Uint8Array>>()
                            subscribers.add(controller)
                            solverSubscribers.set(solverId, subscribers)
                            runInBackground(`push-solver-details:${solverId}`, pushSolverDetails(controller, solverId))
                        },
                        (controller) => {
                            const subscribers = solverSubscribers.get(solverId)
                            subscribers?.delete(controller)
                            if (subscribers && subscribers.size === 0) solverSubscribers.delete(solverId)
                        },
                    )
                },
            },
            "/api/runtime/solvers/:id/command": {
                async POST(req) {
                    const body = await req.json()
                    try {
                        containers.sendCommand(req.params.id, body)
                        return Response.json({ ok: true })
                    } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e)
                        return Response.json({ error: msg }, { status: 404 })
                    }
                },
            },
            // ── Solver 启动日志 API ──
            "/api/runtime/solvers/:id/startup-log": {
                async GET(req) {
                    const solverId = req.params.id
                    if (!solverId) return Response.json({ error: "missing id" }, { status: 400 })
                    try {
                        const logPath = resolve(solverDir(solverId), "startup.log")
                        const file = Bun.file(logPath)
                        if (!(await file.exists())) return Response.json({ lines: [], exists: false })
                        const text = await file.text()
                        const lines = text.split("\n").filter(Boolean)
                        return Response.json({ lines, exists: true, count: lines.length })
                    } catch {
                        return Response.json({ lines: [], exists: false })
                    }
                },
            },
            // ── Provider 诊断 API ──
            "/api/config/provider-debug": {
                async GET() {
                    try {
                        const data = await (config as any).readModelsJson?.() ?? { providers: {} }
                        const result: Record<string, unknown> = {}
                        for (const [name, cfg] of Object.entries(data.providers as Record<string, any>)) {
                            const base = (cfg as any)?.baseUrl ?? ""
                            const models = ((cfg as any)?.models ?? []).map((m: any) => ({
                                id: m.id ?? "?",
                                compat: m.compat ?? null,
                            }))
                            result[name] = { baseUrl: base, models }
                        }
                        return Response.json(result)
                    } catch {
                        return Response.json({ error: "failed to read models.json" }, { status: 500 })
                    }
                },
            },

            // ── Docker 容器清理 API ──
            "/api/runtime/cleanup-stopped": {
                async DELETE() {
                    try {
                        const result = await containers.cleanupStoppedContainers()
                        runInBackground("cleanup-runtime-snapshot", broadcastRuntimeSnapshot())
                        return Response.json(result)
                    } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e)
                        return Response.json({ error: msg }, { status: 500 })
                    }
                },
            },

            // ── 停止容器预览（孤儿 + 磁盘占用），供清理确认对话框展示 ──
            "/api/runtime/orphans": {
                async GET() {
                    try {
                        const [orphans, disk] = await Promise.all([
                            containers.listOrphanContainers(),
                            containers.systemDf(),
                        ])
                        return Response.json({ orphans, disk })
                    } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e)
                        return Response.json({ error: msg }, { status: 500 })
                    }
                },
            },
            "/api/runtime/prune-build-cache": {
                async POST() {
                    try {
                        const result = await containers.pruneBuildCache()
                        runInBackground("cleanup-runtime-snapshot", broadcastRuntimeSnapshot())
                        return Response.json(result)
                    } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e)
                        return Response.json({ error: msg }, { status: 500 })
                    }
                },
            },

            // ── 容器报告 API（每个容器的最佳成果 + 最近活动）──
            "/api/reports/solvers": {
                async GET() {
                    const severityScore: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
                    const allSolvers = await containers.listAll()
                    const reports = await Promise.all(
                        allSolvers.map(async (solver) => {
                            try {
                                const aggregated = await aggregateSolverSessionData(solver.id)
                                // 无会话数据（Solver 尚未产生任何消息）
                                if (!aggregated) {
                                    const isLive = solver.status === "running" || solver.status === "starting"
                                    return {
                                        solverId: solver.id,
                                        name: solver.name,
                                        promptName: solver.promptName,
                                        challengeId: solver.challengeId ?? null,
                                        status: solver.status,
                                        createdAt: solver.createdAt,
                                        error: solver.error ?? null,
                                        bestFinding: null,
                                        findingsCount: 0,
                                        objectivesAchieved: [] as string[],
                                        recentActivity: isLive ? "Solver 运行中，尚未产生输出…" : "无会话数据（Solver 未产生消息）",
                                        keyOutputs: [] as string[],
                                    }
                                }
                                // 有会话但未匹配到漏洞模式
                                if (!aggregated.vulnEvidence?.length && !aggregated.assistantFindings?.length) {
                                    const conclusion =
                                        aggregated.keyOutputs?.length > 0
                                            ? aggregated.keyOutputs[0]
                                            : aggregated.messageCount > 0
                                              ? `本次渗透未发现经过验证的可利用漏洞（共 ${aggregated.messageCount} 条消息，${aggregated.toolCalls?.length ?? 0} 次工具调用）`
                                              : "本次渗透未发现经过验证的可利用漏洞"
                                    return {
                                        solverId: solver.id,
                                        name: solver.name,
                                        promptName: solver.promptName,
                                        challengeId: solver.challengeId ?? null,
                                        status: solver.status,
                                        createdAt: solver.createdAt,
                                        error: solver.error ?? null,
                                        bestFinding: null,
                                        findingsCount: 0,
                                        objectivesAchieved: [] as string[],
                                        recentActivity: conclusion,
                                        keyOutputs: aggregated.keyOutputs?.slice(0, 5) ?? [],
                                    }
                                }
                                // 有成果
                                const sorted = [...(aggregated.vulnEvidence ?? [])].sort(
                                    (a, b) => (severityScore[a.severity] ?? 99) - (severityScore[b.severity] ?? 99),
                                )
                                const types = new Set(sorted.map((v) => v.type))
                                const objectives: string[] = []
                                if (types.has("rce")) objectives.push("RCE")
                                if (types.has("shell") || types.has("file_upload")) objectives.push("Shell")
                                if (types.has("source_leak")) objectives.push("Source")
                                if (types.has("credential_leak")) objectives.push("Credentials")
                                if (types.has("sqli")) objectives.push("SQLi")
                                if (types.has("ssti")) objectives.push("SSTI")

                                return {
                                    solverId: solver.id,
                                    name: solver.name,
                                    promptName: solver.promptName,
                                    challengeId: solver.challengeId ?? null,
                                    status: solver.status,
                                    createdAt: solver.createdAt,
                                    error: solver.error ?? null,
                                    bestFinding: sorted[0] ?? null,
                                    findingsCount: aggregated.vulnEvidence?.length ?? 0,
                                    objectivesAchieved: objectives,
                                    recentActivity: aggregated.keyOutputs?.[0] ?? null,
                                    keyOutputs: aggregated.keyOutputs?.slice(0, 5) ?? [],
                                }
                            } catch {
                                // 会话目录不存在或其他读取错误
                                return {
                                    solverId: solver.id,
                                    name: solver.name,
                                    promptName: solver.promptName,
                                    challengeId: solver.challengeId ?? null,
                                    status: solver.status,
                                    createdAt: solver.createdAt,
                                    error: solver.error ?? null,
                                    bestFinding: null,
                                    findingsCount: 0,
                                    objectivesAchieved: [] as string[],
                                    recentActivity: "无法读取 Solver 会话数据（会话目录可能尚未创建或已被清理）",
                                    keyOutputs: [] as string[],
                                }
                            }
                        }),
                    )
                    return Response.json(reports)
                },
            },
            "/api/reports/solvers/:id": {
                async GET(req) {
                    const solverId = req.params.id
                    if (!solverId) return Response.json({ error: "missing solver id" }, { status: 400 })
                    try {
                        const [aggregated, journal] = await Promise.all([
                            aggregateSolverSessionData(solverId),
                            readProgressJournal(solverId),
                        ])
                        const progress = buildProgressReport(solverId, journal)
                        if (!aggregated) {
                            return Response.json({
                                solverId,
                                found: false,
                                reason: "无会话数据（Solver 未产生消息或会话目录不存在）",
                                progress,
                            })
                        }
                        return Response.json({
                            solverId,
                            found: true,
                            task: aggregated.task,
                            promptName: aggregated.promptName,
                            modelName: aggregated.modelName ?? null,
                            createdAt: aggregated.createdAt,
                            messageCount: aggregated.messageCount,
                            status: aggregated.status,
                            error: aggregated.error ?? null,
                            // 完整漏洞证据（未验证的也包含）
                            vulnEvidence: aggregated.vulnEvidence ?? [],
                            // 全部 Assistant 分析发现
                            assistantFindings: aggregated.assistantFindings ?? [],
                            // 全部工具调用摘要
                            toolCalls: aggregated.toolCalls ?? [],
                            // 关键输出
                            keyOutputs: aggregated.keyOutputs ?? [],
                            // 进度报告
                            progress,
                        })
                    } catch {
                        return Response.json({ solverId, found: false, reason: "读取报告失败" }, { status: 500 })
                    }
                },
            },

            // ── 内存检测 API（用于 Planner 获取内存使用率）──
            "/api/system/memory": {
                async GET() {
                    try {
                        const proc = Bun.spawnSync(["free", "-h"], { stdout: "pipe" })
                        const memory = new TextDecoder().decode(proc.stdout).trim()
                        return Response.json({ memory })
                    } catch {
                        return Response.json({ error: "无法获取内存信息" }, { status: 500 })
                    }
                },
            },
        },
        development: {
            hmr: true,
            console: true,
        },
    })

    // ── Auto-register browser/captcha MCP servers (from ui-pentest) ──
    const MCP_SERVERS_DIR = resolve(import.meta.dir, "..", "..", "ui-pentest", "src", "mcp-servers")
    const BUILTIN_MCP_SERVERS = [
        { name: "browser-automation", script: "browser-automation.ts" },
        { name: "captcha-solver", script: "captcha-solver.ts" },
    ]
    try {
        const existingServers = config.listMcpServers()
        let added = 0
        for (const srv of BUILTIN_MCP_SERVERS) {
            if (existingServers.some(e => e.name === srv.name)) continue
            await config.addMcpServer(srv.name, {
                command: "bun",
                args: ["run", resolve(MCP_SERVERS_DIR, srv.script)],
                lifecycle: "lazy",
            })
            added++
        }
        if (added > 0) console.log(`[web] Auto-registered ${added} MCP servers: browser-automation, captcha-solver`)
    } catch (e) {
        console.error("[web] MCP auto-register failed:", formatError(e))
    }

    console.log(`Web UI running at http://${hostname}:${port}`)
    return server
}
