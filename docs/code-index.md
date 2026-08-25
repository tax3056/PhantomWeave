# 代码索引 — AI 快速读代码的地图

> **目的**：项目已超 15 万行 TS/TSX，AI 不可能整仓通读。本文件是「目录地图」，
> 配合 [symbols.md](symbols.md)「符号表」与 [files.md](files.md)「规模剖面」三件套使用。
>
> **AI 读代码顺序**（记进 CLAUDE.md）：
> 1. 先读本文件建「全景」——知道目标在哪个包/哪个目录、依赖方向怎么走。
> 2. 不确定具体文件时，`grep "符号名" docs/symbols.md` 秒定位到文件 + 该文件导出清单。
> 3. 再用 Read / Grep 打开目标文件精读。
>
> **规模速览**（2026-08-24 快照，详见 [files.md](files.md)）：
> - `packages/core/src` — 131 文件 / 34.9k 行（内核：配置/运行时/solver/challenge）
> - `packages/ui-pentest/src` — 293 文件 / 108.9k 行（渗透 UI + REST API，主体）
> - `packages/libs` — 44 文件 / 10.8k 行（pi-mcp-adapter 等）
> - `apps` — 1 文件 / 303 行（CLI 入口）
>
> **维护**：新增目录或大改后，重跑生成器同步符号表与规模剖面：
> `bun run scripts/gen-codeindex.ts`（若脚本被删，可手动 `grep -rhE '^\s*export' ...` 重建）。

---

## 一、包依赖方向（严格单向，违反即 bug）

```
Types  ←  Config  ←  Service  ←  Runtime  ←  UI
(core)   (core)     (core)      (core)      (ui-pentest)
```

- `core` 是内核，**不依赖** `ui-pentest`。UI 通过 `RuntimeBridge` 接口反向调用 runtime。
- `ui-pentest` 依赖 `core` 的导出（config 注册、runtime 类型、solver prompt），反之禁止。
- `apps/cli` 只是把 `ui-pentest` 的 `startWeb` 包成命令行。
- `packages/libs/pi-mcp-adapter` 是 SDK 胶水，被 `core/config/mcp` 使用。

**硬约束来源**：[AGENTS.md](../AGENTS.md)「架构分层」+ [ARCHITECTURE.md](../ARCHITECTURE.md)。

---

## 二、`packages/core/src` 目录地图（内核）

| 目录 | 行数 | 用途 | 关键入口/文件 | 依赖方向 |
|------|-----:|------|--------------|----------|
| `index.ts` | 244 | 包总出口；`DaemonManager` 守护进程管理 | `DaemonManager` | ← 被 ui-pentest 引 |
| `config/` | 11114 | **配置层**：provider/model/tool/skill/prompt/mcp 注册表 | `config/tools/`(19 文件, 最大) → `providers/` `skills/` `payloads/` `prompts/` `mcp/` | ← Types；→ 被 runtime/solver 用 |
| `runtime/` | 5595 | **运行时层**：Solver 容器生命周期、listAll 缓存、并发槽 | `runtime.ts`→`RuntimeManager`；`types.ts` | ← Config；→ 被 ui-pentest 经 RuntimeBridge 调 |
| `solver/` | 7337 | **执行层**：Agent session、account-guard、scope-guard、observer、RPC | `index.ts` `session.ts` `account-guard.ts` `scope-guard.ts` `observer-agent.ts` `rpc-server.ts` | ← Runtime；→ 被 autonomous orchestrator 驱动 |
| `challenge/` | 5447 | CTF 赛事调度（19 文件）：board、seed、task、验证 | `challenge/` 下分散 | ← Solver |
| `evolve/` | 2428 | 自我进化闭环：记忆、变异、评估 | 12 文件分散 | ← autonomous |
| `tunnel/` | 839 | 隧道抽象（实现多在 ui-pentest/nps） | 6 文件 | ← 被 remote/nps 用 |
| `agents/` | 530 | agent 角色定义 | 2 文件 | ← solver |
| `strategies/` | 491 | 攻击策略库 | 2 文件 | ← solver/autonomous |
| `planner/` | 357 | 任务规划 | 3 文件 | ← challenge |
| `crypto/` | 333 | 内核侧加解密（UI 侧另有 `ui-pentest/src/crypto`） | 2 文件 | ← solver |
| `proxy/` | 244 | 代理池抽象 | 1 文件 | ← solver |

**core 最重三块**：`config`(11k) > `solver`(7.3k) > `runtime`(5.6k)。

---

## 三、`packages/ui-pentest/src` 目录地图（渗透 UI 主体，108.9k 行）

### 3.1 服务端 / 入口（5 个根级文件）

| 文件 | 用途 |
|------|------|
| `server.ts` | **REST API 主文件**（8801+ 行），`startWeb(options)` 启 Bun.serve；routes 巨大，新板块路由走 `server/*.ts` 子文件合并 |
| `server-standalone.ts` | 独立可跑的瘦身入口（无 manager 依赖） |
| `index.ts` / `main.tsx` | 前端入口（Vite dev 5173 / prod dist） |
| `app.tsx` | **前端路由根** `App()`，hash 路由 + lazy import |
| `autonomous-worker.ts` | autonomous worker 侧胶水 |

### 3.2 业务目录（按行数降序，AI 找功能先查这里）

| 目录 | 行数 | 用途 | 关键入口/文件 |
|------|-----:|------|--------------|
| `components/` | 35699 | **全部前端组件**（102 文件），见下表细分 |
| `lib/` | 7243 | **前端 API 客户端 + 工具**：`api.ts` 按域聚合的 `export const xxx={...}`（autonomous/easm/c2/nps/miniapp/codeAudit… 60+ 域），是前后端契约面 |
| `autonomous/` | 17898 | **自治渗透引擎**（45 文件）：orchestrator / planner / recon / vulnerability / exploitation / checkpoint / curiosity-engine / observer 等 |
| `rules/` | 8308? | 漏洞/敏感信息规则库（js-sensitive、miniapp-sensitive 等扫描规则） | 实际 8 文件 |
| `mcp-servers/` | 4151 | **内置 MCP 服务器**（19 文件）：browser-automation/captcha/nuclei/ffuf/code-audit/vuln-mining/evasion 等，封装真实二进制 |
| `server/` | 2942 | **server.ts 的路由子文件**：cache/code-audit/evasion/evolve/vuln-mining/token-usage/solver-log-export |
| `scanners/` | 3014 | 扫描器：js-scanner / miniapp-scanner / miniapp-store / jstest-extract |
| `hooks/` | 1690 | React hooks：useMiniapp / useFetch 等数据获取 |
| `browser/` | 1512 | 浏览器自动化（CDP） |
| `c2/` | 1762 | Cobalt Strike / 后渗透编排（Java 插件路线，详见 memory） |
| `evasion/` | 1575 | 免杀板块（7 轴 profile 驱动，opt-in） |
| `report/` | 2623 | 报告生成（红队/审计模板） |
| `proxy/` | 1394 | 代理池（住宅代理、WAF 感知） |
| `enterprise/` | 929 | 企业边界 / 授权范围（enterprise-boundary scope） |
| `nps/` | 2148 | **NPS 内网穿透 + 宿主侧交接**：proxy/store/handoff-watcher/mine-launcher/tunnel-action |
| `remote/` | 1035 | 分布式 worker（反向隧道回连） |
| `easm/` | 1386 | 外部攻击面管理（SQLite 台账 + diff + probe sessions） |
| `exploit/` | 635 | 漏洞利用路由 |
| `checkpoints/` | 728 | 断点续传 |
| `crypto/` | 313 | UI 侧加解密（AICryptoProxy 明文通道） |
| `types/` | 252 | UI 本地类型（miniapp 等） |
| `data/` | 674 | 静态数据：app-nav、tactical-instructions、scanners 配置 |
| `cli/` | 381 | 内嵌 CLI |
| `__tests__/` | 1968 | 前端单测（handoff 等） |

### 3.3 `components/` 细分（102 文件 / 35.7k 行，最大块）

| 子目录 | 文件数 | 用途 |
|--------|------:|------|
| `ui/` | 22 | shadcn 基础组件（CVA + Tailwind） |
| `runtime/` | 19 | 运行时/Solver 监控面板（含 ConcurrencyPanel） |
| `config/` | 16 | 配置领域页（provider/model/skill/prompt/mcp/scanners） |
| `monitor/` | 5 | 监控大盘 |
| `miniapp/` | 5 | 小程序反编译/渗透（TaskList/TaskDetail/UploadZone/page） |
| `recovery/` `browser/` `autonomous/` `enterprise/` | 各 2-4 | 对应业务页 |
| `tactical/` `challenge/` `assets/` 其余 | 各 1-2 | 单页业务模块 |

> 组件文件名一律 kebab-case（见 AGENTS.md），不用 PascalCase 文件名。
> 业务组件在 `components/config/`，每文件对应一个配置领域。

---

## 四、跨包关键契约面（改一处要同步检查的地方）

| 契约 | 位置 | 改动影响 |
|------|------|----------|
| **前后端 API** | `lib/api.ts` 的 `export const` 域 ⇔ `server.ts` routes + `server/*.ts` | 加新 API 要同时改两端；`api.ts` 是唯一前端出口 |
| **RuntimeBridge** | `core/runtime/types.ts` 接口 ⇔ `ui-pentest/autonomous/orchestrator.ts` `setRuntimeBridge` | UI 经此调内核，不可直接 import runtime 内部 |
| **Solver prompt 白名单** | `core/config/prompts/builtin/*.md` 的 `skills`/`tools`/`mcps` frontmatter | 改 prompt 白名单 → 要重生容器 + 重编二进制 |
| **内置资产登记** | `core/config/.../builtin-assets.generated.ts` | 加 skill/prompt/MCP 后必须重跑生成器登记，否则运行时不可见 |
| **MCP 注册** | `ui-pentest/mcp-servers/*.ts` ⇔ `core/config/mcp` | 新 MCP server 要在 mcp.json + prompt 白名单同时登记 |
| **run/scope policy** | `~/.tch-agent/config/run-policy.json` + `scope-policy`（1s TTL 热生效） | 新容器须重编二进制才带新默认值 |

---

## 五、AI 实战定位口诀

1. **找前端某页面** → `grep "#/xxx" docs/symbols.md` 或直接看 `app.tsx` 的 `Router()`。
2. **找某 API** → `grep "apiName" lib/api.ts` 拿到域，再去 `server.ts`/`server/*.ts` 找同名路由。
3. **找某功能实现** → `grep "功能关键词" docs/symbols.md` 定位文件，Read 精读。
4. **改 Solver 行为** → `core/solver/` + prompt `builtin/*.md`，改完重编二进制（见 memory solver-binary-rebuild）。
5. **不要通读** `server.ts`、`lib/api.ts`、`components/` 全文——用 grep 切片。

---

## 六、索引三件套关系

```
docs/code-index.md   ← 你在这里：目录地图 + 依赖方向 + 契约面（人工维护）
docs/symbols.md      ← 每文件 export + 首行注释（脚本生成，grep 定位）
docs/files.md        ← 按目录的文件数/行数剖面（脚本生成，估规模）
scripts/gen-codeindex.ts ← 重跑同步脚本（可选；被删可手动 grep 重建）
```
