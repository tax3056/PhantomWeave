// 容器侧实时读全局安全开关。
//
// 与 ui-pentest 的 safety-guard.readGlobalSafetyState() 共用同一真相源：
// ~/.tch-agent/config/settings.json 的 tch.safety.enabled。用途是在 solver
// 容器内让 scope/approval/account 三个 guard 一起实时感知"安全模式是否关闭"，
// 关闭时整体放行（越权/审批/红线全解除），打开时恢复阻断——切换即时生效、
// 无需重启容器。
//
// 安全开关默认关闭：除非 settings.json 显式写 tch.safety.enabled=true，否则
// enabled=false（整体放行），用户给任务即直接执行，不被"操作未审批/未授权"拦截。
// 显式打开后 enable 恢复强制阻断。容器内 ~/.tch-agent/config 是宿主 config 目录的
// 只读 bind-mount，本模块只读，与只读挂载兼容。

import { readFile } from "fs/promises"
import { resolve } from "path"

export interface CoreSafetyState {
    /** 全局安全开关。false=整体关闭，所有守卫放行。 */
    enabled: boolean
    /** 全局关闭（enabled=false）时的便捷标志。 */
    disabled: boolean
    /** 强度：audit=仅告警 / enforce=强制阻断。 */
    mode: "audit" | "enforce"
}

const GLOBAL_SETTINGS_PATH = (() => {
    const home = process.env.HOME || process.env.USERPROFILE || "."
    return resolve(home, ".tch-agent", "config", "settings.json")
})()

let cache: CoreSafetyState | null = null
let cacheAt = 0
const TTL_MS = 1000

/**
 * 实时读取全局安全开关（带 1s 缓存）。安全开关默认关闭：
 * 只有 settings.json 显式写 tch.safety.enabled=true 才开启守卫；缺省/损坏一律放行。
 */
export async function readCoreSafetyState(): Promise<CoreSafetyState> {
    const now = Date.now()
    if (cache && now - cacheAt < TTL_MS) {
        return cache
    }
    let state: CoreSafetyState
    try {
        const raw = await readFile(GLOBAL_SETTINGS_PATH, "utf-8")
        const parsed = raw.trim() ? JSON.parse(raw) as Record<string, unknown> : {}
        const tch = parsed.tch && typeof parsed.tch === "object" && !Array.isArray(parsed.tch)
            ? parsed.tch as Record<string, unknown>
            : {}
        const safety = tch.safety && typeof tch.safety === "object" && !Array.isArray(tch.safety)
            ? tch.safety as Record<string, unknown>
            : {}
        const enabled = safety.enabled === true
        const mode = safety.mode === "audit" ? "audit" : "enforce"
        state = { enabled, disabled: !enabled, mode }
    } catch {
        // 文件不存在/损坏：默认关闭（放行）。
        state = { enabled: false, disabled: true, mode: "enforce" }
    }
    cache = state
    cacheAt = now
    return state
}

/** 供单测注入/清除缓存，避免依赖真实磁盘。传 null 恢复为从磁盘现读。 */
export function __setCoreSafetyStateForTest(state: CoreSafetyState | null): void {
    if (state === null) {
        cache = null
        cacheAt = 0
    } else {
        cache = state
        cacheAt = Number.MAX_SAFE_INTEGER
    }
}

// ─── 安全中心下发的运行策略覆盖层（tch.runPolicy）───
// 语义镜像 HostRunPolicySettings（types.ts）：字段 undefined=未接管→scope-guard 回退
// per-workspace run-policy.json；显式 [] / false=接管并置空。复用本文件同款 1s TTL 读盘管道，
// 独立缓存（与 CoreSafetyState 分开过期，互不污染）。容器经 :ro bind mount 现读 settings.json。

export interface CoreRunPolicyState {
    /** undefined=安全中心未接管 no_scan → 回退 per-workspace run-policy.json。 */
    no_scan?: boolean
    forbidden_commands?: string[]
    allowed_targets?: string[]
}

let runPolicyCache: CoreRunPolicyState | null = null
let runPolicyCacheAt = 0

/**
 * 实时读取安全中心下发的 run-policy 覆盖层（1s 缓存）。返回对象各字段 **可能全 undefined**
 * （安全中心未接管该键）——调用方据此判断是否回退 per-workspace run-policy.json。
 */
export async function readCoreRunPolicyState(): Promise<CoreRunPolicyState> {
    const now = Date.now()
    if (runPolicyCache && now - runPolicyCacheAt < TTL_MS) {
        return runPolicyCache
    }
    let state: CoreRunPolicyState
    try {
        const raw = await readFile(GLOBAL_SETTINGS_PATH, "utf-8")
        const parsed = raw.trim() ? JSON.parse(raw) as Record<string, unknown> : {}
        const tch = parsed.tch && typeof parsed.tch === "object" && !Array.isArray(parsed.tch)
            ? parsed.tch as Record<string, unknown>
            : {}
        const rp = tch.runPolicy && typeof tch.runPolicy === "object" && !Array.isArray(tch.runPolicy)
            ? tch.runPolicy as Record<string, unknown>
            : {}
        state = {
            no_scan: typeof rp.no_scan === "boolean" ? rp.no_scan : undefined,
            forbidden_commands: Array.isArray(rp.forbidden_commands)
                ? rp.forbidden_commands.filter((x): x is string => typeof x === "string")
                : undefined,
            allowed_targets: Array.isArray(rp.allowed_targets)
                ? rp.allowed_targets.filter((x): x is string => typeof x === "string")
                : undefined,
        }
    } catch {
        // settings.json 缺失/损坏：覆盖层空（未接管）→ 调用方回退 per-workspace 文件。
        state = {}
    }
    runPolicyCache = state
    runPolicyCacheAt = now
    return state
}

/** 单测注入/清除。传 null 恢复为从磁盘现读。 */
export function __setCoreRunPolicyStateForTest(state: CoreRunPolicyState | null): void {
    if (state === null) {
        runPolicyCache = null
        runPolicyCacheAt = 0
    } else {
        runPolicyCache = state
        runPolicyCacheAt = Number.MAX_SAFE_INTEGER
    }
}

// ─── 安全中心下发的 scope 宽度策略（tch.scopePolicy）───

export interface CoreScopePolicyState {
    /** target 模式 scope 宽度。undefined=按默认 "root-domain"。 */
    targetScopeWidth?: "root-domain" | "hostname"
}

let scopePolicyCache: CoreScopePolicyState | null = null
let scopePolicyCacheAt = 0

/**
 * 实时读取安全中心下发的 scope 宽度策略（1s 缓存）。
 * 注意：此值在 **orchestrator（宿主侧）** 计算 scope 时被读取并固化为 IncidentScope.targetHost +
 * allowSubdomains 后注入 TCH_SCOPE_JSON —— 容器内 scope-guard 不再读它（只读已固化的 incidentScope）。
 * 故容器侧无消费者；保留函数供宿主 orchestrator 与未来扩展统一读取。
 */
export async function readCoreScopePolicyState(): Promise<CoreScopePolicyState> {
    const now = Date.now()
    if (scopePolicyCache && now - scopePolicyCacheAt < TTL_MS) {
        return scopePolicyCache
    }
    let state: CoreScopePolicyState
    try {
        const raw = await readFile(GLOBAL_SETTINGS_PATH, "utf-8")
        const parsed = raw.trim() ? JSON.parse(raw) as Record<string, unknown> : {}
        const tch = parsed.tch && typeof parsed.tch === "object" && !Array.isArray(parsed.tch)
            ? parsed.tch as Record<string, unknown>
            : {}
        const sp = tch.scopePolicy && typeof tch.scopePolicy === "object" && !Array.isArray(tch.scopePolicy)
            ? tch.scopePolicy as Record<string, unknown>
            : {}
        const w = sp.targetScopeWidth
        state = { targetScopeWidth: w === "hostname" ? "hostname" : w === "root-domain" ? "root-domain" : undefined }
    } catch {
        state = {}
    }
    scopePolicyCache = state
    scopePolicyCacheAt = now
    return state
}

/** 单测注入/清除。传 null 恢复为从磁盘现读。 */
export function __setCoreScopePolicyStateForTest(state: CoreScopePolicyState | null): void {
    if (state === null) {
        scopePolicyCache = null
        scopePolicyCacheAt = 0
    } else {
        scopePolicyCache = state
        scopePolicyCacheAt = Number.MAX_SAFE_INTEGER
    }
}