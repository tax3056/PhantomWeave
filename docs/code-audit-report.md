# PhantomWeave 全项目代码审计报告

> 版本：v1 · 日期：2026-08-06
> 范围：packages/core、packages/ui-pentest、packages/ui-web、apps/cli
> 方法：人工 + 工具辅助，逐条标注 file:line 与缺陷类型
> 按约定：本轮仅出报告，修复待用户勾选后再动手

每条缺陷标注：**影响级别**（🔴 阻断 / 🟠 功能缺陷 / 🟡 规范/健壮性 / 🔵 提示）— **缺陷类型** — **位置** — **现象** — **建议修法**。

---

## A. 服务端接口不完善 / 缺陷（packages/ui-pentest/src/server.ts · 8801 行）

### A-01 🟠 功能缺陷 — Standalone 模式大量接口返回空桩
- 位置：[server-standalone.ts:523-569](packages/ui-pentest/src/server-standalone.ts#L523-L569)
- 现象：`/api/runtime/status` 返回固定 `{docker:false,...}`；`/api/runtime/solvers`、`/api/findings`、`/api/challenges`、`/api/assets`、`/api/dashboard/summary`、`/api/config/*` 全部 `return json([])`/`{}`。注释明确写 "stub — returns empty, full version needs core package"。
- 影响：standalone 模式下整个 UI 看到的是空数据，无法判断是"真无数据"还是"桩数据"。Dashboard/资产/Findings 页面误判为空。
- 建议：要么 standalone 明显标注 `standalone:true` 且 UI 据此显示"独立模式不可用"，要么补充核心调用闭环；至少 dashboard summary 返回真实统计。

### A-02 🟡 健壮性 — Browser 路由"始终可用"的占位空端点
- 位置：[server.ts:8089-8092](packages/ui-pentest/src/server.ts#L8089-L8092)
- 现象：`/api/empty` 桩端点，注释 "Stub endpoint for browser routes that aren't always available"。
- 建议：明确列出哪些 browser 路由会 fallback 到此 stub，并在前端据此降级；或在 browser 启用检测后移除该桩。

### A-03 🟠 功能缺陷 — 代理 IP 切换逻辑重复 4 处、且 setCurrentIP 三态处理不一致
- 位置：[server.ts:624-626](packages/ui-pentest/src/server.ts#L624-L626)、[server.ts:1902-1904](packages/ui-pentest/src/server.ts#L1902-L1904)、[server.ts:3590-3592](packages/ui-pentest/src/server.ts#L3590-L3592)、[server.ts:6837-6844](packages/ui-pentest/src/server.ts#L6837-L6844)
- 现象：`curlViaSocks5 → if (newIP) setCurrentIP` 这段在 4 个路由各自复制；`server.ts:625` 用 `newIP ? ... : "IP已重置"`，`server.ts:6843` 用 `newIP ? ... : ...`，`server.ts:3592` 用 `newIP ?? "即将获得新IP"`，三态语义混乱（IP 为 null 可能是"切换失败"也可能是"已重置待下次"），且各路由返回字段名不同（`newIP` / `containersNotified` / `previousIP`）。
- 建议：抽 `rotateProxyIp(proxy)` 单一函数，统一返回结构与 null 语义；4 路由复用。

### A-04 🟡 规范 — routes 对象中存在大量"已被 manual dispatch 覆盖"的重复注册
- 位置：autonomous/proxy/browser 参数化路由在 [server.ts:5165](packages/ui-pentest/src/server.ts#L5165) 等 `routes:` 内声明，又在 [server.ts:7030-7435](packages/ui-pentest/src/server.ts#L7030-L7435) 的 manual dispatch 重写。
- 现象：注释 "manual dispatch — routes are outside Bun's router" / "fallback handler ensures routes work regardless of Bun routes object quirks"，说明 `routes:` 对参数化/嵌套路由不可靠，靠一层手写 match 兜底。这导致同一逻辑两份代码，改一处忘改另一处就静默不一致。
- 建议：要么全部参数化路由统一走 manual dispatch（删除 routes 内重复项），要么确认 Bun 版本已修复后移除 fallback；当前混合态是 bug 温床。

### A-05 🟠 功能缺陷 — RuntimeBridge 缺失时 autonomous "规划模式"会卡空转直到失败
- 位置：[autonomous/orchestrator.ts:813-841](packages/ui-pentest/src/autonomous/orchestrator.ts#L813-L841)、[orchestrator.ts:2098-2169](packages/ui-pentest/src/autonomous/orchestrator.ts#L2098-L2169)
- 现象：无 RuntimeBridge（无 Docker）时各 phase 是 stub，`validatePhaseResults` 多为空，连续 3 次空 phase 直接 `state=failed`，用户体验是"启动 → 转 3 圈 → 失败"。`markCompleted` 里对"有 bridge 但无产出"和"无 bridge"分支语义重叠（见 2157-2168 的 fallback 分支与 2141 分支几乎同义）。
- 建议：(1) 启动前在 UI 显式校验 Docker 可用性，无 bridge 直接 disable 自动渗透入口并提示；(2) 合并 markCompleted 的冗余分支；(3) 规划模式应允许"仅内置探测结果也算完成"，而不是只有 failed。

### A-06 🔵 提示 — Swagger/导航数据伪死链接
- 位置：autonomous `phases/recon.ts` 仍在用 `import ... from "../orchestrator"` 引用 `RuntimeBridge`；`server-standalone.ts` 的 stub 与真 server 不一致（见 A-01）。建议做一份 `runtimeApi` 接口契约，standalone/真实现各自适配，避免两份语义。

---

## B. 自治系统（packages/ui-pentest/src/autonomous/）

### B-01 🟠 功能缺陷 — Self-Healing CPU 监控是永久桩
- 位置：[autonomous/self-healing/watchdog.ts:125-132](packages/ui-pentest/src/autonomous/self-healing/watchdog.ts#L125-L132)
- 现象：`getProcessCpuUsage(_pid)` 恒返回 `1.0`，注释 `// TODO: implement via /proc/[pid]/stat on Linux or ps fallback`。导致 Watchdog "Solver 卡死"判定失效（cpuThreshold 恒被超过）。
- 影响：`isProcessHung` 在 Linux 容器里实际无法判定卡死，self-restart 形同虚设。
- 建议：Linux 读 `/proc/{pid}/stat` 差分 utime+stime；跨平台 fallback 用 `ps -p {pid} -o %cpu=`。

### B-02 🟠 功能缺陷 — BypassEngine 对非 WAF/rate-limit 错误直接 "未实现"
- 位置：[autonomous/self-healing/bypass.ts:44-50](packages/ui-pentest/src/autonomous/self-healing/bypass.ts#L44-L50)
- 现象：`classifyError` 返回 `waf_block`/`rate_limit` 之外的类型时，`detectAndBypass` 返回 `applied:false, action: '未实现针对 "{errorType}" 的自动绕过'`。即对 captcha/认证失败/IP ban/auth-error 等无策略。
- 建议：补 captcha→交人工（已有 `captcha-rules.ts`）、ip-ban→强制 rotate proxy、auth-error→停止不瞎试。

### B-03 🟡 健壮性 — BypassEngine 记录 success=false 但从不回填 true 触发
- 位置：[bypass.ts:65,100,112,129-141](packages/ui-pentest/src/autonomous/self-healing/bypass.ts#L65)
- 现象：`recordBypass(...false...)` 都写死 false，`markBypassSuccess` 存在但调用链未见（需 grep 确认）。导致 `wasRecentlyTried` 仅按时间窗过滤，成功率统计恒 0。
- 建议：在 Solver 重试成功处调 `markBypassSuccess(technique)`。

### B-04 🟠 功能缺陷 — Validator 推进逻辑与 phase 各自 stub 状态未对齐
- 位置：[orchestrator.ts:1773 validatePhaseResults](packages/ui-pentest/src/autonomous/orchestrator.ts#L1773)
- 现象：（从调用点看）recon/vulnerability/exploitation各自的产出字段不够一致，导致 `validatePhaseResults` 对 exploitation/verification/reporting 的判定较脆，与 "stub 推进"注释呼应。建议为每个 phase 定义 `PhaseOutputSchema`，validatePhaseResults 按 schema 判定而非散落字段。

### B-05 🟡 规范 — Persistence 大量用 node fs/promises，违反 AGENTS.md 的 Bun.file 约定
- 位置：[autonomous/persistence.ts:5](packages/ui-pentest/src/autonomous/persistence.ts#L5)、[autonomous/persistence/checkpoint.ts:4](packages/ui-pentest/src/autonomous/persistence/checkpoint.ts#L4)、及 `solver-checkpoint.ts`/`logger.ts`/`safety-audit.ts`/`checkpoints/storage.ts` 等
- 现象：AGENTS.md 明确 "Prefer Bun.file over node:fs's readFile/writeFile"，但本目录仍用 `fs/promises`。`appendLog` 用 read+write 全量覆盖实现 append，文件大了会慢且非原子。
- 建议：迁移到 `Bun.file().text()`/`Bun.write()`；append 用 `Bun.file(path).writer()` 或追加写。

### B-06 🔵 提示 — PersistenceManager.recursiveDelete 用 `rmdir`（已 deprecated）
- 位置：[persistence.ts:206](packages/ui-pentest/src/autonomous/persistence.ts#L206)
- 现象：Node 已废弃 `rmdir`，推荐 `rm`。功能还能用，但应换 `rm(dirPath,{recursive:true})` 或直接复用 core `removeSolverDirs`。

### B-07 🟡 规范 — LLM Analyzer 读 env 直连，绕过 ConfigManager
- 位置：[autonomous/llm-analyzer.ts:27-35](packages/ui-pentest/src/autonomous/llm-analyzer.ts#L27-L35)
- 现象：`getDefaultLlmConfig` 直接读 `process.env.ANTHROPIC_API_KEY/OPENAI_API_KEY`，但全平台 API key 统一由 `ConfigManager.setApiKey` 管理（落 `~/.tch-agent/config/api-keys.json`）。自治报告 LLM 分析拿不到用户在 UI 配的 key。
- 建议：从 `ConfigManager.listApiKeys()` 取，而非 env。

### B-08 🟠 功能缺陷 — LlmAnalyzer 只有 buildAnalysisPrompt，未见真正调用/回写
- 位置：[llm-analyzer.ts:39+](packages/ui-pentest/src/autonomous/llm-analyzer.ts#L39)
- 现象：文件头注释"输出 JSON 格式的下一步行动建议"，但仅看到 prompt 构造，实际发起 LLM 请求与把 `LlmAnalysisResult` 回写到 feedback-loop 的链路需补查；若缺失则该文件是未完工模块。
- 建议：补 `analyzeReport(report): Promise<LlmAnalysisResult>` 实现 + feedback-loop 接入。

---

## C. Runtime / Core（packages/core/src/）

### C-01 🟡 健壮性 — resolveDockerConnection 是空函数
- 位置：[runtime/runtime.ts:331-334](packages/core/src/runtime/runtime.ts#L331-L334)
- 现象：函数体两行都 `return undefined`，注释说 "Dockerode parses DOCKER_HOST automatically"。功能上等价于不调用，但保留空函数易让人误以为有逻辑。
- 建议：要么删掉调用点，要么注释明确"占位，Dockerode 内部处理"，避免维护混淆。

### C-02 🟠 功能缺陷 — TUI 模式完全注释掉
- 位置：[apps/cli/src/main.ts:140-146](apps/cli/src/main.ts#L140-L146)
- 现象：`tui` 命令被整段注释，`"TUI mode not yet implemented"`。但 package.json/scripts 仍有 `tui`/`start` 走 TUI。CLI 输入 `tch-agent`（无 subcommand）会进默认 action 缺失分支。
- 建议：要么补 TUI，要么删 tui 脚本与注释块并在 README 标注 TUI 暂不支持；当前是悬空承诺。

### C-03 🟡 健壮性 — Docker 镜像构建错误信息用户友好度差
- 位置：[runtime.ts:1100-1108](packages/core/src/runtime/runtime.ts#L1100-L1108)
- 现象：`throw new Error("Docker 镜像尚未构建，已开始后台构建。请等待 5-30 分钟后重试。")` 等长等待提示直接抛给前端 Runtime 页，无构建进度查询接口联动。
- 建议：配合 `_imageBuildProgress` 暴露 `/api/runtime/image-build-status` 让前端轮询进度条。

### C-04 🟠 功能缺陷 — Planner supervisor LLM 无 JSON 即抛错，无降级
- 位置：[planner/graph.ts:179](packages/core/src/planner/graph.ts#L179)
- 现象：`throw new Error("Supervisor LLM response contained no JSON")`。LLM 偶发不返回 JSON 时整个 planner round 失败，无重试/regex提取/fallback。
- 建议：先 `extractJsonLoose(text)`（去 markdown fence + 正则提首个 {...}），失败再重试一次，仍失败才降级到默认 plan。

### C-05 🟡 规范 — core 仍有多处 node:fs 与 Bun.file 混用
- 位置：[config/index.ts](packages/core/src/config/index.ts)、[config/skills/index.ts](packages/core/src/config/skills/index.ts)、[config/prompts/index.ts](packages/core/src/config/prompts/index.ts)、[config/mcp/index.ts](packages/core/src/config/mcp/index.ts)、[challenge/store.ts](packages/core/src/challenge/store.ts)、[challenge/memory.ts](packages/core/src/challenge/memory.ts)、[challenge/knowledge-store.ts](packages/core/src/challenge/knowledge-store.ts)、[challenge/attack-timeline.ts](packages/core/src/challenge/attack-timeline.ts)、[challenge/attack-chain.ts](packages/core/src/challenge/attack-chain.ts)、[config/tools/subagent.ts](packages/core/src/config/tools/subagent.ts)、[config/tools/pentest-workspace.ts](packages/core/src/config/tools/pentest-workspace.ts)
- 现象：AGENTS.md 要求 `Bun.file().json()`/`Bun.write`，但上述文件仍 `fs/promises`。新板块引入若沿用此风格会继续偏离规范。
- 建议：分批迁移，优先迁移新板块会 import 的 `config/index.ts`/`challenge/store.ts`。

### C-06 🟠 功能缺陷 — strategies/internal-network lateral 与 domain phase 的 tools 为空
- 位置：[strategies/index.ts:70-81](packages/core/src/strategies/index.ts#L70-L81)
- 现象：`{name:"lateral", tools:[], methods:["wmi-exec",...]}` 和 `domain` phase `tools:[]`。仅 methods 字符串，没有对应 MCP 工具绑定，执行时 likely 无动作。
- 建议：把 methods 显式映射到 post 类 MCP 工具名（impacket/exec 等），否则该 strategy 是死分支。

### C-07 🟡 健壮性 — strategies "*.tar.gz/.bak" 创意变体命令含未替换 `{target}`/`{filename}` 占位符
- 位置：[strategies/index.ts:160-163](packages/core/src/strategies/index.ts#L160-L163)
- 现象：`creativeVariants` 里 `.{filename}.swp, {filename}~` 依赖渲染器替换，但没看到针对 `creativeVariants` 的渲染调用证据（commands 有渲染，variants 未见）。若直接拼接命令会带入字面 `{filename}`。
- 建议：统一为 commands 风格的 `{target}` 模板并走同一渲染器，或明确 variants 仅作提示文本。

---

## D. 前端（packages/ui-pentest/src/components · app.tsx）

### D-01 🟠 功能缺陷 — sidebar-data.ts 是孤立死代码
- 位置：[data/sidebar-data.ts:15-31](packages/ui-pentest/src/data/sidebar-data.ts#L15-L31)
- 现象：grep 全包无 `import.*sidebar-data`；实际 app.tsx 用 `app-nav.ts` 的 `navGroups`。sidebar-data.ts 内容还停留在 `Dashboard/Agents/Settings` 简版，与真实导航（14 项）完全脱节。
- 建议：删除该文件，避免误导后续开发。

### D-02 🟡 规范 — Token 用量徽标写死 134k/200k
- 位置：[app.tsx:355-356](packages/ui-pentest/src/app.tsx#L355-L356)
- 现象：`<span>134k/200k</span>` 与 tooltip "已用: 134,500" 全是硬编码字面量，不随真实用量变化。
- 建议：接 `/api/...` token 用量接口或 ConfigManager token 统计；当前是装饰性死 UI。

### D-03 🟡 规范 — App.tsx Router 是 if-else 链，新增模块需手改且易漏 title 映射
- 位置：[app.tsx:113-142](packages/ui-pentest/src/app.tsx#L113-L142)、[app.tsx:144-173](packages/ui-pentest/src/app.tsx#L144-L173)
- 现象：Router 与 getPageTitle 各自维护一份 hash→组件 / hash→title 映射，两份表手工同步。三大新板块各 3-5 个路由，意味着 6-10 处手改，易漏。
- 建议：抽出 `routeTable: {hash: {comp, title, nav}}` 单一来源，Router 与 getPageTitle 都查它。新板块只需加表项。

### D-04 🟠 功能缺陷 — AutonomousDashboard 的 "Intervention listener (stub)"
- 位置：[components/autonomous/AutonomousDashboard.tsx:339](packages/ui-pentest/src/components/autonomous/AutonomousDashboard.tsx#L339)
- 现象：注释 `// ── Intervention listener (stub) ──`，人工干预 SSE 监听未接通。
- 建议：接 `/api/autonomous/stream` 的事件 type=intervention，或显式标注"暂未启用"并隐藏入口。

### D-05 🔵 提示 — 多处组件 useFetch 后 `list?.filter(...)` 派生但未 useMemo
- 位置：[components/reports/page.tsx:552](packages/ui-pentest/src/components/reports/page.tsx#L552)、[components/assets/page.tsx](packages/ui-pentest/src/components/assets/page.tsx) 等
- 建议：大数据量时 useMemo；非阻断。

### D-06 🟡 健壮性 — globalUiError 吞掉非 ResizeObserver 错误仅展示纯文本
- 位置：[app.tsx:79-100](packages/ui-pentest/src/app.tsx#L79-L100)
- 现象：所有 window 错误被 preventDefault 后以红条展示 message，丢失 stack。调试不友好。
- 建议：dev 环境保留 stack 到 console.error；生产才只展示 message。

---

## E. 报告与数据

### E-01 🟡 健壮性 — /api/dashboard/summary 在 standalone 返回固定 0（见 A-01）
### E-02 🟠 功能缺陷 — knowlTransfer：KnowledgeSearchResponse 与 knowledgeChains 不一致
- 位置：[lib/api.ts:525-541, 771-786](packages/ui-pentest/src/lib/api.ts#L525-L541)
- 现象：`knowledge.search` 与 `knowledgeChains` 是两个独立域但都叫"知识"，前端调用易混。需在注释/types 里明确 chains=攻击链沉淀、search=KB 检索。
### E-03 🟡 规范 — api.ts 单文件 1360 行，按域拆分利于新板块接入
- 位置：[lib/api.ts](packages/ui-pentest/src/lib/api.ts)
- 现象：~30 个域全在一个文件。三大新板块再加 3 域会更臃肿。
- 建议：拆 `lib/api/<domain>.ts` + `lib/api/index.ts` barrel。

---

## F. 文档 / 构建 / 配置

### F-01 🟡 规范 — AGENTS.md 顶部仍写 "tch-agent"，README 顶部写 "PhantomWeave"，package.json name="tch-agent"
- 位置：[AGENTS.md:1](AGENTS.md#L1)、[README.md:1](README.md#L1)、[package.json:2](package.json#L2)
- 现象：三处项目名不一致（tch-agent / PhantomWeave / BreachWeave 目录名）。
- 建议：统一对外名与内部 name。

### F-02 🟠 功能缺陷 — Dockerfile 里 `dockerfile`（小写）与 `Dockerfile` 并存
- 位置：git status 显示 `?? Dockerfile` 与 `?? dockerfile` 两个文件
- 现象：Windows/WSL 大小写不敏感时可能互相覆盖；CI 构建取哪个不确定。
- 建议：删其一，保留 `Dockerfile`。

### F-03 🟡 规范 — 根目录有 `nul` 文件与 `kali-backup.tar`、`fix-deps.sh` 等本地残留
- 位置：git status
- 现象：`nul`（Windows 重定向到空设备误生成的文件）、`kali-backup.tar` 大文件不应进 repo。
- 建议：加 `.gitignore`（当前 `.gitignore` 未跟踪）；清理本地残留。

### F-04 🟠 功能缺陷 — .gitignore 缺失（git status 显示 `?? .gitignore` 但仓库内文件全 untracked）
- 位置：根 `.gitignore`
- 现象：`git status` 几乎所有源码都 `??`，说明从未 commit 或 .gitignore 规则异常。整个项目实际不在版本控制下。
- 建议：确认 `.gitignore` 内容并做首次提交，否则任何改动都无 diff 保护。

### F-05 🟡 规范 — package.json scripts 引用 `packages/ui-pentest` 单独列在 workspaces（重复）
- 位置：[package.json:7-11](package.json#L2)
- 现象：`workspaces:["packages/*","packages/libs/*","apps/*","packages/ui-pentest"]`——`packages/*` 已覆盖 ui-pentest，单独再列是冗余。
- 建议：删 `packages/ui-pentest` 显式项。

### F-06 🟡 规范 — typecheck 仅覆盖 core，ui-pentest/ui-web 无 typecheck
- 位置：[package.json:25](package.json#L25)
- 现象：`typecheck` 只 `tsc --noEmit -p packages/core`。两个 UI 包（最大量代码）无类型检查门禁。
- 建议：补 `-p packages/ui-pentest` 与 `-p packages/ui-web`。

### F-07 🟠 功能缺陷 — server.ts 单文件 8801 行，新板块继续往里加不可维护
- 位置：[ui-pentest/src/server.ts](packages/ui-pentest/src/server.ts)
- 现象：所有路由 + SSE + WS + proxy + browser + enterprise + autonomous 全在一个文件，已出现 A-04 的 routes/manual 双份混乱。
- 建议：按域拆 `server/<domain>.ts` 各自导出 `register(server)` 或 `routes` 片段，主文件只组装。三新板块必须走此模式，不要再堆 server.ts。

### F-08 🟡 规范 — 测试只覆盖 core（大量 .test.ts 在 core），ui-pentest 仅 1 个 api.test.ts
- 位置：[ui-pentest/src/__tests__/api.test.ts](packages/ui-pentest/src/__tests__/api.test.ts)
- 建议：为新板块的 API 域补 bun:test 用例，尤其免杀红队的授权校验。

---

## G. 汇总与修复优先级

| 优先级 | 编号 | 主题 | 影响面 |
|--------|------|------|--------|
| 🔴 先修（阻断新板块落地） | F-04 | git 未纳入版本控制 | 全局 |
| 🔴 先修 | F-07 | server.ts 拆分 | 新板块落地前提 |
| 🔴 先修 | D-03 | Router 单表化 | 新板块接入前提 |
| 🟠 功能 | A-01/A-05/B-01/B-04/C-06 | 自治/Runtime "stub 推进"链路 | 实战可用性 |
| 🟠 功能 | B-02/B-08/C-04 | self-healing/LLM/planner 未完成 | 自治闭环 |
| 🟡 规范 | B-05/C-05/D-01/E-03/F-01/F-05/F-06 | Bun 规范/命名/拆分/类型门禁 | 可维护性 |
| 🟡 健壮 | A-02/A-03/A-04/B-03/C-01/C-03/C-07/D-02/D-06/E-02 | 重复逻辑/空桩/硬编码 | 长期质量 |
| 🔵 提示 | B-06/B-07/D-05 | 废弃 API/装饰 UI | 锦上添花 |

---

## H. 修复批次建议（待用户勾选）

- **批次 1（新板块基建）**：F-04 + F-07 + D-03（拆 server + Router 单表 + git 入库）
- **批次 2（自治闭环真实性）**：A-01 + A-05 + B-01 + B-04 + C-06（让"全自动渗透"在无 Docker 时也有诚实反馈）
- **批次 3（规范对齐）**：B-05 + C-05 + D-01 + F-01 + F-05 + F-06（Bun 规范 + 删死码 + 类型门禁）
- **批次 4（健壮性）**：A-03 + A-04 + B-03 + C-01/C-04/C-07 + D-02（去重复 + 补降级）
- **批次 5（未完成模块）**：B-02 + B-08 + C-02 + D-04（self-healing/LLM/TUI/干预 盖 stub）

请在每个批次后告诉我是否动手，或直接圈定具体编号。
