export interface AddResult {
    id: string
    rejected?: string
}

/** 一键导入结果：provider + 一批 model-pref 的创建汇总 */
export interface QuickImportResult {
    /** 新建/命中的 provider pref id（被拒绝时为 undefined） */
    providerId?: string
    /** provider 创建/更新结果（含 rejected） */
    providerResult: AddResult
    /** 每个 modelId 的创建结果（顺序与输入模型一致；含 rejected 表示与已有重复） */
    modelResults: AddResult[]
    /** 若导入时绑定到某 prompt，记录该 prompt 名 */
    boundPrompt?: string
    /** 绑定时实际写入 prompt 的 model-pref id（若全部被拒绝则无） */
    boundModelPrefId?: string
}

/** Provider 连通性健康检查结果 */
export interface ProviderHealthResult {
    providerId: string
    name?: string
    ok: boolean
    /** 探测往返延迟（ms）；失败时为到抛错为止的耗时 */
    latencyMs?: number
    error?: string
    /** 探测到的可用模型数量 */
    modelCount?: number
}

export interface HostRuntimeSettings {
    image?: string
    env?: Record<string, string>
    solverEnv?: Record<string, string>
    binds?: string[]
    maxSolvers?: number
    networkMode?: "bridge" | "host"
}

export interface HostChallengeSettings {
    mockEnabled?: boolean
    apiBaseUrl?: string
    agentToken?: string
    answerModeEnabled?: boolean
    baseUrlMappings?: Array<{
        sourceBaseUrl: string
        gatewayBaseUrl: string
    }>
}

export interface HostPlannerSettings {
    enabled?: boolean
    strategy?: string
    tickIntervalMs?: number
    staleTimeoutMs?: number
}

export interface HostCaptchaSettings {
    enabled?: boolean
    auto_retry?: boolean
    auto_retry_limit?: number
    timeout_seconds?: number
    min_confidence?: number
}

export interface HostRecoverySettings {
    enabled?: boolean
    checkpoint_dir?: string
    auto_save_interval?: number
    max_age_days?: number
    max_recoveries?: number
}

export interface HostProxySettings {
    enabled?: boolean
    rotationStrategy?: "round-robin" | "random" | "least-used" | "quality-first"
    banDetection?: {
        statusCodes?: number[]
        keywords?: string[]
        maxRetries?: number
        banDurationSeconds?: number
    }
    healthCheck?: {
        enabled?: boolean
        intervalSeconds?: number
        timeoutSeconds?: number
        testUrl?: string
    }
    quality?: {
        minScore?: number
        scoreDecayRate?: number
        banPenalty?: number
    }
    proxies?: Array<{
        id: string
        host: string
        port: number
        username?: string
        password?: string
        protocol: "socks5" | "socks5h" | "http" | "https"
        status: "active" | "inactive" | "banned" | "testing"
        qualityScore: number
        responseTime: number
        totalRequests: number
        successRequests: number
        failedRequests: number
        banCount: number
        source: string
        country: string
        lastUsedAt: string
        createdAt: string
        updatedAt: string
    }>
}

export interface HostSafetySettings {
    /** 是否启用安全模式 */
    enabled?: boolean
    /** 模式：audit=仅告警不阻断, enforce=强制阻断 */
    mode?: "audit" | "enforce"
}

/** 免杀研究板块开关。默认关闭（opt-in）：需显式置 true 并登记授权 scope 后才允许生成载荷样本。 */
export interface HostEvasionSettings {
    /** 是否启用免杀板块。默认 false。 */
    enabled?: boolean
}

export interface HostSettings {
    runtime: HostRuntimeSettings
    challenge: HostChallengeSettings
    planner: HostPlannerSettings
    captcha?: HostCaptchaSettings
    recovery?: HostRecoverySettings
    proxy?: HostProxySettings
    safety?: HostSafetySettings
    evasion?: HostEvasionSettings
}
