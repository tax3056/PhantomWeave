---
name: nuclei-skill
description: Help with safe, practical use of ProjectDiscovery Nuclei for authorized scanning. Use this skill whenever the user wants to run `nuclei`, choose templates, filter by tags or severity, scan one host or a target list, validate or run a custom template, tune output formats, use authenticated scans, or understand key CLI flags. Trigger on requests like "给我写 nuclei 命令", "怎么扫一批 URL", "怎么只跑高危模板", "帮我用 nuclei 跑自定义模板", "nuclei 结果怎么导出 JSONL", and similar Nuclei usage questions even if the user does not explicitly mention a skill.
---

# nuclei-skill

Use this skill to turn a Nuclei request into a runnable command, a tight workflow, or a short troubleshooting answer.

Keep the answer practical. The user usually wants to scan something, narrow scope, export results, or understand why a run behaved a certain way.

Nuclei is a high-performance scanner powered by YAML templates and supports multiple protocols including HTTP, DNS, SSL, TCP, headless, JavaScript, file, and workflows. The skill should help the user choose the smallest correct command for their job.

## Safety boundary

- Help only with authorized testing, labs, demos, CTFs, internal assets, or systems the user is permitted to scan.
- If the request is target-specific and authorization is unclear, ask one short clarification before giving scan commands.
- Do not help hide abusive scanning. Avoid advice whose main purpose is evasion, stealth, or bypassing defenses on third-party systems.
- Keep guidance aligned with the user's stated scope and rate limits.

## Default response style

Match the user's language. For most requests, use this shape:

1. **Recommended command** — give one primary `nuclei` command first.
2. **Why this setup** — briefly explain the important flags and why they fit this case.
3. **Notes** — one or two practical cautions (template selection, output format, auth, rate limiting).
4. **Optional next step** — only when there is an obvious follow-up (validate a custom template, export JSONL, update templates).

Keep it concise. Prefer one strong command over many variants.

## When to ask a question first

Ask one short question only if one of these is missing and materially changes the command:

- whether the scan is authorized
- whether the input is a single target or a file/list
- whether the user wants built-in/community templates, a custom template, or a workflow
- whether authentication is required
- whether they need machine-readable output such as JSON, JSONL, Markdown, or SARIF

If the prompt is already clear enough, do not slow the user down with extra questions.

## Reference 文件使用指南（按需读取）

**不要默认把所有 reference 全读一遍。** 先根据当前请求定位到最相关的 1 个文件，再 `read` 取细节。仅在需要时才追加第二个文件。

| 场景 | 读取文件 | 触发条件 |
|------|----------|----------|
| 各场景具体命令 recipes / 短示例 / 更新与调试命令 | `references/scan-workflows.md` | 用户要"写命令""给示例""怎么跑"时 |
| 速率/规模调优 / 输出解读 / 排障启发式 | `references/tuning-and-output.md` | 用户问"结果怎么看""太猛/太慢/不稳定""为什么这样"时 |
| 自定义模板写法 / 协议面选择 / validate 与草稿调试 | `references/custom-templates.md` | 用户要"写/改/校验自定义模板"或提到 workflow/DSL 时 |

## Core workflow（扫描决策树）

收到请求后，按以下顺序决策。每一步只列判断要点，具体命令见对应 reference。

1. **Identify input shape**
   - Single target → `-u` / `-target`
   - Target list → `-l` / `-list`
   - Structured input (Burp/OpenAPI/Swagger/list file) → `-im` + 对应 mode

2. **Decide template source**
   - Default/community → `-t`, `-tags`, `-severity`, `-type`, or `-as`
   - New templates only → `-nt` / `-ntv`
   - Custom template file/dir → `-t <path>`
   - Workflow → `-w <path>`
   - Remote template/workflow URL → `-turl` / `-wurl`（仅用户明确要远程资源时）

3. **Keep scope tight**
   - 优先用 tags / severity / template id / protocol type 过滤，胜过"全跑"。
   - 用户不确定时，按资产类型和真实意图给一个窄默认。

4. **Add execution controls**
   - 速率/并发/稳定性相关：`-rl`, `-c`, `-bs`, `-timeout`, `-retries`（细节见 `references/tuning-and-output.md`）
   - Authenticated scans：`-H` headers 或 `-sf` secret file
   - Redirects：在 `-fr` / `-fhr` / `-mr` / `-dr` 间选择

5. **Choose outputs**
   - 快速核对：人工终端输出即可
   - 需要制品：`-json-export` / `-jsonl-export` / `-markdown-export` / `-sarif-export`
   - 普通文件：`-o`

6. **Validation and updates（relevant 时才提）**
   - 自定义模板先 `-validate`
   - 模板缺失/过时先 `-ut`

## Template source 快速参考

| 需求 | 主用 flag | 备注 |
|------|-----------|------|
| 按标签/严重度跑社区模板 | `-tags` / `-severity` | 最常用的窄化方式 |
| 按协议类型跑 | `-pt http,ssl,...` | 配合 `-tags` 更准 |
| 按模板 id 跑 | `-id` | wildcard 匹配 |
| 排除噪音 | `-etags` / `-exclude-severity` / `-exclude-id` / `-et` | 去掉不想跑的 |
| 自动扫（技术指纹映射标签） | `-as` | 便捷但非聚焦评估的替代品 |
| 只跑新模板 | `-nt` / `-ntv` | 模板更新后验证增量 |
| 自定义模板/目录 | `-t <path>` | 先 `-validate` |
| Workflow | `-w <path>` | 多步串联 |
| 远程模板/Workflow URL | `-turl` / `-wurl` | 仅用户明确要远程时 |

## Output 快速参考

| 需求 | flag |
|------|------|
| 终端只看 findings | `-silent` |
| 普通文本文件 | `-o <file>` |
| JSON 制品 | `-json-export results.json` |
| JSONL（最易后续解析） | `-jsonl-export findings.jsonl` |
| Markdown 报告目录 | `-markdown-export report-dir/` |
| SARIF（CI/评审） | `-sarif-export results.sarif` |
| 存请求/响应用于 triage | `-sresp` / `-srd` |

raw request/response 是否写入 JSON/JSONL/Markdown 由 raw-output flags 控制；出于可移植性/隐私可省略 raw 数据。

## Auth & redirect 快速参考

| 需求 | flag |
|------|------|
| 带 header/cookie/bearer | `-H 'Header: value'`（可多次） |
| 重复认证扫描/干净历史 | `-sf secrets.yaml -ps` |
| 跟随重定向 | `-fr`（默认有限跟随），`-mr <n>` 限最大跳数 |
| 只跟同 host 重定向 | `-fhr` |
| 禁止重定向 | `-dr` |

## Do and do not

Do:
- give one strong command first
- scope templates tightly
- mention validation for custom templates
- mention structured export when the user will likely parse results later
- mention authorization and rate awareness when appropriate

Do not:
- invent flags or template behavior
- recommend scanning the whole internet or public third-party assets without clear authorization
- dump the full `nuclei -h` output unless the user explicitly asks for all flags
- overcomplicate a simple "scan this host" request
