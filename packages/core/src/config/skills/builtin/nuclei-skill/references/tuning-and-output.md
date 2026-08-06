# 速率/规模调优 / 输出解读 / 排障启发式

> 本文件保存 nuclei-skill 的执行控制、输出解读、排障逻辑。SKILL.md 路由器定位到本文件后 `read` 取细节。

## Rate and scale guidance

Nuclei is fast. That is useful, but it also means the wrong defaults can hit too hard.

- For sensitive internal environments, suggest lowering `-rl`, `-c`, or `-bs`.
- For unstable targets, mention `-timeout`, `-retries`, and `-mhe`.
- For very large input sets, prefer a file input, structured outputs, and explicit template filters.
- If the user asks how to avoid duplicate work, mention `-project` and optionally `-project-path`.

Example conservative batch command:

```bash
nuclei -l targets.txt -tags cve -severity high,critical -rl 20 -c 10 -bs 10 -jsonl-export findings.jsonl
```

执行控制旋钮速查:

| 旋钮 | 作用 | 调小场景 |
|------|------|----------|
| `-rl` | 每秒请求数 | 敏感内网、薄弱目标 |
| `-c`  | 并发模板数 | 不耐并发的目标 |
| `-bs` | 批次大小 | 带宽/资源受限 |
| `-timeout` | 单请求超时 | 慢链路、不稳定目标 |
| `-retries` | 失败重试 | 不稳定目标 |
| `-mhe` | 最大 host 错误数 | 避免单 host 拖垮整批 |
| `-project` / `-project-path` | 去重/缓存 | 重复扫描避免重复工作 |

## Output interpretation

When the user asks how to read results, explain briefly:

- Template ID and matched result indicate what triggered.
- Severity helps prioritize, but template context still matters.
- Request/response storage is optional with `-sresp` or `-srd` and can aid triage.
- JSONL is usually the best export for later parsing.

If the user asks about including raw request/response pairs in output, mention that JSON/JSONL/Markdown output behavior is controlled by the raw-output flags, and that omitting raw data can be preferable for portability or privacy.

## Troubleshooting heuristics

When `nuclei` behaves unexpectedly, check these in order:

1. Input shape is wrong
- wrong target format
- forgot `-l` for file input
- should have used `-im burp`, `-im openapi`, or similar

2. Template selection is wrong
- wrong tag or severity filter
- forgot `-headless`, `-code`, `-file`, or another capability gate
- template path is wrong

3. Auth or request context is missing
- required header/cookie absent
- secret file not loaded
- redirects need `-fr` or should be disabled

4. Output expectation is wrong
- user wants JSONL but only terminal output is enabled
- user needs stored responses and did not use `-sresp`

5. Runtime pressure is too high
- rate/concurrency too aggressive
- timeout too low

When helpful, recommend a minimal diagnostic command instead of a long theory explanation.
