import { resolve } from "path"
import { ProxyAgent } from "undici"
import { defineTool } from "@mariozechner/pi-coding-agent"
import type { Static } from "@sinclair/typebox"
import { Type } from "@sinclair/typebox"
import { requestHostBridge } from "../../challenge/host-bridge-client"

// ── 加密请求工具（AICryptoProxy 融合） ──
//
// 让 solver 用「明文」打前端加密目标：发明文 body → 宿主加密 → 打目标 →
// 宿主解密响应 → 回明文给 solver。密钥在宿主侧，不下发容器。
//
// 与 upload_webshell / deserialize_exploit 同级，复用 Bun.fetch + AbortSignal.timeout 模式，
// 但修了一个已知短板：那两个工具用裸 fetch 绕过 SOCKS5 代理池（proxy-helper.sh:23 注明
// "DO NOT set HTTP_PROXY/HTTPS_PROXY"，但 Bun fetch 对 ALL_PROXY 行为不稳）。本工具显式读
// ALL_PROXY 走 undici ProxyAgent，确保加密请求也过出口 IP 池、不暴露真实 IP。
//
// 流程（对齐 plan）：
//   1) crypto_get_recipe(targetHost) → 容器拿「结构提示」（算法/字段映射/jsrpc action 名）
//   2) crypto_encrypt(plain body, targetHost) → 密文
//   3) fetch(target_url, {body: 密文}, SOCKS5 ProxyAgent)
//   4) crypto_decrypt(responseText, targetHost) → 明文响应
//
// scope-guard：本工具走 target_url 越权校验，复用 upload_webshell 的 target_url host
// 分支（scope-guard.ts:374-390），由 payloadToolsEnabled>=false 解锁（非 SRC 模式可用）。

const DEFAULT_TIMEOUT_MS = 30_000
const SNIPPET_MAX_CHARS = 4000

const StringMap = Type.Optional(Type.Record(Type.String(), Type.String()))

const EncryptedRequestParams = Type.Object({
    target_url: Type.String({ description: "目标接口完整 URL（含 https?://）" }),
    target_host: Type.String({ description: "目标 host（裸 host，用于查 CryptoRecipe；通常 = target_url 的 host）" }),
    plain_body: Type.String({ description: "明文请求体。若是 JSON，传 JSON 字符串；若是表单 key=val，协议格式由 recipe.fieldMappings 决定。宿主按 recipe 把「需加密字段」替换成密文，非加密字段原样保留。" }),
    method: Type.Optional(Type.String({ description: "HTTP 方法，默认 POST", default: "POST" })),
    headers: StringMap,
    cookies: StringMap,
    /** JSRPC 模式专用：首次逆向副产物。已注册则可省；宿主持有 recipe.jsrpcActions 知道 action 名，
     *  但加密函数表达式（encryptExpr）可能很长且目标专属，需调用方带上。 */
    jsrpc_encrypt_expr: Type.Optional(Type.String()),
    jsrpc_decrypt_expr: Type.Optional(Type.String()),
    timeout_ms: Type.Optional(Type.Integer({ description: "请求超时毫秒，默认 30000", default: DEFAULT_TIMEOUT_MS })),
    follow_redirects: Type.Optional(Type.Boolean({ description: "是否跟随重定向，默认 false", default: false })),
    /** 是否对响应体解密（默认 true）。部分接口响应不加密时设 false，直接返原始响应。 */
    decrypt_response: Type.Optional(Type.Boolean({ description: "是否解密响应体，默认 true", default: true })),
})

type EncryptedRequestInput = Static<typeof EncryptedRequestParams>

interface BridgeRecipe {
    ok: boolean
    recipe?: {
        targetHost: string
        algorithm: string
        keySource: string
        jsrpcActions?: { encrypt: string; decrypt: string }
        jsrpcSessionId?: string
        fieldMappings: Array<{ requestField: string; responseField?: string; encoding: string; inJson?: boolean; contentType?: string }>
    } | null
    error?: string
}

interface BridgeCrypto {
    ok: boolean
    ciphertext?: string
    plaintext?: string
    error?: string
}

function clipSnippet(text: string): string {
    const value = text.trim()
    return value.length <= SNIPPET_MAX_CHARS ? value : `${value.slice(0, SNIPPET_MAX_CHARS)}...`
}

function buildCookieHeader(cookies: Record<string, string> | undefined): string | undefined {
    if (!cookies) return
    const pairs = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).filter((p) => !p.endsWith("="))
    return pairs.length > 0 ? pairs.join("; ") : undefined
}

/** 读 ALL_PROXY（容器内 proxy-helper.sh 注入的 socks5://...），构造 undici ProxyAgent。
 *  没设代理（如本地联调）返 undefined，走直连。 */
function maybeProxyDispatcher(): ProxyAgent | undefined {
    const proxyUrl = process.env.ALL_PROXY || process.env.all_proxy || process.env.HTTPS_PROXY || process.env.HTTP_PROXY
    if (!proxyUrl) return undefined
    try {
        return new ProxyAgent({ uri: proxyUrl })
    } catch {
        return undefined
    }
}

export const encryptedRequestTool = defineTool({
    name: "encrypted_request",
    label: "Encrypted Request",
    description:
        "Send a PLAINTEXT request to a frontend-encrypted target and get PLAINTEXT back. " +
        "Flow: ask host to encrypt the body (crypto_encrypt, key stays on host) → send to target via SOCKS5 → " +
        "ask host to decrypt response → return plaintext. Requires a CryptoRecipe for target_host " +
        "(reverse-engineer one first via jsrpc-bridge MCP or agent-browser). Bypasses frontend crypto transparently.",
    promptSnippet: "encrypted_request: 发明文→宿主加密→打目标→宿主解密→收明文（前端加密目标专用）",
    parameters: EncryptedRequestParams,
    async execute(_toolCallId, params: EncryptedRequestInput, signal) {
        const method = (params.method?.trim() || "POST").toUpperCase()
        const timeoutMs = params.timeout_ms ?? DEFAULT_TIMEOUT_MS
        const targetHost = params.target_host.trim()

        // 1) 拉 recipe 结构提示（容器不含密钥，只看哪个字段要加密）
        const recipeResp = await requestHostBridge<BridgeRecipe>("crypto_get_recipe", { targetHost }, 10_000)
        if (!recipeResp?.ok || !recipeResp.recipe) {
            return {
                content: [{ type: "text", text: `encrypted_request → 失败：无 ${targetHost} 的 CryptoRecipe。\n${recipeResp?.error ?? ""}\n先逆向蒸馏 recipe（jsrpc-bridge MCP 注册 encrypt/decrypt，或 document_finding 落 crypto_recipe）后再用此工具。` }],
            }
        }

        // 2) 宿主加密明文 body
        const encResp = await requestHostBridge<BridgeCrypto>("crypto_encrypt", {
            plain: params.plain_body,
            targetHost,
            jsrpcEncryptExpr: params.jsrpc_encrypt_expr,
            jsrpcDecryptExpr: params.jsrpc_decrypt_expr,
        }, 30_000)
        if (!encResp?.ok || !encResp.ciphertext) {
            return {
                content: [{ type: "text", text: `encrypted_request → 加密失败：${encResp?.error ?? "no ciphertext"}` }],
            }
        }
        const cipherBody = encResp.ciphertext

        // 3) 打目标（显式 SOCKS5 ProxyAgent，修裸 fetch 绕代理池短板）
        const headers: Record<string, string> = { ...(params.headers ?? {}) }
        const ct = recipeResp.recipe.fieldMappings?.[0]?.contentType
        if (ct && !headers["Content-Type"] && !headers["content-type"]) headers["Content-Type"] = ct
        const cookieHeader = buildCookieHeader(params.cookies)
        if (cookieHeader) headers["Cookie"] = cookieHeader

        const timeoutSignal = AbortSignal.timeout(timeoutMs)
        const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
        const dispatcher = maybeProxyDispatcher()
        // Bun.fetch 支持 dispatcher（undici）；无代理时传 undefined 走默认。
        const fetchOpts: Record<string, unknown> = {
            method,
            body: cipherBody,
            headers,
            redirect: params.follow_redirects ? "follow" : "manual",
            signal: combinedSignal,
        }
        if (dispatcher) fetchOpts.dispatcher = dispatcher

        const res = await fetch(params.target_url, fetchOpts as any)
        const responseText = await res.text().catch(() => "")

        // 4) 解密响应（可选）
        let plaintextResponse = responseText
        if (params.decrypt_response !== false && responseText) {
            const decResp = await requestHostBridge<BridgeCrypto>("crypto_decrypt", {
                cipher: responseText,
                targetHost,
                jsrpcEncryptExpr: params.jsrpc_encrypt_expr,
                jsrpcDecryptExpr: params.jsrpc_decrypt_expr,
            }, 30_000).catch((e: Error) => ({ ok: false, error: e.message }) as BridgeCrypto)
            if (decResp?.ok && decResp.plaintext) {
                plaintextResponse = decResp.plaintext
            } else {
                // 解密失败不致命：返回原密文 + 警示
                const lines = [
                    `encrypted_request → ${method} ${params.target_url}`,
                    `status: ${res.status} ${res.statusText}`,
                    `algorithm: ${recipeResp.recipe.algorithm} (keySource: ${recipeResp.recipe.keySource})`,
                    `⚠️ 响应解密失败：${decResp?.error ?? "unknown"}（返回原始响应体）`,
                    `response: ${clipSnippet(responseText)}`,
                ]
                return { content: [{ type: "text", text: lines.join("\n") }] }
            }
        }

        const lines = [
            `encrypted_request → ${method} ${params.target_url}`,
            `status: ${res.status} ${res.statusText}`,
            `algorithm: ${recipeResp.recipe.algorithm} (keySource: ${recipeResp.recipe.keySource})`,
            `sent (ciphertext): ${clipSnippet(cipherBody)}`,
            `received (plaintext): ${clipSnippet(plaintextResponse)}`,
        ]
        return {
            content: [{ type: "text", text: lines.join("\n") }],
            details: {
                status: res.status,
                algorithm: recipeResp.recipe.algorithm,
                keySource: recipeResp.recipe.keySource,
            },
        }
    },
})
