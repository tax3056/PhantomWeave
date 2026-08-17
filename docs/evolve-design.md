# BreachWeave 自进化体系设计（Self-Evolution）

> 版本：v1 · 日期：2026-08-07
> 实现：`packages/core/src/evolve/`（11 文件，纯 TS，0 外部依赖）
> 验证：`scripts/evolve-smoke-test.ts`（不触网、不调真实 LLM，全链路跑通）

---

## 0. 一句话定位

> 随着互联网出现新的优秀安全解决方案（新 nuclei 模板、新 CTF writeup、新 MCP server、新 CVE 利用技术），BreachWeave 能**自己采集 → 蒸馏成可复用资产 → 过安全门 → 挂载到现有扩展点 → 在实战中被验证 / 被淘汰**，形成一个达尔文闭环，越用越强。

核心判断：**这个项目天然适合做自进化，因为可插拔扩展点（Skill / Tool / Prompt / MCP / Memory）已经做好了**。自进化不是重写平台，而是给这些扩展点加一个"自动喂料 + 质量管控 + 达尔文淘汰"的外循环。

---

## 1. 五层闭环架构

```
        ┌─────────────────────────────────────────────────────────┐
        │              互联网新方案（GitHub / CVE / CTF / RSS）       │
        └────────────────────────┬────────────────────────────────┘
                                 ▼
   ┌──────────┐  raw   ┌──────────┐  candidate  ┌──────────┐  staging  ┌──────────┐  asset  ┌──────────────┐
   │ Ingest   │ ─────→ │ Distill  │ ──────────→ │ Govern   │ ────────→ │ Mount    │ ──────→ │ Validate     │
   │ 采集     │        │ 蒸馏     │             │ 治理     │           │ 挂载     │         │ 验证 + 反哺   │
   └──────────┘        └──────────┘             └──────────┘           └──────────┘         └──────┬───────┘
        │                  │                       │                      │                         │
    sourceKey/hash      LLM 分类              静态门+去重+评审         ConfigManager 扩展点     fitness 埋点
    双重去重            成 Candidate           auto/human/adversarial   skill/prompt/mcp/memory   + GC 淘汰
                                                                                                  │
                                                                            ┌─────────────────────┘
                                                                            ▼
                                                            成功 challenge 反哺 → reinforceFromChallenge
                                                                            │
                                                                            ▼
                                                                  新 candidate 回到 Govern（正反馈环）
```

| 层 | 文件 | 职责 | 产物 |
|----|------|------|------|
| **Ingest 采集** | [builtin-sources.ts](../packages/core/src/evolve/builtin-sources.ts), [sources.ts](../packages/core/src/evolve/sources.ts) | 订阅信息源，拉增量，sourceKey+contentHash 双重去重 | `RawIngest` |
| **Distill 蒸馏** | [distill.ts](../packages/core/src/evolve/distill.ts) | LLM 把 raw 分类成结构化候选 + 置信度 | `CandidateArtifact` |
| **Govern 治理** | [govern.ts](../packages/core/src/evolve/govern.ts) | 静态门（危险模式扫描）+ 跨候选去重 + 评审路由 | status: staging/reviewing/rejected |
| **Mount 挂载** | [mount.ts](../packages/core/src/evolve/mount.ts) | 过门候选挂到 ConfigManager 扩展点，写 provenance+version | `EvolveAsset` |
| **Validate 验证反哺** | [validate.ts](../packages/core/src/evolve/validate.ts), [fitness.ts](../packages/core/src/evolve/fitness.ts) | 在线埋点 + 影子验证 + GC 淘汰 + challenge 反哺 | fitness.score |

存储层 [store.ts](../packages/core/src/evolve/store.ts) 统一落盘到 `~/.tch-agent/evolve/`，原子写 + 目录锁（沿用 `challenge/memory.ts` 风格）。

---

## 2. 跟现有三角色架构的贴合

自进化**不新造角色**，复用现有 Manager/Observer/Solver：

| 现有角色 | 进化里干什么 |
|----------|-------------|
| **Manager** | 进化编排器——`runEvolveCycle()` 就是它的一次调度，五层串行 |
| **Observer** | 质量监督——Govern 的 adversarial review + Validate 的错用检测归它（旁路纠偏本职） |
| **Solver** | 蒸馏 + 影子验证的实际执行者；实战中消费资产产生 fitness 埋点 |
| **Idea** | 进化产出的"新方向"直接进 Idea 池 |
| **Memory** | 进化产出的"事实/payload"复用 Memory 通道（项目本就分 Idea/Memory） |

**关键**：Ingest→Distill→Govern 是新增外循环；Mount→Validate 几乎全部复用现有扩展点和三角色。

---

## 3. 数据模型（types.ts）

每个候选产物全程带 **provenance（溯源）+ fitness（适应度）+ version（版本）**，这是回滚和淘汰的基础：

```typescript
CandidateArtifact {
  id, rawId, provenance: { type, source, sourceKey, contentHash, fetchedAt }
  kind: "skill" | "prompt" | "mcp" | "memory" | "idea"   // 对齐 ConfigManager 扩展点
  title, summary, payload                                 // payload = 可直接挂载的内容
  target: ArtifactTarget                                  // 按 kind 分支的挂载元数据
  confidence, suggestedPolicy                             // 蒸馏置信度 + 建议治理策略
  staticCheck: { passed, blockedReasons, warnings, license }
  status: raw→distilled→reviewing→staging→mounted→archived/rejected
}

EvolveAsset {                                      // 挂载后的资产（含 fitness）
  id, kind, title, provenance, mountPath
  version, history: [{ version, payload, mountedAt }]   // 支持回滚
  fitness: { references, contributions, failures, shadowHitRate, score, scoredAt }
  status: mounted | archived
}

GlobalFactEntry {                                  // 全局事实池：memory 类跨 challenge 复用
  id, kind, content, tags, provenance, fitness
  targetFingerprints: string[]                     // 命中即注入 challenge memory
}
```

**为什么 Memory 要单独建全局池**：项目现有 [challenge/memory.ts](../packages/core/src/challenge/memory.ts) 的 Memory 是 **per-challenge** 的（`challenge/<id>/memory/entries/`），无法跨任务复用。进化产物需要一个**全局事实池**，按目标指纹检索，命中即注入到新 challenge 的 memory。

---

## 4. 治理层安全护栏（安全项目做进化的红线）

自动导入的安全工具/payload 是供应链风险。Govern 的静态门扫描 9 类危险模式：

| 模式 | 严重度 | 说明 |
|------|--------|------|
| 反弹 shell（bash -i >& /dev/tcp、netcat -e、mkfifo 管道） | **block** | 后门特征，直接拒绝 |
| rm -rf / 危险命令 | **block** | 破坏性 |
| curl/wget 文件外传（--upload-file/--post-file） | **block** | 数据外传 |
| MCP URL 非 http(s)、指向私网 | **block/warn** | 防本地注入/内网指向 |
| cron 持久化 | warn | 需确认授权范围 |
| 200+ 字符 base64 长串 | warn | 可能藏 payload |
| 硬编码 AWS Key / 私钥 | warn | 凭据泄露 |
| skill/prompt 含 eval/Function | warn | 动态执行 |

评审路由三档（`GovernPolicy`）：
- `auto`：过静态门 + 蒸馏置信度 ≥ 0.7 → 直接 staging（高信任）
- `human-in-loop`：进 reviewing，等 Web UI "进化收件箱" 人工确认
- `adversarial`：让 Observer 角色扮 red-team 质疑正确性和安全性

**默认安全**：低置信度自动降级到 human-in-loop（见 [govern.ts:171](../packages/core/src/evolve/govern.ts#L171)）。

---

## 5. 达尔文淘汰（fitness.ts + validate.ts）

**没有这层，"自进化"就只是自动堆料**。每个资产有 fitness.score：

```
score = (0.5                              // 起步分
       + min(contributions × 0.15, 1.0)   // 每次贡献拿flag/推进链 +0.15
       + min(references   × 0.02, 0.3)    // 每次被引用 +0.02
       - failures       × 0.1)            // 每次失败 -0.1
       × shadowHitRate 乘数(0.5~1.2)      // 影子验证命中率
       × 时间衰减(14天后每7天 ×0.9)        // 防僵尸资产
       clamp [0, 1]
```

三件事：
1. **在线埋点**（`recordAssetUse`）：Solver 实战中引用/贡献/失败即更新 fitness——**这是反哺数据基础，项目原本缺这层埋点**
2. **影子验证**（`recordShadowResult`）：新资产在基线题集回放，算命中率回写（hook 接口，由 ui-pentest runner 驱动）
3. **GC**（`runGc`）：周期性扫描，`score < 0.1 且零引用零贡献` → 卸载 + 归档

**正反馈环**：`reinforceFromChallenge()` 把成功 challenge 的攻击链+payload 蒸馏成新 candidate（provenance.type=`distilled-from-challenge`），喂回 Govern 走 auto→staging。成功经验自动沉淀复用。

---

## 6. 公共 API

全部从 [packages/core/src/evolve/index.ts](../packages/core/src/evolve/index.ts) 出口，已在 [core/src/index.ts](../packages/core/src/index.ts) re-export：

```typescript
import { evolve, runEvolveCycle } from "@tch/core"

// 跑一个完整周期（cron / 手动触发）
await runEvolveCycle({
  configManager,                       // 挂载 skill/prompt/mcp 需要
  distill: {                           // 蒸馏用 LLM
    model: cfg.resolveModelPref("xxx").model,
    apiKeyResolver: (m) => cfg.getApiKeyValue(...)
    // 或 llmCall: (prompt) => ...     // 自定义 LLM 调用
  },
  runGcAtEnd: true,
})

// 单层调用
evolve.registerSource(...)              // 注册自定义采集源
evolve.runIngestOnce({ dir, limit })
evolve.runDistill({ llmCall, limit })
evolve.runGovern({ limit })
evolve.runMount({ configManager })

// 验证反哺
evolve.recordAssetUse({ assetId, kind: "reference"|"contribution"|"failure" })
evolve.recordShadowResult({}, { assetId, totalChallenges, contributed, ... })
evolve.runGc({ configManager, forceArchiveBelow: 0.1 })
evolve.reinforceFromChallenge({ dir }, { challengeId, attackChainSummary, ... })

// 查询（Web UI 用）
evolve.listReviewQueue({ dir })         // 进化收件箱
evolve.listAssets(dir)                  // 资产 fitness 看板
evolve.searchGlobalFacts(root, ["spring-actuator"])  // 检索事实池
evolve.computeStats(root)               // 统计看板
evolve.rollbackAsset({configManager}, assetId, toVersion)  // 回滚
```

存储位置：`~/.tch-agent/evolve/{raw,candidates,assets,facts,locks}/` + `provenance.idx.json` + `stats.json`。

---

## 7. 内置采集源

[initBuiltinSources()](../packages/core/src/evolve/builtin-sources.ts) 默认注册（可关）：

| 源 ID | 类型 | 内容 |
|--------|------|------|
| `github-projectdiscovery-nuclei-templates` | github | nuclei 模板更新 |
| `github-projectdiscovery-httpx` | github | httpx release |
| `github-ffuf-ffuf` | github | ffuf release |
| `ctf-writeup-default` | ctf-writeup | CTFTime writeup RSS |

扩展：
```typescript
evolve.registerSource(evolve.createGitHubSource({ id: "my", repo: "owner/repo" }))
evolve.registerSource(evolve.createCveFeedSource({ id: "nvd" }))
evolve.registerSource({ id: "custom", type: "blog-rss", async fetch() { /* ... */ } })
```

---

## 8. 落地顺序建议

五层闭环已全部实现并可跑。**接线**才是接下来把"自进化"真正运转起来的工作：

1. **定时触发**：用现有 `/loop` 或 cron 周期调 `runEvolveCycle`（建议 6h 一次，避免烧 token）
2. **蒸馏模型连接**：把 `distill.model` 接到 ConfigManager 的便宜模型（如 GLM flash / DeepSeek），强模型只做 review
3. **在线埋点接线**：在 Solver 激活 skill / 读 memory / 拿 flag 处插入 `recordAssetUse` 调用——这是反哺数据基础
4. **challenge 反哺接线**：challenge 成功结束时调 `reinforceFromChallenge`
5. **Web UI "进化中心"**：复用 ui-pentest `components/config/` 模式，加源订阅 / staging 收件箱 / fitness 看板（接 `listReviewQueue` / `listAssets` / `computeStats`）
6. **基线题集**：把腾讯黑客松题目固化成回归集，影子验证防漂移

---

## 9. 三个最大风险

- **安全**：自动导入的 payload/工具是供应链风险。静态门 + 白名单 + 评审默认开，不能 auto-run。**已实现**。
- **成本**：蒸馏 + 影子验证烧 token。设计上用便宜模型蒸馏、强模型只 review、影子验证按需触发。**已在 API 留好开关**。
- **漂移**：进化可能把项目带偏。需要基线题集做回归——`recordShadowResult` 是入口，防引入资产整体拉低命中率。

---

## 10. 测试

[scripts/evolve-smoke-test.ts](../scripts/evolve-smoke-test.ts) 全链路验证（不触网、不调真实 LLM）：

```
[1] run evolve cycle (ingest + distill-mock + govern + mount + gc)
  ✅ ingested 2 raw items
  ✅ distilled 2 candidates
  ✅ reverse-shell blocked by static gate     ← 静态门阻断反弹 shell
  ✅ stats.raw = 2 / candidates = 2
[2] reinforce from challenge
  ✅ reinforce produced candidate             ← challenge 反哺
  ✅ provenance = distilled-from-challenge
[3] search global facts: 1                    ← 全局事实池
[4] assets: [{ kind: memory, score: 0.5 }]    ← fitness 埋点
[5] review queue size: 0
✅ evolve smoke test passed
```

跑法：`bun scripts/evolve-smoke-test.ts`
