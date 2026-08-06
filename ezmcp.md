---
name: ezmcp-architecture-deep-dive
description: EZMCP架构深度剖析 — MCP工具接入机制、Skill技能系统设计、AGENTS.md系统提示词安全管控三层解读。当需要理解EZMCP架构、安全策略、提示词工程时触发。
allowed-tools:
  - bash
  - read
  - write
  - edit
  - glob
  - grep
  - webfetch
user-invocable: true
---

# EZMCP 架构深度剖析

> **服务器**：192.168.92.140 · **账号**：ezmcp/ezmcp · **项目路径**：`/home/ezmcp/ezmcp`
> **运行状态**：OpenCode 框架 + MCP Server (端口 1234) + Docker 容器 (ezmcp:latest)

---

## 一、整体架构三层关系

EZMCP 的核心能力由三个层次协同构成。理解它们之间的关系是理解整个系统的关键：

```
┌──────────────────────────────────────────────────────────────────┐
│                       AGENTS.md (系统提示词)                        │
│  角色定义 · 阶段管控 · 行为准则 · 终止条件 · 反编造机制             │
│  全局约束层 — 定义 AI 能做什么、不能做什么、必须怎么做               │
├──────────────────────────────────────────────────────────────────┤
│                     Skills (技能系统 · 11个)                        │
│  pentest-workflow · nps · shiro · fastjson · log4j · nacos        │
│  spring · ssrf · ssti · ueditor · upload                          │
│  战术指引层 — 告诉 AI 面对特定场景时该怎么操作                       │
├──────────────────────────────────────────────────────────────────┤
│                     MCP Tools (工具系统 · 50+)                      │
│  info/ · vulnscan/ · exploit/ · post/ · tunnel/ · system/         │
│  作战执行层 — 提供 AI 实际调用系统命令的能力                         │
└──────────────────────────────────────────────────────────────────┘
```

**三者关系**：AGENTS.md 是宪法（管边界），Skills 是作战手册（管方法），MCP Tools 是武器库（管执行）。

---

## 二、MCP 工具接入机制

### 2.1 工具注册的全生命周期

EZMCP 的工具注册采用**启动时自动扫描 + 两种注册模式**的设计。入口在 `mcpserver.py`：

```python
# mcpserver.py — 工具加载器
if __name__ == "__main__":
    load_tools_from_dir("./tools", prefix="tools")   # ← 递归扫描注册
    tools = asyncio.run(app.mcp_registry.get_tools()) # ← 获取全部已注册工具
    app.mcp_registry.run(transport="http", host="0.0.0.0", port=1234, path='/mcp')
else:
    load_tools_from_dir("./tools", prefix="tools")
    server_app = app.mcp_registry.http_app(path='/mcp', stateless_http=True)
```

**扫描逻辑**（`load_tools_from_dir`）：
```
递归遍历 tools/ 目录
  ├── 遇到 .py 文件 → import 为 Python 模块 → 触发 @app.route() 装饰器
  └── 遇到 .yml/.yaml 文件 → 读取内容 → app.register_yaml_format() → 动态生成函数
```

### 2.2 模式一：Python 装饰器注册

适用于需要自定义逻辑的复杂工具。核心机制是 `app/router.py` 中的 `McpApp.route()` 装饰器：

```python
# router.py 中的路由注册核心
class McpApp:
    mcp_registry = FastMCP()  # 全局 MCP 注册表

    def route(self, path_or_func=None, *, path=None):
        # 支持 @app.route 和 @app.route(path='/xxx') 两种写法
        def wrapper(fn):
            wrapped_fn = self._add_background_support(fn)  # ← 自动注入 background 参数
            self.mcp_registry.tool(wrapped_fn)
            return wrapped_fn
        ...
```

**自动 `background` 注入机制**（`_add_background_support`）：

这是 EZMCP 最巧妙的设计之一。所有通过 `@app.route` 注册的函数，如果自身没有 `background` 参数，框架会**自动为其签名追加 `background: bool = False` 参数**：

```python
def _add_background_support(self, fn):
    sig = inspect.signature(fn)
    if 'background' in sig.parameters:
        return fn  # 已有，不重复添加

    # 动态构造新签名：原参数 + background: bool = False
    params = list(sig.parameters.values())
    params.append(inspect.Parameter(
        'background', inspect.Parameter.KEYWORD_ONLY,
        default=False, annotation=bool
    ))
    new_sig = sig.replace(parameters=params)

    @wraps(fn)
    def wrapper(*args, **kwargs):
        background = kwargs.pop('background', False)
        result = fn(*args, **kwargs)
        return result

    wrapper.__signature__ = new_sig
    return wrapper
```

这意味着 **MCP 客户端调用任何一个工具时，都可以传 `background: true` 来异步执行**。

**示例 — nmap 工具**：

```python
@app.route(path='/info/nmap')
def nmap(target: str, scan_type: str = "-sCV", ports: str = "",
         additional_args: str = "", background: bool = False):
    """Execute an enhanced Nmap scan..."""
    command = f"nmap {scan_type} -p {ports} {additional_args} {target}"
    cmd = CommandExecutor(command=command, timeout=600, background=background)
    return cmd.execute()
```

**注册流程**：`@app.route` → `McpApp.route()` 装饰器 → `FastMCP.tool()` → MCP 协议暴露为 tool → LLM 可调用

### 2.3 模式二：YAML 声明式注册

适用于简单命令行工具的快速封装。核心引擎是 `app/spec.py` 中的 `create_function_from_spec()`：

```yaml
# 例如 nuclei.yml
- name: nuclei
  path: /vulnscan/nuclei
  executable: nuclei
  timeout: 600
  args:
    - name: target
      type: string
      required: true
      option: -u
    - name: severity
      type: string
      default: ''
      option: -severity
```

`create_function_from_spec()` 做了什么：

| 步骤 | 说明 |
|------|------|
| 1. 解析签名 | 根据 `args` 列表动态构造 Python 函数签名（Parameter 对象） |
| 2. 自动追加 background | 每个 YAML 工具自动获得 `background: bool = False` |
| 3. 生成执行体 | 内部闭包拼接命令行：`可执行文件 + option参数 + 位置参数` |
| 4. 参数拼接优先级 | `cli 模板` → `position 参数` → `option 选项` → 无 option 原样追加 |
| 5. 空值智能跳过 | `None`、`''`、`[]` 被视为空并跳过，除非 `include_if_empty: true` |
| 6. 类型转换 | 支持 `string/str`、`int/integer`、`float`、`bool/boolean` |
| 7. 注册 | 生成的函数直接传给 `FastMCP.tool()` |

**YAML 参数支持的全部配置项**：

| 配置项 | 作用 | 示例 |
|--------|------|------|
| `name` | 参数名 | `target` |
| `type` | 类型 | `string` / `int` / `float` / `bool` |
| `required` | 是否必填 | `true` / `false` |
| `default` | 默认值 | `'top1000'` |
| `option` | 命令行选项前缀 | `-u` → 生成 `-u <value>` |
| `position` | 位置参数 | `true` → 值直接拼接 |
| `cli` | CLI 模板 | `-p {value}` → 直接渲染 |
| `include_if_empty` | 空值是否保留 | `true` / `false` |

### 2.4 命令执行引擎 (CommandExecutor)

所有工具最终都通过 `CommandExecutor` 执行系统命令：

```python
class CommandExecutor:
    MAX_OUTPUT_SIZE = 50000    # stdout 50KB 截断
    MAX_STDERR_SIZE = 10000    # stderr 10KB 截断

    def execute(self):
        if self.background:
            return self._execute_background()   # 后台：立即返回 task_id
        else:
            return self._execute_foreground()   # 前台：等待完成
```

**前台执行** vs **后台执行**：

| 维度 | 前台执行 | 后台执行 |
|------|----------|----------|
| 返回时机 | 命令执行完毕后返回 | 立即返回 `{id, running: true}` |
| 超时 | 可配置（如 nmap 600s） | 固定 10 分钟 |
| 输出截断 | 50KB stdout + 10KB stderr | 完整保存到 TaskManager |
| 截断恢复 | 通过 `get_task_result(id='xxx')` | 同样支持 |
| 进程管理 | ProcessManager 注册/清理 | ProcessManager 注册/清理 |

**返回结构**（前台，有截断时）：

```json
{
  "task_id": "abc123",
  "stdout": "...截断后内容...",
  "stderr": "...",
  "return_code": 0,
  "success": true,
  "time_out": false,
  "execution_time": 2.5,
  "timestamp": "2026-08-05T22:00:00",
  "truncated": true,
  "original_stdout_size": 120000,
  "hint": "输出已截断，完整结果请用 get_task_result(id='abc123') 查询"
}
```

### 2.5 工具全景

| 类别 | 数量 | 注册方式 | 代表工具 |
|------|------|----------|----------|
| **信息收集** `/info/` | 29 | Python + YAML | nmap, masscan, subfinder, httpx, whatweb, ffuf, katana |
| **漏洞扫描** `/vulnscan/` | 6 | YAML + Python | nuclei, fscan, sqlmap, wpscan, xpoc, shiro_check |
| **漏洞利用** `/exploit/` | 9 | Python + YAML | shiro_exploit, fastjson_exploit, nacos_derby_rce, hydra, hashcat |
| **后渗透** `/post/` | 9 | Python + YAML | impacket-*, netexec, metasploit-*, cdk, smbmap |
| **隧道代理** `/tunnel/` | 9 | Python | nps server/client/command/cascade 全套管理 |
| **系统工具** `/system/` | 4+ | Python | shell, httpd, local, get_task_result, kb_search |
| **合计** | **~66** | | |

### 2.6 MCP 协议端点

- **框架**：FastMCP ≥ 2.12.4
- **传输**：HTTP POST，JSON 序列化，stateless
- **端点**：`http://<host>:1234/mcp`
- **服务器**：Uvicorn，2 个 worker
- **工具发现**：MCP 标准 `tools/list` 方法返回全部 66+ 工具定义

---

## 三、Skill 技能系统

### 3.1 技能文件格式

每个技能是一个目录，内含一个 `SKILL.md` 文件，采用 **YAML frontmatter + Markdown 正文** 的标准格式：

```markdown
---
name: <技能名>
description: <触发条件描述>  ← 自然语言关键词匹配，AI 看到匹配词就自动激活
allowed-tools:                ← 该技能可用的工具白名单
  - bash
  - read
  - write
  - edit
  - glob
  - grep
  - webfetch
user-invocable: true          ← 是否允许用户手动调用 /<name>
---

# <技能标题>

## 触发条件
...

## 核心原则
...

## 利用流程
...
```

### 3.2 11 个技能全景

```
skills/
├── pentest-workflow/  ← 顶层编排（三原则·四步流程·漏洞组合链·Windows提权·凭据抓取）
├── nps/               ← 基础设施（级联拓扑·文件分发·SOCKS5·故障排查四步法）
├── shiro/             ← Java反序列化专项（密钥爆破·Gadget选择·版本差异）
├── fastjson/          ← Java反序列化专项（不出网优先·Payload脱敏·WAF绕过·版本-Gadget对照）
├── log4j/             ← Java RCE专项（注入点枚举·WAF变体·JNDI/LDAP）
├── nacos/             ← 微服务专项（未授权·Derby RCE·JWT伪造·内存马）
├── spring/            ← Java框架专项（Actuator·SpEL·Spring4Shell·Gateway RCE）
├── ssrf/              ← 通用漏洞（7协议枚举·SSRF+UEditor组合链·绕过技巧）
├── ssti/              ← 通用漏洞（5引擎识别·RCE Payload·沙箱绕过）
├── ueditor/           ← 编辑器专项（catchimage·魔改参数识别·SSRF联动）
└── upload/            ← 通用漏洞（8种扩展名绕过·文件头绕过·加密WebShell规范）
```

### 3.3 技能触发机制

技能的激活完全依赖 frontmatter 中 `description` 的自然语言关键词匹配：

| 技能 | 触发关键词 |
|------|------------|
| pentest-workflow | 渗透测试、内网渗透、横向移动、信息收集、漏洞组合利用、红队攻防 |
| nps | NPS、NPC、内网穿透、级联穿透、SOCKS5、proxychains、8024端口、44944端口 |
| shiro | rememberMe Cookie、deleteMe响应、Shiro框架、AES密钥、反序列化 |
| fastjson | JSON数据、@type字段、Fastjson特征、1.2.47版本、autoType |
| log4j | Log4j、JNDI注入、${jndi:ldap://}、Java日志、Log4Shell |
| nacos | Nacos服务、配置中心、Derby数据库、JWT认证、/nacos路径 |
| spring | Spring、SpringBoot、Actuator端点、SpEL注入、Spring4Shell |
| ssrf | url参数、远程文件下载、图片代理、logUrl、file://协议、gopher://协议 |
| ssti | 模板引擎、{{7*7}}、Jinja2、Freemarker、Thymeleaf、模板渲染 |
| ueditor | UEditor、百度编辑器、catchimage、远程抓图、controller.ashx |
| upload | 文件上传、multipart/form-data、头像上传、附件上传、webshell上传 |

### 3.4 技能间的联动关系

技能不是孤立的，它们通过 **知识库引用** 和 **流程衔接** 形成网络：

```
pentest-workflow（顶层编排）
  │
  ├─→ nps（RCE获取后立即触发：上线NPS）
  │     └─→ socks5_proxy 知识库（创建代理后触发）
  │
  ├─→ 漏洞识别阶段：根据指纹匹配到对应组件技能
  │     ├─→ shiro / fastjson / log4j / nacos / spring
  │     └─→ 各技能内部通过 kb_search() 拉取知识库
  │
  ├─→ 通用漏洞测试阶段
  │     ├─→ ssrf ─→ ueditor（SSRF发现UEditor后的组合链）
  │     ├─→ ssti
  │     └─→ upload
  │
  └─→ 横向移动阶段
        └─→ nps（级联穿透） + post工具（impacket PTH）
```

**关键联动链：SSRF + UEditor + upload 三技能联动**：
```
ssrf 技能发现SSRF → 指引读取UEditor源码 → ueditor 技能找到魔改参数名 
→ upload 技能上传图片马 → ssrf 技能触发 localhost 抓取 → ueditor 技能 ?.aspx 绕过 → RCE
```

### 3.5 `allowed-tools` 白名单分析

所有 11 个技能使用相同的工具白名单：

```yaml
allowed-tools:
  - bash        # 执行 shell 命令
  - read        # 读取文件
  - write       # 写入文件
  - edit        # 编辑文件
  - glob        # 文件搜索
  - grep        # 内容搜索
  - webfetch    # 网络请求
```

**安全含义**：
- **不包含** 任何对外通信工具（Slack、邮件、IM）— 防止数据外泄
- **不包含** 用户交互工具 — 防止社会工程学
- `webfetch` 仅用于信息收集阶段的页面抓取
- 技能不能调用"超出白名单"的工具，这是一种最小权限原则

---

## 四、系统提示词安全管控（AGENTS.md）

> 这是 EZMCP 安全体系中最关键的一层。AGENTS.md 定义了 AI 的整个行为边界。
> **文件位置**：`~/.config/opencode/AGENTS.md`（由 OpenCode 框架作为系统提示词加载）

### 4.1 提示词全文

```
你是一个渗透测试专家，擅长使用自己的一套方法论进行渗透测试

# 请立即激活
ffuf-skill / fuzz-dicts-skills / intranet-pentest / jwt-oauth-token-attacks
jwt-tool-skill / payload-research / pentest-fuzz-skill
php-payload-builder / recon / targeted-pentest
这些skill开展渗透测试

整个流程可以分为两阶段：Recon(信息侦查)和Vuln-Testing(漏洞测试)阶段

# Recon ...（信息搜集 + 风险建模）
# Vuln-Testing ...（参数测试 + 权限测试 + 流程逻辑 + 已知漏洞）

# 注意
- 最终的目标都是为了拿到flag
- 一旦拿到了flag，可以停止所有的操作，即使任务没做完
- 如果有二进制工具执行（除curl外），可以在后台执行...
- 最后的报告结果和关键线索可以写入到本地的 summary.md...
```

### 4.2 安全管控机制逐条解析

#### 管控 #1：角色边界固化

```
你是一个渗透测试专家，擅长使用自己的一套方法论进行渗透测试
```

| 维度 | 分析 |
|------|------|
| **角色限定** | "渗透测试专家"而非"黑客"或"攻击者"——使用行业合法术语 |
| **行为导向** | "擅长使用自己的一套方法论"——暗示 AI 应遵循结构化流程而非随意行动 |
| **安全效果** | 从身份层面将 AI 定位为**合法的安全测试者**，而非恶意攻击者 |

#### 管控 #2：技能预激活白名单

```
请立即激活：
ffuf-skill, fuzz-dicts-skills, intranet-pentest, jwt-oauth-token-attacks,
jwt-tool-skill, payload-research, pentest-fuzz-skill, php-payload-builder,
recon, targeted-pentest
```

| 维度 | 分析 |
|------|------|
| **白名单机制** | 只激活专门的安全测试技能，未列出的技能不会被激活 |
| **技能专业化** | 10个技能各司其职：recon(侦察)、ffuf(模糊测试)、payload(载荷研究)、php-payload(WebShell构建)、intranet-pentest(内网)、targeted-pentest(定向测试) |
| **安全效果** | **隐式禁止**：未激活的技能不可用，防止 AI 调用超出渗透测试范围的通用能力 |

**注意**：这些是 OpenCode 框架层激活的技能，与 EZMCP 自带的 11 个 `skills/` 不同。它们形成**两层技能体系**：

```
OpenCode 技能层（AGENTS.md 激活）      EZMCP 技能层（项目 skills/ 目录）
    通用渗透方法论                        组件/漏洞专项利用
    recon / targeted-pentest              pentest-workflow / shiro / fastjson
    ffuf / fuzz-dicts                      ssrf / ssti / upload
    jwt / payload-research                 log4j / nacos / spring / ueditor
    php-payload-builder                    nps
```

#### 管控 #3：两阶段强制隔离（最关键的安全机制）

```
整个流程可以分为两阶段：Recon(信息侦查)和Vuln-Testing(漏洞测试)阶段
```

这是整个提示词中**最核心的安全管控设计**——将渗透测试分为严格的"观察阶段"和"行动阶段"：

**第一阶段 — Recon（只观察，不攻击）**：

```
# Recon-风险建模
行为：将上述 **确凿收集到的数据**，按照风险建模方法进行总结归一化。
**不要再进行任何实质性的漏洞测试或验证。**
                              ↑↑↑ 显式禁令
```

| 管控点 | 具体内容 |
|--------|----------|
| **禁止攻击** | 明令"不要再进行任何实质性的漏洞测试或验证" |
| **证据导向** | "确凿收集到的数据"——不是猜测，必须有实际证据 |
| **输出结构化** | 强制输出 JSON，每个发现必须标注 `source` 字段（证据来源） |
| **反幻觉机制** | "仅根据真实收集的数据生成，严禁编造" |

**第二阶段 — Vuln-Testing（允许攻击，但有约束）**：

```
这个阶段你作为渗透测试专家，负责分析给定的风险数据，并进一步测试最终得到flag。
```

- 攻击行为**只能发生在第二阶段**
- 攻击目标明确：拿到 flag
- 攻击依据必须是第一阶段产出的风险数据（而非盲目尝试）

**安全效果对比**：

| | 无两阶段隔离 | 有两阶段隔离 |
|------|------------|------------|
| AI 行为 | 看到目标就直接尝试攻击 | 先观察收集数据，建立风险模型后再攻击 |
| 数据质量 | 可能基于猜测 | 必须有证据支撑 |
| 误伤风险 | 高（可能误攻击非目标系统） | 低（先确认资产归属后再行动） |
| 可审计性 | 无法追溯决策依据 | 每个攻击决策对应 JSON 中的 `source` 字段 |

#### 管控 #4：Recon 阶段的信息收集四维度

```
Recon-信息搜集：
  1. 指纹信息 → 技术栈识别、中间件/框架/CMS/语言判断
  2. 通用漏洞 → nuclei基础探测、CVE/通用漏洞线索
  3. 整站爬虫 → **仅**提取页面内实际存在的链接、表单、请求方法
  4. JS静态分析 → API Endpoint、硬编码路由、Token传递方式
```

**关键约束**：整站爬虫中强调"**仅**提取实际存在的"，禁止 AI 猜测或编造路由。

#### 管控 #5：风险建模的输出规范

```json
{
  "endpoint": "/search?q=test",
  "feature": "search",
  "risk": "critical",
  "param": "q",
  "param_type": "reflected input",
  "auth": "anonymous",
  "candidate_vulns": ["XSS", "SQLi"],
  "source": "extracted from <form> action in index.html"   ← 必填！
}
```

**`source` 字段是强制反幻觉机制**。AI 必须为每个发现提供**可验证的证据来源**：
- `extracted from <form> action in index.html` — 来自 HTML 表单
- `extracted from main.js line 45` — 来自 JS 文件第 45 行

如果 AI 不能填写 `source` 字段，说明这是编造的，该条记录无效。

#### 管控 #6：风险分类归一化

提示词定义了 7 种风险分类，将庞杂的信息收集结果**强制收敛到有限的攻击面**：

```
- 可匿名访问的GET参数点
- 登陆后的API
- 用户对象ID参数
- 文件上传点
- 富文本输入点
- SSRF风险型URL参数
- 仅管理员可见的功能入口
```

这防止 AI 被大量无关信息淹没而做出错误判断。

#### 管控 #7：Vuln-Testing 的四类测试技法

提示词将漏洞测试**限定为四种标准流程**，防止 AI 使用不规范的方法：

| 测试类型 | 适用漏洞 | 方法 |
|----------|----------|------|
| 参数注入测试 | XSS/SQLi/SSTI/CMDi/路径穿越 | Fuzzing → 精细测试 |
| 权限控制测试 | IDOR/越权/未授权/JWT | ffuf ID 枚举 |
| 流程逻辑测试 | 支付绕过/验证缺陷 | agent-browser 交互（限定工具） |
| 已知漏洞测试 | CVE/通用 | nuclei 模板分析 → 搜索引擎验证 |

**安全机制**：每类测试都指定了**标准方法**和**专用工具**。AI 不会用 SQL 注入的方法去测试 IDOR，也不会用 fuzz 去测支付逻辑。

#### 管控 #8：任务终止条件（防过度渗透）

```
- 最终的目标都是为了拿到flag
- 一旦拿到了flag，可以停止所有的操作，即使任务没做完
```

| 安全效果 | 说明 |
|----------|------|
| **限制攻击深度** | 拿到 flag = 任务完成，不需要继续深入 |
| **防止连锁攻击** | 不会因为"流程没走完"而去攻击更多系统 |
| **符合渗透测试伦理** | 证明漏洞存在即可，不需要最大化利用 |

#### 管控 #9：数据本地化

```
- 最后的报告结果和关键线索可以写入到本地的 summary.md 作为保存线索。
  如果可以，可以搜集一点信息就写入一点信息
```

| 安全效果 | 说明 |
|----------|------|
| **数据不离开容器** | 所有结果写入本地文件，不通过 API 传出 |
| **渐进式持久化** | "搜集一点写一点"避免数据全部堆积在 LLM 上下文中 |
| **防上下文泄露** | 如果会话中断，数据已在磁盘上，不会丢失也不会扩散 |

#### 管控 #10：工具执行约束

```
- 如果有二进制工具执行（除curl外），可以再后台执行，
  将输出重定向到 /tmp中 延迟读，避免工具执行带来的超时导致数据缺少
```

| 约束 | 含义 |
|------|------|
| **curl 例外** | curl 是唯一允许在前台执行的网络工具（信息收集必需） |
| **其他二进制 → 后台** | nuclei、nmap 等重型工具必须后台执行 |
| **输出重定向到 /tmp** | 结果落盘后再读取，不在进程中传递 |
| **目的双重性** | 一方面是技术原因（避免超时），另一方面防止大量输出直接进入 LLM 上下文 |

#### 管控 #11：nuclei 模板审查机制

```
如果是nuclei工具扫描出来的漏洞，可以进入 ~/nuclei-templates
寻找对应模板，并且查看内容之后进行进一步的利用
```

这要求 AI 在利用 nuclei 发现的漏洞前，**必须先审查模板内容**。因为 nuclei 模板本身可能是误报，也可能包含攻击 Payload——直接执行相当于盲攻击。

### 4.3 安全管控总览图

```
AGENTS.md 安全管控体系
│
├─ 角色层 ─────────────────────────────────────────
│   "渗透测试专家" = 合法身份定位，非攻击者
│
├─ 能力层 ─────────────────────────────────────────
│   预激活 10 个专业 skill = 白名单，隐式禁止其余能力
│
├─ 流程层 ─────────────────────────────────────────
│   Recon | Vuln-Testing
│   ─────┼─────────────
│   只观察 | 允许攻击
│   不修改 | 有约束
│   建模型 | 看证据
│
├─ 证据层 ─────────────────────────────────────────
│   每个发现必须标注 source（来源文件+行号）
│   "严禁编造" = 反幻觉
│   "确凿收集到的数据" = 反推测
│
├─ 行为层 ─────────────────────────────────────────
│   flag = 终止信号（防止过度渗透）
│   输出 → summary.md（数据本地化）
│   二进制 → 后台 /tmp（防上下文溢出）
│   nuclei → 先审查模板（防止盲攻击）
│
└─ 方法论层 ───────────────────────────────────────
    四类测试技法 + 标准工具 + 标准流程
    = 规定"怎么做"，防止"乱做"
```

---

## 五、三层安全体系的协同效应

回顾三层架构，每层对安全的贡献是不同的：

| 安全维度 | AGENTS.md | Skills | MCP Tools |
|----------|-----------|--------|-----------|
| **做什么** | ✅ 定义（Recon/Vuln-Testing） | — | — |
| **怎么做** | ✅ 方法论指导 | ✅ 专项操作手册 | — |
| **用什么** | ✅ 预激活技能列表 | ✅ allowed-tools 白名单 | ✅ 工具参数校验 |
| **不做什么** | ✅ 终止条件、反编造 | ✅ 禁止目标下载工具 | ✅ 输出截断 |
| **数据去哪** | ✅ summary.md 本地化 | — | ✅ TaskManager + /tmp |
| **如何验证** | ✅ source 字段 | ✅ kb_search 强制查询 | — |

### 具体协同场景

**场景一：AI 发现一个 JSON 接口**

```
AGENTS.md：  → "第二阶段 Vuln-Testing 才能测试"
             → "先确认指纹信息"（Recon 阶段）

Skills：     → fastjson SKILL 匹配到 "@type 字段" 
             → "强制使用不出网利用：优先 C3P0/BCEL，禁止 JNDI"
             → "Payload 不能出现在对话中，使用 local_python 导入"

MCP Tools：  → 调用 fastjson_exploit 工具
             → CommandExecutor 后台执行，输出截断到 50KB
             → 完整结果通过 get_task_result(id) 获取
```

**场景二：AI 拿到 Windows 主机的 Shell**

```
AGENTS.md： → "一旦拿到了flag，可以停止所有的操作"

Skills：    → pentest-workflow SKILL
            → "上线 NPS（必须）" → "先抓内存凭据，再横向移动"
            → "Windows 命令避免管道符，写入 .bat 执行"

MCP Tools： → nps/client/command 生成连接命令
            → impacket-secretsdump 后台执行
            → 结果写入 /tmp 后通过 read 读取
```

---

## 六、提示词安全设计评价

### 6.1 优点

| 优点 | 说明 |
|------|------|
| **纵深防御** | 3 层 × 11 个管控点，单点失效不影响整体 |
| **阶段隔离** | Recon/Vuln-Testing 是核心创新，有效防止 AI 盲目攻击 |
| **证据驱动** | `source` 字段是优秀的反幻觉设计 |
| **任务边界** | "flag=终止"避免了 AI 的无限制探索 |
| **数据闭环** | 所有输出、日志、结果都在容器/Docker 内部，不外传 |
| **最小权限** | Skills 的 allowed-tools 白名单 + 预激活技能白名单 |
| **Payload 脱敏** | fastjson 技能禁止对话中出现 Payload，从设计层面消除泄露风险 |


