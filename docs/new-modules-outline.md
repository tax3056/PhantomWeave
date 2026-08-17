# 三大新板块功能大纲：代码审计 / 漏洞挖掘 / 免杀（红+蓝）

> 版本：v1 草案 · 日期：2026-08-06
> 适用项目：PhantomWeave（tch-agent）多 Agent 架构
> 范围：在现有 Manager/Solver/Observer + 自治流水线 + MCP 工具体系上新增三大板块
> 安全定位：授权渗透 / CTF / 安全研究 双用途工具，全程受 scope-guard 与 SafetyGatekeeper 约束

---

## 0. 设计原则（三大板块共用）

三大板块**不是孤立工具**，而是复用现有架构的"新流水线 + 新工具 + 新技能 + 新 UI 模块"组合：

| 复用层 | 现有资产 | 新板块如何接入 |
|--------|----------|----------------|
| 执行层 | Solver Docker 沙箱、RuntimeBridge、RPC | 代码审计/模糊测试/免杀样本都在 Solver 容器内执行，天然隔离 |
| 调度层 | AutonomousOrchestrator、phaseOrder、priority-queue | 新增 phase（审计/挖掘/免杀循环），挂到现有 orchestrator |
| 工具层 | MCP server 注册机制（`mcp-servers/*.ts`） | 每个 SAST/Fuzz/免杀工具封装成一个 MCP server |
| 知识层 | Skill 体系（`assets/skills/builtin/*`） | 为每个新板块写一个顶层 skill + 专项 skill |
| 安全层 | `security/boundary-checker.ts`、`recovery/SafetyGatekeeper`、`rules/safety-rules.ts` | 免杀板块强约束：必须授权范围 + 人工二次确认 |
| UI 层 | `data/app-nav.ts` + `app.tsx Router()` + `lib/api.ts` + `server.ts` | 每板块新增一个 navGroup 项 + 路由 + API 域 |
| 报告层 | `autonomous/report/templates/*` | 复用 executive-summary / technical-details / remediation 三模板 |

接入点已确认：
- 导航：[packages/ui-pentest/src/data/app-nav.ts](packages/ui-pentest/src/data/app-nav.ts) 的 `navGroups`
- 路由：[packages/ui-pentest/src/app.tsx](packages/ui-pentest/src/app.tsx) 的 `Router()`（hash 路由，lazy import 模式）
- API 客户端：[packages/ui-pentest/src/lib/api.ts](packages/ui-pentest/src/lib/api.ts)（按域聚合的 `export const xxx = {...}` 模式）
- 服务端：[packages/ui-pentest/src/server.ts](packages/ui-pentest/src/server.ts) 的 `routes:` 对象（注意 server.ts 已有 8801 行，建议新板块走独立子文件 + routes 合并，见审计报告 F-07）

---

## 一、代码审计板块（Code Audit）

### 1.1 定位
AI 辅助**白盒**源码安全审计。给定一个代码仓库（本地路径 / git URL / 上传 zip），自动发现安全缺陷并产出可复核的审计报告。与现有黑盒渗透板块互补：黑盒走 EASM/autonomous，白盒走本板块。

### 1.2 工作流（六阶段流水线）

```
ingest → parse(AST) → taint/sink 定位 → LLM 验证 → 去重/分诊 → 报告
```

| 阶段 | 输入 | 动作 | 输出 |
|------|------|------|------|
| ingest | 仓库源 | clone/unzip → 语言识别 → 建立文件索引 | FileIndex |
| parse | FileIndex | 按语言调用 AST 解析（tree-sitter / @babel / ts-morph / javaparser） | AST + 符号表 |
| locate | AST | 规则引擎 + 污点流：source→sanitizer→sink | 候选缺陷列表（带 source 行号证据） |
| verify | 候选列表 | 每个候选交给 LLM Solver：确认是否真可达、是否绕过 sanitizer | confirmed/rejected + 推理链 |
| triage | confirmed | 去重、按 CVSS/CWE 分级、关联 CVE | 结构化 Findings |
| report | Findings | 复用 report templates 生成审计报告 | markdown / PDF |

> 阶段约束：`locate` 阶段**必须**为每个候选标注 `source`（文件:行号），复用 EZMCP 已验证的"反幻觉 source 字段"机制（详见 [ezmcp.md](ezmcp.md) 4.2 管控 #5）。

### 1.3 功能清单

| # | 功能 | 说明 | 参考项目 |
|---|------|------|----------|
| CA-1 | 仓库接入 | 支持 git clone / 本地目录 / zip 上传；自动 `.gitignore`/`node_modules` 过滤 | SonarQube, Semgrep |
| CA-2 | 多语言 AST | PHP/Java/Python/JS-TS/Go/C#/Ruby；tree-sitter 统一 + 各语言专用解析 | tree-sitter, ast-grep |
| CA-3 | 污点流分析 | source(用户输入/反序列化/文件读) → sanitizer → sink(执行/查询/包含) | CodeQL, Psalm, PHPStan taint |
| CA-4 | 规则库 | 内置 OWASP Top10 + SANS 25 + 各语言专项；YAML 声明式规则（复用 EZMCP 的 spec 机制） | Semgrep rules, CodeQL query pack |
| CA-5 | LLM 验证 | 对每个候选调用 Solver 做"可达性 + 绕过"二次确认，降低误报 | vulnhuntr, GPTScan, AIBugHunter |
| CA-6 | 漏洞类覆盖 | SQLi/XSS/SSRF/RCE/LFI/反序列化/路径穿越/硬编码密钥/JWT-OAuth 缺陷/XXE/SSTI/**LLM 提示注入（针对调 LLM 的代码）** | payloads-everything references |
| CA-7 | 凭据/密钥扫描 | AKSK/私钥/Token/连接串泄露；复用已有 `rules/js-sensitive-rules.ts` 思路 | gitleaks, trufflehog |
| CA-8 | 依赖漏洞 | 解析 lockfile → OSV/OSV.dev 查询 → 已知 CVE 列表 | dep-tree, osv-scanner |
| CA-9 | 证据链 | 每条 finding 输出 source 路径+行号+污点路径片段，可点击跳转 | CodeQL flow path |
| CA-10 | 去重/分诊 | 同一 sink 多路径合并；按"可达 vs 不可达/已 sanitize"分诊 | — |
| CA-11 | 报告导出 | markdown / HTML / JSON；复用 `report/templates/*` | — |
| CA-12 | 增量审计 | 记录已审 commit；下次只审计 diff | SonarQube PR review |

### 1.4 工具/Skill/UI 落点

- **新增 MCP servers**（`packages/ui-pentest/src/mcp-servers/`）：
  - `semgrep-runner.ts` — 封装 semgrep（规则扫描 + JSON 输出）
  - `ast-grep-runner.ts` — 封装 ast-grep（结构化搜索）
  - `codeql-runner.ts`（可选）— 封装 CodeQL database 创建 + query
  - `gitleaks-runner.ts` — 密钥扫描
- **新增 Skill**（`packages/core/assets/skills/builtin/`）：
  - `code-audit-workflow/SKILL.md` — 顶层编排（六阶段 + source 字段强制 + 反幻觉）
  - `taint-analysis/` — 污点流专项
  - `php-audit/` `java-audit/` `js-ts-audit/` `python-audit/` — 语言专项
- **新增 UI 模块**：
  - 导航组："代码审计" 下的 `审计项目 / 规则库 / 任务进度 / 审计报告`
  - 路由：`#/code-audit`、`#/code-audit/projects/:id`、`#/code-audit/rules`
  - API 域：`api.codeAudit.{createProject, startScan, getStatus, getFindings, getReport, listRules}`

### 1.5 安全护栏
- 仅审计用户主动提交的仓库，**不产生任何对外网络请求**（区别于黑盒）。
- Solver 容器内审计，源码不落宿主机；任务结束自动销毁（复用 `removeSolverDirs` 机制）。
- LLM 验证阶段的 prompt 禁止"修复"代码，只做判定，避免误改用户源码。

---

## 二、漏洞挖掘板块（Vulnerability Mining）

### 2.1 定位
超越"跑 nuclei"的**主动式漏洞发现**。在黑盒场景下，对侦察阶段产出的资产/接口做深度参数挖掘、状态化 API 模糊、差异分析、JS 端点→Fuzz 联动，发现 nuclei 模板没覆盖的未知漏洞。定位为 autonomous 流水线 `recon → vulnerability` 之间的增强环节。

### 2.2 工作流

```
recon 产出资产 → 端点/参数挖掘 → 模糊策略选择 → 并行 Fuzz → 差异判定 → 候选漏洞 → 验证(并入 exploitation) → 回写 findings
```

### 2.3 功能清单

| # | 功能 | 说明 | 参考 |
|---|------|------|------|
| VM-1 | 隐藏参数挖掘 | 对每个端点用 Arjun/param-miner/wordlist 探测未公开参数 | Arjun, param-miner, x8 |
| VM-2 | API 状态化模糊 | 解析 OpenAPI/Swagger → stateful sequence fuzzing（登录→资源→CRUD） | RESTler, dapuzz, Schemathesis |
| VM-3 | GraphQL 挖掘 | 内省/字段爆破/批量查询/嵌套深度 DoS 检测 | graphw00f, clair, InQL |
| VM-4 | 差异分析 | 对同一请求变体（大小写/编码/null byte/方法切换）比对响应差异，捕捉鉴权/逻辑差异 | dalfox baseline, diff-by-response |
| VM-5 | JS 端点→Fuzz 联动 | 现有 `scanners/js-scanner.ts` 提取的端点 + `rules/js-sensitive-rules.ts` 命中的敏感参数 → 自动构造 Fuzz 任务 | LinkFinder, getJS |
| VM-6 | IDOR/越权挖掘 | 对用户对象 ID 参数做 ffuf 枚举 + 横向/纵向越权比对 | ffuf, Autorize |
| VM-7 | 注入点专项 Fuzz | 复用现有 `pentest-fuzz-skill` 的 sqli/xss/ssrf/ssti/rce/xxe/lfi 字典，但由本模块统一调度 | pentest-fuzz-skill |
| VM-8 | 并行挖掘编排 | 一个目标可起 N 个 Solver 并行挖不同端点组，priority-queue 调度，去重(`solver-dedup.ts`) | 现有 MultiTenantOrchestrator |
| VM-9 | 自适应策略 | 按 recon 指纹（API/GraphQL/静态/SPA）选不同挖掘策略集；复用 `decision/heuristics.ts` | 现有 heuristics |
| VM-10 | WAF 自适应 | 挖掘过程触发 WAF/限流时，复用 `self-healing/bypass.ts` 自动编码/降速/换 UA | 现有 BypassEngine |
| VM-11 | 候选→验证移交 | 挖到的候选自动写回 `findings` 并触发 `exploitation` 阶段 或 `exploit/router.ts` 分类 | 现有 ExploitRouter |
| VM-12 | 挖掘知识沉淀 | 成功的挖掘链写入 `knowledge/chains`，供后续复用 | 现有 knowledge-chains |

### 2.4 工具/Skill/UI 落点

- **新增 MCP servers**：
  - `arjun-param-miner.ts`
  - `restler-fuzzer.ts`（或 `schemathesis-runner.ts`）
  - `graphql-prober.ts`
- **新增 Skill**：
  - `vuln-mining-workflow/SKILL.md` — 顶层编排（端点分组 → 策略选择 → 并行 → 去重 → 移交）
  - `api-fuzzing/`、`parameter-mining/`、`idor-hunting/`
- **orchestrator 改动**：在 `phaseOrder` 中 `vulnerability` 之前插入 `deep-mining` phase（或作为 vulnerability 的子阶段），复用 `validatePhaseResults` 避免 stub 推进（见审计报告 F-04）。
- **UI 模块**：导航组"漏洞挖掘" → `挖掘项目 / 策略库 / 进行中任务 / 候选漏洞池`；路由 `#/vuln-mining`。

### 2.5 安全护栏
- 强制受 `enterprise-boundary.ts` scope 约束，不在授权域名外的端点挖掘。
- 速率受 `proxy/pool-manager.ts` + WAF 自适应双重约束，避免 DoS。
- `safety-rules.ts` 对破坏性 Fuzz payload（如删数据库类）拦截，需 SafetyGatekeeper 二次确认。

---

## 三、免杀板块（AV/EDR Evasion · 红队+蓝队双向）

### 3.1 定位
**授权红队/CTF/安全研究**用的载荷生成与检测能力评估双轴工具。红线：不内置武器化分发/批量投递/免杀对抗真实在用 EDR 的"破防"能力；定位为"研究 + 评估闭环"。

红队轴：在授权范围内生成经过编码/混淆的载荷样本，用于检验蓝队检测覆盖。
蓝队轴：把红队生成的样本投入受控检测沙箱，评估检出率，反哺检测规则。
两轴闭环：红生成 → 蓝检测 → 红改进 → 蓝再测 → 收敛报告。

### 3.2 红队轴功能（载荷生成研究）

| # | 功能 | 说明 | 参考 |
|---|------|------|------|
| EV-R1 | Shellcode 编码器 | XOR/AES/Base64 链式编码、分段编码、可配置 decoder stub | Veil, Shellcode-Encoder |
| EV-R2 | PE→Shellcode 转换 | sRDI 风格 PE 反射加载样本 | sRDI, Donut |
| EV-R3 | 注入技术目录 | 注入技术知识库（注入/Process Hollowing/线程劫持等），生成对照样本，标注 MITRE T-id | Malware Tech, MITRE ATT&CK |
| EV-R4 | AMSI/ETW 研究样本 | 生成用于检测 AMSI/ETW patch/bypass 行为的对照脚本（仅研究/检测用） | AMSITool, AmsiBypasses 研究 |
| EV-R5 | 签名规避研究 | 对给定载荷做格式/特征变换（分段/拆分/层叠编码），产出变换前后对照，供蓝队评估 | ScareCrow, Freeze |
| EV-R6 | 生成配置 | 语言（C/C++/C#/ASM/Nim/Rust）、架构、编码层数、注入模式、输出格式（raw/exe/dll/shellcode） | — |
| EV-R7 | 生成记录审计 | 每次生成落库：操作者、授权范围、技术、时间、样本哈希；`safety-audit.ts` 强制 | 现有 safety-audit |

### 3.3 蓝队轴功能（检测评估）

| # | 功能 | 说明 | 参考 |
|---|------|------|------|
| EV-B1 | 检测沙箱 | 独立 Docker 容器内置 Windows Defender（或受控 EDR agent）、yara 引擎；样本投递后回采检测结果 | capa, yara, DefenderCheck |
| EV-B2 | 检出率评估 | 批量投递样本 → 统计检出/漏报，按技术维度交叉统计 | AV-Test 风格 |
| EV-B3 | YARA 规则管理 | 规则 CRUD、版本、命中测试、覆盖度统计 | yara, Loki |
| EV-B4 | 检测规则↔技术矩阵 | ATT&CK 技术维度 × 检测规则覆盖矩阵，可视化漏覆盖 | ATT&CK Navigator |
| EV-B5 | 对抗报告 | 红队每项技术 → 蓝队检出率 → 改进建议（加固检测 or 改进载荷） | — |
| EV-B6 | 沙箱安全隔离 | 沙箱容器无外网、任务结束销毁、样本不外泄；复用 Runtime 沙箱销毁 | 现有 runtime |

### 3.4 闭环编排

```
红队：选技术 T + 配置 → 生成样本 S(T)
   ↓
蓝队：S(T) 投入沙箱 → 检出率 D(T)
   ↓
若 D(T)=高（蓝已覆盖）→ 红选更难变体 T' → 重测
若 D(T)=低（蓝漏检） → 蓝侧写 YARA 规则覆盖 → 重测验证
   ↓ 收敛阈值后
产出对抗报告：每项技术的最终检出率 + 检测规则 + 载荷样本（仅授权内留存）
```

### 3.5 工具/Skill/UI 落点

- **新增 MCP servers**：
  - `shellcode-encoder.ts`（红）
  - `payload-generator.ts`（红，封装 Donut/sRDI/Veil 风格能力，按配置生成）
  - `detection-sandbox.ts`（蓝，投递+回采）
  - `yara-engine.ts`（蓝，规则匹配）
- **新增 Skill**：
  - `evasion-workflow/SKILL.md` — 双轴闭环编排 + 强制授权判定
  - `shellcode-encoding/`、`injection-techniques/`、`yara-detection/`
- **UI 模块**：导航组"免杀研究" → 两子页：
  - 红队：`#/evasion/red`（载荷生成、生成记录、技术目录）
  - 蓝队：`#/evasion/blue`（沙箱、检出率矩阵、YARA 规则库）
  - 总览：`#/evasion`（对抗报告、收敛进度）

### 3.6 安全护栏（最严，逐条硬约束）
1. **授权范围强制**：所有红队生成操作必须绑定一个 `enterprise-boundary` 授权记录或一个 CTF challengeId；无授权直接拒绝（复用 `boundary-checker.ts`）。
2. **人工二次确认**：红队每次生成走现有 `SafetyGatekeeper` 强制确认对话框，记录操作者与用途。
3. **全程审计**：生成/投递/删除均写 `safety-audit.ts` 审计日志，可追溯。
4. **沙箱隔离**：蓝队检测在无外网独立容器；红队生成产物默认只在任务期内留存，到期自动销毁。
5. **禁止能力**：不实现"批量投递到真实目标""自动横向投递""对抗指定在用 EDR 的破防优化"；定位研究/评估，非武器化。
6. **提示词约束**：evasion skill 的 systemPrompt 显式声明"仅用于授权红队/CTF/检测评估，禁止用于未授权目标"，与 EZMCP AGENTS.md 角色固化一致。

---

## 四、实施优先级建议

| 阶段 | 板块 | 首批落地 | 预计改动面 |
|------|------|----------|------------|
| P1 | 漏洞挖掘 | VM-1/VM-5/VM-7/VM-11：参数挖掘 + JS联动 + 专项 Fuzz + 候选回写 | 中（主要挂接现有 recon/findings） |
| P2 | 代码审计 | CA-1/CA-2/CA-3/CA-5/CA-6/CA-11：接入+ASt+污点+LLM验证+基础类+报告 | 大（AST 解析是新依赖） |
| P3 | 免杀蓝队 | EV-B1/B2/B3：沙箱+检出率+YARA | 中（蓝队风险低，先落地） |
| P4 | 免杀红队 | EV-R1/R2/R6/R7：编码器+PE→sc+配置+审计 | 中（叠加在蓝队沙箱上闭环） |

> 建议顺序：漏洞挖掘（与现有黑盒流水线衔接最紧、依赖最少）→ 代码审计（白盒新管线）→ 免杀蓝队（风险低且为红队闭环铺路）→ 免杀红队（最敏感，护栏成熟后再开）。

---

## 五、已决事项（2026-08-07 更新，原"待确认"已收口）

1. ✅ 三板块**都走独立 Solver Prompt**，已新增到 `config/prompts/builtin/`：`code-audit.md` / `vuln-mining.md` / `evasion.md`（evasion 设 `disabled:true`）。每个 prompt 各自绑定对应 MCP server + 顶层 workflow skill，不再复用 `autonomous-pentest`。
2. ✅ 注入技术目录**仅内置静态目录**，不对接 MITRE ATT&CK 外网 API（避免免杀板块产生对外网络请求，与"研究/评估、无外网"定位一致）。
3. ⏳ 代码审计 AST 依赖（tree-sitter + 各语言原生解析器）**待定**——属 P1 纵深，需评估镜像体积后再引入；当前 P0 用 `code-audit` MCP 的正则规则级扫描顶位。

## 六、P0 落地清单（2026-08-07 已实施）

| 项 | 状态 | 文件 |
|----|------|------|
| 三大板块顶层 workflow skill | 已有（v1.0） | `packages/core/assets/skills/builtin/{code-audit,vuln-mining,evasion}-workflow/SKILL.md` |
| 三大板块顶层 MCP server | 已有（v1.0） | `mcp-servers/{code-audit,vuln-mining,evasion}.ts` |
| 三板块 UI 四层（nav/route/api/server） | 已有（v1.0） | app-nav / app.tsx / lib/api.ts / server.ts + server/{code-audit,vuln-mining,evasion}.ts |
| 三大板块 Solver Prompt | ✅ P0 新增 | `prompts/builtin/{code-audit,vuln-mining,evasion}.md` |
| generated 资产登记 | ✅ P0 regen | `builtin-assets.generated.ts`（3 prompt + 2 改名 skill） |
| skill 名字漂移修正 | ✅ P0 | `payloads-everything→payloads-all-the-things`、`fuzz-dicts-skills→fuzz-dicts-navigator` |
| 免杀 opt-in 全局开关 | ✅ P0 | `HostEvasionSettings.enabled`（默认 false）+ server.ts 服务端闸 + evasion prompt `disabled:true` |

P1 纵深（9 sub-skill + 12 细分 MCP server + tree-sitter AST）按本文 §四 P1→P4 顺序后续推进。
