export { ConfigManager } from "./config/index"
export { RuntimeManager } from "./runtime/runtime"
export { runSolverCli, runSubagentCli, runSolverRpc } from "./solver/cli"
export type { SolverEventListener } from "./solver/cli"
export { buildAttackChain, classifyAttackNodeType, attackChainToMarkdown } from "./challenge/attack-chain"
export type { AttackNode, AttackNodeType, AttackChain } from "./challenge/attack-chain"
export { saveKnowledgeChain, listKnowledgeChains, getKnowledgeChain, deleteKnowledgeChain, searchKnowledgeChains } from "./challenge/knowledge-store"
export type { KnowledgeChainRecord } from "./challenge/knowledge-store"
export { STRATEGIES, getStrategy, listStrategies, getDefaultStrategy } from "./strategies/index"
export type { AttackStrategy, StrategyPhase, TargetFingerprint } from "./strategies/index"
export { matchStrategy, buildStrategyTaskPrompt, getNextPhase } from "./strategies/matcher"
export type { TargetInfo } from "./strategies/matcher"

// ── Planner (Supervisor + Prioritizer) ──
export {
    runSupervisor,
    buildSupervisorPrompt,
    buildLateralTrigger,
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

// ── Context Compression ──
export { ContextCompressor } from "./context/compressor"
export type { CompressorOptions } from "./context/compressor"

import { ConfigManager } from "./config/index"
import { ChallengeManager } from "./challenge/manager"
import { createChallengeHostBridgeHandler } from "./challenge/host-bridge-handler"
import { RuntimeManager } from "./runtime/runtime"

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
