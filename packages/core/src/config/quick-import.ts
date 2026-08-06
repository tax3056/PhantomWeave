/**
 * 一键导入：解析 Anthropic env 风格的 JSON 配置。
 *
 * 支持三种粘贴形态：
 *   1. { env: { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_MODEL, ... } }
 *   2. { ANTHROPIC_BASE_URL: "...", ANTHROPIC_AUTH_TOKEN: "...", ... }   (扁平)
 *   3. { baseUrl: "...", apiKey: "...", model: "..." }                    (已归一化)
 *
 * 纯函数，无副作用，便于单元测试。后端 quickImport() 用它做权威解析，
 * 前端有一份镜像用于提交前的预览（parseEnvConfigDraft）。
 */

export interface ParsedEnvConfig {
    name: string
    protocol: string
    baseUrl: string
    apiKey: string
    headers?: Record<string, string>
    compat?: Record<string, unknown>
    models: string[]
}

const ANTHROPIC_PROTOCOL = "anthropic-messages"
const OPENAI_PROTOCOL = "openai-completions"

/** 从一个环境变量名 / 归一化键里提取首个非空字符串值 */
function pickValue(record: Record<string, unknown>, keys: string[]): string | undefined {
    for (const key of keys) {
        const v = findKey(record, key)
        if (typeof v === "string" && v.trim()) return v.trim()
    }
    return undefined
}

/** 大小写 + 下划线/连字符不敏感地查找键 */
function findKey(record: Record<string, unknown>, name: string): unknown {
    const target = name.toLowerCase().replace(/[-_]/g, "")
    for (const [k, v] of Object.entries(record)) {
        if (k.toLowerCase().replace(/[-_]/g, "") === target) return v
    }
    return undefined
}

/** 从 baseUrl 提取 host 作为 provider 显示名 */
function hostFromUrl(baseUrl: string): string | undefined {
    try {
        const url = new URL(baseUrl)
        return url.hostname || undefined
    } catch {
        return undefined
    }
}

/**
 * 解析原始 JSON 字符串。JSON 非法或既不含 baseUrl 也无 ANTHROPIC_BASE_URL 时抛错。
 */
export function parseEnvConfig(raw: string): ParsedEnvConfig {
    const trimmed = raw.trim()
    if (!trimmed) throw new Error("配置为空，请粘贴 JSON")

    let parsed: unknown
    try {
        parsed = JSON.parse(trimmed)
    } catch (e: any) {
        throw new Error(`JSON 解析失败：${e?.message ?? String(e)}`)
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("配置根对象必须是 JSON 对象")
    }

    // 1) { env: {...} } → 展开
    const root = parsed as Record<string, unknown>
    const envRecord = root.env
    let record: Record<string, unknown> = root
    if (envRecord && typeof envRecord === "object" && !Array.isArray(envRecord)) {
        record = { ...(envRecord as Record<string, unknown>), ...root }
        delete record.env
    }

    // 2) 协议检测：存在任意 ANTHROPIC_* 键 → anthropic-messages，否则 openai-completions
    const hasAnthropicKey = Object.keys(record).some((k) => k.toUpperCase().startsWith("ANTHROPIC_"))
    const protocol = hasAnthropicKey ? ANTHROPIC_PROTOCOL : OPENAI_PROTOCOL

    // 3) baseUrl / apiKey
    const baseUrl = pickValue(record, ["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL", "baseURL", "base_url", "baseUrl", "url"]) ?? ""
    const apiKey =
        pickValue(record, ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "api_key", "apiKey", "token", "key"]) ?? ""

    if (!baseUrl) {
        throw new Error("未找到 baseUrl（ANTHROPIC_BASE_URL / OPENAI_BASE_URL / baseUrl）")
    }
    if (!apiKey) {
        throw new Error("未找到 apiKey（ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY / apiKey）")
    }

    // 4) 模型列表：ANTHROPIC_MODEL 优先，随后 ANTHROPIC_DEFAULT_*_MODEL，去重保序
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
    // ANTHROPIC_DEFAULT_*_MODEL 系列（如 HAIKU / SONNET），按键名字典序稳定遍历
    const defaultKeys = Object.keys(record)
        .filter((k) => k.toUpperCase().startsWith("ANTHROPIC_DEFAULT_") && k.toUpperCase().endsWith("_MODEL"))
        .sort((a, b) => a.localeCompare(b))
    for (const k of defaultKeys) pushModel(record[k])

    // 5) 名称：baseUrl host > ANTHROPIC_PROVIDER / name > 协议默认
    const name =
        hostFromUrl(baseUrl) ??
        pickValue(record, ["ANTHROPIC_PROVIDER", "provider", "name"]) ??
        (hasAnthropicKey ? "anthropic-proxy" : "openai-proxy")

    // 6) 额外 headers / compat 直传
    const headersValue = findKey(record, "headers")
    const headers =
        headersValue && typeof headersValue === "object" && !Array.isArray(headersValue)
            ? (headersValue as Record<string, string>)
            : undefined
    const compatValue = findKey(record, "compat")
    const compat =
        compatValue && typeof compatValue === "object" && !Array.isArray(compatValue)
            ? (compatValue as Record<string, unknown>)
            : undefined

    return { name, protocol, baseUrl, apiKey, headers, compat, models }
}
