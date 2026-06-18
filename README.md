# 🧠 PhantomWeave (tch-agent)

> CTF 智能 Agent 平台 —— 基于 Manager/Observer/Solver 多角色架构，让 AI 自主完成安全挑战。

PhantomWeave（即 **tch-agent**）是一个基于 [pi-coding-agent](https://github.com/mariozechner/pi-coding-agent) SDK 构建的 CTF（Capture The Flag）自动化解题框架。它通过多角色 Agent 协作，实现对安全挑战的自主分析、决策与执行。

---

## ✨ 特性

- **多角色架构**：Manager（管理规划）、Observer（环境感知）、Solver（解题执行）协同工作
- **双 UI 模式**：Web 界面（REST API + React）与终端 TUI（Ink）两种交互方式
- **灵活配置**：支持自定义 Provider、Model、Tool、Skill、Prompt 的注册与管理
- **MCP 集成**：支持 MCP（Model Context Protocol）服务配置与工具缓存
- **跨平台构建**：一键编译 Linux / macOS / Windows 可执行文件
- **Bun 原生**：基于 Bun 运行时，性能优异，开发体验流畅

---

## 🛠 技术栈

| 类别 | 技术 |
|------|------|
| 运行时 | [Bun](https://bun.sh) |
| 语言 | TypeScript |
| 包管理 | Bun Workspaces (monorepo) |
| 前端 UI | React + TailwindCSS |
| 终端 UI | [Ink](https://github.com/vadimdemedes/ink) |
| 命令行 | Commander.js |
| Agent SDK | [pi-coding-agent](https://github.com/mariozechner/pi-coding-agent) |

---

## 📁 项目结构

```
PhantomWeave/
├── apps/
│   └── cli/                 # 命令行入口 (Commander.js → web/tui 模式)
├── packages/
│   ├── core/                # @tch/core — 核心配置管理与 SDK 调用
│   │   ├── config/          # ConfigManager (API密钥、Provider、Model、Prompt、Skill、Tool、MCP)
│   │   ├── prompts/         # Prompt CRUD 与 YAML 解析
│   │   ├── skills/          # Skill 发现、加载、安装
│   │   └── tools/           # 自定义工具注册 (如 nmap)
│   ├── ui-web/              # @tch/ui-web — Web UI + REST API (Bun.serve + React)
│   └── ui-tui/              # @tch/ui-tui — 终端 UI (Ink)
├── scripts/                 # 构建与工具脚本
├── AGENTS.md                # 开发规范与快速参考
├── ARCHITECTURE.md          # 架构设计文档
├── docker-compose.yml       # Docker 编排
├── package.json             # Monorepo 配置
└── tsconfig.json            # TypeScript 配置
```

---

## 🏗 运行架构

项目采用 **Bun monorepo** 分层架构，依赖方向严格单向，禁止反向依赖。

### 分层示意图

```
┌─────────────────────────────────────────────┐
│ apps/cli  命令行入口 (Commander.js)         │
│            ↓ 路由到 web 或 tui 模式          │
├─────────────────────────────────────────────┤
│ packages/ui-web   Web UI + REST API         │
│ packages/ui-tui   终端 UI (Ink)             │
│            ↓ 调用 @tch/core                  │
├─────────────────────────────────────────────┤
│ packages/core   ConfigManager               │
│            ↓ 读写配置文件、调用 SDK          │
├─────────────────────────────────────────────┤
│ pi-coding-agent SDK (第三方)                │
│ pi-ai SDK (第三方)                          │
└─────────────────────────────────────────────┘
```

### 核心模块：@tch/core

`ConfigManager` 是配置与能力的统一入口，覆盖以下领域：

| 领域 | 能力 |
|------|------|
| **Auth** | API 密钥管理（增删查） |
| **Provider** | Provider 偏好配置（如 OpenAI、Anthropic、智谱 AI 等） |
| **Models** | 模型偏好管理与连通性测试 |
| **Prompts** | Prompt CRUD，支持 YAML frontmatter + Markdown 格式 |
| **Skills** | Skill 发现、加载与安装 |
| **Tools** | 自定义工具注册（如 nmap 等） |
| **MCP** | MCP 服务配置、探测与工具缓存 |
| **Session** | 从 Prompt 组装 `CreateAgentSessionOptions` |

### 双 UI 交互模式

- **Web UI**：基于 Bun.serve 提供 REST API（`/api/config/*` 路由体系）+ React 前端，支持 Hash 路由与 19 个基础 UI 组件。
- **TUI**：基于 Ink 的终端交互界面，适合无图形环境的场景。

两种 UI 模式均通过 CLI 入口（Commander.js）路由分发。

---

## 🧩 高度场景适应能力

### 1. 多角色 Agent 协作

平台基于 **Manager/Observer/Solver** 三角色架构设计，能够将复杂任务拆解为规划、感知与执行三个维度：

- **Manager**：负责任务分解与执行计划制定
- **Observer**：持续感知环境状态与执行反馈
- **Solver**：执行具体解题动作与工具调用

这种设计使其能够灵活应对不同复杂度的自动化任务场景。

### 2. 热插拔的配置体系

所有能力均可动态注册与调整，无需重新构建：

```
~/.tch-agent/config/
├── api-keys.json        # API 密钥
├── provider-prefs.json  # Provider 偏好
├── model-prefs.json     # 模型偏好
├── models.json          # SDK 模型注册（自动同步）
├── mcp.json             # MCP 服务配置
├── prompts/             # Prompt 文件（YAML + Markdown）
└── skills/              # Skill 目录
```

### 3. 跨平台原生构建

支持一键编译 Linux / macOS（ARM64/x64）/ Windows 可执行文件，真正做到“一次编写，到处运行”。

### 4. 多 Provider 与模型生态

内置对 OpenAI、Anthropic 等主流 Provider 的支持，同时支持自定义 Provider 注册（如智谱 AI），可灵活接入不同的大语言模型后端。

### 5. MCP 协议集成

支持 MCP（Model Context Protocol）服务配置与工具缓存，可与更广泛的 AI 工具生态互联互通。

---

## 💼 可以胜任的工作

基于上述架构与能力，tch-agent 可胜任以下类型的工作：

| 工作领域 | 具体场景 |
|----------|----------|
| **CTF 自动化解题** | 自主完成安全挑战的漏洞分析、利用与 flag 提交 |
| **安全测试与渗透** | 通过自定义工具（如 nmap）执行端口扫描、服务识别等 |
| **AI Agent 原型验证** | 快速搭建多角色 Agent 原型，验证不同 Prompt/Skill/Tool 组合的效果 |
| **自动化运维** | 通过 MCP 协议与外部服务集成，执行自动化巡检与修复任务 |
| **研究与教学** | 作为 Agent 架构的教学 Demo，展示分层设计与多角色协作模式 |
| **自定义工作流编排** | 利用 Prompt + Skill + Tool 的组合，构建特定领域的自动化工作流 |

---

## 🚀 快速开始（部署指南）

### 前置要求

- **[Bun](https://bun.sh)** >= 1.0.0
- **Git**（用于克隆仓库）

### 步骤一：克隆仓库

```bash
git clone https://github.com/tax3056/PhantomWeave.git
cd PhantomWeave
```

### 步骤二：安装依赖

项目采用 Bun Workspaces 管理 monorepo，一条命令安装所有依赖：

```bash
bun install
```

### 步骤三：启动服务

| 模式 | 命令 | 说明 |
|------|------|------|
| **开发模式（Web + HMR）** | `bun run dev` | 带热更新的 Web 模式，适合开发调试 |
| **Web 模式** | `bun run web` | 启动 Web UI + REST API |
| **TUI 模式** | `bun run tui` | 启动终端 UI |

### 步骤四：构建可执行文件（可选）

如需分发或部署到无 Bun 环境的服务器，可构建独立可执行文件：

```bash
# 构建所有平台
bun run build

# 单独构建特定平台
bun run build:linux      # Linux x64
bun run build:macos-arm64 # macOS ARM64 (Apple Silicon)
bun run build:macos-x64   # macOS x64 (Intel)
bun run build:windows     # Windows x64
```

构建产物输出到 `bin/` 目录。

### 步骤五：配置 API 密钥（首次运行必需）

启动后，可通过 Web UI 的配置界面或直接编辑配置文件来添加 API 密钥：

```bash
# 配置文件位置
~/.tch-agent/config/api-keys.json
```

格式示例：
```json
{
  "openai": "sk-xxx",
  "anthropic": "sk-ant-xxx"
}
```

### Docker 部署（可选）

项目根目录提供了 `docker-compose.yml`，可使用 Docker 一键部署：

```bash
docker-compose up -d
```

---

## 📄 许可证

本项目采用 [Apache License 2.0](LICENSE) 进行开源。

---

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！请参考 [AGENTS.md](AGENTS.md) 了解开发规范。

---

> **提示**：将此文件保存为仓库根目录的 `README.md`，即可在 GitHub 仓库首页呈现完整的项目介绍与使用指南。
