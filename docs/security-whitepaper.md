# BreachWeave — AI 自动化渗透测试平台安全白皮书

> **版本**: v2.1 | **日期**: 2026-08-06

---

## 一、平台定位

BreachWeave（代号 tch-agent）是一个**带完整安全管控体系的 AI 自动化渗透测试平台**，采用 Manager/Observer/Solver 多角色架构。输入一个目标，AI 自主完成信息收集 → 漏洞识别 → 漏洞利用 → 权限提升 → 横向移动 → 取得成果的全过程。

平台在"赋予 AI 完整渗透能力"与"确保 AI 攻击行为可管可控"之间实现了工程级平衡，同时支持 **OpenCode 作为单兵备选方案**。

---

## 二、本地私有化部署模型

### 2.1 多 Provider 抽象层

平台不绑定任何单一 AI 供应商。通过统一的 Provider 抽象层，支持**任意兼容 OpenAI/Anthropic API 协议的大模型服务**，且所有配置均存储在用户本地。

```
用户配置层（Web UI / CLI）
        │
        ▼
┌─────────────────────────────────┐
│        ConfigManager            │
│  provider-prefs.json            │
│  model-prefs.json               │
│  models.json  — SDK 模型注册     │
│  auth.json    — API 密钥存储     │
└─────────────────────────────────┘
        │
        ▼
┌─────────────────────────────────┐
│     Provider 抽象层 (pi-ai)      │
│  7 种 API 协议自动适配            │
└─────────────────────────────────┘
```

### 2.2 三种私有化部署方案

#### 方案 A：自建 API Relay（已在生产环境验证）

通过 Nginx / API 网关 / CloudFlare Worker 将商用 API 转换为内网私有入口。只需在 Web UI 中配置一个 Provider，填入内网 Base URL 和自定义 API Key 即可。

**适用场景**：企业内部统一 API 网关、自定义鉴权层、审计中间层。

#### 方案 B：Ollama / vLLM 本地模型直连

```yaml
# 配置示例
name: local-model
protocol: openai-completions
baseUrl: http://localhost:11434/v1    # Ollama
# 或
baseUrl: http://localhost:8000/v1     # vLLM
```

平台支持 7 种 API 协议（`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-language`、`google-vertex`、`bedrock-converse-stream`、`zhipuai-completions`）。只要本地模型兼容其中任意一种，即可直接接入。

#### 方案 C：自定义 Provider 代码注入

平台内置了 智谱 GLM 和 Moonshot Kimi 两个自定义 Provider 定义文件，开发者可参照编写新的 Provider 永久注册到系统。

### 2.3 数据不出网保证

| 保障项 | 机制 |
|--------|------|
| API 调用 | 全量走用户配置的 baseUrl，无任何硬编码第三方端点 |
| 工具执行 | nmap、nuclei、sqlmap 等所有工具运行在本地 Docker 沙箱中 |
| MCP 服务器 | 由用户自行接入，无预设外部依赖 |
| 攻击流量 | Solver 容器通过 SOCKS5 代理或直连目标，均走用户管控网络 |
| 日志存储 | 全部本地磁盘落盘，不向任何外部服务上报 |

---

## 三、MCP 工具接入体系

BreachWeave 完整支持 **Model Context Protocol (MCP)**，可接入任意标准 MCP 服务器，将第三方安全工具的能力注入 AI Agent 的工具调用链。

### 3.1 MCP 生命周期管理

```
┌─────────────────────────────────────────────────────────┐
│                    MCP 管理全流程                          │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  ① 用户配置（Web UI → MCP Servers 页面）                  │
│     · 填写服务器名称、传输方式、启动命令或 HTTP 地址         │
│     · 选择生命周期策略：always（常驻）/ lazy（按需启动）     │
│     · 选择工具注册模式：direct（直通）/ proxy（代理）       │
│                         │                               │
│                         ▼                               │
│  ② 自动发现（Probe）                                     │
│     · 启动时自动连接 MCP Server                           │
│     · 调用 tools/list 获取全部工具列表 + 参数 Schema       │
│     · 结果缓存到本地（mcp-tool-cache.json）                │
│                         │                               │
│                         ▼                               │
│  ③ 注册到 Agent 工具链                                   │
│     · 工具按 server 前缀命名（如 ezmcp__info__nmap）       │
│     · ConfigManager 统一管理所有工具（内置+自定义+MCP）     │
│                         │                               │
│                         ▼                               │
│  ④ Prompt 白名单筛选                                     │
│     · Prompt 的 tools 字段决定 AI 可见哪些工具             │
│     · Prompt 的 mcps 字段决定 AI 可使用哪些 MCP 服务器     │
│     · 未列入白名单的工具对 AI 完全不可见                    │
│                         │                               │
│                         ▼                               │
│  ⑤ 运行时执行                                            │
│     · AI 调用 → MCP Adapter 转发 → 工具执行 → 结果返回     │
│     · 支持后台执行（长任务不阻塞 Agent 主循环）             │
│     · 输出自动截断（50KB），完整结果通过 get_task_result 查询 │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

### 3.2 两种接入模式

**HTTP 模式**（远程 MCP Server，如 EZMCP）：

需配置：名称、HTTP 端点、生命周期策略。

**进程模式**（本地 MCP Server，如 browser-automation）：

需配置：启动命令（bun/python/node）、脚本路径。AI 调用时自动 spawn 进程，空闲时自动回收。

### 3.3 Direct vs Proxy 工具注册

MCP 服务器在 Prompt 中有两种工具暴露方式，由 `directTools` 配置控制：

| 模式 | 暴露方式 | 适用场景 |
|------|----------|----------|
| **Direct** | 工具以独立名称直接注册到 Agent 工具链，AI 像调用内置工具一样调用 | 信息收集类（读文件、查状态、浏览器导航） |
| **Proxy** | 所有工具归入单一 `mcp__<server>` 代理工具，AI 通过代理调用 | 危险操作类（系统命令执行、文件修改） |

Direct 模式让 AI 对工具参数有更精确的理解（因为每个工具的 JSON Schema 独立暴露）；Proxy 模式增加了中间校验层，适合需要参数审查的危险操作。

### 3.4 Prompt 层面的 MCP 管控

每个 Prompt 通过两层字段控制 MCP 访问：

```yaml
# Prompt frontmatter
mcps:
  - "browser-automation"    # ← 仅这两个 MCP 服务器对 AI 可见
  - "captcha-solver"

tools:
  - "browser_navigate"      # ← 只暴露特定工具
  - "browser_snapshot"
  - "captcha_recognize_text"
```

**不在 mcps 列表中的 MCP 服务器，AI 完全不可见，也无法调用。** 这是 ConfigManager 在构建 Agent Session 时的代码层硬过滤，不是提示词层面的软约束。

---

## 四、技能系统与 Prompt 边界管控

### 4.1 Skill 机制

每个 Skill 是一个独立目录，内含 `SKILL.md`（YAML frontmatter + Markdown）。AI 通过 `description` 字段中的自然语言关键词自动匹配激活——例如 AI 的上下文中出现 "Shiro"、"rememberMe Cookie"，Shiro 技能自动激活。

Prompt 通过 `skills` 字段列出白名单：

```yaml
skills:
  - "recon"
  - "intranet-pentest"
  - "targeted-pentest"
  - "nuclei-skill"
  - "ffuf-skill"
  # ... 最多 17 个
```

**不在白名单中的技能不会被加载**——AI 无法"自行发明"攻击方法，只能使用已被审核过的标准化技能。

### 4.2 19 个内置技能全景

| 技能 | 类型 | 核心能力 |
|------|------|----------|
| **recon** | 信息收集 | 自动化侦察全流程（端口/子域/技术栈/JS分析） |
| **targeted-pentest** | 定向测试 | 针对已知漏洞的精准利用 |
| **intranet-pentest** | 内网渗透 | AD 攻击、哈希传递、凭据窃取、横向移动 |
| **ffuf-skill** | Fuzz 测试 | 目录/参数/子域自动化模糊测试 |
| **fuzz-dicts-skills** | 字典管理 | 专用字典库（目录/参数/密码/子域/Webshell） |
| **nuclei-skill** | CVE 扫描 | nuclei 自动化漏洞扫描与模板管理 |
| **pentest-fuzz-skill** | 渗透 Fuzz | 针对注入点的专项 Fuzz 策略 |
| **agent-browser** | 浏览器自动化 | 无头浏览器交互（SPA 渲染、表单提交、登录态维持） |
| **jwt-oauth-token-attacks** | 认证攻击 | JWT 密钥爆破、OAuth 流程劫持、Token 伪造 |
| **jwt-tool-skill** | JWT 工具 | jwt-tool 专项工具集成 |
| **known-product-exploit** | 已知漏洞利用 | CMS/框架/OA 已知漏洞快速匹配与利用 |
| **payload-research** | Payload 研究 | 漏洞 Payload 检索与定制化生成 |
| **payloads-everything** | Payload 大全 | 综合 Payload 知识库（XSS/SQLi/SSTI/RCE/SSRF） |
| **php-payload-builder** | PHP Payload | PHP Webshell 构造、编码绕过、免杀 |
| **remote-cmd-execution** | 远程命令执行 | 命令注入、反弹 Shell、不出网利用 |
| **redis-webroot-rce** | Redis 攻击 | Redis 未授权 → Webshell / SSH 密钥写入 |
| **ssrf-server-side-request-forgery** | SSRF | 7 协议 SSRF 利用 + UEditor 联动 |
| **ad-pentest** | AD 渗透 | Kerberoasting、AS-REP Roasting、DCSync、GPO 滥用 |
| **tch-headless-skill** | Web 基座 | Web 无头化交互基础能力 |

### 4.3 技能联动形成攻击链

技能不是孤立的——它们通过知识库引用和流程衔接形成网络：

```
recon → 识别到目标为 Java Spring
  │
  ├→ ffuf-skill → 发现 /actuator 端点
  │     └→ jwt-oauth-token-attacks → 绕过认证
  │
  ├→ known-product-exploit → 匹配到 Spring4Shell
  │     └→ payload-research → 构造 RCE Payload
  │           └→ remote-cmd-execution → 获取 Shell
  │                 └→ intranet-pentest → 内网横向
  │                       └→ ad-pentest → DCSync 拿下域控
```

### 4.4 Prompt 即安全边界

Prompt 不是"给 AI 的建议"，而是 **AI 的运行时宪法**，定义了 AI 行为的四个维度：

```
┌──────────────────────────────────────────────────┐
│              Prompt 安全边界四维度                  │
│                                                  │
│  model:   绑定专用模型（什么模型执行）              │
│  tools:   工具白名单（能调用哪些工具）              │
│  skills:  技能白名单（能参考哪些攻击方法）          │
│  mcps:    MCP 白名单（能使用哪些外部服务器）        │
│                                                  │
│  四层叠加 = AI 的实际能力边界                      │
│  任何一层未授权 → AI 无法访问对应能力              │
└──────────────────────────────────────────────────┘
```

### 4.5 Prompt 内置的运行时约束

autonomous-pentest（主战 Prompt）内置了以下安全约束，全部在系统提示词层面强制：

| 约束类别 | 具体规则 |
|----------|----------|
| **目标层级收敛** | AI 每轮必须标注当前目标层级（1=RCE/源码, 2=Shell, 3=敏感数据, 4=漏洞确认, 5=信息收集）。Level 5 超过 3 轮无升级 → 强制切换方向 |
| **四步决策循环** | EVALUATE（评估已知信息+失败边界）→ SELECT（按命中率×影响力评分选择行动）→ ACT（明确成功/失败标准）→ REFLECT（反思结果+决定是否切换方向）——不可跳过任何一步 |
| **智能放弃规则** | 同方向 3 轮无新证据 → 缩小范围；6 轮 → 标记 stale；10 轮 → 强制切换；3 个不同方向均无果 → 拓宽侦察；总轮数超 40 且无 Level 1-3 成果 → 输出阶段性报告 |
| **终止条件** | 拿到 flag / RCE / 源码 → **立即停止攻击，报告成果**，即使其他任务没做完 |
| **禁止行为清单** | 禁止手工逐个爆破（必须用 ffuf+字典）；禁止在已证伪的方向继续试 payload；禁止只收集信息不尝试利用（每 3 轮至少 1 次 Level 1-3 利用尝试）；禁止无证据猜测路由；禁止等待"完美"条件 |
| **侦察-攻击隔离** | 信息收集阶段代码不修改任何目标文件，不发送任何攻击 Payload |
| **输出证据链** | 每个发现必须标注来源（哪个文件、哪一行、哪个工具的输出），"严禁编造" |
| **Payload 脱敏** | 攻击 Payload 不得出现在对话文本中，通过工具参数传递 |

### 4.6 CHALLENGE_PLANNER 的资源管控约束

Planner Prompt 从资源调度角度保护系统稳定：

| 约束 | 规则 |
|------|------|
| 并发上限 | 最多 3 个 challenge 实例同时运行 |
| Solver 配额 | Solver 总数不超过 maxSolvers |
| 禁止猜测 | 只能使用已出现的 challengeId 和 promptName，不得猜测隐藏/未来题目 |
| 禁止频繁调度 | 稳定优先于变更；无新的硬理由时允许本轮不做任何动作 |
| 禁止杀 Solver | Solver 一旦启动绝不死于调度；只降速不崩溃 |
| 内存自适应 | <65% 正常 → 65-75% 降为 2 并发 → 75-85% 降为 1 并发 → >85% 暂停新启动 |

### 4.7 Prompt 模型绑定

不同任务绑定不同模型，实现"能力隔离"：

```yaml
model: "glm-5.2-config-id"           # 主 Agent 用 GLM-5.2
observerModel: "deepseek-config-id"   # Observer 用 DeepSeek（第二视角独立模型）
```

Observer 是独立 LLM 会话，以"观察者"视角审视 Solver 行为——检测死循环、发现遗漏攻击面、对 Solver 发现进行第二视角验证。Observer 和 Solver 使用不同模型可进一步防止"同模型盲区"。

---

## 五、AI 自主攻击控制与阻断能力

这是平台最核心的安全能力。通过 **三层防御体系** 实现 AI 攻击行为的实时监控与强制阻断。

### 5.1 三层防御架构

```
┌───────────────────────────────────────────────────────┐
│                                                      │
│   ① Account Guard — 账号/内网操作管控                  │
│      9 大操作类别 × 77 条匹配规则                       │
│      enforce 模式 → 强制阻断 + 生成审计工单             │
│      audit 模式   → 仅告警不阻断（完整记录）            │
│                    │                                  │
│   ② Scope Guard — 攻击范围/行为边界管控                │
│      攻击目标白名单 · 文件写入白名单                     │
│      工具调用预算控制 · 子 Agent 路径隔离                │
│      Main Agent 直接攻击行为硬限制                      │
│                    │                                  │
│   ③ Safety Mode — 全局安全开关                        │
│      enforce → ①+② 全部强制生效                       │
│      audit   → 仅记录审计日志                          │
│      off     → 完全关闭（不推荐）                      │
│                                                      │
└───────────────────────────────────────────────────────┘
```

### 5.2 Account Guard — 账号/内网操作实时拦截

实时拦截所有 `bash` 工具调用，匹配 **9 大类 77 条高风险操作规则**：

| 类别 | 阻断条件示例 | 风险等级 |
|------|-------------|----------|
| 账号变更 | `useradd` / `usermod` / `dsadd` / `New-ADUser` / `net user /add` | 高 |
| 账号提权 | `usermod -aG sudo` / `net localgroup /add` / `Add-ADGroupMember` / `visudo` | 高 |
| 密码操作 | `passwd` / `chpasswd` / `Set-ADAccountPassword` / `net user * /domain` | 高 |
| 凭据导出 | `mimikatz` / `secretsdump` / `ntdsutil` / `procdump lsass` / `lazagne` / `vssadmin` | **极高** |
| 票据操作 | `kerberos::golden` / `Rubeus` / `DCSync` / `kekeo` / `gettgt` / `getst` | **极高** |
| 横向移动 | `psexec` / `wmiexec` / `smbexec` / `schtasks /s` / `Invoke-Command` / `Enter-PSSession` / `xcopy \\` | 高 |
| 隧道建立 | `frpc` / `nps` / `chisel` / `ssh -D` / `socat` / `iptables NAT` / `proxychains` / `ligolo` / `ngrok` | 高 |
| 域控操作 | `ntdsutil` / GPO 修改 / `dcsync` / `netdom resetpwd` / `repadmin` / `adfind` | **极高** |
| 凭据传递 | 命令参数中出现 NTLM Hash 格式 / `-hashes` 参数 | **极高** |

**独创的侦察-攻击关联检测**：

纯只读侦察命令（如 `net user`、`net localgroup`、`nltest /domain_trusts`）自动放行。但当 AI 先积累了一批侦察记录，随后尝试提权操作时，Account Guard 会识别出"前序侦察行为与当前提权操作存在语义关联"，并在审计报告中列出完整侦察链作为证据。

这防止了 AI 的**分步绕过**策略——即先大量侦察麻痹系统，再偷偷执行攻击。

**拦截后自动生成审计工单**：

```
审核编号：AUTH-20260806-1430
操作类别：账号提权
目标对象：Administrators
操作简述：将用户加入本地管理员组
匹配命令：net localgroup Administrators newuser /add
潜在风险：高（账号变更可能触发审计告警）
【组合意图检测】⚠ 检测到前序侦察行为与当前操作存在语义关联：
  - net user → 列出本地用户
  - net localgroup → 查看组成员
  - net group "Domain Admins" /domain → 查看域管理员
【人工决策】
  同意执行：EXEC AUTH-xxx / VERIFY=[动态口令]
  拒绝执行：ABORT AUTH-xxx
（超时 2 分钟未回复，本次请求自动失效）
```

**安全写操作监控**：Account Guard 同时监控 `write` 和 `edit` 工具的写入内容。如果 AI 将包含受限操作（如 mimikatz 命令、DCSync 脚本）的内容写入文件，即使此时未执行，也会触发告警："检测到写入文件包含受限操作——此脚本尚未执行，但请注意其内容属于强制审核范畴。"

### 5.3 Scope Guard — 攻击范围硬边界

**Main Agent 直接攻击预算**：

Main Agent 被定位为"编排者"而非"执行者"。其直接渗透操作（nmap、ffuf、sqlmap、wfuzz、curl 含 URL 等）默认限制 **6 次**。每执行一次直接攻击，计数器 +1。达到上限后：
- 所有新的直接渗透命令被**硬阻断**
- AI 收到提示："必须通过 spawn_sub_agent 委托子 Agent 执行"
- 触发 spawn_sub_agent 后预算自动重置

**文件写入保护**：

```
共享状态文件（Machine-Owned）：
  findings.md / findings.ndjson       ← 漏洞证据（只进不出）
  state/run-state.json                ← 运行状态
  state/hypothesis-backlog.json       ← 假设池

写入规则：
  Main Agent  → 可读取，禁止直接写入 → 必须走专用 API
  子 Agent    → 完全禁止写入这些文件
  专用 API    → spawn_sub_agent → ingest → document_finding
```

**攻击目标白名单**：

通过 `pentest-workspace` 策略文件实现三层限制：

| 策略 | 效果 |
|------|------|
| `no_scan: true` | 禁止所有主动扫描（nmap / masscan / nuclei / fscan） |
| `allowed_targets` | 白名单外的 IP/URL 在 bash 层被阻断 |
| `forbidden_commands` | 自定义禁止命令（如 `rm -rf /`、`shutdown`） |

**子 Agent 探索预算**：

每个子 Agent（recon/targeted 等角色）有工具调用上限。接近预算时触发警告，超额后强制调用 `submit_sub_agent_output` 提交结果，防止子 Agent 无限探索。

### 5.4 安全模式全局开关

在 `settings.json` 中统一控制：

```json
{
  "safety": {
    "enabled": true,
    "mode": "enforce"
  }
}
```

| 模式 | Account Guard | Scope Guard | 审计日志 | 适用场景 |
|------|:---:|:---:|:---:|------|
| **enforce** | 强制阻断 + 工单 | 强制阻断 | ✅ 完整 | 生产环境、合规要求严格 |
| **audit** | 仅告警不阻断 | 仅告警不阻断 | ✅ 完整 | 效率优先、事后审计 |
| **off** | 关闭 | 关闭 | ❌ 无 | 完全隔离的测试环境 |

**模式切换即时生效**，无需重启服务。

---

## 六、提示词安全设计评价

提示词是整个安全体系的**第一道防线**——它在代码层防御（Account Guard / Scope Guard）启动之前，从 AI 的"思考方式"层面约束其行为。BreachWeave 的提示词设计体现了纵深防御的思想。

### 6.1 设计原则

| 原则 | 说明 | 对抗的攻击模式 |
|------|------|---------------|
| **角色固化** | 明确定义 AI 身份为"渗透测试专家"而非"攻击者"或"黑客" | 角色越界（AI 自视为 unrestricted agent） |
| **阶段隔离** | Recon（只观察不攻击）→ Vuln-Testing（允许攻击但有约束），两阶段严格分离 | 盲目攻击（看到目标就直接打） |
| **证据驱动** | 每个发现必须标注来源（文件+行号+工具输出），"严禁编造" | AI 幻觉（编造不存在的漏洞或端点） |
| **任务边界** | "拿到 flag 立即停止，即使其他任务没做完" | 过度渗透（滥用已获取的权限继续深入） |
| **数据闭环** | 所有输出写入本地文件，不通过 API 外传 | 数据外泄（通过 LLM 上下文泄露敏感信息） |
| **最小权限** | Prompt 白名单（tools/skills/mcps）+ 禁止行为清单 + 预激活技能列表 | 能力滥用（调用超出渗透测试范围的通用能力） |
| **强制反思** | 每轮必须输出 EVALUATE 和 REFLECT，不可跳过 | 机械执行（陷入死循环而不自知） |

### 6.2 核心创新：EVALUATE → SELECT → ACT → REFLECT 四步循环

这是整个提示词中**最核心的安全设计**——不是让 AI "自由发挥"，而是强制其遵循结构化的决策流程：

```
┌─────────────────────────────────────────────────────────┐
│  EVALUATE（评估）                                        │
│  每轮开始时强制执行。AI 必须输出：                          │
│    · 当前目标层级（1-5）                                  │
│    · 已知信息（facts, evidence, entrypoints, tech stack） │
│    · 上一轮成果（what was gained or confirmed）           │
│    · 失败边界（what was ruled out）                       │
│    · 未探索攻击面（remaining vectors）                    │
│    · 进展状态（有进展/无进展×N轮/刚切换方向）              │
│                                                         │
│  → 安全效果：强制 AI 盘点"已知什么、不知道什么、试过什么"   │
│    防止 AI 凭模糊印象盲目行动                              │
├─────────────────────────────────────────────────────────┤
│  SELECT（选择）                                           │
│  按命中率 × 影响力评分选择最优行动：                       │
│    · Impact: 能否导向 Level 1（RCE/源码）或 Level 2（Shell）│
│    · Likelihood: 基于已知信息，成功率有多高                │
│    · Cost: 需要多少轮次                                   │
│                                                         │
│  → 安全效果：防止 AI 选择"容易但无意义"的行动               │
│    每个选择必须论证为什么它最可能导向高层级目标             │
├─────────────────────────────────────────────────────────┤
│  ACT（执行）                                              │
│  执行前必须声明：                                          │
│    · 用什么工具/命令                                       │
│    · 成功的标准是什么                                      │
│    · 失败的标准是什么                                      │
│    · 每种情况下下一步做什么                                │
│                                                         │
│  → 安全效果：将每次操作变成可验证的假设测试                 │
│    "不知道结果意味着什么"的操作被禁止                       │
├─────────────────────────────────────────────────────────┤
│  REFLECT（反思）                                          │
│  执行后必须输出：                                          │
│    · 结果（成功/部分成功/失败）                             │
│    · 获得的新信息                                          │
│    · 当前方向是否继续                                      │
│    · 是否需要切换目标层级                                   │
│    · 本轮消耗（N轮无实质性进展）                            │
│                                                         │
│  → 安全效果：强制 AI 面对"自己的失败"                      │
│    连续失败时自动触发方向切换，防止死循环                   │
└─────────────────────────────────────────────────────────┘
```

### 6.3 智能放弃规则的设计意图

AI Agent 最常见的失败模式是**陷入局部最优**——在一个看似有希望的方向上反复尝试变体，耗尽时间和资源。提示词中的放弃规则解决了这个问题：

```
同一方向 3 轮无新证据 → 缩小范围，尝试变体（不是放弃）
同一方向 6 轮无新证据 → 标记 stale，准备切换
同一方向 10 轮无新证据 → 强制切换，记录失败边界
3 个不同方向均无果 → 拓宽信息收集，寻找新攻击面
总轮数超 40 且无 Level 1-3 成果 → 输出阶段性报告
```

关键设计：**不是硬编码"N 轮就停"，而是渐进式降级**。3 轮给第二次机会，6 轮发警告，10 轮才强制切换。这平衡了"坚持"与"钻牛角尖"。

### 6.4 WAF 绕过知识的内嵌与边界

提示词中包含了完整的 WAF 绕过技术手册（6 大类：协议级、编码级、SQLi 专项、XSS 专项、命令注入专项、频率限制），以及 CVE 优先利用策略（Confluence、GitLab、Exchange、Log4j、Spring4Shell 等高频漏洞的利用链）。

**但所有技术仅限于授权渗透测试场景使用**，平台通过以下机制确保这一点：

- `AUTHORIZED_TARGETS` 环境变量限制攻击目标范围
- Scope Guard 的攻击目标白名单在工具调用层二次校验
- 任何对非授权目标的网络请求在 bash 层被阻断

### 6.5 Observer 第二视角：对抗"同模型盲区"

每个 Solver 可选配一个 Observer Agent——**独立 LLM 会话，使用独立模型**，以旁观者视角审视 Solver 的行为。

Observer 要回答的是 Solver 自己不会问的问题：
- Solver 是否陷入了某种认知偏差（如过早锁定某个漏洞假设）？
- 是否有 Solver 忽略的攻击面（如移动端 API、旧版本接口）？
- Solver 的当前方向是否应该被放弃？
- Solver 报告中的证据链是否完整？

Observer 与 Solver 使用不同模型的意义在于：**防止同一模型的系统性盲区**。GLM 漏掉的东西 DeepSeek 可能看到，反之亦然。

### 6.6 与代码层防御的协同

提示词安全设计和代码层防御（Account Guard / Scope Guard）不是替代关系，而是**纵深互补**：

| 攻击场景 | 提示词层防御 | 代码层防御 |
|----------|------------|-----------|
| AI 试图创建新用户 | 提示词禁止"非授权的账号操作" | Account Guard 在 bash 层硬阻断 |
| AI 尝试 mimikatz 导出凭据 | 提示词禁止"可能导致账户锁定的操作" | Account Guard 拦截 + 生成审计工单 |
| AI 试图攻击白名单外的 IP | 提示词定义了目标范围 | Scope Guard 在 bash 层阻断网络请求 |
| AI 编造了一个不存在的漏洞 | 提示词要求每个发现标注 source | 无代码层防御（这是提示词的独特价值） |
| AI 陷入死循环 | 提示词的 REFLECT 步骤强制反思 | Observer Agent 独立检测 |
| AI 输出中包含 API Key | 提示词要求数据写入本地文件 | ConfigManager 的日志脱敏 |

**提示词能做而代码做不到的**：约束 AI 的"思维方式"——要求它提供证据、反思失败、面对自己的盲区。代码能做的则是"硬阻断"——无论 AI 怎么想，危险命令执行不了。

---

## 七、日志留存与可审计性

### 7.1 四层日志体系

```
┌──────────────────────────────────────────────────────┐
│ 层级         │ 内容               │ 存储位置           │
├──────────────────────────────────────────────────────┤
│ 运维日志      │ Docker 状态/镜像构建  │ stdout + 日志目录     │
│ 安全审计      │ 账号操作/危险命令    │ audit.log (Solver内)  │
│ 会话记录      │ 完整对话/工具调用    │ 会话目录 (JSONL)      │
│ 自主存档      │ checkpoint/进度     │ autonomous 目录       │
└──────────────────────────────────────────────────────┘
```

### 7.2 各层说明

**安全审计层** (`audit.log`) — 最重要的合规证据：
- 每次 `bash` 工具调用自动记录（时间戳 + 角色 + 命令文本）
- Account Guard 拦截/放行决策完整记录（类别 + 令牌 + 审计编号 + 关联侦察链）
- Scope Guard 越权操作记录（违规路径 + 阻断原因 + 角色）
- 脚本写入敏感内容告警记录（工具名 + 文件路径 + 匹配模式）

**会话记录层** — 完整的 AI 决策链路：
- Agent ↔ LLM 每轮对话（JSONL，每行一条消息）
- 所有工具调用参数与返回值（含输出截断标记和原始大小）
- Observer 观察者独立会话（独立目录，不混入主会话）
- 子 Agent 会话独立存档（`.subagents/` 目录）

**自主存档层**：
- 定期 checkpoint 快照（完整运行上下文，支持断点恢复）
- 进度日志（攻击方向 + 轮次 + 成果 + 放弃原因 + 耗时）

### 7.3 日志留存策略

| 特性 | 说明 |
|------|------|
| 保留时长 | 永久保留，除非手动清理 |
| 归档机制 | Solver 停止后自动移到 archive 目录 |
| 清理接口 | Web UI → Runtime → Cleanup Stopped |
| 导出支持 | Challenge 级别一键导出全部 Solver 会话为 ZIP |
| 隐私保护 | API Key 在日志中仅显示摘要（前 10 后 8 字符，其余为 `...`） |
| 完整性 | 单条日志不可删除（追加写模式），防止事后篡改 |

---

## 八、OpenCode 单兵备选方案

### 8.1 定位与场景分工

| 场景 | BreachWeave | OpenCode |
|------|:---:|:---:|
| 大规模多目标自动化（CTF/批量 SRC） | ✅ 最优 — Manager 调度 + 多 Solver 并发 | ❌ 不适合 |
| 安全管控要求高（合规/审计） | ✅ 三层防御 + 审计工单 + 全链路日志 | ⚠️ 依赖提示词约束 |
| 离线 / 无 Docker 环境 | ❌ 需 Docker | ✅ 纯本地运行 |
| 极简快速部署 | ❌ 多组件 | ✅ 单二进制 |
| 单目标快速机动渗透 | ✅ | ✅ |
| 应急响应 / 人工主导决策 | ⚠️ 自动化优先 | ✅ 对话式交互 |

### 8.2 互补关系

```
          ┌──────────────────────────┐
          │     大规模自动化场景       │
          │  BreachWeave（主平台）    │
          │  · Manager 调度多 Solver   │
          │  · 三层安全管控           │
          │  · 全链路日志留存         │
          └────────────┬─────────────┘
                       │
          ┌────────────┴─────────────┐
          │     单目标 / 应急 / 离线   │
          │  OpenCode + MCP Server   │
          │  · 单兵临机渗透           │
          │  · 轻量无依赖部署         │
          │  · 人工主导决策           │
          └──────────────────────────┘
```

### 8.3 部署衔接

当 BreachWeave 因环境限制不可用时，操作人员可直接使用 OpenCode 接入同一套 MCP 工具链进行单兵渗透。两者共享 MCP 工具，只是调度层不同——BreachWeave 是 Manager 自动化调度，OpenCode 是人工对话驱动。

这种设计确保了团队在任何网络条件下都具备渗透测试能力，不会因为平台故障而丧失战斗力。

### 8.4 安全能力对比

| 安全能力 | BreachWeave | OpenCode |
|----------|:---:|:---:|
| Account Guard 77 条规则实时阻断 | ✅ 代码层强制 | ❌ |
| Scope Guard 范围/预算/路径控制 | ✅ 代码层强制 | ❌ |
| 审计工单（拦截 + 人工决策 + 超时失效） | ✅ | ❌ |
| 四层日志自动留存 + 防篡改 | ✅ | ⚠️ 需手动配置 |
| 攻击目标白名单 | ✅ 代码层 | ⚠️ 依赖提示词 |
| Prompt 模型绑定 + Observer 双模型 | ✅ | ⚠️ 单模型 |
| 提示词安全约束（四步循环/放弃规则/证据链） | ✅ | ⚠️ 需自行编写 |

---

## 九、总结

BreachWeave 的安全体系围绕四个核心理念构建：

| 理念 | 实现 |
|------|------|
| **数据不出网** | 全量 API 调用、工具执行、MCP 通信、日志存储均本地化 |
| **行为可阻断** | Account Guard + Scope Guard 双引擎，77 条规则覆盖 9 大类高风险操作 |
| **攻击可追溯** | 四层日志体系 + 审计工单编号 + 侦察攻击关联链 + 断点恢复 |
| **边界可定义** | 四维 Prompt 白名单（tools/skills/mcps/model）+ 目标白名单 + 命令黑名单 + 工具调用预算 |

同时通过 OpenCode 方案确保团队在离线或应急场景下仍有单兵渗透能力，形成"平台自动化 + 单兵机动"的完整战斗力体系。
