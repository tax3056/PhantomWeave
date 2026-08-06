# 扫描命令 recipes / 短示例 / 更新与调试命令

> 本文件保存 nuclei-skill 各场景的具体命令 recipes 与短示例。SKILL.md 路由器定位到本文件后 `read` 取细节，不在正文注入。

## Command patterns

### Single target web scan

Use for one URL or host.

```bash
nuclei -u https://target.example
```

If the user wants a narrower run, add template filters instead of scanning the full template set.

Example:

```bash
nuclei -u https://target.example -tags cve,exposure -severity medium,high,critical
```

### Scan a list of targets

Use when the user already has URLs or hosts in a file.

```bash
nuclei -l targets.txt -severity high,critical -jsonl-export findings.jsonl
```

This is a strong default for batch scans because the JSONL export is easy to consume later.

### Run specific template directories or files

Use when the user knows exactly which templates to run.

```bash
nuclei -u https://target.example -t http/cves/ -t ssl/
```

Or for a local custom template:

```bash
nuclei -u https://target.example -t /path/to/template.yaml
```

### Run a custom template safely

Encourage validation first.

```bash
nuclei -validate -t /path/to/template.yaml
```

Then run it:

```bash
nuclei -u https://target.example -t /path/to/template.yaml
```

If syntax issues appear and the user explicitly wants to test a draft, mention `-nss` only as a debugging aid, not as the default.

### Filter by tags, severity, protocol type, or template id

Use this when the user wants control without naming exact files.

```bash
nuclei -l targets.txt -tags exposure,tech -severity low,medium,high -pt http,ssl
```

Useful filters:
- `-tags`: choose topic or use case
- `-severity`: narrow by impact
- `-pt`: narrow by protocol type
- `-id`: run exact template ids or wildcard-matching ids
- `-etags`, `-exclude-severity`, `-exclude-id`, `-et`: remove noisy or unwanted templates

### Automatic scan mode

Use when the user wants a quick web scan and does not know which tags to choose.

```bash
nuclei -u https://target.example -as
```

Explain that `-as` uses technology detection to map to relevant tags. It is convenient, but not a substitute for carefully chosen templates in a focused assessment.

### Authenticated scan

Use when the target requires cookies, bearer tokens, or custom headers.

Header-based example:

```bash
nuclei -u https://target.example -H 'Authorization: Bearer <token>' -H 'Cookie: session=<value>' -tags exposure
```

Secret-file example:

```bash
nuclei -u https://target.example -sf secrets.yaml -ps
```

Prefer a secret file when the user is running repeated authenticated scans or wants cleaner command history.

### Redirect behavior

Use when behavior depends on redirects.

```bash
nuclei -u https://target.example -fr -mr 5
```

Or if redirects are getting in the way:

```bash
nuclei -u https://target.example -dr
```

### Machine-readable exports

Use when the user wants integration with scripts, CI, dashboards, or review workflows.

```bash
nuclei -l targets.txt -severity medium,high,critical -jsonl-export nuclei-findings.jsonl
```

Other common exports:
- `-json-export results.json`
- `-markdown-export report-dir/`
- `-sarif-export results.sarif`

If the user wants only findings in terminal output, mention `-silent`.

### Debugging a confusing scan

Use only when the user is actively troubleshooting.

```bash
nuclei -u https://target.example -t /path/to/template.yaml -debug -vv -validate
```

Useful debug flags:
- `-debug`, `-dreq`, `-dresp`
- `-vv` to show loaded templates
- `-ms` to display matcher status
- `-svd` to inspect variable dumps when template logic is involved
- `-hc` for health checks

Do not lead with debug flags in normal usage.

### Updating engine or templates

Use when findings seem stale or the user asks how to update.

```bash
nuclei -ut
```

Engine update:

```bash
nuclei -up
```

If the user manages templates in a custom directory, add `-ud <dir>`.

## Short examples

**Example 1**
Input: 帮我写一个 nuclei 命令，扫 `targets.txt` 里所有站点，只看高危和严重，输出成 jsonl

Output:

```bash
nuclei -l targets.txt -severity high,critical -jsonl-export findings.jsonl
```

Reasoning to include briefly: batch input with `-l`, severity filter, JSONL export for later processing.

**Example 2**
Input: 我有一个本地模板 `./templates/test.yaml`，想先检查模板语法再跑 `https://demo.test`

Output:

```bash
nuclei -validate -t ./templates/test.yaml
nuclei -u https://demo.test -t ./templates/test.yaml
```

Reasoning to include briefly: validate first, then run on the single target.

**Example 3**
Input: `nuclei` 怎么只跑跟 exposure 相关的模板，并带上登录 Cookie？

Output:

```bash
nuclei -u https://target.example -tags exposure -H 'Cookie: session=<value>'
```

Reasoning to include briefly: tag-based narrowing plus auth header/cookie.
