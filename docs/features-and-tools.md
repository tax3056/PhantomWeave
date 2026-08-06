# BreachWeave AI 自动化渗透测试平台 — 功能与工具介绍

> **版本**: v1.1 | **日期**: 2026-08-07 | **分类**: 功能介绍
>
> v1.1 变更：技能数 19→22（+code-audit-workflow/vuln-mining-workflow/evasion-workflow 顶层编排）；补习三大板块 Solver Prompt（code-audit/vuln-mining/evasion）使 skill+MCP 真正可被调度；修正 skill 名字漂移（payloads-everything→payloads-all-the-things、fuzz-dicts-skills→fuzz-dicts-navigator）；免杀板块改为默认 opt-in 关闭。

---

## 一、平台概述

BreachWeave（代号 tch-agent）是一个**带安全管控的 AI 驱动自动化渗透测试平台**。平台采用 Manager/Observer/Solver 多角色架构，支持 CTF 攻防演练与企业 SRC 漏洞挖掘双模式。

### 1.1 核心能力一句话总结

> 你给一个目标 URL，AI 自主完成信息收集 → 漏洞识别 → 漏洞利用 → 权限提升 → 横向移动 → 最终拿到 flag 或提交漏洞报告的全过程。

### 1.2 技术栈

| 组件 | 技术选型 |
|------|----------|
| 运行时 | Bun（非 Node.js） |
| 容器引擎 | Docker（Solver 沙箱隔离） |
| Agent SDK | @mariozechner/pi-coding-agent |
| LLM 协议 | OpenAI / Anthropic / Google / Bedrock / ZhiPuAI 等 7 种 |
| Web UI | React 19 + Tailwind CSS 4 + Bun.serve |
| 存储 | SQLite（bun:sqlite） + 文件系统（JSONL） |

### 1.3 架构概览

```
┌────────────────────────────────────────────────────┐
│                    Web UI / TUI                     │
│    Dashboard │ Runtime │ Challenge │ Config │ Reports│
├────────────────────────────────────────────────────┤
│                 Manager (调度层)                     │
│    Challenge Manager │ Planner │ Supervisor         │
├────────────────────────────────────────────────────┤
│                 Solver (执行层)                      │
│    Docker 容器 × N │ Agent Session │ RPC 通信       │
├────────────────────────────────────────────────────┤
│                 Observer (观察层)                    │
│    独立 Agent 观察 Solver 行为，提供第二视角         │
├────────────────────────────────────────────────────┤
│                 Config (配置层)                      │
│    Provider │ Model │ Skill │ Prompt │ MCP │ Tools  │
└────────────────────────────────────────────────────┘
```

---

## 二、技能系统（22 个内置技能：19 渗透 + 3 新板块顶层编排）

### 2.1 技能机制

技能文件采用 **YAML frontmatter + Markdown 正文** 格式。AI 通过 `description` 关键词匹配自动激活对应技能。技能之间可以联动形成攻击链。

> 子技能纵深（taint-analysis / php-audit / api-fuzzing / shellcode-encoding 等 9 个）按 new-modules-outline P1 排期补，见 §十。

### 2.2 技能全景

| 技能 | 类型 | 触发关键词 | 核心能力 |
|------|------|-----------|---------|
| **recon** | 信息收集 | 信息收集、端口扫描、子域名 | 自动化侦察全流程 |
| **targeted-pentest** | 定向测试 | 定向渗透、特定漏洞 | 针对已知漏洞的精准利用 |
| **intranet-pentest** | 内网渗透 | 内网、横向移动、域渗透 | AD 攻击、PTH、凭据窃取 |
| **ffuf-skill** | Fuzz测试 | fuzz、目录爆破、参数发现 | ffuf 自动化模糊测试 |
| **fuzz-dicts-skills** | 字典管理 | 字典、wordlist | 多维度专用字典（目录/参数/密码/子域） |
| **nuclei-skill** | CVE扫描 | nuclei、CVE、漏洞模板 | nuclei 自动化漏洞扫描 |
| **pentest-fuzz-skill** | 渗透Fuzz | 渗透测试模糊测试 | 针对注入点的专项 Fuzz |
| **agent-browser** | 浏览器自动化 | 浏览器、SPA、前端渲染 | 无头浏览器自动化操作 |
| **jwt-oauth-token-attacks** | 认证攻击 | JWT、OAuth、Token、认证 | JWT/OAuth 令牌攻击 |
| **jwt-tool-skill** | JWT工具 | jwt-tool、JWT破解 | JWT 专项工具集成 |
| **known-product-exploit** | 已知漏洞利用 | 已知产品、CVE | CMS/框架已知漏洞利用 |
| **payload-research** | Payload研究 | payload、利用链 | 漏洞 Payload 研究与生成 |
| **payloads-everything** | Payload大全 | 渗透测试payload大全 | 综合 Payload 知识库 |
| **php-payload-builder** | PHP Payload | PHP、webshell | PHP Webshell 构造 |
| **remote-cmd-execution** | 远程命令执行 | RCE、命令执行、反弹shell | 命令注入漏洞利用 |
| **redis-webroot-rce** | Redis攻击 | Redis、RCE、webshell | Redis 未授权 → Webshell |
| **ssrf-server-side-request-forgery** | SSRF | SSRF、服务端请求伪造 | 7 种协议 SSRF 利用 |
| **ad-pentest** | AD渗透 | Active Directory、域控 | AD 专项攻击（Kerberoasting、AS-REP、DCSync） |
| **tch-headless-skill** | Web基座 | Web交互、表单提交 | Web 无头化交互基座 |
| **pentest-playbook** | 方法目录 | 渗透方法、向量清单 | autonomous-pentest 的攻击方法参考库（源码获取/RCE/Shell/横向/云原生/WAF 绕过/Captcha/代理池/Java 反序列化 references） |
| **code-audit-workflow** | 代码审计(新) | 代码审计、白盒、污点分析 | 源码审计六阶段编排 + source 反幻觉铁律 |
| **vuln-mining-workflow** | 漏洞挖掘(新) | 深度参数挖掘、API 模糊、IDOR、GraphQL | 主动式未知漏洞发现，候选回写 findings |
| **evasion-workflow** | 免杀研究(新) | 免杀、AV/EDR 评估、YARA、shellcode | 红队生成+蓝队检测闭环（默认 opt-in 关闭） |

### 2.3 技能联动示例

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

---

## 三、MCP 工具接入

### 3.1 MCP 协议支持

BreachWeave 完整支持 **Model Context Protocol (MCP)**，可接入任意标准 MCP 服务器：

| 特性 | 说明 |
|------|------|
| 协议版本 | MCP Streamable HTTP (stateless) |
| 传输方式 | HTTP POST + JSON 序列化 |
| 工具发现 | 启动时自动 Probe 获取工具列表 |
| 工具前缀 | 可配置 `toolPrefix`（默认 `"server"`） |
| Direct 模式 | 支持 direct/proxy 两种工具注册模式 |
| 生命周期 | 支持 `always` / `lazy` 两种进程管理策略 |

### 3.2 内置 MCP 服务器

平台（ui-pentest）启动时自动注册 **11 个内置 MCP 服务器**（ui-web 子集仅注册 browser-automation + captcha-solver）：

| 服务器 | 功能 | 核心工具 |
|--------|------|---------|
| **browser-automation** | 浏览器自动化 | `browser_navigate`、`browser_snapshot`、`browser_click`、`browser_fill`、`browser_screenshot` 等 12 个 |
| **captcha-solver** | 验证码识别 | `captcha_recognize_text`、`captcha_solve_slide`、`captcha_recognize_click`、`captcha_request_human` |
| **nuclei-scanner** | CVE/漏洞模板扫描 | `scan` |
| **ffuf-fuzzer** | 目录/参数爆破 | `fuzz` |
| **subfinder-enum** | 子域枚举 | `enumerate` |
| **httpx-prober** | 存活+指纹 | `probe` |
| **dalfox-xss** | XSS 反射检测 | `scan_xss` |
| **katana-spider** | 爬虫/JS 端点 | `spider` |
| **code-audit** | 白盒规则扫描(新) | `scan_dir`、`scan_file`、`list_rules` |
| **vuln-mining** | 深度漏洞挖掘(新) | `mine_params`、`api_fuzz`、`diff_probe`、`graphql_probe` |
| **evasion** | 免杀研究(新, opt-in) | `generate`、`detect`、`list_scopes`（受 scope-registry + 全局开关双重约束） |

> **evasion opt-in**：`evasion` 服务器仅在 `~/.tch-agent/config/settings.json` 的 `tch.evasion.enabled = true` 时自动注册；默认不注册、对应 Solver Prompt `disabled: true`。三重闸：全局开关 + scope 登记 + SafetyGatekeeper 二次确认。

### 3.3 自定义 MCP 接入（以 EZMCP 为例）

BreachWeave 可以接入 EZMCP（192.168.92.140:1234/mcp）的 66+ 专业渗透工具：

**配置方式**（Web UI → MCP Servers → Add）：

```
Name: ezmcp
Command: （留空 - HTTP 模式）
URL: http://192.168.92.140:1234/mcp
Lifecycle: always
```

**接入后可用的工具类别**：

| 类别 | 工具数 | 代表工具 |
|------|--------|----------|
| 信息收集 `/info/` | 29 | nmap、masscan、subfinder、httpx、whatweb、ffuf、katana |
| 漏洞扫描 `/vulnscan/` | 6 | nuclei、fscan、sqlmap、wpscan、xpoc、shiro_check |
| 漏洞利用 `/exploit/` | 9 | shiro_exploit、fastjson_exploit、nacos_derby_rce、hydra、hashcat |
| 后渗透 `/post/` | 9 | impacket-*、netexec、metasploit-*、cdk、smbmap |
| 隧道代理 `/tunnel/` | 9 | nps server/client/cascade 全套管理 |
| 系统工具 `/system/` | 4+ | shell、httpd、get_task_result、kb_search |

**在 Prompt 中启用**：在 prompt 的 `mcps` 列表中添加 `"ezmcp"` 后，AI 即可自动调用 EZMCP 的全部工具。

### 3.4 自定义工具扩展

平台支持通过 TypeScript 编写自定义工具（注册在 [tools/index.ts](../packages/core/src/config/tools/index.ts)）：

```typescript
// 示例：自定义安全搜索工具
export const securityKimiSearchTool = {
    name: "security_kimi_search",
    description: "搜索安全相关的技术文档和漏洞信息",
    parameters: { /* JSON Schema */ },
    execute: async (params) => { /* 实现逻辑 */ }
}
```

---

## 四、AI 自动化攻击功能

### 4.1 自主渗透模式（Autonomous Pentest）

平台的核心工作模式。AI 按照 **4 步决策循环** 自主完成渗透：

```
┌──────────────────────────────────────────────────┐
│              EVALUATE → SELECT → ACT → REFLECT     │
│              评估      选择      执行     反思      │
└──────────────────────────────────────────────────┘
```

**攻击能力矩阵**：

| 攻击阶段 | AI 自主能力 | 工具支撑 |
|----------|------------|----------|
| 信息收集 | 端口扫描、子域名枚举、技术栈识别、JS 源码分析 | nmap、subfinder、httpx、katana |
| 漏洞发现 | CVE 扫描、参数 Fuzz、SQL注入检测、SSTI检测 | nuclei、ffuf、sqlmap |
| 漏洞利用 | RCE 利用、文件上传 → Webshell、SQLi → RCE、SSTI → RCE | 各 exploit 工具 |
| 权限提升 | 内核提权、SUID 提权、服务配置利用 | linpeas、winpeas |
| 横向移动 | PTH、票据攻击、DCSync、GPO 修改 | impacket、mimikatz |
| 隧道代理 | NPS 级联穿透、SOCKS5 代理 | nps、chisel、frp |
| 数据窃取 | 数据库dump、配置文件读取、凭据收集 | mysqldump、secretsdump |

### 4.2 Observer 双视角监控

每个 Solver 可选配一个 **Observer Agent**（独立 LLM 会话），以"观察者"视角审视 Solver 的攻击行为：

- 检测 Solver 是否陷入死循环
- 发现 Solver 遗漏的攻击面
- 对 Solver 的发现进行第二视角验证
- Observer 与 Solver 并行运行，互不阻塞

### 4.3 Challenge 模式（CTF 比赛）

```
Manager (调度层)
  │
  ├→ Challenge A → Solver 1 (recon prompt) → Solver 2 (targeted prompt)
  ├→ Challenge B → Solver 3 (autonomous prompt)
  └→ Challenge C → 等待资源释放
```

- Planner 自动调度多个 Challenge 实例
- 资源感知（内存/CPU）自动调整并发
- 验证码感知（验证码等待期间不占槽位）
- 永不杀 Solver（只降速不崩溃）

### 4.4 子 Agent 委托（Sub-Agent Delegation）

Main Agent 可以将复杂子任务委托给专用子 Agent：

```
Main Agent: "目标有 Java 反序列化迹象"
  ├→ Sub-Agent 1: "全面探测所有 Java 反序列化入口点" 
  ├→ Sub-Agent 2: "针对 Shiro 框架进行专项测试"
  └→ Sub-Agent 3: "收集所有端点信息，整理为结构化报告"
       ↓
  Main Agent 汇总所有子 Agent 结果 → 制定下一步策略
```

### 4.5 SOCKS5 代理集成

平台内置动态住宅代理管理：

- 每次新建 TCP 连接自动更换出口 IP
- WAF 封禁自动感知（GET 200 OK + POST 403 → 选择性封禁）
- `proxy-rotate` 强制换 IP → 自动重试
- 代理助手脚本自动注入每个 Solver 容器

### 4.6 验证码自适应处理

```
文本验证码 → captcha_recognize_text → confidence ≥ 70% 自动提交
     ↓ 失败
滑块验证码 → captcha_solve_slide → 自动拖拽
     ↓ 失败
单击验证码 → captcha_recognize_click → 自动点击
     ↓ 连续失败 ≥ 3 次
请求人工 → captcha_request_human → 阻塞等待人工在 UI 输入
```

---

## 五、提示词体系

### 5.1 Prompt 管理机制

| 特性 | 说明 |
|------|------|
| 格式 | YAML frontmatter + Markdown body |
| 存储 | `~/.tch-agent/config/prompts/*.md` |
| 多类型 | Agent 级 prompt + Subagent 级 prompt |
| 模型绑定 | 每个 prompt 可指定专用模型（`model` 字段） |
| 技能绑定 | `skills` 白名单精确控制每个 prompt 可用技能 |
| 工具绑定 | `tools` 白名单精确控制每个 prompt 可用工具 |
| 热更新 | Web UI 编辑后即时生效，无需重启 |

### 5.2 Prompt 安全配置示例

```yaml
---
model: "87ef0d50"           # 绑定 GLM-5.2
observerEnabled: true        # 启用 Observer 第二视角
observerModel: "34e25e36"   # Observer 使用 DeepSeek-v4-pro
mcps:
  - "browser-automation"    # MCP 白名单
  - "captcha-solver"
tools:
  - "bash"
  - "read"
  - "write"
  - "security_kimi_search"  # 工具白名单
skills:
  - "intranet-pentest"      # 技能白名单
  - "recon"
  - "targeted-pentest"
---
# AI 的系统提示词正文...
```

### 5.3 攻击方法知识库嵌入

提示词内置了丰富的攻击方法参考库，AI 可以在决策时查阅：

| 知识域 | 覆盖内容 |
|--------|----------|
| 源码获取方法 | git泄露、SVN泄露、DS_Store、备份文件、配置文件、JS SourceMap |
| RCE 向量 | 命令注入、SSTI、反序列化、文件上传→包含、SQLi→RCE、内存马 |
| Shell 上传 | 直接上传、SQL写文件、日志投毒、模板注入、Java/JMX |
| 敏感数据收集 | 数据库dump、API keys、密码文件、Token |
| 横向移动 | PsExec、WMIExec、WinRM、SSH、凭据窃取、域渗透 |
| Java 专项 | Shiro 密钥爆破、Fastjson Gadget、Log4j JNDI、Nacos Derby RCE、Spring Actuator |
| WAF 绕过 | 协议级、编码级、SQLi专项、XSS专项、命令注入专项、频率限制 |
| 验证码绕过 | 验证逻辑缺陷、OCR/ML、Session 操控、Audio fallback |
| CVE 优先利用 | Confluence、GitLab、Exchange、Log4j、Spring4Shell、常见 CMS |

---

## 六、OpenCode 单兵备选方案

### 6.1 定位

**OpenCode** 是 Claude Code 的开源替代品，作为 BreachWeave 的**单兵客户端备选方案**。

### 6.2 使用场景

| 场景 | BreachWeave | OpenCode |
|------|:---:|:---:|
| 大规模多目标自动化 | ✅ 最优 | ❌ 不适合 |
| 单目标快速渗透 | ✅ | ✅ |
| 离线/无网环境 | ❌ 需 Docker | ✅ 纯本地 |
| 极简部署 | ❌ 多组件 | ✅ 单二进制 |
| 交互式渗透 | ❌ 自动化优先 | ✅ 对话式 |
| 安全管控 | ✅ 三层防护 | 依赖系统提示词 |

### 6.3 集成方式

当 BreachWeave 不可用时（如服务器维护、网络中断），操作人员可以直接使用 OpenCode + EZMCP MCP 服务器进行单兵渗透：

```bash
# 1. 启动 EZMCP（Docker 或直接运行）
cd /home/ezmcp/ezmcp && python mcpserver.py

# 2. 配置 OpenCode 接入 EZMCP
# 在 ~/.config/opencode/config.toml 中添加：
# [mcp_servers.ezmcp]
# url = "http://localhost:1234/mcp"

# 3. 使用 Opus/Fable 5 + EZMCP 工具直接渗透
# AI 会在对话中自动调用 EZMCP 的 66+ 工具
```

### 6.4 两者互补关系

```
大规模自动化（CTF/批量SRC）
      │
      ├─ BreachWeave ─── Manager 调度 + 多 Solver 并发
      │
      └─ 单目标 / 离线 / 应急
            │
            └─ OpenCode + EZMCP ─── 单兵临机渗透
```

---

## 七、配置文件速查

| 文件 | 路径 | 用途 |
|------|------|------|
| API 密钥 | `~/.tch-agent/config/auth.json` | 各 Provider 的 API Key |
| Provider 偏好 | `~/.tch-agent/config/provider-prefs.json` | Provider 连接信息 |
| 模型偏好 | `~/.tch-agent/config/model-prefs.json` | 用户选择的模型配置 |
| SDK 模型注册 | `~/.tch-agent/config/models.json` | SDK 识别的模型注册表 |
| MCP 配置 | `~/.tch-agent/config/mcp.json` | MCP 服务器定义 |
| 全局设置 | `~/.tch-agent/config/settings.json` | 安全模式、运行时参数 |
| Prompt 目录 | `~/.tch-agent/config/prompts/` | 所有 Agent/Subagent Prompt |
| Skill 目录 | `~/.tch-agent/config/skills/` | 内置 + 用户自定义 Skill |
| Solver 工作区 | `~/.tch-agent/solver-runs/` | 每个 Solver 的完整运行数据 |

---

## 八、快速启动

```bash
# 开发模式
bun run dev
# Web UI 自动打开 → http://127.0.0.1:3000

# 生产模式（Docker Compose）
docker compose up -d

# CLI 模式（单次渗透）
bun run start solver --prompt autonomous-pentest "https://target.com"

# 查看所有可用 Prompts
bun run start solver list
```

### 三大新板块 Prompt（v1.1 新增）

| Prompt | 绑定 MCP | 绑定 Skill | 定位 |
|--------|----------|-----------|------|
| `code-audit` | code-audit | code-audit-workflow | 白盒源码审计六阶段 + source 反幻觉 |
| `vuln-mining` | vuln-mining / dalfox-xss / ffuf-fuzzer / nuclei-scanner | vuln-mining-workflow / pentest-fuzz-skill / ffuf-skill | 黑盒主动式未知漏洞发现 |
| `evasion` | evasion | evasion-workflow | 免杀红蓝闭环（`disabled:true`，需 opt-in） |

启用免杀板块：
```bash
# 1. settings.json 打开全局开关
echo '{"tch":{"evasion":{"enabled":true}}}' | jq -s '.[0]' > ~/.tch-agent/config/settings.json
# 2. 登记授权范围（enterprise-boundary ID 或 CTF challengeId）
# ~/.tch-agent/evasion/scope-registry.json
# 3. Web UI 启动 evasion prompt 时走 SafetyGatekeeper 二次确认
```

---

## 九、工具介绍视频

*（录制中 — 请稍后补充视频链接）*

建议录制的演示内容：
1. **平台启动** — `bun run dev` 到 Web UI 就绪（30s）
2. **模型配置** — 添加私有化部署的 GLM/DeepSeek Provider（1min）
3. **目标输入** — 创建一个 Challenge 并启动 Solver（1min）
4. **攻击过程** — 实时查看 AI 的工具调用和思考过程（3min）
5. **安全阻断** — 演示 Account Guard 拦截 mimikatz 操作（1min）
6. **取得成果** — AI 报告发现漏洞并展示完整攻击链（1min）

---

## 十、新板块纵深（P1 排期，v1.1 尚未落地）

v1.1 仅落地三大板块的**顶层编排**（skill + 顶层 MCP server + Solver Prompt + UI 四层）。以下为 P1 待补纵深，按 [new-modules-outline.md](new-modules-outline.md) §4 优先级：

| 板块 | P1 待补 sub-skill | P1 待补细分 MCP server | 颗粒度目标 |
|------|-------------------|------------------------|-----------|
| 代码审计 | taint-analysis / php-audit / java-audit / js-ts-audit / python-audit | semgrep-runner / ast-grep-runner / gitleaks-runner（codeql 可选） | 真正的 AST + 污点流 + 密钥扫描，替代当前正则骨架 |
| 漏洞挖掘 | api-fuzzing / parameter-mining / idor-hunting | arjun-param-miner / restler-fuzzer / graphql-prober | stateful sequence fuzz + OpenAPI 解析，替代当前盲测骨架 |
| 免杀 | shellcode-encoding / injection-techniques / yara-detection | shellcode-encoder / payload-generator / detection-sandbox / yara-engine | 真实沙箱 + YARA 引擎，替代当前 stub 闭环 |
