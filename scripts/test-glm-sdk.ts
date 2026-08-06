// 端到端验证 GLM-5.2 能否通过真实 SDK 路径（ConfigManager.resolveModelPref + pi-ai streamSimple）完成一轮工具调用。
import { ConfigManager } from "../packages/core/src/config/index"
import { streamSimple } from "@mariozechner/pi-ai"

const MODEL_PREF_ID = "dde51106" // GLM Proxy / glm-5.2 (penetration testing)

async function main() {
    const config = await ConfigManager.getInstance()
    console.log("[test] resolving model pref:", MODEL_PREF_ID)
    const { model, thinkingLevel } = await config.resolveModelPref(MODEL_PREF_ID)
    console.log("[test] resolved model:")
    console.log("  id          :", model.id)
    console.log("  api         :", model.api)
    console.log("  baseUrl     :", model.baseUrl)
    console.log("  provider    :", model.provider)
    console.log("  reasoning   :", model.reasoning)
    console.log("  compat      :", JSON.stringify(model.compat ?? null))
    console.log("  thinkingLvl :", thinkingLevel ?? "(none)")
    console.log("  headers     :", JSON.stringify(model.headers ?? null))

    const apiKey = config.getApiKeyValue(`provider:${(model as any).providerPrefId ?? "38a6e433"}`)
    console.log("[test] apiKey present:", !!apiKey, apiKey ? apiKey.slice(0, 8) + "..." : "")

    const context = {
        systemPrompt: "You are a pentest solver. Use the run_cmd tool to run shell commands.",
        messages: [
            { role: "user", content: [{ type: "text", text: "Use the run_cmd tool to run: echo SDK_TOOL_OK" }] },
        ],
        tools: [
            {
                name: "run_cmd",
                description: "Run a shell command and return stdout.",
                parameters: {
                    type: "object",
                    properties: { command: { type: "string", description: "shell command" } },
                    required: ["command"],
                },
            },
        ] as any,
    }

    console.log("[test] launching streamSimple (SDK real path)...")
    const startedAt = Date.now()
    const s = streamSimple(model as any, context as any, {
        apiKey: apiKey ?? undefined,
        maxTokens: 512,
        // reasoning 关闭，避免触发 thinking 格式（代理不支持）
        reasoning: false,
    } as any)

    let hadToolCall = false
    let hadText = false
    let stopReason: string | undefined
    let errorMsg: string | undefined
    let eventCount = 0

    for await (const ev of s) {
        eventCount++
        if (ev.type === "toolcall_start" || ev.type === "toolcall_end") {
            hadToolCall = true
            if (ev.type === "toolcall_end") {
                console.log("[test] toolcall_end:", JSON.stringify(ev.toolCall))
            }
        }
        if (ev.type === "text_delta") hadText = true
        if (ev.type === "error") {
            errorMsg = (ev.error as any)?.errorMessage ?? String(ev.error)
            console.log("[test] ERROR event:", errorMsg)
        }
        if (ev.type === "done") {
            stopReason = ev.reason
        }
        if (eventCount > 4000) {
            console.log("[test] safety: >4000 events, breaking")
            break
        }
    }

    const ms = Date.now() - startedAt
    console.log(`[test] done in ${ms}ms | events=${eventCount} | stop=${stopReason} | toolCall=${hadToolCall} | text=${hadText} | error=${errorMsg ?? "none"}`)
    if (hadToolCall && !errorMsg) {
        console.log("[test] PASS: GLM-5.2 SDK tool-calling loop works end-to-end.")
        process.exit(0)
    } else {
        console.log("[test] FAIL: did not complete a tool call.")
        process.exit(1)
    }
}

main().catch((e) => {
    console.error("[test] fatal:", e)
    process.exit(2)
})
