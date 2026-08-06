---
name: code-audit-workflow
description: 代码审计、源码安全审计、白盒测试、代码漏洞挖掘、taint analysis、污点分析、SCA、依赖漏洞。当需对源码仓库做安全审计时激活。
tags: [code-audit, whitebox, sast, taint]
---

# 代码审计 (Code Audit Workflow)

面向源码仓库的 AI 辅助白盒安全审计，与黑盒渗透（recon→exploit）互补。

## 工作流（六阶段，严格顺序）

1. **ingest** — 接入仓库（git clone / 本地目录 / zip）。识别语言，建文件索引，排除 `node_modules/.git/vendor/dist/build`。
2. **parse** — 按语言建 AST/符号表。工具：`code-audit` MCP 的 `scan_dir` 先做规则级快速扫描定位热点。
3. **locate** — 规则 + 污点流定位候选缺陷：source(用户输入/反序列化/文件读) → sanitizer → sink(执行/查询/包含)。
4. **verify** — 每个候选交 LLM 二次确认：是否真可达、是否绕过 sanitizer、是否误报。**不接受无 source 证据的结论。**
5. **triage** — 去重、按 CVSS/CWE 分级、关联已知 CVE（依赖漏洞走 lockfile + OSV）。
6. **report** — 用 report templates 生成审计报告。

## 反幻觉铁律（复用 EZMCP source 字段机制）

- 每条 finding **必须**带 `source` 字段：`文件:行号: 该行内容片段`。
- 没有 `source` 的判定一律视为编造，丢弃。
- 禁止"修复"用户代码，只做判定与报告。

## 漏洞类覆盖

SQLi / XSS / SSRF / RCE / LFI / 反序列化 / 路径穿越 / 硬编码密钥 / XXE / SSTI / JWT-OAuth 缺陷 / 依赖 CVE / **LLM 提示注入**（针对调 LLM 的代码）。

## 工具

- `code-audit` MCP：`scan_dir` / `scan_file` / `list_rules`
- 后续可挂接 `semgrep` / `ast-grep` / `gitleaks` MCP。

## 安全约束

- 仅审计用户主动提交的仓库，不产生对外网络请求。
- 审计在 Solver 沙箱内进行，源码不落宿主机，任务结束销毁。
