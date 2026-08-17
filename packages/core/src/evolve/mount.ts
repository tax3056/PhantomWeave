// ── 挂载层 Mount ──
// 把 staging 候选挂载到 ConfigManager 的现有扩展点。
// 复用 ConfigManager 现有 CRUD：skill（addSkillFromGit/save SKILL.md）、
// prompt（setPrompt）、mcp（addMcpServer）。memory 类落全局事实池。
//
// 关键：挂载时写 provenance + version（资产 registry 记录），支持回滚。
// 不动 ConfigManager 内部实现，全部通过其 public API 操作。

import { resolve } from "path"
import { mkdir } from "fs/promises"
import type { ConfigManager } from "../config/index"
import type { ServerEntry } from "pi-mcp-adapter/types.js"
import type { CandidateArtifact, EvolveAsset, ArtifactTarget } from "./types"
import { getCandidate, listCandidatesByStatus, saveAsset, saveCandidate, resolveEvolveDir, listAssets, getAsset, archiveAsset, saveGlobalFact } from "./store"
import { createInitialFitness } from "./fitness"
import { slugify } from "./ingest-util"
import { validateSkillFrontmatter } from "../config/skills/validate"

export interface MountOptions {
    dir?: string
    configManager: ConfigManager
    /** 只挂载指定 candidateId */
    candidateId?: string
    limit?: number
}

export interface MountResult {
    mounted: number
    skipped: number
    errors: string[]
    assets: EvolveAsset[]
}

/** 写 SKILL.md 目录内容 */
async function mountSkill(configManager: ConfigManager, candidate: CandidateArtifact, target: Extract<ArtifactTarget, { kind: "skill" }>): Promise<string> {
    // payload 应为完整 SKILL.md（含 frontmatter）。直接写到 skills 目录。
    // 落盘前先校验：LLM 蒸馏出的 payload 可能缺 name/description 或超长，
    // SDK 对畸形 frontmatter 只 warn 后静默 `skill: null` 丢弃——此处 hard-fail 把它变可见，
    // 避免升级后的 skill 装进磁盘却永不出现。详见 skills/README.md + skills/validate.ts。
    const v = validateSkillFrontmatter(candidate.payload)
    if (!v.ok) {
        throw new Error(`evolve skill 蒸馏产物不合规，拒绝落盘 [${target.skillName}]:\n  - ${v.errors.join("\n  - ")}`)
    }
    const skillsDir = resolve(configManager.dir, "skills", target.skillName)
    await mkdir(skillsDir, { recursive: true })
    const { writeFile } = await import("fs/promises")
    await writeFile(resolve(skillsDir, "SKILL.md"), candidate.payload)
    return `skills/${target.skillName}`
}

async function mountPrompt(configManager: ConfigManager, candidate: CandidateArtifact, target: Extract<ArtifactTarget, { kind: "prompt" }>): Promise<string> {
    await configManager.setPrompt({
        name: target.promptName,
        meta: { ...(target.meta ?? {}), description: candidate.summary } as Record<string, unknown> & { description?: string },
        content: candidate.payload,
    })
    return `prompts/${target.promptName}`
}

async function mountMcp(configManager: ConfigManager, candidate: CandidateArtifact, target: Extract<ArtifactTarget, { kind: "mcp" }>): Promise<string> {
    // 解析 payload 里的 serverConfig（蒸馏时存 JSON 字符串）
    let serverConfig: Record<string, unknown>
    try {
        serverConfig = JSON.parse(candidate.payload) as Record<string, unknown>
    } catch {
        // 回退到 target.serverConfig
        serverConfig = target.serverConfig
    }
    // 合并：target.serverConfig 优先（更结构化）
    const merged = { ...serverConfig, ...target.serverConfig } as ServerEntry
    await configManager.addMcpServer(target.serverName, merged)
    return `mcp/${target.serverName}`
}

async function mountMemory(candidate: CandidateArtifact, target: Extract<ArtifactTarget, { kind: "memory" }>, root: string): Promise<string> {
    const fact = await saveGlobalFact(root, {
        kind: target.memoryKind,
        content: candidate.payload,
        tags: target.tags,
        provenance: candidate.provenance,
        fitness: createInitialFitness(),
        targetFingerprints: target.tags, // tags 兼作指纹初值
    })
    return `facts/${fact.id}`
}

/**
 * 挂载单个候选。返回创建的 EvolveAsset（或 skip 原因）。
 */
export async function mountCandidate(opts: MountOptions, candidate: CandidateArtifact): Promise<EvolveAsset | { skipped: true; reason: string }> {
    const root = resolveEvolveDir(opts.dir)
    const target = candidate.target

    // 同名资产已存在 → 走 update 路径（保留旧版本快照）
    const existing = await findAssetByMountTarget(root, candidate)
    if (existing) {
        // 不重复挂载：由 updateAsset() 负责 version bump
        return { skipped: true, reason: `已有资产 ${existing.id} 占用 ${existing.mountPath}` }
    }

    let mountPath: string
    try {
        switch (target.kind) {
            case "skill":
                mountPath = await mountSkill(opts.configManager, candidate, target)
                break
            case "prompt":
                mountPath = await mountPrompt(opts.configManager, candidate, target)
                break
            case "mcp":
                mountPath = await mountMcp(opts.configManager, candidate, target)
                break
            case "memory":
                mountPath = await mountMemory(candidate, target, root)
                break
            case "idea":
                // idea 不直接挂载扩展点，由 plan 注入器读取（见 validate.ts / index.ts）
                mountPath = `ideas/${slugify(candidate.title)}`
                break
            default:
                return { skipped: true, reason: `未知 kind` }
        }
    } catch (e: any) {
        return { skipped: true, reason: `挂载失败: ${e?.message ?? String(e)}` }
    }

    // 写资产 registry
    const asset: EvolveAsset = {
        id: candidate.id,
        kind: candidate.kind,
        title: candidate.title,
        provenance: candidate.provenance,
        mountPath,
        version: 1,
        history: [{ version: 1, payload: candidate.payload, mountedAt: new Date().toISOString() }],
        fitness: createInitialFitness(),
        status: "mounted",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    }
    await saveAsset(root, asset)

    // 候选状态 → mounted
    await saveCandidate(root, { ...candidate, status: "mounted" })

    return asset
}

/** 按 mountPath 查找已存在资产（避免重复挂载） */
async function findAssetByMountTarget(root: string, candidate: CandidateArtifact): Promise<EvolveAsset | undefined> {
    const assets = await listAssets(root)
    const expectedPath = expectedMountPath(candidate)
    return assets.find((a) => a.mountPath === expectedPath && a.status === "mounted")
}

function expectedMountPath(candidate: CandidateArtifact): string {
    switch (candidate.target.kind) {
        case "skill":
            return `skills/${candidate.target.skillName}`
        case "prompt":
            return `prompts/${candidate.target.promptName}`
        case "mcp":
            return `mcp/${candidate.target.serverName}`
        case "memory":
            return `facts/${candidate.id}` // 挂载时才知道 factId，用 candidateId 近似
        case "idea":
            return `ideas/${slugify(candidate.title)}`
    }
}

/**
 * 批量挂载所有 staging 候选。
 */
export async function runMount(opts: MountOptions): Promise<MountResult> {
    const root = resolveEvolveDir(opts.dir)
    const limit = opts.limit ?? 20

    const toMount = opts.candidateId
        ? [await getCandidate(root, opts.candidateId)].filter(Boolean) as CandidateArtifact[]
        : await listCandidatesByStatus(root, "staging")

    const capped = toMount.slice(0, limit)

    let mounted = 0
    let skipped = 0
    const errors: string[] = []
    const assets: EvolveAsset[] = []

    for (const candidate of capped) {
        try {
            const result = await mountCandidate(opts, candidate)
            if ("skipped" in result) {
                skipped++
            } else {
                assets.push(result)
                mounted++
            }
        } catch (e: any) {
            errors.push(`candidate ${candidate.id}: ${e?.message ?? String(e)}`)
        }
    }
    return { mounted, skipped, errors, assets }
}

// ── 卸载 + 回滚 ──

export interface UnmountOptions {
    dir?: string
    configManager: ConfigManager
}

async function unmountFromConfigManager(opts: UnmountOptions, asset: EvolveAsset): Promise<void> {
    switch (asset.kind) {
        case "skill": {
            const skillName = asset.mountPath.replace(/^skills\//, "")
            await opts.configManager.removeSkill(skillName)
            break
        }
        case "prompt": {
            const promptName = asset.mountPath.replace(/^prompts\//, "")
            await opts.configManager.removePrompt(promptName)
            break
        }
        case "mcp": {
            const serverName = asset.mountPath.replace(/^mcp\//, "")
            await opts.configManager.removeMcpServer(serverName)
            break
        }
        case "memory":
        case "idea":
            // 全局事实池条目：删除文件
            {
                const { rm } = await import("fs/promises")
                const path = resolve(resolveEvolveDir(opts.dir), asset.mountPath.replace(/^facts\//, "facts/") + ".json")
                await rm(path, { force: true }).catch(() => {})
            }
            break
    }
}

/** 归档低 fitness 资产：从扩展点移除 + 标记 archived */
export async function unmountAsset(opts: UnmountOptions, assetId: string, reason?: string): Promise<EvolveAsset | undefined> {
    const root = resolveEvolveDir(opts.dir)
    const asset = await getAsset(root, assetId)
    if (!asset) return undefined
    try {
        await unmountFromConfigManager(opts, asset)
    } catch (e: any) {
        // 卸载失败不阻断归档，但记录
        console.warn(`[evolve] unmount ${assetId} failed: ${e?.message ?? e}`)
    }
    const reasonNote = reason ? ` (归档原因: ${reason})` : ""
    return archiveAsset(root, assetId).then((a) => (a ? { ...a, title: a.title + reasonNote } : a))
}

/**
 * 回滚到指定历史版本（version）。把该版本 payload 重新写回扩展点。
 */
export async function rollbackAsset(opts: MountOptions, assetId: string, toVersion: number): Promise<EvolveAsset | undefined> {
    const root = resolveEvolveDir(opts.dir)
    const asset = await getAsset(root, assetId)
    if (!asset) return undefined
    const snapshot = asset.history.find((h) => h.version === toVersion)
    if (!snapshot) throw new Error(`版本 ${toVersion} 不存在`)

    // 先卸载当前
    try {
        await unmountFromConfigManager(opts, asset)
    } catch {}

    // 重建一个临时候选，复用 mountCandidate 写回旧 payload
    const tempCandidate: CandidateArtifact = {
        id: asset.id,
        rawId: "",
        provenance: asset.provenance,
        kind: asset.kind,
        title: asset.title,
        summary: asset.title,
        payload: snapshot.payload,
        target: inferTargetFromAsset(asset),
        confidence: 1,
        suggestedPolicy: "auto",
        status: "staging",
        createdAt: asset.createdAt,
        updatedAt: new Date().toISOString(),
    }
    await saveCandidate(root, tempCandidate)

    // 覆盖资产：bump version，追加新历史
    const newVersion = asset.history[asset.history.length - 1].version + 1
    const updated: EvolveAsset = {
        ...asset,
        version: newVersion,
        history: [...asset.history, { version: newVersion, payload: snapshot.payload, mountedAt: new Date().toISOString() }],
        status: "mounted",
        updatedAt: new Date().toISOString(),
    }
    // 重新挂载
    const result = await mountCandidate(opts, tempCandidate)
    if ("skipped" in result) {
        // 已存在则直接覆盖写资产
        await saveAsset(root, updated)
        return updated
    }
    await saveAsset(root, updated)
    return updated
}

/** 从资产反推 target（回滚用） */
function inferTargetFromAsset(asset: EvolveAsset): ArtifactTarget {
    // 回滚时 target 信息可能丢失，构造一个最小可用 target
    switch (asset.kind) {
        case "skill": {
            const skillName = asset.mountPath.replace(/^skills\//, "")
            return { kind: "skill", skillName, description: asset.title, tags: [] }
        }
        case "prompt": {
            const promptName = asset.mountPath.replace(/^prompts\//, "")
            return { kind: "prompt", promptName, meta: {} }
        }
        case "mcp": {
            const serverName = asset.mountPath.replace(/^mcp\//, "")
            return { kind: "mcp", serverName, serverConfig: {} }
        }
        case "memory":
            return { kind: "memory", memoryKind: "fact", tags: [] }
        case "idea":
            return { kind: "idea", objectiveLevel: 4 as import("../strategies/index").AttackObjectiveLevel }
    }
}
