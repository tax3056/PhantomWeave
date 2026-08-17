# Evolve 接线指南（Wiring Guide）

> 目标：把已实现的五层闭环（`packages/core/src/evolve/`）真正运转起来。
> 设计文档：[evolve-design.md](evolve-design.md)

---

## 接线点清单（按优先级）

### P0 — 蒸馏模型连接（让自进化真正"思考"）

在调用 `runEvolveCycle` 处，把 distill.model 接到 ConfigManager 的便宜模型：

```typescript
// 例如在 ui-pentest 的 evolve runner 或定时任务里
import { ConfigManager, runEvolveCycle } from "@tch/core"

const cfg = await ConfigManager.getInstance()
const prefs = await cfg.listModelPrefs()
// 选一个便宜模型做蒸馏（GLM flash / DeepSeek），避免烧 token
const distillPref = prefs.find(p => p.modelId.includes("flash")) ?? prefs[0]
const { model } = await cfg.resolveModelPref(distillPref.id)

await runEvolveCycle({
  configManager: cfg,
  distill: {
    model,
    apiKeyResolver: (m) => {
      // 从 models.getApiKeyAndHeaders 拿真实 key
      return cfg.getApiKeyValue(/* runtimeProvider */)
    },
  },
  initBuiltin: true,    // 注册 GitHub/CTF 内置源
  runGcAtEnd: true,
})
```

> **注意**：`apiKeyResolver` 需要从 model 推导 runtimeProvider 再查 key。
> 参考 [config/index.ts](../packages/core/src/config/index.ts) 的 `testModel` 方法里的
> `this.models.getApiKeyAndHeaders(model)` 模式。

### P1 — 在线埋点（反哺数据基础，项目原本缺这层）

在以下 Solver 集成点插入 `recordAssetUse`：

| 集成点 | 文件位置 | 调用 |
|--------|----------|------|
| Solver 激活某 skill | solver/session.ts 或 extension | `recordAssetUse({ assetId, kind: "reference" })` |
| Solver 拿 flag / 推进链 | challenge/manager.ts 成功路径 | `recordAssetUse({ assetId, kind: "contribution" })` |
| 工具报错 / payload 失效 | solver/extension 错误处理 | `recordAssetUse({ assetId, kind: "failure" })` |

> **难点**：Solver 运行在容器内，埋点需经 host-bridge 回传。可复用现有
> `challenge/host-bridge-handler.ts` 加一个 `evolve:asset-use` 事件类型。
> assetId 需从 skill/memory 名反查 assets registry（`listAssets` 按 mountPath）。

### P2 — challenge 反哺（正反馈环）

challenge 成功结束时调：

```typescript
import { reinforceFromChallenge } from "@tch/core"

await reinforceFromChallenge(
  { dir, configManager: cfg },
  {
    challengeId,
    title: "Spring Actuator → RCE 链",
    attackChainSummary: "...",            // 从 attack-chain.ts 提取
    keyPayloads: [{ label, content }],
    targetFingerprints: ["spring-actuator"],
    asKind: "memory",
  },
)
```

集成位置：[challenge/manager.ts](../packages/core/src/challenge/manager.ts) 的 challenge 完成/成功回调。

### P3 — 定时触发

用 `/loop` skill 或 cron 周期触发（建议 6h，避开 token 成本）：

```
/loop 6h 跑一次自进化周期：runEvolveCycle
```

或手动：自建 `scripts/dev/evolve-cycle.ts` 用 `bun run` 跑。

### P4 — Web UI "进化中心"

复用 ui-pentest `components/config/` 模式新增模块，接 evolve API：

- **源订阅页**：`listSources()` + `registerSource/removeSource`
- **进化收件箱**（reviewing/staging 候选）：`listReviewQueue({ dir })` + `approveCandidate`
- **资产 fitness 看板**：`listAssets(dir)` 按 score 排序 + `computeStats`
- **回滚操作**：`rollbackAsset`

新增路由 `#/evolve`，挂到 `data/app-nav.ts` navGroups。
新增 API 域 `api.evolve.{runCycle, listQueue, approve, listAssets, stats, rollback}`。

> server.ts 已 8801 行，**新板块走独立子文件 + routes 合并**（参考 new-modules-outline.md F-07）。

### P5 — 影子验证 runner（防漂移）

实现一个 evolve-shadow-runner：取基线题集 → 对新 mounted 资产回放 → 调 `recordShadowResult`。

```typescript
import { recordShadowResult } from "@tch/core"

await recordShadowResult({ dir }, {
  assetId,
  totalChallenges: 10,
  contributed: 3,    // 在 3 道题里贡献了拿flag/推进链
  referenced: 5,
  failed: 1,
})
```

基线题集建议用腾讯黑客松题目固化（天然回归集）。

---

## ConfigManager 挂载契约（已验证）

evolve mount 层通过 ConfigManager public API 操作，**0 改动** ConfigManager 内部：

| kind | 挂载调用 | 卸载调用 |
|------|---------|---------|
| skill | 写 `skills/<name>/SKILL.md` | `cfg.removeSkill(name)` |
| prompt | `cfg.setPrompt({ name, meta, content })` | `cfg.removePrompt(name)` |
| mcp | `cfg.addMcpServer(name, config)` | `cfg.removeMcpServer(name)` |
| memory | `saveGlobalFact()` → 全局事实池 | 删 facts 文件 |
| idea | 不直接挂载，由 plan 注入器读取 | — |

所有挂载写 provenance + version 到 assets registry，支持 `rollbackAsset(assetId, toVersion)`。
