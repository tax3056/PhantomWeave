# Architecture

> 本文档是 BreachWeave（PhantomWeave 渗透测试平台）的**架构权威介绍**：分层、包依赖、各模块职责、安全模型、运行时模型、构建流程、数据流与扩展点。
> 配套文档：[BREACHWEAVE-README.md](BREACHWEAVE-README.md)（产品功能/部署/运维）、[AGENTS.md](AGENTS.md)（贡献者代码风格/约定）、[docs/design.md](docs/design.md)（初始设计原稿，历史参考）。

## 1. 总览

BreachWeave 是一个 Bun monorepo,采用严格单向分层架构:

```
┌─────────────────────────────────────────────┐
│  apps/cli        命令行入口 (Commander.js)     │
│  ↓ 路由到 web 或 tui 模式                     │
├─────────────────────────────────────────────┤
│  packages/ui-pentest  Web UI + REST API     │  ← 唯一活跃 Web UI
│  packages/ui-tui      Terminal UI (pi-tui)   │
│  ↓ 调用 @tch/core                            │
├─────────────────────────────────────────────┤
│  packages/core      配置/运行时/编排/自进化     │
│  ↓ 读写配置文件、调用 SDK、编排 Solver 容器     │
├─────────────────────────────────────────────┤
│  pi-coding-agent SDK (第三方)                  │  Agent session、工具定义、资源加载
│  pi-ai SDK (第三方)                            │  Model/Api 类型、Provider 注册表
│  pi-mcp-adapter (vendored libs/)              │  MCP 配置加载
└─────────────────────────────────────────────┘
```

分层依赖方向严格单向:

```
Types → Config → Service → Runtime → UI
```

禁止反向依赖。`@tch/core` 不依赖任何 UI 包;UI 包之间互不依赖。

## 2. 包依赖图

```
@tch/cli
  ├── @tch/ui-pentest  ──→  @tch/core
  └── @tch/ui-tui     ──→  @tch/core

packages/libs/pi-mcp-adapter   (vendored 外部库 v2.2.2, 被 @tch/core 消费)
```

| 包 | 角色 | 消费者 |
|----|------|--------|
| `@tch/core` | 配置管理、Solver 运行时、攻击编排、自进化、隧道——平台内核 | cli / ui-pentest / ui-tui |
| `@tch/ui-pentest` | PhantomWeave 渗透专用 Web UI + Bun.serve REST API | cli (`web` 子命令) |
| `@tch/ui-tui` | 终端 UI (pi-tui) | cli (`tui` 子命令) |
| `@tch/cli` | 命令行入口,Commander 路由 web/tui 模式 | 最终用户 |

旧 `@tch/ui-web` 壳包已移除——历史上 `web` 模式经它转发到 `ui-pentest`,现在 cli 直连 `@tch/ui-pentest`,架构与文档一致。

## 3. @tch/core 模块结构

```
src/
├── config/         ConfigManager 类(所有配置 CRUD 的入口)+ 内置资产生成
│   ├── index.ts       ConfigManager 主体
│   ├── providers/     Model/Provider 注册与发现(OpenAI/Anthropic/智谱)
│   ├── prompts/       Prompt CRUD、YAML 解析、toPromptTemplate
│   ├── skills/        Skill 发现、加载、安装
│   ├── tools/         自定义工具注册(nmap/deserialize-exploit/upload-webshell 等)
│   ├── mcp/           MCP 服务配置、探测、工具缓存
│   ├── payloads/      内置 payload 库
│   └── builtin-assets.generated.ts  ← 生成文件(见 §7 构建)
├── runtime/        Solver 运行时:容器编排、会话聚合、上下文压缩
│   ├── runtime.ts     求解器运行时循环(调用 LLM、工具编排、Docker 容器生命周期)
│   ├── helpers.ts     会话/进度读取(不依赖 HTTP server)
│   ├── types.ts       运行时常量与目录解析
│   ├── control-cli.ts 求解器进程控制 CLI
│   ├── compressor.ts  上下文窗口压缩(求解器循环每次 LLM 调用前摘要)
│   └── assets/        运行时夹带资产(Dockerfile、proxy-helper.sh)
├── solver/         Solver 工具调用扩展层
│   ├── cli.ts         solver / subagent / rpc 三种 CLI 入口
│   ├── rpc/           RPC server(solver 容器内常驻)
│   └── extension/     ★ 安全守卫层(见 §5)
├── strategies/     攻击策略库(STANDARD/STEALTH等 + 目标指纹匹配)
├── planner/        Supervisor + Prioritizer(规划攻击图、优先级评分)
├── agents/         DecisionEngine + Reflector(自主决策、反思)
├── challenge/      CTF 赛事管理(知识链、攻击链、统计数据结构)
├── evolve/         ★ 自进化体系五层闭环(见 §6)
├── tunnel/         一键内网穿透(localtunnel + 鉴权代理)
├── proxy/          SOCKS5 代理池
└── index.ts        public barrel(对外导出 + DaemonManager 单例)

assets/             ← 大块运行时资产(源码 vs 资产分离,不属 src/)
├── skills/builtin/   内置技能资产(713 文件:ad-pentest/evasion-workflow/...)
└── demo-auth/        部署期 auth 示例夹具(auth-server.js / login.html,非运行时依赖)
```

> **源码 vs 资产分离**:`skills/builtin/`(713 文件、57M)从 `src/config/` 搬到 `assets/`,因为它们是 `initBuiltinSkills` 通过生成的 `BUILTIN_SKILL_FILES` 映射安装的内置技能**内容**,不是源码。这样 `src/` 保持纯源码、`assets/` 集中运行时资产,职责清晰。

### ConfigManager 关键方法

| 领域 | 方法 | 说明 |
|------|------|------|
| Auth | setApiKey, removeApiKey, listApiKeys | API 密钥管理 |
| Provider | listProviderPrefs, addProviderPref | Provider 偏好配置 |
| Models | listModelPrefs, addModelPref, testModel | 模型偏好(用户选择的模型) |
| Prompts | listPrompts, savePrompt, removePrompt | Prompt CRUD |
| Skills | listSkills, removeSkill, initBuiltinSkills | Skill 管理(内置从 assets/ 安装) |
| Tools | resolveTools, allTools | 工具解析(registeredTools Map) |
| MCP | listMcpServers, addMcpServer, probeMcpServer | MCP 服务管理 |
| Session | resolvePromptSession | 从 Prompt 组装 CreateAgentSessionOptions |

### DaemonManager 单例

[core/src/index.ts:96](packages/core/src/index.ts#L96) 的 `DaemonManager` 是单例聚合根,持有 `ConfigManager` + `ChallengeManager` + `RuntimeManager`,平台各入口共享同一实例。

## 4. @tch/ui-pentest 结构

PhantomWeave 渗透专用 UI,是仓库唯一活跃的 Web UI 包。Bun.serve 后端 + Vite/React 前端。

### Server(BBun.serve)

REST API 路由主要定义在 [packages/ui-pentest/src/server.ts](packages/ui-pentest/src/server.ts),子路由按业务域拆到 [src/server/](packages/ui-pentest/src/server/) 子模块:

```
/api/config/*            配置 CRUD(api-keys/providers/models/skills/prompts/mcp/test-model)
/api/solver/*            solver 编排、会话导出
/api/scanners/*          EASM 扫描器(js/api/miniapp)
/api/enterprise/*        企业 SRC 公司/任务/漏洞
/api/autonomous/*        全自动渗透 worker
/api/challenge/*         赛事 attack-timeline/stats/archive
/api/report/*            reproduce / redteam 报告生成
/api/evasion/*           免杀载荷(7 轴 profile 驱动)
/api/code-audit/*        本地源码包审计(六阶段 agent)
/api/remote/*            分布式 worker 注册/路由
...                      各业务板块详见 docs/
```

server/ 子模块分工:`code-audit.ts`(代码审计路由) / `evasion.ts`(免杀) / `evolve.ts`(自进化) / `vuln-mining.ts`(漏洞挖掘) / `solver-log-export.ts` / `token-usage.ts` / `cache.ts` / `code-audit-ingest.ts`。

### 包内领域目录

```
src/
├── server.ts          主路由(~10k 行,各业务路由入口)
├── server/            子路由拆分(按业务域)
├── server-standalone.ts   ⚠ DEV-ONLY:无 Docker 前端联调入口(见 §8)
├── autonomous/        自主渗透编排(orchestrator + phases/ + reporting/ + curiosity/)
├── autonomous-worker.ts   自主任务 worker 进程
├── enterprise/        企业 SRC 领域(boundary-parser/company-store/enterprise-boundary/boundary-checker)
├── report/            报告生成(reproduce-report + point-verifier + redteam/)
├── easm/              外部攻击面引擎
├── evasion/           免杀载荷生成(7 轴 profile)
├── scanners/          独立扫描器(js/api/miniapp)
├── mcp-servers/       11 个内置 MCP 服务(见下)
├── lib/               工具库(api.ts/ddddocr-solver/ocr-engine/captcha-tool/...)
├── browser/           浏览器自动化(Playwright/CDP/ai-vision/verification)
├── c2/                C2 桥(Cobalt Strike Aggressor 接入)
├── proxy/             代理池
├── remote/            分布式 worker 客户端
├── exploit/           利用原语库(deser-payloads 等)
├── rules/             检测规则(dser-signatures/captcha-rules 等)
├── checkpoints/       检查点持久化
└── components/        React 前端(按业务域分目录,见下)
```

> **命名澄清**:ui-pentest 的 `enterprise/` 与 `@tch/core` 的 `config/` 是不同包的同级目录,曾因 ui-pentest 也叫 `config/`(企业 SRC 三文件)与 core 的 `config/`(ConfigManager)跨包同名造成混淆。第二轮清理已将 ui-pentest 的 `config/` 改名 `enterprise/`,语义直击其服务对象。

### Frontend

- 入口:`index.html` → `main.tsx` → [app.tsx](packages/ui-pentest/src/app.tsx)(路由聚合,26 个 lazy 路由)
- 组件目录按业务域分:`components/{runtime,challenge,easm,enterprise,autonomous,evasion,evolve,code-audit,reports,remote,...}`
- 基础组件:`components/ui/`(CVA + Tailwind)
- API 客户端:`lib/api.ts`(typed fetch 封装)
- 数据获取:`hooks/use-fetch.ts`
- 浏览器自动化、OCR/验证码、隧道、C2 桥等子模块分别在 `browser/`、`lib/{ocr-engine,ddddocr-solver,captcha-tool}.ts`、`../../core/src/tunnel`、`c2/`
- 企业 SRC 领域:`enterprise/`(boundary-parser、company-store、enterprise-boundary、boundary-checker)
- autonomous 报告生成器:`autonomous/reporting/`(CodeAudit HTML 报告,与顶层 `src/report/` 的 SRC 漏洞复现报告区分)

### 内置 MCP 服务(13 个)

[server.ts:9726-9738](packages/ui-pentest/src/server.ts#L9726) 的静态 `BUILTIN_MCP_SERVERS` 列表自动注册,启动时若用户未自定义则按需拉起:

| MCP 服务 | 职责 | 执行方式 |
|----------|------|----------|
| nuclei-scanner | 漏洞扫描 | exec `/opt/nuclei` 二进制 + TS 兜底 |
| ffuf-fuzzer | 目录爆破 | exec 二进制 |
| subfinder-enum | 子域名枚举 | exec 二进制 |
| httpx-prober | HTTP 探活 | 纯 TS |
| dalfox-xss | XSS 扫描 | exec 二进制 |
| katana-spider | 爬虫 | exec 二进制 |
| browser-automation | 浏览器操作 | CDP/Playwright |
| captcha-solver | 验证码求解 | ddddocr sidecar(见 §8) |
| code-audit | 源码审计 | 六阶段 agent |
| vuln-mining | 漏洞挖掘 | 深度参数挖掘 |
| sqlmap-runner | SQL 注入 | exec sqlmap |
| nmap-portscan | 端口扫描 | exec nmap |
| evasion | 免杀载荷 | 7 轴 profile(opt-in,需 `tch.evasion.enabled=true`) |

> 每个 MCP 服务在 [mcp-servers/](packages/ui-pentest/src/mcp-servers/) 下有同名 `.ts`,作为独立 `bun run` 子进程通过 stdio(MCP 协议)通信。`exploit/deser-payloads.ts`(库) + `rules/deser-signatures.ts`(检测) + `mcp-servers/deser-payloads.ts`(MCP 粘合剂)是「库 + 规则 + MCP 包装」三角色模式,deser-payloads TS 是有效适配器但未自动注册为 MCP(WIP/按需)。

## 5. 安全模型(★ 核心)

安全是 BreachWeave 的第一约束,分三层:

```
┌─ 后台 Solver 扩展层(@tch/core/solver/extension/)──────────────┐
│  scope-guard.ts     目标边界硬拦(目标不在授权范围 → block)        │
│  approval-gate.ts   破坏性命令逐工具人工审批闸门                  │
│  account-guard.ts   账户操作红线(passwd/root/chpasswd 等)        │
│  external-impact-redline  外部不可逆影响红线(DROP TABLE/rm -rf) │
│  tool-classify.ts   工具危险等级分类                             │
│  pentest-compaction.ts  渗透上下文压缩 hook                      │
│  rtk-rewrite.ts     工具结果重写                                 │
│  mainDirectActionLimit  主 agent 直跑 bash 硬限(默认 6,超限 block) │
└──────────────────────────────────────────────────────────────┘
                              ↓
┌─ 自主编排安全闸(ui-pentest)─────────────────────────────────┐
│  autonomous/safety-guard.ts  orchestrator 闸门层:scope 判定      │
│                              (target/enterprise 双源,镜像           │
│                               enterprise/boundary-checker 语义)     │
│  autonomous/ → requireBridge: true(默认)                      │
│  无 Docker bridge → 硬失败,不许无容器回退                       │
└──────────────────────────────────────────────────────────────┘
                              ↓
┌─ 前端 SafetyGatekeeper(components/recovery/)────────────────┐
│  危险操作(Webshell/反弹 Shell/数据改写)弹窗人工确认               │
│  不可逆硬拦 + 逐工具审批 → 前后端联调                            │
└──────────────────────────────────────────────────────────────┘
```

关键原则:**执行能力 vs 安全决策完全分离**。C2 桥([scripts/c2/breachweave-bridge.cna](scripts/c2/breachweave-bridge.cna))只提供 beacon 执行能力,不做任何安全决策——所有改目标状态的动经 BreachWeave 侧审批后才下发。MCP 自动注册的 evasion 服务也是 opt-in,默认不拉起。

## 6. 自进化体系(Evolve)

[core/src/evolve/](packages/core/src/evolve/) 是五层闭环,让平台从历史攻击中学习、沉淀可复用资产:

```
Ingest(采集)  →  Distill(蒸馏)  →  Govern(治理)  →  Mount(挂载)  →  Validate(验证反哺)
  sources.ts       distill.ts        govern.ts         mount.ts         validate.ts
  builtin-sources  fitness.ts        (策略过滤)        (装回 config)     (下次任务验证)
  ingest-util                        store.ts
```

- **Ingest**:从 solver 会话、挑战记录、外部源采集原始素材(`RawIngest`)
- **Distill**:LLM 蒸馏为结构化 `CandidateArtifact`(攻击技巧/ payload / 经验)
- **Govern**:治理策略过滤(`GovernPolicy`)——质量、合规、去重
- **Mount**:通过的 artifact 装载回 `~/.tch-agent/config/`(skills/prompts/payloads)供下次任务用
- **Validate**:在下轮任务中验证 artifact 实际效果,反哺 fitness 评分

产线闭环入口:`runEvolveCycle` / `runEvolveCycleFromConfig`(`@tch/core` public 导出);CLI 触发 `scripts/evolve/cycle.ts`。

## 7. 构建流程

```
scripts/build.ts                  ← 主二进制构建
  ├── generateBuiltinAssets()     ← 先跑生成器(见下)
  ├── ensureEmbeddedLinuxSolverBinary()  ← 嵌入 solver 二进制到 runtime/assets/
  └── bun build apps/cli/src/main.ts → bin/tch-agent-linux-x64

scripts/build-ui-pentest-server.ts ← ui-pentest 后端独立二进制 → bin/ui-pentest-server

scripts/generate-builtin-assets.ts ← 资产生成器
  扫描 packages/core/
    src/config/prompts/builtin/   (6 个 .md prompt)
    assets/skills/builtin/        (713 文件,按 shouldIncludeBuiltinSkillFile 过滤)
    src/runtime/assets/           (Dockerfile/proxy-helper.sh)
  → 生成 packages/core/src/config/builtin-assets.generated.ts
    (with { type: "file" } import + BUILTIN_PROMPTS/BUILTIN_SKILL_FILES/RUNTIME_ASSET_FILES 三映射)
  运行时 initBuiltinSkills/initBuiltinPrompts 读映射安装到 ~/.tch-agent/config/,不扫源目录

packages/ui-pentest: build:client  ← Vite 前端构建 → dist/client/
```

> 生成器的 key(用户 config 下的安装路径)相对 `skillsBuiltinDir` 算,与 import 路径相对 `configDir` 的侧解耦——搬迁 assets/ 后两边各自正确,不会错位。

## 8. 运行时模型

### Solver 容器

自主渗透 / 漏洞挖掘 / 代码审计在 Docker 隔离的 Solver 容器内执行,容器内搭载 Kali 工具链 + 平台二进制:

```
宿主机 RuntimeManager
  → ensureSolverBinary() 编译/缓存 tch-agent-linux-x64(~/.tch-agent/runtime/self/)
  → Docker 启动容器(volumes: 二进制 + package.json 只读挂载)
  → 容器内 bun tch-agent-linux-x64 solver rpc (RPC server 常驻)
  → 宿主通过 unix socket / RPC 推送任务、接收事件
```

容器镜由 [core/src/runtime/assets/Dockerfile](packages/core/src/runtime/assets/Dockerfile) 定义;`resolveDockerfilePath` 会把 `RUNTIME_ASSET_FILES` 同步到运行时目录后构建。

### 验证码求解(免费/离线优先)

[lib/ddddocr-solver.ts](packages/ui-pentest/src/lib/ddddocr-solver.ts) 驱动常驻 Python sidecar([scripts/ddddocr-sidecar.py](scripts/ddddocr-sidecar.py)),ONNX 模型只加载一次。降级链:**ddddocr → Tesseract → AI Vision → 人工 CDP 接管**。绝不接付费打码 API。sidecar 不可用本身即「失败」,归人工。

### server-standalone.ts(DEV-ONLY)

[server-standalone.ts](packages/ui-pentest/src/server-standalone.ts) 是「无 Docker 前端联调」入口,`createOrchestrator({requireBridge:false})` 是有意保留的 dev 例外(手动 `bun run` 跑前端调试),**不进 build/部署产物**,与生产「Autonomous 无 bridge → 硬失败」策略不冲突——生产走 server.ts。61 条路由是与真 server 语义不完全一致的 stub,改生产 standalone 须先重做 `runtimeApi` 接口契约(见 [docs/code-audit-report.md](docs/code-audit-report.md) A-01)。

## 9. 配置路径

用户配置存储在 `~/.tch-agent/config/`(由 `process.env.HOME` 决定,与源码目录名无关):

| 路径 | 内容 |
|------|------|
| `api-keys.json` | API 密钥 |
| `provider-prefs.json` | Provider 偏好 |
| `model-prefs.json` | 模型偏好 |
| `models.json` | SDK 模型注册(同步自 model-prefs) |
| `mcp.json` | MCP 服务配置 |
| `prompts/` | Prompt 文件(YAML frontmatter + Markdown) |
| `skills/` | Skill 目录(内置从 assets/skills/builtin 安装) |
| `companies/` | 企业 SRC 公司数据(企业边界/任务/漏洞) |
| `code-audit/` | 代码审计项目/findings/rules |

运行时数据:`~/.tch-agent/runtime/self/`(solver 二进制)、`~/.tch-agent/runtime/sessions/`(会话日志)、Docker 容器临时工作区。

## 10. 数据流

### 流程一:配置 CRUD(UI → 文件系统)

```
用户操作 → React 组件 → api.ts (fetch) → Bun.serve 路由
  → ConfigManager 方法 → 文件系统 (~/.tch-agent/config/)
  → 返回 JSON → React 状态更新 → UI 渲染
```

### 流程二:Prompt → Agent Session

```
PromptFile (YAML+MD)
  → resolvePromptSession(promptId)
    → 解析 model-pref → ModelRegistry.find() → Model<Api>
    → 解析 tools → resolveTools() → ToolDefinition[]
    → 解析 skills → skillsOverride filter
    → DefaultResourceLoader(systemPrompt, promptsOverride, skillsOverride)
    → CreateAgentSessionOptions { model, customTools, resourceLoader, ... }
  → 容器内 solver rpc 执行
```

### 流程三:自主渗透编排

```
用户建任务(target + strategy)→ /api/autonomous/start
  → autonomous-worker.ts 子进程
  → createOrchestrator({requireBridge:true})
  → [scope-guard 目标边界校验] → [approval-gate 危险操作审批]
  → phases/(recon→exploit→verify→report)决策 by DecisionEngine
  → RuntimeBridge → Docker Solver 容器执行
  → event stream → 前端 AutonomousDashboard 实时渲染
  → 完成后 runEvolveCycle 反哺(可选)
```

## 11. 扩展点

| 想扩展 | 去哪 |
|--------|------|
| 新增内置 Skill | `packages/core/assets/skills/builtin/<name>/SKILL.md`,重跑生成器 |
| 新增内置 Prompt | `packages/core/src/config/prompts/builtin/<name>.md`,重跑生成器 |
| 新增 Provider/Model | `packages/core/src/config/providers/` + custom.ts 注册 |
| 新增自定义工具 | `packages/core/src/config/tools/` |
| 新增 MCP 服务 | `packages/ui-pentest/src/mcp-servers/<name>.ts` + 加入 `BUILTIN_MCP_SERVERS` 列表 |
| 新增攻击策略 | `packages/core/src/strategies/` |
| 新增自进化源 | `packages/core/src/evolve/sources.ts` + builtin-sources.ts |
| 新增 UI 业务域 | `packages/ui-pentest/src/components/<domain>/` + app.tsx lazy 路由 |
| 接入新 C2 | `scripts/c2/` Aggressor 桥 + `packages/ui-pentest/src/c2/` 适配 |
| 新增分布式 worker | `packages/ui-pentest/src/remote/` + 中心 `/api/remote/*` |

## 12. 开发约定速查

- 运行时 **Bun**(非 Node);`bun <file>` / `bun test` / `bun build` / `bun install`
- 开发 `bun run dev`(Web HMR,Vite@5173 + native-bun@3002)
- 类型检查 `bun run typecheck`(`bunx tsc --noEmit -p packages/core` + `check:no-directory-imports`)
- 目录导入禁用:写 `from "./dir/index"` 不写 `from "./dir"`(`scripts/check-no-directory-imports.ts` 规则)
- 文件 kebab-case,组件 named export(不用 default),工具用 `export function`,行级 `useState` 无状态库
- SDK 边界外不用 `any`;`import type` 与 `import` 分离;SDK re-export 用 `export type`
- 配置读写用 `Bun.file`/`Bun.write`,JSON 用 `Bun.file().json()`;YAML(prompt frontmatter)用 `yaml` 包

详见 [AGENTS.md](AGENTS.md)。
