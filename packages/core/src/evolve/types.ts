// ── 自进化体系类型定义 ──
// 设计要点：
// - 产物类型对齐现有扩展点（skill / prompt / mcp / memory / idea）
// - 所有候选产物带 provenance（来源溯源）+ version，支持回滚
// - fitness 字段驱动达尔文淘汰（验证反哺层写入）

import { AttackObjectiveLevel } from "../strategies/index"

/** 产物落到的扩展点类型，与 ConfigManager 现有扩展点一一对应 */
export type ArtifactKind = "skill" | "prompt" | "mcp" | "memory" | "idea"

/** 来源类型：标注产物是怎么来的，决定治理层严格程度 */
export type ProvenanceType =
    | "github" // GitHub 仓库 release/commit
    | "ctf-writeup" // CTF writeup 聚合
    | "cve-feed" // CVE / NVD / Exploit-DB
    | "blog-rss" // 安全博客 RSS
    | "mcp-market" // MCP marketplace
    | "manual" // 人工录入
    | "distilled-from-challenge" // 从历史 challenge 攻击链蒸馏（自反哺）

/** 候选产物在治理流水线中的状态机 */
export type ArtifactStatus =
    | "raw" // 采集入库，未蒸馏
    | "distilled" // 已蒸馏成结构化候选
    | "reviewing" // 治理层评审中
    | "staging" // 过静态门，进暂存区待挂载/人工确认
    | "mounted" // 已挂载到扩展点，进入在线验证
    | "archived" // fitness 太低归档
    | "rejected" // 评审/静态门拒绝

/** 治理层策略：决定候选要走哪条评审路径 */
export type GovernPolicy = "auto" | "human-in-loop" | "adversarial"

export interface Provenance {
    type: ProvenanceType
    /** 原始 URL 或仓库地址 */
    source: string
    /** 命中规则（如 GitHub release tag、RSS item guid），用于去重 */
    sourceKey: string
    /** 内容指纹（hash），用于跨源去重 */
    contentHash: string
    fetchedAt: string
}

export interface Fitness {
    /** 被引用次数（在线验证埋点） */
    references: number
    /** 贡献关键进展次数（成功推进 attack chain / 拿 flag） */
    contributions: number
    /** 引发错误/失败次数 */
    failures: number
    /** 最近一次被引用时间 */
    lastReferencedAt?: string
    /** 影子验证命中率（0~1），离线回放产出 */
    shadowHitRate?: number
    /**
     * 好奇心命中次数：被好奇心引擎选中探索的次数（host 侧 CuriosityEngine 埋点）。
     * 与 contributions 区分——contributions 是"产出了成果"，noveltyHits 是"被认为值得探索"。
     * 进入 scoreFitness 公式：每次 +0.05（上限 0.3），鼓励高 novelty 资产留存。
     */
    noveltyHits?: number
    /**
     * 内在奖励累加（0~∞）：好奇心引擎探索某端点时，若该资产 fingerprint 命中，
     * 按 novelty 分加成。scoreFitness 里作 +0~0.2 加成。可跨任务累积。
     */
    intrinsicReward?: number
    /** 综合适应度评分（由 score() 计算） */
    score: number
    /** 最近一次评分时间 */
    scoredAt?: string
}

export interface RawIngest {
    id: string
    provenance: Provenance
    title: string
    /** 原始内容（markdown / 代码 / 配置） */
    rawContent: string
    ingestedAt: string
}

/**
 * 候选产物：蒸馏层把 RawIngest 转成结构化候选。
 * target 字段描述如何挂载到对应扩展点。
 */
export interface CandidateArtifact {
    id: string
    rawId: string
    provenance: Provenance
    kind: ArtifactKind
    title: string
    /** 蒸馏出的摘要（LLM 产物） */
    summary: string
    /** 目标挂载内容（SKILL.md 正文 / prompt 正文 / MCP 配置 / memory.content / idea.content） */
    payload: string
    /** 结构化挂载元数据（不同 kind 不同结构） */
    target: ArtifactTarget
    /** 蒸馏置信度（0~1） */
    confidence: number
    /** 蒸馏时建议的治理策略 */
    suggestedPolicy: GovernPolicy
    /** 静态门扫描结果 */
    staticCheck?: StaticCheckResult
    status: ArtifactStatus
    createdAt: string
    updatedAt: string
}

export interface StaticCheckResult {
    passed: boolean
    /** 阻断原因（未通过时） */
    blockedReasons: string[]
    /** 告警（通过但有风险提示） */
    warnings: string[]
    /** license 标记 */
    license?: string
    checkedAt: string
}

/** 挂载目标：按 kind 分支 */
export type ArtifactTarget =
    | { kind: "skill"; skillName: string; description: string; tags: string[] }
    | { kind: "prompt"; promptName: string; meta: Record<string, unknown> }
    | { kind: "mcp"; serverName: string; serverConfig: Record<string, unknown> }
    | { kind: "memory"; memoryKind: "fact" | "evidence" | "hint"; tags: string[] }
    | { kind: "idea"; objectiveLevel: AttackObjectiveLevel }
export interface EvolveAsset {
    /** = CandidateArtifact.id，挂载后成为资产主键 */
    id: string
    kind: ArtifactKind
    title: string
    provenance: Provenance
    /** 挂载位置描述（skill 名 / prompt 名 / mcp server 名 / memory 池 key） */
    mountPath: string
    /** 挂载时的版本号，rollback 用 */
    version: number
    /** 历史版本快照（每次更新前留一份） */
    history: Array<{ version: number; payload: string; mountedAt: string }>
    fitness: Fitness
    status: ArtifactStatus
    createdAt: string
    updatedAt: string
}

/** 全局事实池条目：memory 类产物跨 challenge 复用的载体 */
export interface GlobalFactEntry {
    id: string
    kind: "fact" | "evidence" | "hint"
    content: string
    tags: string[]
    provenance: Provenance
    fitness: Fitness
    /** 覆盖的目标类型指纹（如 "spring-actuator"、"shiro-550"），用于检索时匹配 */
    targetFingerprints: string[]
    createdAt: string
    updatedAt: string
}

export interface EvolveStats {
    raw: number
    candidates: number
    staging: number
    mounted: number
    archived: number
    rejected: number
    totalAssets: number
    /** 活跃资产（score ≥ 存活阈值） */
    activeAssets: number
}
