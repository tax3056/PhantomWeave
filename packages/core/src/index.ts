export { ConfigManager } from "./config/index"
export { RuntimeManager } from "./runtime/runtime"
export { runSolverCli, runSubagentCli, runSolverRpc } from "./solver/cli"
export type { SolverEventListener } from "./solver/cli"
export { runControlCli } from "./runtime/control-cli"
export { buildAttackChain, classifyAttackNodeType, attackChainToMarkdown } from "./challenge/attack-chain"
export type { AttackNode, AttackNodeType, AttackChain } from "./challenge/attack-chain"
export { saveKnowledgeChain, listKnowledgeChains, getKnowledgeChain, deleteKnowledgeChain, searchKnowledgeChains } from "./challenge/knowledge-store"
export type { KnowledgeChainRecord } from "./challenge/knowledge-store"
export { STRATEGIES, getDefaultStrategy, ATTACK_CATALOGS, AttackObjectiveLevel } from "./strategies/index"
export type { AttackStrategy, StrategyPhase, TargetFingerprint, AttackCatalog, AttackTechnique } from "./strategies/index"
export { matchStrategy, buildStrategyTaskPrompt, getNextPhase } from "./strategies/matcher"
export type { TargetInfo } from "./strategies/matcher"

// ── Planner (Supervisor + Prioritizer) ──
export {
    runSupervisor,
    buildSupervisorPrompt,
} from "./planner/graph"
export type {
    SupervisorState,
    AttackPlan,
    PlannedTask,
    ScanFinding,
    SupervisorOptions,
} from "./planner/graph"
export { ScoreEngine } from "./planner/prioritizer"
export type { ScoredFinding } from "./planner/prioritizer"

// ── Agent Reflection ──
export { Reflector } from "./agents/reflector"
export type { ReflectionInput, ReflectionOutput, ReflectionOptions } from "./agents/reflector"

// ── 自进化体系 (Self-Evolution) ──
// 五层闭环：Ingest(采集) → Distill(蒸馏) → Govern(治理) → Mount(挂载) → Validate(验证反哺)
// 详见 packages/core/src/evolve/ 各文件头注释
export * as evolve from "./evolve/index"
export { runEvolveCycle } from "./evolve/index"
export type {
    EvolveCycleOptions,
    EvolveCycleResult,
    CandidateArtifact,
    EvolveAsset,
    EvolveStats,
    GlobalFactEntry,
    RawIngest,
    ArtifactKind,
    ArtifactStatus,
    GovernPolicy,
    Provenance,
    Fitness,
} from "./evolve/index"
export {
    createDistillOptionsFromConfig,
    reinforceChallengeOnFinish,
    summarizeAttackChainForReinforce,
    runEvolveCycleFromConfig,
} from "./evolve/index"
export type {
    DistillOptionsResolved,
    ChallengeFinishReinforceInput,
    RunCycleFromConfigOptions,
} from "./evolve/index"

// ── Autonomous Decision Engine ──
export { DecisionEngine, getDecisionEngine, ObjectiveLevel, createProgressTracker } from "./agents/decision-engine"
export type { ProgressTracker, DirectionRecord, FindingEntry, DecisionResult } from "./agents/decision-engine"

// ── Context Compression ──
export { ContextCompressor } from "./runtime/compressor"
export type { CompressorOptions } from "./runtime/compressor"

// ── 加密流量代理(CryptoRecipe 前端加密目标模型 + 检测) ──
// AICryptoProxy 融合:宿主持有 recipe,容器只发明文经 host-bridge 调加解密。
export type {
    CryptoRecipe,
    CryptoAlgorithm,
    CryptoKeySource,
    CryptoEncoding,
    CryptoFieldMapping,
    DynamicKeySpec,
    SanitizedRecipe,
    CryptoBridgeEncryptParams,
    CryptoBridgeDecryptParams,
    CryptoBridgeEncryptResult,
    CryptoBridgeDecryptResult,
    CryptoBridgeRecipeResult,
} from "./crypto/recipe"
export { sanitizeRecipeForContainer } from "./crypto/recipe"
export { detectEncrypted, detectEncryptedResponse, scanJsForCryptoHints } from "./crypto/detect"
export type { CryptoEvidence, CryptoDetectResult } from "./crypto/detect"

// ── Runtime Helpers (disk-side session reading, usable without HTTP server) ──
export {
    readMessagesFromSessionDir,
    aggregateSolverSessionData,
    readProgressJournal,
    buildProgressReport,
} from "./runtime/helpers"
export type { SolverSessionReportData, SolverProgressReport, ProgressJournalEntry, ToolCallLogEntry } from "./runtime/helpers"
export { toolCallLogExtension, readToolCallLog } from "./solver/extension/tool-log"
export type { ToolLogEntry, ToolCallLogOptions } from "./solver/extension/tool-log"



// ── ESM (更稳定的 shim) ──
import { ConfigManager } from "./config/index"
import { ChallengeManager } from "./challenge/manager"
import { createChallengeHostBridgeHandler } from "./challenge/host-bridge-handler"
import { RuntimeManager } from "./runtime/runtime"

// ── 一键内网穿透 (localtunnel + 鉴权代理) ──
export { startTunnel, TunnelManager } from "./tunnel/index"
export type { StartTunnelOptions, TunnelHandle, TunnelCredential, TunnelState, TunnelStatus, TunnelMode, TunnelStartInput } from "./tunnel/index"

export class DaemonManager {
    private static instance: Promise<DaemonManager> | undefined

    readonly config: ConfigManager
    readonly challenge: ChallengeManager
    readonly runtime: RuntimeManager

    private constructor(config: ConfigManager, challenge: ChallengeManager, runtime: RuntimeManager) {
        this.config = config
        this.challenge = challenge
        this.runtime = runtime
    }

    static async getInstance(): Promise<DaemonManager> {
        if (this.instance) return this.instance
        const created = (async () => {
            const config = await ConfigManager.getInstance()
            const challenge = new ChallengeManager(config)
            const runtime = new RuntimeManager(config, [createChallengeHostBridgeHandler(challenge)])
            challenge.attachRuntime(runtime)
            return new DaemonManager(config, challenge, runtime)
        })()
        this.instance = created.catch((error) => {
            if (this.instance === created) {
                this.instance = undefined
            }
            throw error
        })
        return this.instance
    }

    async reloadFromConfig(): Promise<void> {
        this.challenge.reloadFromConfig()
        await this.runtime.reloadFromConfig()
    }
}

