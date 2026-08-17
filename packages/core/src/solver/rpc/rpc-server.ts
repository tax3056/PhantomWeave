/**
 * Solver RPC server — runs inside the container.
 *
 * Protocol follows pi-coding-agent SDK RPC (rpc-types.ts / rpc-mode.ts):
 *
 * Bootstrap (solver-specific, not part of SDK RPC):
 *   1. Read a single JSONL line from stdin: SolverInitPayload
 *   2. Resolve prompt config → create AgentSession
 *   3. Emit { type: "response", command: "init", success: true }
 *
 * After bootstrap, stdin/stdout follow the SDK RPC protocol exactly:
 *   - stdin:  RpcCommand  (all SDK commands)
 *   - stdout: RpcResponse | AgentSessionEvent
 */

import type { AgentSession, AgentSessionEvent } from "@mariozechner/pi-coding-agent"
import { createSolverSession } from "../session"
import type { SolverInitPayload, RpcCommand, RpcResponse } from "./rpc-types"
import { serializeJsonLine, attachJsonlLineReader } from "./jsonl"
import { resolveHostBridgeResponse } from "../../challenge/host-bridge-client"

export interface RunSolverRpcOptions {
    env?: string[]
}

// ── Helpers ──

function output(value: unknown) {
    process.stdout.write(serializeJsonLine(value))
}

function success(id: string | undefined, command: string, data?: unknown): RpcResponse {
    if (data === undefined) return { id, type: "response", command, success: true }
    return { id, type: "response", command, success: true, data }
}

function error(id: string | undefined, command: string, message: string): RpcResponse {
    return { id, type: "response", command, success: false, error: message }
}

function shouldForwardEvent(event: AgentSessionEvent) {
    if (event.type === "message_update") return false
    if (event.type === "tool_execution_update") return event.toolName === "subagent"
    return true
}

/**
 * Check if an error message indicates a transient network issue.
 * Transient errors are worth retrying: socket closures, DNS failures,
 * connection drops, and temporary server unavailability.
 */
function isTransientNetworkError(message: string): boolean {
    const lower = message.toLowerCase()

    // Socket / connection closure patterns (Bun & Node.js)
    if (
        lower.includes("socket connection was closed") ||
        lower.includes("connection closed") ||
        lower.includes("connection error") ||
        lower.includes("connection lost") ||
        lower.includes("connection terminated") ||
        lower.includes("connection aborted") ||
        lower.includes("network error") ||
        lower.includes("network failure") ||
        lower.includes("fetch failed") ||
        lower.includes("request failed") ||
        lower.includes("failed to fetch") ||
        lower.includes("failed to connect")
    ) {
        return true
    }

    // TCP / socket level errors
    if (
        lower.includes("broken pipe") ||
        lower.includes("epipe") ||
        lower.includes("econnaborted") ||
        lower.includes("enetunreach") ||
        lower.includes("enetdown") ||
        lower.includes("enotfound") ||
        lower.includes("ehostunreach") ||
        lower.includes("ehostdown") ||
        lower.includes("protocol error") ||
        lower.includes("tls error") ||
        lower.includes("ssl error") ||
        lower.includes("handshake")
    ) {
        return true
    }

    // DNS resolution failures
    if (
        lower.includes("dns") ||
        lower.includes("getaddrinfo") ||
        lower.includes("name resolution")
    ) {
        return true
    }

    // HTTP/2 protocol errors
    if (
        lower.includes("http2") ||
        lower.includes("h2 protocol") ||
        lower.includes("stream closed") ||
        lower.includes("goaway")
    ) {
        return true
    }

    // Rate limiting / temporary server unavailability
    if (
        lower.includes("429") ||
        lower.includes("503") ||
        lower.includes("502") ||
        lower.includes("504") ||
        lower.includes("service unavailable") ||
        lower.includes("temporarily unavailable") ||
        lower.includes("too many requests") ||
        lower.includes("rate limit")
    ) {
        return true
    }

    return false
}

function applyEnvPairs(pairs?: string[]) {
    if (!pairs) return
    for (const pair of pairs) {
        const raw = pair.trim()
        if (!raw) continue
        const eqIndex = raw.indexOf("=")
        if (eqIndex <= 0) {
            throw new Error(`invalid --env pair: ${raw}`)
        }
        const key = raw.slice(0, eqIndex).trim()
        const value = raw.slice(eqIndex + 1)
        if (!key) {
            throw new Error(`invalid --env key: ${raw}`)
        }
        process.env[key] = value
    }
}

// ── Server ──

export async function runSolverRpc(options?: RunSolverRpcOptions): Promise<never> {
    applyEnvPairs(options?.env)

    // 1. Bootstrap — read init payload (first JSONL line from stdin)
    const raw = await new Promise<string>((resolve, reject) => {
        const detach = attachJsonlLineReader(process.stdin, (line) => { detach(); resolve(line) })
        process.stdin.on("end", () => reject(new Error("stdin closed before init")))
    })

    let init: SolverInitPayload
    try {
        init = JSON.parse(raw) as SolverInitPayload
    } catch {
        output(error(undefined, "init", `invalid JSON: ${raw.slice(0, 100)}`))
        process.exit(1)
    }
    if (!init.solverId || !init.promptName) {
        output(error(undefined, "init", "missing solverId or promptName"))
        process.exit(1)
    }

    // 2. Create session
    let session: AgentSession
    try {
        const result = await createSolverSession(init)
        session = result.session
    } catch (err) {
        output(error(undefined, "init", err instanceof Error ? err.message : String(err)))
        process.exit(1)
    }

    // 3. Forward events + start initial prompt
    session.subscribe((event: AgentSessionEvent) => {
        if (!shouldForwardEvent(event)) return
        output(event)
    })

    output(success(undefined, "init"))

    // ── Heartbeat: periodic stdout output to prevent false "stalled" detection ──
    // Outputs a heartbeat line every 30s so the runtime watchdog knows the solver
    // process is alive even during long-running LLM inference with no tool calls.
    let heartbeatCount = 0
    const heartbeat = setInterval(() => {
        heartbeatCount++
        console.error(`[heartbeat] #${heartbeatCount} still running...`)
    }, 30_000)

    session.prompt(init.task, { source: "rpc" }).catch(async (err) => {
        const errorMsg = err instanceof Error ? err.message : String(err)
        console.error(`[rpc] Initial prompt failed: ${errorMsg}`)

        // Retry transient errors up to 3 times with exponential backoff
        const isTransient = isTransientNetworkError(errorMsg)
        if (isTransient) {
            for (let retry = 1; retry <= 3; retry++) {
                const delay = Math.min(1000 * Math.pow(2, retry), 30000)
                console.error(`[rpc] Transient error — retry ${retry}/3 in ${delay}ms...`)
                await new Promise<void>((resolve) => setTimeout(resolve, delay))

                try {
                    await session.prompt(init.task, { source: "rpc" })
                    console.error(`[rpc] Retry ${retry} succeeded — solver running`)
                    return // Success — don't exit
                } catch (retryErr) {
                    const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr)
                    console.error(`[rpc] Retry ${retry} failed: ${retryMsg}`)
                    if (!isTransientNetworkError(retryMsg)) {
                        break // Non-transient error — stop retrying
                    }
                }
            }
        }

        output(error(undefined, "solver", errorMsg))
        clearInterval(heartbeat)
        session.dispose()
        process.exit(1)
    })

    // 4. Enter RPC command loop
    attachJsonlLineReader(process.stdin, (line) => {
        void handleInputLine(session, line)
    })

    // stdin may temporarily close (docker attach disconnect on server restart).
    // Do NOT exit — the solver stays alive. Docker `-i` keeps stdin open.
    // When the host re-attaches, follow-up commands resume normally.
    process.stdin.on("end", () => {
        console.error("[rpc] stdin closed — solver staying alive for re-attach")
    })

    return new Promise(() => {})
}

async function handleInputLine(session: AgentSession, line: string) {
    try {
        const cmd = JSON.parse(line) as RpcCommand
        const response = await handleCommand(session, cmd)
        output(response)
    } catch (e: unknown) {
        output(error(undefined, "parse", `Failed to parse command: ${e instanceof Error ? e.message : String(e)}`))
    }
}

export async function handleCommand(session: AgentSession, cmd: RpcCommand): Promise<RpcResponse> {
    const id = cmd.id

    switch (cmd.type) {
        // Prompting
        case "prompt": {
            // ── streaming 兜底 ──
            // 若 solver 正在 streaming(running)而调用方没指定 streamingBehavior,
            // session.prompt() 会抛 "Agent is already processing. Specify streamingBehavior
            // ('steer' or 'followUp') to queue the message." —— 该错误在 runtime.ts:2512 被
            // 当作 fatal "prompt error",把 solver 标成 error 状态(用户看到的就是
            // "发着发着就 error 了 / 容器 stopped")。
            // 兜底:streaming 中缺 streamingBehavior → 自动降级 followUp(排队,不打断当前轮),
            // 兜住前端/autonomous/remote 等所有调用方,避免误伤。
            let behavior = cmd.streamingBehavior
            let fellBack = false
            if (!behavior && session.isStreaming) {
                behavior = "followUp"
                fellBack = true
                console.error(`[rpc] prompt during streaming without streamingBehavior — auto-fallback to followUp (queue, no interrupt)`)
            }
            const runPrompt = () => session.prompt(cmd.message, { streamingBehavior: behavior, source: "rpc" })
            runPrompt().catch(async (e: Error) => {
                const errorMsg = e.message
                console.error(`[rpc] RPC prompt failed: ${errorMsg}`)

                // 再次兜底:极少数情况下 isStreaming 在调用瞬间为 false、调用后变 true,
                // SDK 仍抛 already-processing → 重试一次 followUp。
                if (!fellBack && /already processing|streamingBehavior/i.test(errorMsg)) {
                    console.error(`[rpc] prompt hit already-processing — retrying once with streamingBehavior=followUp`)
                    try {
                        await session.prompt(cmd.message, { streamingBehavior: "followUp", source: "rpc" })
                        console.error(`[rpc] followUp retry succeeded`)
                        return
                    } catch (retryErr) {
                        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr)
                        console.error(`[rpc] followUp retry failed: ${retryMsg}`)
                        output(error(id, "prompt", retryMsg))
                        return
                    }
                }

                // Retry transient errors with backoff before reporting failure
                if (isTransientNetworkError(errorMsg)) {
                    for (let retry = 1; retry <= 2; retry++) {
                        const delay = 1000 * Math.pow(2, retry)
                        console.error(`[rpc] Prompt transient error — retry ${retry}/2 in ${delay}ms...`)
                        await new Promise<void>((resolve) => setTimeout(resolve, delay))
                        try {
                            await runPrompt()
                            console.error(`[rpc] Prompt retry ${retry} succeeded`)
                            return // Success
                        } catch (retryErr) {
                            const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr)
                            console.error(`[rpc] Prompt retry ${retry} failed: ${retryMsg}`)
                            if (!isTransientNetworkError(retryMsg)) break
                        }
                    }
                }

                output(error(id, "prompt", errorMsg))
            })
            return success(id, "prompt")
        }

        case "steer": {
            await session.steer(cmd.message)
            return success(id, "steer")
        }

        case "follow_up": {
            await session.followUp(cmd.message)
            return success(id, "follow_up")
        }

        case "abort": {
            await session.abort()
            return success(id, "abort")
        }

        // State
        case "get_state": {
            return success(id, "get_state", {
                model: session.model,
                thinkingLevel: session.thinkingLevel,
                isStreaming: session.isStreaming,
                isCompacting: session.isCompacting,
                steeringMode: session.steeringMode,
                followUpMode: session.followUpMode,
                sessionFile: session.sessionFile,
                sessionId: session.sessionId,
                sessionName: session.sessionName,
                autoCompactionEnabled: session.autoCompactionEnabled,
                messageCount: session.messages.length,
                pendingMessageCount: session.pendingMessageCount,
            })
        }

        // Model
        case "set_model": {
            const models = await session.modelRegistry.getAvailable()
            const model = models.find((m) => m.provider === cmd.provider && m.id === cmd.modelId)
            if (!model) return error(id, "set_model", `Model not found: ${cmd.provider}/${cmd.modelId}`)
            await session.setModel(model)
            return success(id, "set_model", model)
        }

        case "cycle_model": {
            const result = await session.cycleModel()
            return success(id, "cycle_model", result ?? null)
        }

        case "get_available_models": {
            const models = await session.modelRegistry.getAvailable()
            return success(id, "get_available_models", { models })
        }

        // Thinking
        case "set_thinking_level": {
            session.setThinkingLevel(cmd.level)
            return success(id, "set_thinking_level")
        }

        case "cycle_thinking_level": {
            const level = session.cycleThinkingLevel()
            return success(id, "cycle_thinking_level", level ? { level } : null)
        }

        // Queue modes
        case "set_steering_mode": {
            session.setSteeringMode(cmd.mode)
            return success(id, "set_steering_mode")
        }

        case "set_follow_up_mode": {
            session.setFollowUpMode(cmd.mode)
            return success(id, "set_follow_up_mode")
        }

        // Compaction
        case "compact": {
            const result = await session.compact(cmd.customInstructions)
            return success(id, "compact", result)
        }

        case "set_auto_compaction": {
            session.setAutoCompactionEnabled(cmd.enabled)
            return success(id, "set_auto_compaction")
        }

        // Retry
        case "set_auto_retry": {
            session.setAutoRetryEnabled(cmd.enabled)
            return success(id, "set_auto_retry")
        }

        case "abort_retry": {
            session.abortRetry()
            return success(id, "abort_retry")
        }

        // Bash
        case "bash": {
            const result = await session.executeBash(cmd.command)
            return success(id, "bash", result)
        }

        case "abort_bash": {
            session.abortBash()
            return success(id, "abort_bash")
        }

        // Session
        case "get_session_stats": {
            return success(id, "get_session_stats", session.getSessionStats())
        }

        case "export_html": {
            const path = await session.exportToHtml(cmd.outputPath)
            return success(id, "export_html", { path })
        }

        case "get_fork_messages": {
            const messages = session.getUserMessagesForForking()
            return success(id, "get_fork_messages", { messages })
        }

        case "get_last_assistant_text": {
            const text = session.getLastAssistantText()
            return success(id, "get_last_assistant_text", { text })
        }

        case "set_session_name": {
            const name = cmd.name.trim()
            if (!name) return error(id, "set_session_name", "Session name cannot be empty")
            session.setSessionName(name)
            return success(id, "set_session_name")
        }

        // Messages
        case "get_messages": {
            return success(id, "get_messages", { messages: session.messages })
        }

        // Heartbeat — lightweight ping/pong to detect hung containers
        case "ping": {
            return success(id, "ping", { ts: Date.now() })
        }

        // Internal bridge response (host -> solver process)
        case "host_bridge_response": {
            resolveHostBridgeResponse(cmd.request_id, cmd.success, cmd.data, cmd.error)
            return success(id, "host_bridge_response")
        }

        default: {
            const unknown = cmd as { type: string }
            return error(id, unknown.type, `Unknown command: ${unknown.type}`)
        }
    }
}
