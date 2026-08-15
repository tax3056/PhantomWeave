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
    /** Global cap on simultaneously *running* solvers (queued launches wait). */
    maxRunningSolvers?: number
    /** Per-containerLabel running-concurrency quota. Absent/0 = no label limit (only global). */
    labelLimits?: Record<string, number>
    /** Per-container internal solver concurrency (tools/parallel) keyed by solverId. */
    perSolverConcurrency?: Record<string, number>
    /** Stall policy: "never_suspend" keeps a silent-but-alive solver running (default),
     *  "restart" restores the historical kill+auto-restart behavior. */
    stallPolicy?: "never_suspend" | "restart"
    /** stdout silence (ms) before a solver is considered stalled. 0 = use the built-in default. */
    stallThresholdMs?: number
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

/** 危险级（dangerous）弹窗策略。critical 恒弹窗、blocked 仍走 enforce/audit，均不受此项影响。 */
export type DangerousPolicy = "popup" | "auto" | "deny"

/** 弹窗确认超时后的处置行为。 */
export type SafetyTimeoutBehavior = "deny" | "approve" | "extend"

/**
 * 全局安全模式开关（统一控制所有安全边界：SafetyGuard 审批/阻断、BoundaryChecker、
 * AccountGuard、evasion opt-in 等）。
 *
 * 真值源：~/.tch-agent/config/settings.json 的 `tch.safety`。由 ConfigManager.getHostSettings/
 * setHostSettings 读写，SafetyGuard 通过 readGlobalSafetyState 实时读取同一文件（带 1s 缓存），
 * 因此 UI 改这里后模式切换即时生效、无需重启。
 *
 * 语义：
 *   - enabled=false → 整体关闭：SafetyGuard 的审批/阻断全部绕过（auto_approved），evasion 等
 *     opt-in 板块也不再受安全模式闸门。仅用于受信任的隔离环境/调试。
 *   - enabled=true, mode="enforce"（默认）→ 强制阻断：blocked 硬红线（DoS / 数据销毁 / 改密）
 *     直接 deny，dangerous/critical 弹人工审批。
 *   - enabled=true, mode="audit" → 仅告警：blocked 退化为审批（可放行但留痕），dangerous/critical
 *     仍弹审批。适合摸排期观察 AI 会做什么。
 *
 * 下面三组扩展字段（dangerousPolicy / 超时 / 类别黑白名单）为「全局可见可配」补充项：
 *   - 缺省（undefined）时一律回退到 ~/.tch-agent/config/safety.json 的既有值（后向兼容）。
 *   - tch.safety 优先级高于 safety.json 同名字段；UI 改本对象即时生效。
 *   - 类别字段用 string[] 而非 ui-pentest 的 OperationCategory 联合（core 不能反向依赖 ui-pentest）；
 *     消费侧（safety-guard）读入时裁剪非法类别并 cast。`undefined`=未配置→回退；`[]`=显式清空。
 */
export interface HostSafetySettings {
    /** 是否启用安全模式（全局开关）。默认 true。false 时所有审批/阻断失效。 */
    enabled?: boolean
    /** 模式：audit=仅告警不阻断(blocked退化为审批), enforce=强制阻断(blocked硬拒)。默认 enforce。 */
    mode?: "audit" | "enforce"
    /**
     * 危险级（dangerous 分级）处置策略。仅作用于 dangerous；critical 恒弹窗、blocked 仍走
     * enforce/audit，均不受此项影响。
     *   - "popup"（默认）= 弹人工审批（现有行为）
     *   - "auto" = 自动放行（授权受信任的 dangerous 落地，免审批）
     *   - "deny" = 直接拒绝（把 dangerous 也当硬阻断）
     * 缺省 undefined → 回退 "popup"。
     */
    dangerousPolicy?: DangerousPolicy
    /**
     * 弹窗确认超时（ms）。缺省 undefined → 回退 safety.json.confirmationTimeoutMs（默认 600000）。
     */
    confirmationTimeoutMs?: number
    /**
     * 弹窗超时后的行为。缺省 undefined → 回退 safety.json.timeoutBehavior（默认 "deny"）。
     */
    timeoutBehavior?: SafetyTimeoutBehavior
    /**
     * 直接硬阻断的操作类别（命中即 denied，不弹窗）。undefined=未配置→回退 safety.json.securityMode；
     * []=显式清空。消费侧按 OperationCategory 校验。
     */
    hardBlockCategories?: string[]
    /** 弹窗审批的操作类别（命中落人工确认）。undefined=未配置→回退 safety.json.securityMode。 */
    approvalCategories?: string[]
    /** 直接硬阻断的命令特征（regex 源串，大小写不敏感）。undefined=未配置→回退 safety.json.securityMode。 */
    hardBlockPatterns?: string[]
}

/** 免杀研究板块开关。默认关闭（opt-in）：需显式置 true 并登记授权 scope 后才允许生成载荷样本。 */
export interface HostEvasionSettings {
    /** 是否启用免杀板块。默认 false。 */
    enabled?: boolean
}

/**
 * Observer sidecar 降配设置。Observer 是运行期每 solver 并行的一个独立 LLM 会话（上下文×2），
 * 用低档模型可显著降本。优先用 prompt frontmatter 的 `observerModel`，未指定时回退到这里的 `modelPref`。
 */
export interface HostObserverSettings {
    /**
     * observer 专用 model-pref 短 ID（如 glm-4.6-flash / glm-4.5-air）。
     * 为空 / 未登记时保持现状：跟随主 solver 模型。格式错误不阻断主流程（observer review 单独 try/catch 兜底）。
     */
    modelPref?: string
}

/**
 * 安全中心下发的全局运行策略覆盖层（对应 run-policy.json 的 no_scan/forbidden_commands/allowed_targets）。
 *
 * 语义（与 [[HostSafetySettings]] 的"显式键控"同构）：
 *   - 字段 **undefined** = 安全中心未接管该键 → 容器 scope-guard 回退 per-workspace 的 `run-policy.json`
 *     （已起容器零行为变更，向后兼容旧部署）。
 *   - 字段 **显式 []** / **false** = 安全中心接管并置空（不再拦任何扫描器/URL）。
 *   - 写盘后经 `:ro` bind mount + 1s TTL 缓存即时生效，`scope-guard` 合并读取（覆盖层优先于 per-workspace）。
 *
 * `RunPolicy` 本身（pentest-workspace.ts）不动、不挪进 settings.json——per-workspace 文件继续作基线。
 */
export interface HostRunPolicySettings {
    /** 是否禁用扫描器分支（拦 forbidden_commands 名单）。undefined=未接管→回退 DEFAULT_RUN_POLICY.no_scan(false)。 */
    no_scan?: boolean
    /** 显式禁用的命令 token 列表。undefined=未接管；[]=接管但放空。 */
    forbidden_commands?: string[]
    /** URL 白名单（仅当 length>0 时硬拦白名单外目标）。undefined=未接管；[]=接管但放空。 */
    allowed_targets?: string[]
}

/**
 * 安全中心下发的 scope 放宽策略（仅 target 模式生效；enterprise 模式不读此键，走 forbidden-first allowlist）。
 *
 *   - `"root-domain"`（默认）：scope 取启动目标的 registrable domain（如 `app.example.com` → `example.com`），
 *     归一化后 `scope-match` 的 `endsWith("." + rootDomain)` 天然覆盖同根子域——subfinder 扫到的 `*.example.com` 不再误判越权。
 *     隐式 `allowSubdomains=true`。
 *   - `"hostname"`：scope 仅取 URL hostname（旧窄语义），`allowSubdomains=false`，仅匹配启动 target 的精确 host（谨慎收紧）。
 *
 * 内网 IP / 单标签 host / localhost 无 public suffix，两种宽度都回退原值，不误伤内网。
 */
export interface HostScopePolicySettings {
    /** target 模式 scope 宽度。undefined=按默认 "root-domain" 处理。 */
    targetScopeWidth?: "root-domain" | "hostname"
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
    observer?: HostObserverSettings
    /** 安全中心下发的全局运行策略覆盖层。undefined=不接管，回退 per-workspace run-policy.json。 */
    runPolicy?: HostRunPolicySettings
    /** 安全中心下发的 scope 放宽策略。undefined=按 target 模式默认（root-domain 宽放）。 */
    scopePolicy?: HostScopePolicySettings
}
