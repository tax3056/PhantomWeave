import { resolve } from "path"
import { readFileSync } from "fs"
import { writeFile } from "fs/promises"
import type { ServerEntry, McpConfig, McpSettings } from "pi-mcp-adapter/types.js"
import { loadMcpConfig } from "pi-mcp-adapter/config.js"
import { McpServerManager } from "pi-mcp-adapter/server-manager.js"
import { computeServerHash } from "pi-mcp-adapter/metadata-cache.js"

export interface McpServerItem {
    name: string
    server: ServerEntry
}

export interface McpToolCache {
    version: number
    servers: Record<string, McpServerCacheEntry>
}

export interface McpServerCacheEntry {
    configHash: string
    tools: Array<{ name: string; description?: string; inputSchema?: unknown }>
    resources: Array<{ uri: string; name: string; description?: string }>
    cachedAt: number
}

// ── Cache ──

export function loadMcpToolCache(dir: string): McpToolCache | null {
    try {
        const text = readFileSync(resolve(dir, "mcp-cache.json"), "utf-8")
        const raw = JSON.parse(text)
        if (!raw?.servers || raw.version !== 1) return null
        return raw as McpToolCache
    } catch {
        return null
    }
}

export async function saveMcpToolCache(dir: string, cache: McpToolCache) {
    await writeFile(resolve(dir, "mcp-cache.json"), JSON.stringify(cache, null, 2))
}

// ── mcp.json CRUD ──

export function mcpJsonPath(dir: string) {
    return resolve(dir, "mcp.json")
}

export function getMcpConfig(dir: string): McpConfig {
    return loadMcpConfig(mcpJsonPath(dir))
}

async function writeMcpConfig(dir: string, config: McpConfig) {
    await Bun.write(mcpJsonPath(dir), JSON.stringify(config, null, 2))
}

export function listMcpServers(dir: string): McpServerItem[] {
    const config = getMcpConfig(dir)
    return Object.entries(config.mcpServers).map(([name, server]) => ({ name, server }))
}

export async function addMcpServer(dir: string, name: string, server: ServerEntry) {
    const config = getMcpConfig(dir)
    config.mcpServers[name] = server
    await writeMcpConfig(dir, config)
}

export async function removeMcpServer(dir: string, name: string) {
    const config = getMcpConfig(dir)
    delete config.mcpServers[name]
    await writeMcpConfig(dir, config)
}

export async function updateMcpServer(dir: string, name: string, patch: Partial<ServerEntry>) {
    const config = getMcpConfig(dir)
    const existing = config.mcpServers[name]
    if (!existing) return
    config.mcpServers[name] = { ...existing, ...patch }
    await writeMcpConfig(dir, config)
}

export async function renameMcpServer(dir: string, oldName: string, newName: string) {
    const config = getMcpConfig(dir)
    const entry = config.mcpServers[oldName]
    if (!entry) return
    delete config.mcpServers[oldName]
    config.mcpServers[newName] = entry
    await writeMcpConfig(dir, config)
}

export function getMcpSettings(dir: string): McpSettings | undefined {
    return getMcpConfig(dir).settings
}

export async function setMcpSettings(dir: string, settings: McpSettings) {
    const config = getMcpConfig(dir)
    config.settings = settings
    await writeMcpConfig(dir, config)
}

// ── Probe（连接服务器发现工具） ──

export interface ProbeResult {
    server: string
    tools: McpServerCacheEntry["tools"]
    resources: McpServerCacheEntry["resources"]
}

/** 健康检查结果：探测单个 MCP server 当前是否可连 + 工具是否仍可发现。 */
export interface McpHealthResult {
    server: string
    healthy: boolean
    toolCount: number
    /** 探测耗时 ms（不含 connect 超时） */
    latencyMs: number
    /** 失败时的异常信息 */
    error?: string
    /** 探测时刻缓存里的 configHash，用于判断定义是否变更 */
    cachedConfigHash?: string
    probedAt: number
}

/**
 * 健康检查 MCP server：与 probeMcpServerDefinition 同样建临时连接，
 * 但只判定"能不能连上 + 能否列出工具"，返回 healthy 标志 + toolCount + latency。
 * 用于 UI 上展示 MCP alive/dead + 周期探活，区别于 mcp-probe 的一次性发现缓存。
 */
export async function healthCheckMcpServer(serverName: string, definition: ServerEntry): Promise<McpHealthResult> {
    const manager = new McpServerManager()
    const started = Date.now()
    try {
        const connection = await manager.connect(serverName, definition)
        const toolCount = connection.tools.length
        return {
            server: serverName,
            healthy: true,
            toolCount,
            latencyMs: Date.now() - started,
            cachedConfigHash: computeServerHash(definition),
            probedAt: Date.now(),
        }
    } catch (e) {
        return {
            server: serverName,
            healthy: false,
            toolCount: 0,
            latencyMs: Date.now() - started,
            error: e instanceof Error ? e.message : String(e),
            cachedConfigHash: computeServerHash(definition),
            probedAt: Date.now(),
        }
    } finally {
        await manager.closeAll()
    }
}

/** 批量健康检查所有已配置的 MCP server。 */
export async function healthCheckAllMcpServers(dir: string): Promise<McpHealthResult[]> {
    const config = getMcpConfig(dir)
    const names = Object.keys(config.mcpServers)
    const results: McpHealthResult[] = []
    for (const name of names) {
        try {
            results.push(await healthCheckMcpServer(name, config.mcpServers[name]!))
        } catch (e) {
            results.push({
                server: name,
                healthy: false,
                toolCount: 0,
                latencyMs: 0,
                error: e instanceof Error ? e.message : String(e),
                probedAt: Date.now(),
            })
        }
    }
    return results
}

export async function probeMcpServerDefinition(serverName: string, definition: ServerEntry): Promise<ProbeResult> {
    const manager = new McpServerManager()
    try {
        const connection = await manager.connect(serverName, definition)
        const tools = connection.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
        }))
        const resources = connection.resources.map((r) => ({
            uri: r.uri,
            name: r.name,
            description: r.description,
        }))

        return { server: serverName, tools, resources }
    } finally {
        await manager.closeAll()
    }
}

/** 连接单个 MCP server，发现工具和资源，更新缓存 */
export async function probeMcpServer(dir: string, serverName: string): Promise<ProbeResult> {
    const config = getMcpConfig(dir)
    const definition = config.mcpServers[serverName]
    if (!definition) throw new Error(`MCP server "${serverName}" not found`)

    const result = await probeMcpServerDefinition(serverName, definition)

    // 更新缓存
    const cache = loadMcpToolCache(dir) ?? { version: 1, servers: {} }
    cache.servers[serverName] = {
        configHash: computeServerHash(definition),
        tools: result.tools,
        resources: result.resources,
        cachedAt: Date.now(),
    }
    await saveMcpToolCache(dir, cache)

    return result
}

/** 连接所有已配置的 MCP server，发现工具和资源，更新缓存 */
export async function probeAllMcpServers(dir: string): Promise<ProbeResult[]> {
    const config = getMcpConfig(dir)
    const names = Object.keys(config.mcpServers)
    const results: ProbeResult[] = []

    for (const name of names) {
        try {
            results.push(await probeMcpServer(dir, name))
        } catch {
            // 连接失败跳过，不影响其他服务器
        }
    }

    return results
}
