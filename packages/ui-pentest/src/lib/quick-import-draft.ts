/**
 * 前端解析预览镜像 —— 与后端 packages/core/src/config/quick-import.ts 的 parseEnvConfig
 * 保持同构规则，仅用于"解析预览"展示。权威解析仍由后端 quickImport() 完成。
 */

export interface ParsedEnvConfigDraft {
    name: string
    protocol: string
    baseUrl: string
    apiKey: string
    models: string[]
    ok: boolean
    error?: string
}

const ANTHROPIC_PROTOCOL = "anthropic-messages"
const OPENAI_PROTOCOL = "openai-completions"

function findKey(record: Record<string, unknown>, name: string): unknown {
    const target = name.toLowerCase().replace(/[-_]/g, "")
    for (const [k, v] of Object.entries(record)) {
        if (k.toLowerCase().replace(/[-_]/g, "") === target) return v
    }
    return undefined
}

function pickValue(record: Record<string, unknown>, keys: string[]): string | undefined {
    for (const key of keys) {
        const v = findKey(record, key)
        if (typeof v === "string" && v.trim()) return v.trim()
    }
    return undefined
}

function hostFromUrl(baseUrl: string): string | undefined {
    try {
        const url = new URL(baseUrl)
        return url.hostname || undefined
    } catch {
        return undefined
    }
}

export function parseEnvConfigDraft(raw: string): ParsedEnvConfigDraft {
    const trimmed = raw.trim()
    if (!trimmed) return { name: "", protocol: OPENAI_PROTOCOL, baseUrl: "", apiKey: "", models: [], ok: false, error: "配置为空" }

    let parsed: unknown
    try {
        parsed = JSON.parse(trimmed)
    } catch (e: any) {
        return { name: "", protocol: OPENAI_PROTOCOL, baseUrl: "", apiKey: "", models: [], ok: false, error: `JSON 解析失败：${e?.message ?? String(e)}` }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { name: "", protocol: OPENAI_PROTOCOL, baseUrl: "", apiKey: "", models: [], ok: false, error: "配置根对象必须是 JSON 对象" }
    }

    const root = parsed as Record<string, unknown>
    let record: Record<string, unknown> = root
    const envRecord = root.env
    if (envRecord && typeof envRecord === "object" && !Array.isArray(envRecord)) {
        record = { ...(envRecord as Record<string, unknown>), ...root }
        delete record.env
    }

    const hasAnthropicKey = Object.keys(record).some((k) => k.toUpperCase().startsWith("ANTHROPIC_"))
    const protocol = hasAnthropicKey ? ANTHROPIC_PROTOCOL : OPENAI_PROTOCOL
    const baseUrl = pickValue(record, ["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL", "baseURL", "base_url", "baseUrl", "url"]) ?? ""
    const apiKey =
        pickValue(record, ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "api_key", "apiKey", "token", "key"]) ?? ""

    if (!baseUrl) return { name: "", protocol, baseUrl: "", apiKey, models: [], ok: false, error: "未找到 baseUrl" }
    if (!apiKey) return { name: "", protocol, baseUrl, apiKey: "", models: [], ok: false, error: "未找到 apiKey" }

    const models: string[] = []
    const pushModel = (value: unknown) => {
        if (typeof value !== "string") return
        const id = value.trim()
        if (id && !models.includes(id)) models.push(id)
    }
    pushModel(findKey(record, "ANTHROPIC_MODEL"))
    pushModel(findKey(record, "model"))
    pushModel(findKey(record, "model_id"))
    pushModel(findKey(record, "modelId"))
    const defaultKeys = Object.keys(record)
        .filter((k) => k.toUpperCase().startsWith("ANTHROPIC_DEFAULT_") && k.toUpperCase().endsWith("_MODEL"))
        .sort((a, b) => a.localeCompare(b))
    for (const k of defaultKeys) pushModel(record[k])

    const name = hostFromUrl(baseUrl) ?? pickValue(record, ["ANTHROPIC_PROVIDER", "provider", "name"]) ?? (hasAnthropicKey ? "anthropic-proxy" : "openai-proxy")

    return { name, protocol, baseUrl, apiKey, models, ok: true }
}
