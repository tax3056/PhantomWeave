import { resolve } from "path"
import { mkdir } from "fs/promises"
import { homedir } from "os"
import { AuthStorage, ModelRegistry, SettingsManager, DefaultResourceLoader, SessionManager, createAgentSession } from "@mariozechner/pi-coding-agent"
import type { Skill, ToolDefinition, CreateAgentSessionOptions, ExtensionFactory } from "@mariozechner/pi-coding-agent"
import { createMcpAdapter } from "pi-mcp-adapter"
import type { ThinkingLevel } from "@mariozechner/pi-agent-core"
import { getProviders, getApiProviders, supportsXhigh, completeSimple } from "@mariozechner/pi-ai"
import type { Model, Api, KnownProvider, Context, ThinkingLevel as PiAiThinkingLevel } from "@mariozechner/pi-ai"
import * as prompts from "./prompts/index"
import type { PromptFile } from "./prompts/index"
import { customProviders } from "./providers/custom"
import { discoverModelsForProvider } from "./providers/discovery"
import type { DiscoveredModel } from "./providers/discovery"
import { parseEnvConfig } from "./quick-import"
import type { ModelDefinition, ModelConfigEntry, ProviderPrefEntry, BuiltInProvider, ConfiguredModel } from "./providers/types"
import { customTools, builtinToolDefinitions, builtinToolMap, payloadToolNames } from "./tools/index"
import { challengeToolNames } from "./tools/challenge-tools"
import { srcToolNames } from "./tools/src-tools"
import { createSubagentTool } from "./tools/subagent"
import type { ToolEntry } from "./tools/index"
import * as skills from "./skills/index"
import * as payloads from "./payloads/index"
import type { PayloadEntry } from "./payloads/index"
import type { ServerEntry, McpConfig, McpSettings } from "pi-mcp-adapter/types.js"
import { formatToolName } from "pi-mcp-adapter/types.js"
import * as mcp from "./mcp/index"
import type { McpServerItem, McpToolCache } from "./mcp/index"
import type { AddResult, HostRuntimeSettings, HostChallengeSettings, HostPlannerSettings, HostProxySettings, HostSafetySettings, HostSettings, QuickImportResult, ProviderHealthResult } from "./types"
export type { AddResult, HostRuntimeSettings, HostChallengeSettings, HostPlannerSettings, HostProxySettings, HostSafetySettings, HostSettings, QuickImportResult, ProviderHealthResult } from "./types"
import { CHALLENGE_ENV_CHALLENGE_ID, SRC_ENV_COMPANY_ID } from "../challenge/env"

function computeHash(obj: Record<string, unknown>): string {
    const { id: _, hash: __, ...rest } = obj
    const canonical = JSON.stringify(rest, Object.keys(rest).sort())
    return Bun.hash(canonical).toString(16)
}

function providerRuntimeName(providerId: string): string {
    return `provider:${providerId}`
}

function findProviderPrefMatches(providerPrefs: ProviderPrefEntry[], providerName: string): ProviderPrefEntry[] {
    return providerPrefs.filter((entry) => entry.name === providerName)
}

function normalizeModelPrefProvider(entry: ModelConfigEntry, providerPrefs: ProviderPrefEntry[]): ModelConfigEntry {
    if (!entry.providerId) return entry
    const providerPref = providerPrefs.find((item) => item.id === entry.providerId)
    if (!providerPref || providerPref.name === entry.provider) return entry
    return { ...entry, provider: providerPref.name }
}

function stripModelTransportFields<T extends Record<string, unknown>>(entry: T): T {
    const { api: _api, baseUrl: _baseUrl, ...rest } = entry
    return rest as T
}

function sanitizeModelDefinition(entry: ModelDefinition): ModelDefinition {
    return stripModelTransportFields(entry as Record<string, unknown>) as ModelDefinition
}

function sanitizeModelDefinitions(models: unknown): ModelDefinition[] | undefined {
    if (!Array.isArray(models)) return
    const next = models
        .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
        .map((item) => sanitizeModelDefinition(item as ModelDefinition))
        .filter((item) => typeof item.id === "string" && item.id.trim().length > 0)
    return next.length > 0 ? next : undefined
}

function normalizeStoredModelPref(entry: ModelConfigEntry, providerPrefs: ProviderPrefEntry[]): ModelConfigEntry {
    const normalized = normalizeModelPrefProvider(stripModelTransportFields(entry as Record<string, unknown>) as ModelConfigEntry, providerPrefs)
    return {
        ...normalized,
        hash: computeHash(normalized as unknown as Record<string, unknown>),
    }
}

function resolveModelProviderBinding(
    entry: Pick<ModelConfigEntry, "provider" | "providerId" | "modelId">,
    providerPrefs: ProviderPrefEntry[],
): { runtimeProvider: string; displayProvider: string; providerPref?: ProviderPrefEntry; error?: string } {
    if (entry.providerId) {
        const providerPref = providerPrefs.find((item) => item.id === entry.providerId)
        if (!providerPref) {
            return {
                runtimeProvider: providerRuntimeName(entry.providerId),
                displayProvider: entry.provider,
                error: `provider config ${entry.providerId} not found for ${entry.modelId}`,
            }
        }
        return {
            runtimeProvider: providerRuntimeName(providerPref.id),
            displayProvider: providerPref.name,
            providerPref,
        }
    }

    const matches = findProviderPrefMatches(providerPrefs, entry.provider)
    if (matches.length > 1) {
        return {
            runtimeProvider: entry.provider,
            displayProvider: entry.provider,
            error: `provider "${entry.provider}" is ambiguous; re-save model ${entry.modelId} with a specific provider config`,
        }
    }
    if (matches.length === 1) {
        return {
            runtimeProvider: providerRuntimeName(matches[0].id),
            displayProvider: matches[0].name,
            providerPref: matches[0],
        }
    }
    return {
        runtimeProvider: entry.provider,
        displayProvider: entry.provider,
    }
}

function resolveProviderRuntimeNameForLookup(provider: string, providerPrefs: ProviderPrefEntry[]): string {
    if (!provider) return provider
    if (provider.startsWith("provider:")) return provider

    const directMatch = providerPrefs.find((entry) => entry.id === provider)
    if (directMatch) return providerRuntimeName(directMatch.id)

    const nameMatches = findProviderPrefMatches(providerPrefs, provider)
    if (nameMatches.length === 1) return providerRuntimeName(nameMatches[0].id)

    return provider
}

function summarizeApiKey(apiKey?: string): string | undefined {
    const text = apiKey?.trim()
    if (!text) return
    if (text.length <= 16) return `${text.slice(0, 6)}...${text.slice(-4)}`
    if (text.length <= 28) return `${text.slice(0, 8)}...${text.slice(-6)}`
    return `${text.slice(0, 10)}...${text.slice(-8)}`
}

function normalizeBaseUrl(baseUrl?: string): string | undefined {
    const text = baseUrl?.trim()
    if (!text) return
    return text.replace(/\/+$/, "")
}

function resolveGatewayBaseUrl(
    baseUrl: string | undefined,
    mappings: Array<{ sourceBaseUrl: string; gatewayBaseUrl: string }> | undefined,
): string | undefined {
    const normalized = normalizeBaseUrl(baseUrl)
    if (!normalized || !mappings || mappings.length === 0) return
    const match = mappings.find((item) => normalizeBaseUrl(item.sourceBaseUrl) === normalized)
    return normalizeBaseUrl(match?.gatewayBaseUrl)
}

function canonicalizeBaseUrlForApi(api: string | undefined, baseUrl: string | undefined): string | undefined {
    const normalized = normalizeBaseUrl(baseUrl)
    if (!normalized) return
    if (api === "anthropic-messages" && normalized.endsWith("/v1")) {
        return normalized.slice(0, -3)
    }
    return normalized
}

/** 为 New API / 第三方代理自动补全 /v1 路径前缀 */
function ensureV1Prefix(baseUrl: string | undefined, api: string | undefined): string | undefined {
    const normalized = normalizeBaseUrl(baseUrl)
    if (!normalized || api !== "openai-completions") return normalized
    // 官方地址不需要改
    const OFFICIAL = new Set([
        "https://api.openai.com", "https://api.openai.com/v1",
        "https://open.bigmodel.cn", "https://open.bigmodel.cn/api/coding/paas/v4",
        "https://api.moonshot.cn", "https://api.moonshot.cn/v1",
        "https://api.deepseek.com", "https://api.deepseek.com/v1",
    ])
    if (OFFICIAL.has(normalized)) return normalized
    // 已有 /v1 后缀
    if (normalized.endsWith("/v1")) return normalized
    // 代理 + openai-completions + 无 /v1 → 自动补全
    console.log(`[config] Auto-appending /v1 to proxy baseUrl: ${normalized} → ${normalized}/v1`)
    return `${normalized}/v1`
}

function normalizeProviderPrefEntry(entry: ProviderPrefEntry): ProviderPrefEntry {
    const baseUrl = canonicalizeBaseUrlForApi(entry.api, entry.baseUrl)
    if (baseUrl === entry.baseUrl) return entry
    return { ...entry, baseUrl }
}

function resolveProviderTransport(config: Record<string, unknown> | undefined): { api?: string; baseUrl?: string; headers?: Record<string, string>; compat?: Record<string, unknown> } {
    const api = typeof config?.api === "string" ? config.api.trim() : ""
    const rawBaseUrl = typeof config?.baseUrl === "string" ? config.baseUrl : undefined
    const baseUrl = ensureV1Prefix(rawBaseUrl, api || undefined)
    const headers = config?.headers && typeof config.headers === "object" && !Array.isArray(config.headers)
        ? Object.fromEntries(
            Object.entries(config.headers as Record<string, unknown>).filter(([, v]) => typeof v === "string")
          ) as Record<string, string>
        : undefined
    const compat = config?.compat && typeof config.compat === "object" && !Array.isArray(config.compat)
        ? config.compat as Record<string, unknown>
        : undefined
    return {
        ...(api ? { api } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
        ...(compat && Object.keys(compat).length > 0 ? { compat } : {}),
    }
}

function applyProviderTransport<T extends Record<string, unknown>>(model: T, providerConfig: Record<string, unknown> | undefined): T {
    const transport = resolveProviderTransport(providerConfig)
    if (!transport.api && !transport.baseUrl && !transport.headers && !transport.compat) return model
    // Merge headers: provider-level headers as base, model-level headers override
    if (transport.headers) {
        const modelHeaders = (model as any).headers as Record<string, string> | undefined
        transport.headers = { ...transport.headers, ...(modelHeaders ?? {}) }
    }

    // ── 代理 + ZAI 模型：provider 级别 compat 也不能有 ──
    // resolveProviderTransport 从 provider config 中提取了 compat，
    // 如果不清除，会覆盖掉模型级别已经剥离的 compat。
    const modelId = (model as any).id as string ?? ""
    const isZai = modelId.toLowerCase().startsWith("glm") || modelId.toLowerCase().startsWith("kimi")
    if (isZai && transport.compat) {
        const base = normalizeBaseUrl(transport.baseUrl ?? undefined)
        const OFFICIAL = new Set(["https://open.bigmodel.cn","https://open.bigmodel.cn/api/coding/paas/v4","https://api.moonshot.cn","https://api.moonshot.cn/v1"])
        if (base && !OFFICIAL.has(base)) {
            delete transport.compat
        }
    }

    return {
        ...model,
        ...transport,
    }
}

function toPiAiThinkingLevel(value?: string): PiAiThinkingLevel | undefined {
    if (value === "minimal" || value === "low" || value === "medium" || value === "high" || value === "xhigh") return value
}

function removeBaseUrlMappings(
    mappings: HostChallengeSettings["baseUrlMappings"] | undefined,
    sourceBaseUrl: string | undefined,
): HostChallengeSettings["baseUrlMappings"] | undefined {
    const normalized = normalizeBaseUrl(sourceBaseUrl)
    if (!normalized || !mappings || mappings.length === 0) return mappings
    const next = mappings.filter((item) => normalizeBaseUrl(item.sourceBaseUrl) !== normalized)
    return next.length > 0 ? next : undefined
}

function collectProviderBaseUrls(providerPrefs: ProviderPrefEntry[]): string[] {
    const values = new Set<string>()
    for (const provider of providerPrefs) {
        const normalized = normalizeBaseUrl(provider.baseUrl)
        if (normalized) values.add(normalized)
    }
    return [...values].sort((a, b) => a.localeCompare(b))
}

function sanitizeBaseUrlMappings(
    mappings: HostChallengeSettings["baseUrlMappings"] | undefined,
    providerBaseUrls: string[],
): HostChallengeSettings["baseUrlMappings"] | undefined {
    if (providerBaseUrls.length === 0) return undefined

    const mappingBySourceBaseUrl = new Map<string, string>()
    for (const item of mappings ?? []) {
        const sourceBaseUrl = normalizeBaseUrl(item.sourceBaseUrl)
        const gatewayBaseUrl = normalizeBaseUrl(item.gatewayBaseUrl)
        if (!sourceBaseUrl || !gatewayBaseUrl) continue
        mappingBySourceBaseUrl.set(sourceBaseUrl, gatewayBaseUrl)
    }

    const next = providerBaseUrls
        .map((sourceBaseUrl) => {
            const gatewayBaseUrl = mappingBySourceBaseUrl.get(sourceBaseUrl)
            return gatewayBaseUrl ? { sourceBaseUrl, gatewayBaseUrl } : undefined
        })
        .filter((item): item is { sourceBaseUrl: string; gatewayBaseUrl: string } => !!item)

    return next.length > 0 ? next : undefined
}

export const TCH_AGENT_HOME_DIR = resolve(homedir(), ".tch-agent")
export const DEFAULT_CONFIG_DIR = resolve(TCH_AGENT_HOME_DIR, "config")
/** 共享 payload 库目录 —— 哥斯拉 webshell / 反序列化 gadget chain 等攻击载荷。
 *  启动 solver 时只读 bind-mount 到容器 /payloads，所有 solver 共享同一份。 */
export const PAYLOADS_DIR = resolve(TCH_AGENT_HOME_DIR, "payloads")

export interface PromptSessionExtensionLike {
    factory: ExtensionFactory
    appendSystemPrompt?: string | (() => string | undefined) | undefined
}

function resolvePromptSessionExtensionFactory(extension: ExtensionFactory | PromptSessionExtensionLike): ExtensionFactory {
    return typeof extension === "function" ? extension : extension.factory
}

function resolvePromptSessionExtensionPrompt(extension: ExtensionFactory | PromptSessionExtensionLike): string | undefined {
    if (typeof extension === "function") return
    const value = typeof extension.appendSystemPrompt === "function" ? extension.appendSystemPrompt() : extension.appendSystemPrompt
    const text = value?.trim()
    return text ? text : undefined
}

export class ConfigManager {
    readonly dir: string
    readonly auth: AuthStorage
    readonly models: ModelRegistry
    readonly settings: SettingsManager
    private registeredTools = new Map<string, { def: ToolDefinition; source: string }>()
    private static instance: Promise<ConfigManager> | undefined
    private static instanceDir: string | undefined

    private constructor(dir: string) {
        this.dir = dir
        this.auth = AuthStorage.create(resolve(dir, "auth.json"))
        this.models = ModelRegistry.create(this.auth, resolve(dir, "models.json"))
        this.settings = SettingsManager.create(undefined, dir)
    }

    static async getInstance(configDir = DEFAULT_CONFIG_DIR): Promise<ConfigManager> {
        const dir = resolve(configDir)
        if (this.instance && this.instanceDir === dir) return this.instance

        const created = (async () => {
            const mgr = new ConfigManager(dir)
            await mgr.initialize()
            return mgr
        })()
        this.instanceDir = dir
        this.instance = created.catch((error) => {
            if (this.instance === created) {
                this.instance = undefined
                this.instanceDir = undefined
            }
            throw error
        })
        return this.instance
    }

    private async initialize(): Promise<void> {
        const configDir = this.dir
        const dirs = [configDir, resolve(configDir, "prompts"), resolve(configDir, "skills"), PAYLOADS_DIR]
        for (const d of dirs) await mkdir(d, { recursive: true })

        //配置重试
        this.settings.setRetryEnabled(true)
        this.settings.applyOverrides({
            retry: {
                enabled: true,
                maxRetries: 20,
                baseDelayMs: 1000,
                maxDelayMs: 60000,
            },
        })

        // 自定义 providers
        for (const p of customProviders) {
            this.models.registerProvider(p.name, p.config)
        }

        // ── 启动时清理代理 provider 的 ZAI compat 残留 ──
        // 旧版本可能已将 thinkingFormat: "zai" 写入 models.json 缓存。
        // 如果 baseUrl 指向第三方代理（非官方），必须清理以免 SDK 用 ZAI 格式发包。
        await this.cleanupProxyCompat()

        // SDK 内置工具
        for (const def of builtinToolDefinitions) {
            this.registeredTools.set(def.name, { def, source: "builtin" })
        }
        // 自定义工具
        for (const def of customTools) {
            this.registeredTools.set(def.name, { def, source: "custom" })
        }

    }

    // ── API Keys (auth.json via AuthStorage) ──

    setApiKey(provider: string, key: string) {
        this.auth.set(provider, { type: "api_key", key })
    }

    removeApiKey(provider: string) {
        this.auth.remove(provider)
    }

    getApiKey(provider: string) {
        return this.auth.get(provider)
    }

    getApiKeyValue(provider: string): string | undefined {
        const entry = this.auth.get(provider)
        return entry?.type === "api_key" ? entry.key : undefined
    }

    hasApiKey(provider: string): boolean {
        return !!this.auth.get(provider)
    }

    listApiKeys(): string[] {
        return this.auth.list()
    }

    // ── Provider Prefs (独立存储，支持同名 provider 多条配置) ──

    private providerPrefsPath() {
        return resolve(this.dir, "provider-prefs.json")
    }

    private async readProviderPrefs(): Promise<{ providers: ProviderPrefEntry[] }> {
        const file = Bun.file(this.providerPrefsPath())
        if (!(await file.exists())) return { providers: [] }
        return file.json()
    }

    private async writeProviderPrefs(data: { providers: ProviderPrefEntry[] }) {
        await Bun.write(this.providerPrefsPath(), JSON.stringify(data, null, 2))
    }

    async listProviderPrefs(): Promise<ProviderPrefEntry[]> {
        const data = await this.readProviderPrefs()
        return data.providers
    }

    async addProviderPref(entry: ProviderPrefEntry): Promise<AddResult> {
        entry = normalizeProviderPrefEntry(entry)
        if (!entry.id) entry.id = crypto.randomUUID().slice(0, 8)
        entry.hash = computeHash(entry as unknown as Record<string, unknown>)
        const data = await this.readProviderPrefs()

        // hash 相同则拒绝
        const dup = data.providers.find((p) => p.id !== entry.id && p.hash === entry.hash)
        if (dup) return { id: entry.id, rejected: `与已有配置 "${dup.name}" (${dup.id}) 完全相同` }

        const idx = data.providers.findIndex((p) => p.id === entry.id)
        if (idx >= 0) {
            data.providers[idx] = entry
        } else {
            data.providers.push(entry)
        }
        await this.writeProviderPrefs(data)

        // 同步到 models.json（运行时 provider key 使用唯一 id）
        await this.syncProviderToModelsJson(entry)
        return { id: entry.id }
    }

    async removeProviderPref(id: string) {
        const data = await this.readProviderPrefs()
        const entry = data.providers.find((p) => p.id === id)
        if (!entry) return
        data.providers = data.providers.filter((p) => p.id !== id)
        await this.writeProviderPrefs(data)

        const modelPrefs = await this.readModelPrefs()
        const removedModelIds = modelPrefs.models
            .filter((model) => model.providerId === id || (!model.providerId && model.provider === entry.name))
            .map((model) => model.id)
        if (removedModelIds.length > 0) {
            modelPrefs.models = modelPrefs.models.filter((model) => !removedModelIds.includes(model.id))
            await this.writeModelPrefs(modelPrefs)
        }

        const hostSettings = await this.getHostSettings()
        const nextMappings = sanitizeBaseUrlMappings(
            hostSettings.challenge.baseUrlMappings,
            collectProviderBaseUrls(data.providers),
        )
        if (nextMappings !== hostSettings.challenge.baseUrlMappings) {
            await this.setHostSettings({
                challenge: {
                    ...hostSettings.challenge,
                    baseUrlMappings: nextMappings,
                },
            })
        }

        await this.removeProvider(providerRuntimeName(entry.id))
        this.removeApiKey(providerRuntimeName(entry.id))
    }

    async updateProviderPref(id: string, patch: Partial<ProviderPrefEntry>): Promise<AddResult | undefined> {
        const data = await this.readProviderPrefs()
        const idx = data.providers.findIndex((p) => p.id === id)
        if (idx < 0) return
        const previous = data.providers[idx]
        const updated = normalizeProviderPrefEntry({ ...previous, ...patch })
        updated.hash = computeHash(updated as unknown as Record<string, unknown>)

        // hash 相同则拒绝
        const dup = data.providers.find((p) => p.id !== id && p.hash === updated.hash)
        if (dup) return { id, rejected: `与已有配置 "${dup.name}" (${dup.id}) 完全相同` }

        data.providers[idx] = updated
        await this.writeProviderPrefs(data)
        await this.syncProviderToModelsJson(updated)

        if (normalizeBaseUrl(previous.baseUrl) !== normalizeBaseUrl(updated.baseUrl)) {
            const hostSettings = await this.getHostSettings()
            const nextMappings = sanitizeBaseUrlMappings(
                hostSettings.challenge.baseUrlMappings,
                collectProviderBaseUrls(data.providers),
            )
            if (nextMappings !== hostSettings.challenge.baseUrlMappings) {
                await this.setHostSettings({
                    challenge: {
                        ...hostSettings.challenge,
                        baseUrlMappings: nextMappings,
                    },
                })
            }
        }
        return { id }
    }

    private async syncProviderToModelsJson(entry: ProviderPrefEntry) {
        const runtimeProvider = providerRuntimeName(entry.id)
        const existing = (await this.getProvider(runtimeProvider)) ?? {}
        const config: Record<string, unknown> = {
            ...existing,
            displayName: entry.name,
            providerPrefId: entry.id,
        }
        if (entry.api) config.api = entry.api
        else delete config.api
        if (entry.baseUrl) config.baseUrl = ensureV1Prefix(entry.baseUrl, entry.api)
        else delete config.baseUrl
        if (entry.headers && Object.keys(entry.headers).length > 0) config.headers = entry.headers
        else delete config.headers
        if (entry.compat && Object.keys(entry.compat).length > 0) config.compat = entry.compat
        else delete config.compat
        await this.setProvider(runtimeProvider, config)
        if (entry.apiKey) {
            this.setApiKey(runtimeProvider, entry.apiKey)
        } else {
            this.removeApiKey(runtimeProvider)
        }
    }

    // ── Providers CRUD (models.json SDK 格式) ──

    private modelsJsonPath() {
        return resolve(this.dir, "models.json")
    }

    private async readModelsJson(): Promise<{ providers: Record<string, Record<string, unknown>> }> {
        const file = Bun.file(this.modelsJsonPath())
        if (!(await file.exists())) return { providers: {} }
        return file.json()
    }

    private async writeModelsJson(data: { providers: Record<string, Record<string, unknown>> }) {
        const providers = Object.fromEntries(
            Object.entries(data.providers).map(([name, config]) => {
                const nextConfig: Record<string, unknown> = { ...config }
                const models = sanitizeModelDefinitions(config.models)
                if (models) nextConfig.models = models
                else delete nextConfig.models
                return [name, nextConfig]
            }),
        )
        await Bun.write(this.modelsJsonPath(), JSON.stringify({ providers }, null, 2))
        this.models.refresh()
    }

    /** 启动时清理代理 provider 中所有 compat — 包括 provider 和 model 级别 */
    private async cleanupProxyCompat(): Promise<void> {
        const OFFICIAL_ORIGINS = new Set([
            "https://open.bigmodel.cn",
            "https://open.bigmodel.cn/api/coding/paas/v4",
            "https://api.moonshot.cn",
            "https://api.moonshot.cn/v1",
        ])
        try {
            const data = await this.readModelsJson()
            let cleaned = 0
            for (const [name, cfg] of Object.entries(data.providers)) {
                const base = normalizeBaseUrl((cfg as any)?.baseUrl)
                if (!base || OFFICIAL_ORIGINS.has(base)) continue

                // 1. 清理 provider 级别的 compat
                const providerCompat = (cfg as any)?.compat
                if (providerCompat && typeof providerCompat === "object" && Object.keys(providerCompat).length > 0) {
                    delete (cfg as any).compat
                    cleaned++
                }

                // 2. 清理 model 级别的 compat
                const models = (cfg as any)?.models as any[] | undefined
                if (!models || !Array.isArray(models)) continue
                for (const model of models) {
                    if (!model || typeof model !== "object") continue
                    const modelId = ((model as any).id as string ?? "").toLowerCase()
                    if ((modelId.startsWith("glm") || modelId.startsWith("kimi")) && (model as any).compat) {
                        delete (model as any).compat
                        cleaned++
                    }
                }
            }
            if (cleaned > 0) {
                await this.writeModelsJson(data)
                this.models.refresh()
                console.log(`[config] Removed compat from ${cleaned} proxy entries (provider + model) — using pure OpenAI format`)
            }
        } catch {
            // models.json 可能还不存在
        }
    }

    async getProvider(name: string): Promise<Record<string, unknown> | undefined> {
        const data = await this.readModelsJson()
        return data.providers[name]
    }

    async setProvider(name: string, config: Record<string, unknown>) {
        const data = await this.readModelsJson()
        data.providers[name] = config
        await this.writeModelsJson(data)
    }

    async removeProvider(name: string) {
        const data = await this.readModelsJson()
        delete data.providers[name]
        await this.writeModelsJson(data)
    }

    async listProviders(): Promise<string[]> {
        const data = await this.readModelsJson()
        return Object.keys(data.providers)
    }

    // ── Models (via ModelRegistry) ──

    listAllModels(): Model<Api>[] {
        return this.models.getAll() as Model<Api>[]
    }

    listAvailableModels(): Model<Api>[] {
        return this.models.getAvailable() as Model<Api>[]
    }

    findModel(provider: string, modelId: string): Model<Api> | undefined {
        return this.models.find(provider, modelId) as Model<Api> | undefined
    }

    modelSupportsXhigh(model: Model<Api>): boolean {
        return supportsXhigh(model)
    }

    async discoverModels(providerName: string): Promise<DiscoveredModel[]> {
        const providerPrefs = await this.listProviderPrefs()
        const runtimeProvider = resolveProviderRuntimeNameForLookup(providerName, providerPrefs)
        const config = await this.getProvider(runtimeProvider)
        const auth = this.auth.get(runtimeProvider)
        return discoverModelsForProvider({
            provider: runtimeProvider,
            protocol: config?.api as string | undefined,
            baseUrl: config?.baseUrl as string | undefined,
            apiKey: auth?.type === "api_key" ? auth.key : undefined,
            headers: config?.headers as Record<string, string> | undefined,
        })
    }

    // ── Built-in Reference (只读，UI 下拉框用) ──

    listBuiltInProviders(): BuiltInProvider[] {
        const all = (this.models.getAll() as Model<Api>[]).filter((model) => !model.provider.startsWith("provider:"))
        const grouped = new Map<string, Model<Api>[]>()
        for (const m of all) {
            const list = grouped.get(m.provider) ?? []
            list.push(m)
            grouped.set(m.provider, list)
        }
        return [...grouped.entries()].map(([provider, models]) => ({
            provider,
            apis: [...new Set(models.map((m) => m.api))],
            baseUrls: [...new Set(models.map((m) => m.baseUrl).filter(Boolean))],
            modelCount: models.length,
        }))
    }

    listBuiltInModels(provider: string): Model<Api>[] {
        return (this.models.getAll() as Model<Api>[]).filter((m) => m.provider === provider)
    }

    findBuiltInModelByApiAndId(api: string, modelId: string): Model<Api> | undefined {
        return (this.models.getAll() as Model<Api>[]).find((m) => m.api === api && m.id === modelId)
    }

    listSupportedProtocols(): string[] {
        return getApiProviders()
            .map((p) => p.api)
            .sort((a, b) => a.localeCompare(b))
    }
    // ── Provider Models (models.json providers.*.models) ──

    /** 列出所有 provider 中显式配置的 models */
    async listConfiguredModels(): Promise<ConfiguredModel[]> {
        const data = await this.readModelsJson()
        const providerPrefs = await this.listProviderPrefs()
        const result: ConfiguredModel[] = []
        for (const [provider, config] of Object.entries(data.providers)) {
            const models = sanitizeModelDefinitions(config.models) ?? []
            const providerId = typeof config.providerPrefId === "string" ? config.providerPrefId : undefined
            const displayName =
                typeof config.displayName === "string"
                    ? config.displayName
                    : providerId
                      ? providerPrefs.find((item) => item.id === providerId)?.name ?? provider
                      : provider
            const transport = resolveProviderTransport(config)
            for (const m of models) {
                result.push({ provider: displayName, providerId, runtimeProvider: provider, ...m, ...transport })
            }
        }
        return result
    }

    /** 向 provider 的 models 数组中添加模型 */
    async addModelToProvider(providerName: string, model: ModelDefinition) {
        const data = await this.readModelsJson()
        const provider = data.providers[providerName]
        if (!provider) return
        const models = (provider.models as any[]) ?? []
        const nextModel = sanitizeModelDefinition(model)
        const idx = models.findIndex((m: any) => m.id === nextModel.id)
        if (idx >= 0) {
            models[idx] = nextModel // 更新已有
        } else {
            models.push(nextModel)
        }
        provider.models = models
        await this.writeModelsJson(data)
    }

    /** 从 provider 的 models 数组中移除模型 */
    async removeModelFromProvider(providerName: string, modelId: string) {
        const data = await this.readModelsJson()
        const provider = data.providers[providerName]
        if (!provider) return
        const models = (provider.models as any[]) ?? []
        provider.models = models.filter((m: any) => m.id !== modelId)
        if ((provider.models as any[]).length === 0) delete provider.models
        await this.writeModelsJson(data)
    }

    // ── Model Prefs (model-prefs.json — per-model 用户偏好) ──

    private modelPrefsPath() {
        return resolve(this.dir, "model-prefs.json")
    }

    private async readModelPrefs(): Promise<{ models: ModelConfigEntry[] }> {
        const file = Bun.file(this.modelPrefsPath())
        if (!(await file.exists())) return { models: [] }
        const data = (await file.json()) as { models?: ModelConfigEntry[] }
        const providerPrefs = await this.listProviderPrefs()
        return {
            models: Array.isArray(data.models) ? data.models.map((entry) => normalizeStoredModelPref(entry, providerPrefs)) : [],
        }
    }

    private async writeModelPrefs(data: { models: ModelConfigEntry[] }) {
        const providerPrefs = await this.listProviderPrefs()
        await Bun.write(
            this.modelPrefsPath(),
            JSON.stringify({ models: data.models.map((entry) => normalizeStoredModelPref(entry, providerPrefs)) }, null, 2),
        )
    }

    async listModelPrefs(): Promise<ModelConfigEntry[]> {
        return (await this.readModelPrefs()).models
    }

    async addModelPref(entry: ModelConfigEntry): Promise<AddResult> {
        if (!entry.id) entry.id = crypto.randomUUID().slice(0, 8)
        const providerPrefs = await this.listProviderPrefs()
        const binding = resolveModelProviderBinding(entry, providerPrefs)
        if (binding.error) return { id: entry.id, rejected: binding.error }
        const nextEntry = normalizeStoredModelPref(
            {
                ...entry,
                provider: binding.displayProvider,
            },
            providerPrefs,
        )
        const data = await this.readModelPrefs()

        // hash 相同则拒绝
        const dup = data.models.find((m) => m.id !== nextEntry.id && m.hash === nextEntry.hash)
        if (dup) return { id: nextEntry.id, rejected: `与已有配置 "${dup.provider}:${dup.modelId}" (${dup.id}) 完全相同` }

        const idx = data.models.findIndex((m) => m.id === nextEntry.id)
        if (idx >= 0) {
            data.models[idx] = nextEntry
        } else {
            data.models.push(nextEntry)
        }
        await this.writeModelPrefs(data)

        // 写入 models.json 让 SDK 识别
        await this.ensureModelInProvider(nextEntry)
        return { id: nextEntry.id }
    }

    async removeModelPref(id: string) {
        const data = await this.readModelPrefs()
        const entry = data.models.find((m) => m.id === id)
        if (!entry) return
        data.models = data.models.filter((m) => m.id !== id)
        await this.writeModelPrefs(data)

        // 如果没有其他 pref 引用同一个 provider+modelId，从 models.json 移除
        const providerPrefs = await this.listProviderPrefs()
        const binding = resolveModelProviderBinding(entry, providerPrefs)
        const remaining = data.models.some((m) => {
            const candidateBinding = resolveModelProviderBinding(m, providerPrefs)
            return candidateBinding.runtimeProvider === binding.runtimeProvider && m.modelId === entry.modelId
        })
        if (!remaining) {
            await this.removeModelFromProvider(binding.runtimeProvider, entry.modelId)
        }
    }

    private isBuiltInProvider(name: string): boolean {
        return getProviders().includes(name as KnownProvider)
    }

    /** 确保 models.json 包含此模型定义（含 apiKey 同步） */
    private async ensureModelInProvider(entry: ModelConfigEntry) {
        const data = await this.readModelsJson()
        const providerPrefs = await this.listProviderPrefs()
        const binding = resolveModelProviderBinding(entry, providerPrefs)
        if (binding.error) throw new Error(binding.error)
        const runtimeProvider = binding.runtimeProvider
        const displayProvider = binding.displayProvider
        const providerPref = binding.providerPref

        // 如果 provider 不存在则创建
        if (!data.providers[runtimeProvider]) {
            const builtInRef = this.isBuiltInProvider(displayProvider) ? this.listBuiltInModels(displayProvider)[0] : undefined
            data.providers[runtimeProvider] = {
                ...(builtInRef && { baseUrl: builtInRef.baseUrl, api: builtInRef.api }),
                ...(providerPref?.api && { api: providerPref.api }),
                ...(providerPref?.baseUrl && { baseUrl: providerPref.baseUrl }),
                ...(providerPref && { providerPrefId: providerPref.id }),
                displayName: displayProvider,
            }
        }

        const provider = data.providers[runtimeProvider]

        // SDK 要求自定义 models[] 必须有 apiKey
        if (!provider.apiKey) {
            const auth = this.auth.get(runtimeProvider)
            if (auth?.type === "api_key") {
                provider.apiKey = auth.key
            }
        }

        // 从内建目录获取基线字段。
        // 如果 provider 本身不是 built-in（如用户自建的代理 provider），
        // 按 modelId 跨所有 built-in providers 查找，匹配模型能力定义。
        let builtInModel: Model<Api> | undefined
        if (this.isBuiltInProvider(displayProvider)) {
            builtInModel = this.listBuiltInModels(displayProvider).find((m) => m.id === entry.modelId)
        } else {
            // 遍历所有 built-in provider，按 modelId 匹配
            for (const p of getProviders()) {
                const m = this.listBuiltInModels(p).find((m) => m.id === entry.modelId)
                if (m) { builtInModel = m; break }
            }
        }

        // ── 代理检测：非官方 baseUrl 不继承 ZAI compat ──
        // 第三方中转代理使用标准 OpenAI 格式，不支持智谱/月之暗面专有的 thinkingFormat: "zai"。
        // 检测逻辑：任何 provider 的 baseUrl 如果不是已知官方的，且模型 ID 属于
        // 智谱 (glm-*) 或月之暗面系列，则剥离 ZAI compat。
        const OFFICIAL_BASE_URLS = new Set([
            // 智谱官方
            "https://open.bigmodel.cn",
            "https://open.bigmodel.cn/api/coding/paas/v4",
            // 月之暗面官方
            "https://api.moonshot.cn",
            "https://api.moonshot.cn/v1",
        ])
        const providerBaseUrl = normalizeBaseUrl(providerPref?.baseUrl)
        const isProxy = providerBaseUrl && !OFFICIAL_BASE_URLS.has(providerBaseUrl)
        const modelIdLower = entry.modelId.toLowerCase()
        const isZaiModel =
            modelIdLower.startsWith("glm") ||
            modelIdLower.startsWith("kimi")

        // 构建 SDK model definition
        const def: ModelDefinition = { id: entry.modelId }
        def.name = entry.name ?? builtInModel?.name
        def.reasoning = entry.reasoning ?? builtInModel?.reasoning
        def.input = entry.input ?? builtInModel?.input
        def.cost = entry.cost ?? builtInModel?.cost
        def.contextWindow = entry.contextWindow ?? builtInModel?.contextWindow
        def.maxTokens = entry.maxTokens ?? builtInModel?.maxTokens
        if (entry.headers) {
            const clean: Record<string, string> = {}
            for (const [k, v] of Object.entries(entry.headers)) {
                if (typeof v === "string") clean[k] = v
            }
            if (Object.keys(clean).length > 0) def.headers = clean
        }
        // compat 优先级: 用户显式设置 → built-in
        // 代理 + ZAI 模型（glm/kimi）：完全清除 compat，用纯标准 OpenAI 格式
        // DeepSeek 能调工具就是因为它没有 compat，走纯标准通道。
        if (entry.compat) {
            def.compat = entry.compat
        } else if (builtInModel?.compat) {
            if (isProxy && isZaiModel) {
                // 不写 compat — 与 DeepSeek 完全一致，纯标准 OpenAI 格式
            } else {
                def.compat = builtInModel.compat
            }
        }

        const models = (provider.models as any[]) ?? []
        const idx = models.findIndex((m: any) => m.id === entry.modelId)
        if (idx >= 0) {
            models[idx] = sanitizeModelDefinition(def) // 更新
        } else {
            models.push(sanitizeModelDefinition(def))
        }
        provider.models = models
        await this.writeModelsJson(data)
    }

    /** 发送一条简单消息测试模型是否可用 */
    async testModel(prefId: string): Promise<{
        ok: boolean
        error?: string
        response?: string
        details?: {
            modelPrefId: string
            provider: string
            providerId?: string
            providerLabel: string
            runtimeProvider: string
            modelId: string
            api?: string
            baseUrl?: string
            thinkingLevel?: string
            reasoning?: boolean
            contextWindow?: number
            maxTokens?: number
            apiKeySummary?: string
            headers?: Record<string, string>
            compat?: Record<string, unknown>
        }
    }> {
        const prefs = await this.listModelPrefs()
        const pref = prefs.find((p) => p.id === prefId)
        if (!pref) return { ok: false, error: `Model config ${prefId} not found` }

        this.models.refresh()
        const loadError = this.models.getError()
        const binding = resolveModelProviderBinding(pref, await this.listProviderPrefs())
        if (binding.error) return { ok: false, error: binding.error }
        let baseModel = this.models.find(binding.runtimeProvider, pref.modelId)
        let providerConfig = await this.getProvider(binding.runtimeProvider)
        const details = {
            modelPrefId: pref.id,
            provider: binding.displayProvider,
            providerId: pref.providerId,
            providerLabel: pref.providerId ? `${binding.displayProvider} (${pref.providerId})` : binding.displayProvider,
            runtimeProvider: binding.runtimeProvider,
            modelId: pref.modelId,
            ...resolveProviderTransport(providerConfig),
            thinkingLevel: pref.thinkingLevel,
        }
        if (!baseModel) {
            await this.ensureModelInProvider(pref)
            this.models.refresh()
            baseModel = this.models.find(binding.runtimeProvider, pref.modelId)
            providerConfig = await this.getProvider(binding.runtimeProvider)
        }
        if (!baseModel) {
            const detail = loadError ? `models.json error: ${loadError}` : `Model ${binding.displayProvider}/${pref.modelId} not found in registry`
            return { ok: false, error: detail, details }
        }

        // 合并用户配置的所有字段
        const { id: _id, provider: _p, providerId: _pid, modelId: _m, thinkingLevel: _t, ...overrides } = pref
        let model = applyProviderTransport({ ...baseModel, ...overrides }, providerConfig)
        const hostSettings = await this.getHostSettings()
        if (hostSettings.challenge.answerModeEnabled === true) {
            const mappedBaseUrl = resolveGatewayBaseUrl(model.baseUrl, hostSettings.challenge.baseUrlMappings)
            if (mappedBaseUrl) {
                model = { ...model, baseUrl: mappedBaseUrl }
            }
        }
        const modelRef = `${binding.displayProvider}:${pref.modelId}`
        const modelApi = typeof model.api === "string" && model.api.trim() ? model.api.trim() : "unknown"
        const modelBaseUrl = typeof model.baseUrl === "string" && model.baseUrl.trim() ? model.baseUrl.trim() : "default"
        const auth = await this.models.getApiKeyAndHeaders(model)
        const resolvedApiKey = auth.ok ? auth.apiKey : undefined
        const resolvedDetails = {
            ...details,
            api: modelApi === "unknown" ? undefined : modelApi,
            baseUrl: modelBaseUrl === "default" ? undefined : modelBaseUrl,
            reasoning: typeof model.reasoning === "boolean" ? model.reasoning : undefined,
            contextWindow: typeof model.contextWindow === "number" ? model.contextWindow : undefined,
            maxTokens: typeof model.maxTokens === "number" ? model.maxTokens : undefined,
            apiKeySummary: summarizeApiKey(resolvedApiKey),
            headers: auth.ok && auth.headers && Object.keys(auth.headers).length > 0 ? auth.headers : undefined,
            compat: model.compat && typeof model.compat === "object" ? (model.compat as Record<string, unknown>) : undefined,
        }
        if (!auth.ok) return { ok: false, error: auth.error, details: resolvedDetails }

        const resourceLoader = new DefaultResourceLoader({
            agentDir: this.dir,
            settingsManager: this.settings,
            systemPromptOverride: () => "You are a test assistant. Respond with exactly: OK",
        })
        try {
            await resourceLoader.reload()
            const { session } = await createAgentSession({
                model,
                thinkingLevel: toPiAiThinkingLevel(pref.thinkingLevel),
                tools: [],
                customTools: [],
                resourceLoader,
                authStorage: this.auth,
                modelRegistry: this.models,
                settingsManager: this.settings,
                sessionManager: SessionManager.inMemory(),
            })
            try {
                await session.bindExtensions({})
                await session.prompt("ping", { source: "interactive" })

                const result = [...session.messages].reverse().find((message) => message.role === "assistant")
                if (!result) {
                    return { ok: false, error: "empty assistant response", details: resolvedDetails }
                }
                if (result.stopReason === "error") {
                    const errorMessage = typeof result.errorMessage === "string" ? result.errorMessage.trim() : ""
                    const errText = result.content
                        .filter((c): c is { type: "text"; text: string } => c.type === "text")
                        .map((c) => c.text)
                        .join("")
                        .trim()
                    const detail = errorMessage || errText || (result.content.length > 0 ? JSON.stringify(result.content) : "") || "unknown error"
                    return { ok: false, error: detail, details: resolvedDetails }
                }

                const text = result.content
                    .filter((c): c is { type: "text"; text: string } => c.type === "text")
                    .map((c) => c.text)
                    .join("")
                    .trim()
                if (!text) {
                    return {
                        ok: false,
                        error: result.content.length > 0 ? JSON.stringify(result.content) : "empty assistant response",
                        details: resolvedDetails,
                    }
                }
                return { ok: true, response: text, details: resolvedDetails }
            } finally {
                session.dispose()
            }
        } catch (e: any) {
            return { ok: false, error: e.message ?? String(e), details: resolvedDetails }
        }
    }

    // ── AI 接入增强：一键导入 / 批量添加 / 模型快速切换 / 健康看板 ──

    /**
     * 一键导入：env-JSON 或通用表单 → provider + apiKey + 一批 model-pref，
     * 可选把首个模型绑定为某 agent prompt 的当前模型。
     * 复用 addProviderPref（含 /v1 自动补全、去重、同步 models.json）与
     * addModelPref（含 proxy+ZAI compat 剥离）。
     */
    async quickImport(input: {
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
    }): Promise<QuickImportResult> {
        // 1) 解析参数
        let name: string
        let protocol: string | undefined
        let baseUrl: string | undefined
        let apiKey: string | undefined
        let headers: Record<string, string> | undefined
        let compat: Record<string, unknown> | undefined
        let models: string[]

        if (typeof input.raw === "string" && input.raw.trim()) {
            const parsed = parseEnvConfig(input.raw)
            name = parsed.name
            protocol = parsed.protocol
            baseUrl = parsed.baseUrl
            apiKey = parsed.apiKey
            headers = parsed.headers
            compat = parsed.compat
            models = input.models && input.models.length > 0 ? input.models : parsed.models
        } else {
            name = (input.name ?? "").trim()
            protocol = input.protocol
            baseUrl = input.baseUrl?.trim() || undefined
            apiKey = input.apiKey?.trim() || undefined
            headers = input.headers
            compat = input.compat
            models = (input.models ?? []).filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim())
        }

        // 2) 创建 provider（去重 + 同步 models.json + /v1 自动补全）
        const providerResult = await this.addProviderPref({
            id: crypto.randomUUID().slice(0, 8),
            name,
            api: protocol,
            baseUrl,
            apiKey,
            headers,
            compat,
        })
        if (providerResult.rejected) {
            return { providerId: undefined, providerResult, modelResults: [] }
        }
        const providerId = providerResult.id

        // 3) 顺序创建 model-pref（共用 models.json，不能并行）
        const modelResults: AddResult[] = []
        for (const modelId of models) {
            const r = await this.addModelPref({
                id: crypto.randomUUID().slice(0, 8),
                provider: name,
                providerId,
                modelId,
            })
            modelResults.push(r)
        }

        // 4) 可选绑定到 prompt 的 meta.model
        let boundModelPrefId: string | undefined
        if (input.bindPromptName && input.bindPromptName.trim()) {
            const idx = Math.max(0, Math.min(modelResults.length - 1, input.bindModelIndex ?? 0))
            // 选第一个未被拒绝的模型结果绑定；idx 不命中就降级往后找
            const target = modelResults[idx]?.rejected
                ? modelResults.find((r) => !r.rejected)
                : modelResults[idx]
            const bindResult = target && !target.rejected ? target : modelResults.find((r) => !r.rejected)
            if (bindResult && !bindResult.rejected) {
                await this.setPromptModel(input.bindPromptName, bindResult.id)
                boundModelPrefId = bindResult.id
            }
        }

        return {
            providerId,
            providerResult,
            modelResults,
            ...(input.bindPromptName && boundModelPrefId
                ? { boundPrompt: input.bindPromptName, boundModelPrefId }
                : {}),
        }
    }

    /** 批量添加 model-pref：顺序写 models.json，逐条返回去重结果 */
    async batchAddModelPrefs(entries: ModelConfigEntry[]): Promise<AddResult[]> {
        const results: AddResult[] = []
        for (const entry of entries) {
            // 入参 id 由前端生成，但 addModelPref 会再做 id 兜底 + hash 去重
            results.push(await this.addModelPref(entry))
        }
        return results
    }

    /**
     * 切换某个 prompt 的当前模型，只改 meta.model，不动 content / 其它 meta 字段。
     * 复用 setChallengePlannerPrompt 的 loadCtx → 改 meta → savePattern。
     */
    async setPromptModel(name: string, modelId?: string): Promise<PromptFile | undefined> {
        const existing = await this.getPrompt(name)
        if (!existing) return undefined
        const nextModel = typeof modelId === "string" && modelId.trim() ? modelId.trim() : undefined
        await prompts.savePrompt(this.dir, {
            name: existing.name,
            meta: {
                ...existing.meta,
                ...(nextModel ? { model: nextModel } : { model: undefined }),
            },
            content: existing.content,
        })
        return this.getPrompt(name)
    }

    /** 单个 provider 连通性探测：复用 discoverModelsForProvider 的 /models 请求并计时 */
    async testProvider(providerIdOrName: string): Promise<ProviderHealthResult> {
        const providerPrefs = await this.listProviderPrefs()
        const pref =
            providerPrefs.find((p) => p.id === providerIdOrName) ??
            providerPrefs.find((p) => p.name === providerIdOrName) ??
            providerPrefs.find((p) => p.name === providerIdOrName || providerRuntimeName(p.id) === providerIdOrName)
        if (!pref) {
            return { providerId: providerIdOrName, name: providerIdOrName, ok: false, latencyMs: 0, error: "provider config not found" }
        }
        const runtimeProvider = providerRuntimeName(pref.id)
        const config = await this.getProvider(runtimeProvider)
        const auth = this.auth.get(runtimeProvider)
        const apiKey = auth?.type === "api_key" ? auth.key : pref.apiKey

        const start = Date.now()
        try {
            const models = await discoverModelsForProvider({
                provider: runtimeProvider,
                protocol: config?.api as string | undefined,
                baseUrl: config?.baseUrl as string | undefined,
                apiKey,
                headers: config?.headers as Record<string, string> | undefined,
            })
            return {
                providerId: pref.id,
                name: pref.name,
                ok: true,
                latencyMs: Date.now() - start,
                modelCount: models.length,
            }
        } catch (e: any) {
            return {
                providerId: pref.id,
                name: pref.name,
                ok: false,
                latencyMs: Date.now() - start,
                error: e?.message ?? String(e),
            }
        }
    }

    /** 全部 provider 并行探测（只读请求，可并行） */
    async testAllProviders(): Promise<ProviderHealthResult[]> {
        const providerPrefs = await this.listProviderPrefs()
        return Promise.all(providerPrefs.map((p) => this.testProvider(p.id)))
    }

    // ── Tools (SDK 内置 + 自定义 + MCP) ──

    /** 注册自定义工具 */
    registerTool(def: ToolDefinition) {
        this.registeredTools.set(def.name, { def, source: "custom" })
    }

    /** 列出所有工具（UI 展示用），含 MCP 服务器工具 */
    listTools(): ToolEntry[] {
        const entries: ToolEntry[] = [...this.registeredTools.values()].map(({ def, source }) => ({
            name: def.name,
            label: def.label,
            description: def.description,
            source,
            parameters: def.parameters ? JSON.parse(JSON.stringify(def.parameters)) : undefined,
        }))

        // MCP 服务器工具（从缓存读取）
        const cache = this.loadMcpToolCache()
        if (cache) {
            const mcpConfig = this.getMcpConfig()
            const prefix = mcpConfig.settings?.toolPrefix ?? "server"
            const globalDirect = mcpConfig.settings?.directTools

            for (const [serverName, serverCache] of Object.entries(cache.servers)) {
                const serverDef = mcpConfig.mcpServers[serverName]
                if (!serverDef) continue

                const directFilter = serverDef.directTools ?? globalDirect ?? false

                for (const tool of serverCache.tools) {
                    const isDirect = directFilter === true || (Array.isArray(directFilter) && directFilter.includes(tool.name))
                    entries.push({
                        name: formatToolName(tool.name, serverName, prefix),
                        label: tool.name,
                        description: tool.description ?? "",
                        source: "mcp",
                        parameters: tool.inputSchema ? JSON.parse(JSON.stringify(tool.inputSchema)) : undefined,
                        server: serverName,
                        direct: isDirect,
                    })
                }
            }
        }

        return entries
    }

    /** 按名字获取单个工具定义 */
    getTool(name: string): ToolDefinition | undefined {
        return this.registeredTools.get(name)?.def
    }

    /** 按名字列表批量获取（用于组装给 agent） */
    resolveTools(names: string[]): ToolDefinition[] {
        const result: ToolDefinition[] = []
        for (const n of names) {
            const entry = this.registeredTools.get(n)
            if (entry) result.push(entry.def)
        }
        return result
    }

    /** 获取所有工具定义 */
    allTools(): ToolDefinition[] {
        return [...this.registeredTools.values()].map(({ def }) => def)
    }

    // ── MCP Tool Cache ──

    loadMcpToolCache() {
        return mcp.loadMcpToolCache(this.dir)
    }
    async saveMcpToolCache(cache: McpToolCache) {
        await mcp.saveMcpToolCache(this.dir, cache)
    }
    async probeMcpServer(name: string) {
        return mcp.probeMcpServer(this.dir, name)
    }
    async probeMcpDraftServer(server: ServerEntry, name = "draft") {
        return mcp.probeMcpServerDefinition(name, server)
    }
    async probeAllMcpServers() {
        return mcp.probeAllMcpServers(this.dir)
    }

    // ── Skills ──

    listSkills(): Skill[] {
        return skills.listSkills(this.dir)
    }
    getSkill(name: string): Skill | undefined {
        return skills.getSkill(this.dir, name)
    }
    async addSkillFromZip(zipData: ArrayBuffer) {
        return skills.addSkillFromZip(this.dir, zipData)
    }
    async addSkillFromGit(url: string) {
        return skills.addSkillFromGit(this.dir, url)
    }
    async removeSkill(name: string) {
        return skills.removeSkill(this.dir, name)
    }

    // ── Payloads（共享 payload 库：webshell / 反序列化 gadget chain）──

    listPayloads(): Promise<PayloadEntry[]> {
        return payloads.listPayloads(this.dir)
    }
    getPayloadPath(name: string): string {
        return payloads.getPayloadPath(this.dir, name)
    }
    async addPayload(filename: string, buffer: ArrayBuffer | Uint8Array): Promise<{ name: string }> {
        return payloads.addPayload(this.dir, filename, buffer)
    }
    async removePayload(name: string): Promise<void> {
        return payloads.removePayload(this.dir, name)
    }

    // ── Prompts ──

    async getPrompt(name: string) {
        return prompts.loadPrompt(this.dir, name)
    }
    async setPrompt(prompt: PromptFile) {
        return prompts.savePrompt(this.dir, prompt)
    }
    async removePrompt(name: string) {
        return prompts.removePrompt(this.dir, name)
    }
    async listPrompts() {
        return prompts.listPrompts(this.dir)
    }
    async listAgentPrompts() {
        return prompts.listAgentPrompts(this.dir)
    }
    async listSubagentPrompts() {
        return prompts.listSubagentPrompts(this.dir)
    }
    toPromptTemplate(prompt: PromptFile) {
        return prompts.toPromptTemplate(prompt)
    }

    /**
     * 根据 PromptFile 解析出完整的会话配置。
     * 根据 PromptFile 解析出 CreateAgentSessionOptions。
     * - model: model-pref 短 ID → Model<Api>（合并用户覆盖）
     * - thinkingLevel: 从 model-pref 提取
     * - customTools: meta.tools 过滤出的 ToolDefinition[]
     * - resourceLoader: 注入 prompt 内容为系统提示，过滤 skills
     * 调用方可在返回值基础上 spread 覆盖其他字段（cwd、tools 等）。
     */
    async resolvePromptSession(
        promptName: string,
        extensions?: Array<ExtensionFactory | PromptSessionExtensionLike | undefined>,
    ): Promise<CreateAgentSessionOptions | undefined> {
        const prompt = await prompts.loadPrompt(this.dir, promptName)
        if (!prompt) return undefined
        if (prompt.meta.disabled === true) return undefined

        // 1) 解析模型与思考等级
        const promptModelPrefId = typeof prompt.meta.model === "string" ? prompt.meta.model.trim() : ""
        let resolvedPromptModel: { model: Model<Api>; thinkingLevel?: ThinkingLevel } | undefined
        if (promptModelPrefId) {
            try {
                resolvedPromptModel = await this.resolveModelPref(promptModelPrefId)
            } catch (error: any) {
                throw new Error(`prompt "${promptName}" model "${promptModelPrefId}": ${error?.message ?? String(error)}`)
            }
        }
        const model = resolvedPromptModel?.model
        const thinkingLevel = resolvedPromptModel?.thinkingLevel

        // 2) 从 prompt 提取工具白名单（仅显式声明才启用）
        const requestedToolNames =
            (prompt.meta.skills?.length ?? 0) > 0
                ? [...new Set(["read", ...(prompt.meta.tools ?? [])])]
                : (prompt.meta.tools ?? [])

        // 3) 环境门控：按模式开关决定哪些工具集可用。
        //   - challenge 工具：仅 TCH_CHALLENGE_ID 置位时（CTF/靶场模式）
        //   - SRC 工具：仅 TCH_SRC_COMPANY_ID 置位时（企业 SRC 模式）
        //   - payload 工具（upload_webshell / deserialize_exploit）：SRC 模式禁用
        //     （webshell 上传在 SRC「点到即止」语义下无合法用例）
        //
        // 关键修复：filter 只做减法。challenge/SRC 工具是"模式工具"，不应依赖
        // prompt 的 tools 白名单显式声明 —— 白名单是 per-prompt 的用户文件
        // （如 ~/.tch-agent/config/prompts/pentest.md），SRC 是 env 模式，二者解耦。
        // 若只在 filter 阶段放宽（srcToolsEnabled || !srcToolNames.has(name)），
        // 工具仍因不在白名单里而被 requested 阶段滤掉，永远到不了 AI。
        // 故在 filter 之前，当对应模式启用时把工具名追加进 requested 集合，
        // 再由 filter 统一做反向门控（非该模式则摘除），保证：
        //   · 模式启用 → 工具可用，无论白名单是否声明
        //   · 模式未启用 → 工具不可用，即使白名单误声明
        const challengeId = process.env[CHALLENGE_ENV_CHALLENGE_ID]?.trim()
        const challengeToolsEnabled = Boolean(challengeId)
        const srcToolsEnabled = Boolean(process.env[SRC_ENV_COMPANY_ID]?.trim())
        const payloadToolsEnabled = !srcToolsEnabled

        // 3a) 模式工具按启用态自动注入 requested 集合（不依赖白名单）
        const modeInjectedNames = new Set<string>()
        if (challengeToolsEnabled) for (const n of challengeToolNames) modeInjectedNames.add(n)
        if (srcToolsEnabled) for (const n of srcToolNames) modeInjectedNames.add(n)
        const requestedWithMode =
            modeInjectedNames.size > 0
                ? [...new Set([...requestedToolNames, ...modeInjectedNames])]
                : requestedToolNames

        // 3b) 反向门控：非该模式下移除模式专属工具（防止白名单误声明泄漏）
        const enabledToolNames = requestedWithMode.filter((name) =>
            (challengeToolsEnabled || !challengeToolNames.has(name)) &&
            (srcToolsEnabled || !srcToolNames.has(name)) &&
            (payloadToolsEnabled || !payloadToolNames.has(name)),
        )

        // 4) 分离内置工具与自定义工具
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const builtinTools: any[] = []
        const customToolNames: string[] = []
        for (const n of enabledToolNames) {
            if (n in builtinToolMap) {
                builtinTools.push(builtinToolMap[n])
            } else if (this.registeredTools.has(n)) {
                customToolNames.push(n)
            }
            // 其余视为 MCP 工具
        }

        // 5) 构建自定义工具定义（包含 subagent 工具）
        const customToolDefs = customToolNames.length > 0 ? this.resolveTools(customToolNames) : []
        const subagents = prompt.meta.subagents
        if (prompt.meta.isSubagent !== true && subagents && subagents.length > 0) {
            const allSubagentPrompts = await this.listSubagentPrompts()
            const enabledSubagentPrompts = allSubagentPrompts.filter((subagent) => subagent.meta.disabled !== true && subagents.includes(subagent.name))
            if (enabledSubagentPrompts.length > 0) {
                customToolDefs.push(createSubagentTool(enabledSubagentPrompts))
            }
        }

        // 6) 构建 skills 过滤集
        const enabledSkillNames = new Set(prompt.meta.skills ?? [])

        // 7) 构建 MCP 扩展
        const enabledMcpServers = (prompt.meta.mcps ?? []).filter((name) => name in this.getMcpConfig().mcpServers)
        const mcpExtension =
            enabledMcpServers.length > 0
                ? createMcpAdapter({
                      configPath: this.mcpJsonPath(),
                      enabledServers: enabledMcpServers,
                      enabledTools: enabledToolNames,
                  })
                : undefined

        // 8) 组装 ResourceLoader
        const resolvedExtensions = (extensions ?? []).filter((item): item is ExtensionFactory | PromptSessionExtensionLike => !!item)
        const systemPromptSections = [prompt.content, ...resolvedExtensions.map(resolvePromptSessionExtensionPrompt).filter((item): item is string => !!item)]

        const resourceLoader = new DefaultResourceLoader({
            agentDir: this.dir,
            systemPromptOverride: () => systemPromptSections.join("\n\n"),
            extensionFactories: [mcpExtension, ...resolvedExtensions.map(resolvePromptSessionExtensionFactory)].filter(
                (factory): factory is ExtensionFactory => !!factory,
            ),
            skillsOverride: (base) => ({
                ...base,
                skills: base.skills.filter((s) => enabledSkillNames.has(s.name)),
            }),
        })
        await resourceLoader.reload()

        // 9) 组装会话配置
        const opts: CreateAgentSessionOptions = {
            tools: builtinTools,
            customTools: customToolDefs,
            resourceLoader,
            authStorage: this.auth,
            modelRegistry: this.models,
            settingsManager: this.settings,
        }
        if (model) opts.model = model
        if (thinkingLevel) opts.thinkingLevel = thinkingLevel

        if (!opts.customTools || opts.customTools.length === 0) {
            opts.customTools = undefined
        }

        return opts
    }

    async resolveModelPref(modelPrefId: string): Promise<{ model: Model<Api>; thinkingLevel?: ThinkingLevel }> {
        const modelPref = modelPrefId.trim()
        if (!modelPref) throw new Error("model config id is required")

        const prefs = await this.listModelPrefs()
        const pref = prefs.find((item) => item.id === modelPref)
        if (!pref) throw new Error(`model config ${modelPref} not found`)

        this.models.refresh()
        const loadError = this.models.getError()
        const binding = resolveModelProviderBinding(pref, await this.listProviderPrefs())
        if (binding.error) throw new Error(binding.error)

        let baseModel = this.models.find(binding.runtimeProvider, pref.modelId)
        if (!baseModel) {
            await this.ensureModelInProvider(pref)
            this.models.refresh()
            baseModel = this.models.find(binding.runtimeProvider, pref.modelId)
        }
        if (!baseModel) {
            const detail = loadError ? `models.json error: ${loadError}` : `model ${binding.displayProvider}/${pref.modelId} not found in registry`
            throw new Error(detail)
        }

        const providerConfig = await this.getProvider(binding.runtimeProvider)
        const { id: _id, provider: _p, providerId: _pid, modelId: _m, hash: _h, thinkingLevel, ...overrides } = pref
        let model: Model<Api> = applyProviderTransport({ ...baseModel, ...overrides }, providerConfig)

        // ── 代理场景：清除所有 compat，用纯标准 OpenAI 格式 ──
        const OFFICIAL_ORIGINS = new Set([
            "https://open.bigmodel.cn",
            "https://open.bigmodel.cn/api/coding/paas/v4",
            "https://api.moonshot.cn",
            "https://api.moonshot.cn/v1",
        ])
        const resolvedBaseUrl = normalizeBaseUrl(
            (model as any).baseUrl as string | undefined
        )
        const isProxy = resolvedBaseUrl && !OFFICIAL_ORIGINS.has(resolvedBaseUrl)
        const modelIdLower = ((model as any).id as string ?? "").toLowerCase()
        const isZaiModel = modelIdLower.startsWith("glm") || modelIdLower.startsWith("kimi")
        if (isProxy && isZaiModel) {
            delete (model as any).compat
            console.log(`[config] Proxy model "${modelIdLower}" → stripped compat → pure OpenAI format → ${resolvedBaseUrl}`)
        }

        const hostSettings = await this.getHostSettings()
        if (hostSettings.challenge.answerModeEnabled === true) {
            const mappedBaseUrl = resolveGatewayBaseUrl(model.baseUrl, hostSettings.challenge.baseUrlMappings)
            if (mappedBaseUrl) {
                model = { ...model, baseUrl: mappedBaseUrl }
            }
        }

        return {
            model,
            thinkingLevel: thinkingLevel as ThinkingLevel | undefined,
        }
    }

    async getChallengePlannerPrompt() {
        return prompts.loadPrompt(this.dir, prompts.CHALLENGE_PLANNER_PROMPT_NAME)
    }

    async setChallengePlannerPrompt(content: string, model?: string) {
        const existing = await this.getChallengePlannerPrompt()
        await prompts.savePrompt(this.dir, {
            name: prompts.CHALLENGE_PLANNER_PROMPT_NAME,
            meta: {
                ...(existing?.meta ?? {}),
                ...(typeof model === "string" && model.trim() ? { model: model.trim() } : { model: undefined }),
            },
            content,
        })
        return this.getChallengePlannerPrompt()
    }

    // ── MCP Servers ──

    mcpJsonPath() {
        return mcp.mcpJsonPath(this.dir)
    }
    getMcpConfig() {
        return mcp.getMcpConfig(this.dir)
    }
    listMcpServers() {
        return mcp.listMcpServers(this.dir)
    }
    addMcpServer(name: string, server: ServerEntry) {
        return mcp.addMcpServer(this.dir, name, server)
    }
    removeMcpServer(name: string) {
        return mcp.removeMcpServer(this.dir, name)
    }
    updateMcpServer(name: string, patch: Partial<ServerEntry>) {
        return mcp.updateMcpServer(this.dir, name, patch)
    }
    renameMcpServer(oldName: string, newName: string) {
        return mcp.renameMcpServer(this.dir, oldName, newName)
    }
    getMcpSettings() {
        return mcp.getMcpSettings(this.dir)
    }
    setMcpSettings(settings: McpSettings) {
        return mcp.setMcpSettings(this.dir, settings)
    }

    // ── Host Settings (runtime/challenge) ──

    private globalSettingsPath(): string {
        return resolve(this.dir, "settings.json")
    }

    private async readGlobalSettingsRaw(): Promise<Record<string, unknown>> {
        const file = Bun.file(this.globalSettingsPath())
        if (!(await file.exists())) return {}
        const content = await file.text()
        if (!content.trim()) return {}
        try {
            const parsed = JSON.parse(content) as unknown
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
            return parsed as Record<string, unknown>
        } catch {
            return {}
        }
    }

    private async writeGlobalSettingsRaw(data: Record<string, unknown>): Promise<void> {
        await Bun.write(this.globalSettingsPath(), JSON.stringify(data, null, 2))
    }

    async getHostSettings(): Promise<HostSettings> {
        await this.settings.reload()
        const raw = await this.readGlobalSettingsRaw()
        const tch =
            raw.tch && typeof raw.tch === "object" && !Array.isArray(raw.tch)
                ? (raw.tch as Partial<HostSettings>)
                : {}
        return {
            runtime: tch.runtime ?? {},
            challenge: tch.challenge ?? {},
            planner: tch.planner ?? {},
            captcha: tch.captcha,
            recovery: tch.recovery,
            proxy: tch.proxy,
            safety: tch.safety,
            evasion: tch.evasion,
        }
    }

    async setHostSettings(patch: Partial<HostSettings>): Promise<HostSettings> {
        const current = await this.getHostSettings()
        const providerPrefs = await this.readProviderPrefs()
        const providerBaseUrls = collectProviderBaseUrls(providerPrefs.providers)
        const merged: HostSettings = {
            runtime: { ...current.runtime, ...(patch.runtime ?? {}) },
            challenge: {
                ...current.challenge,
                ...(patch.challenge ?? {}),
                baseUrlMappings: sanitizeBaseUrlMappings(
                    patch.challenge && "baseUrlMappings" in patch.challenge
                        ? patch.challenge.baseUrlMappings
                        : current.challenge.baseUrlMappings,
                    providerBaseUrls,
                ),
            },
            planner: { ...current.planner, ...(patch.planner ?? {}) },
            captcha: "captcha" in patch ? patch.captcha : current.captcha,
            recovery: "recovery" in patch ? patch.recovery : current.recovery,
            proxy: "proxy" in patch ? patch.proxy : current.proxy,
            safety: "safety" in patch ? patch.safety : current.safety,
            evasion: "evasion" in patch ? patch.evasion : current.evasion,
        }

        const raw = await this.readGlobalSettingsRaw()
        raw.tch = merged
        await this.writeGlobalSettingsRaw(raw)
        await this.settings.reload()
        return merged
    }
}
