# Skill 添加规范

本目录是内置 skill 资产根目录：`packages/core/assets/skills/builtin/<skill-name>/SKILL.md`。
仅作源码树资产——`scripts/generate-builtin-assets.ts` 打包成 `builtin-assets.generated.ts`，
CLI 启动时 `initBuiltinSkills` 释放到用户 `~/.tch-agent/config/skills/`。

## Frontmatter schema（SDK 实读，唯一权威三项）

```
---
name: <kebab-case-id>           # 必填。^[a-z0-9-]+$，无首尾/连续连字符，≤64 字符，必须 == 目录名
description: <场景判定描述>      # 必填。非空、≤1024 字符。写「做什么/何时触发」，不写命令清单
disable-model-invocation: true # 可选布尔。true=不进 system prompt 的 available_skills（仅程式调用）
---
```

SDK 只读这三项。**禁止使用**以下「惰性字段」——它们会被 YAML 解析但 loader **从不消费**，留着只会误导：

- `tags:`、`compatibility:`（含嵌套 `tools:`）、`allowed-tools:`

校验由 [`packages/core/src/config/skills/validate.ts`](../../src/config/skills/validate.ts) 在三处执行：
生成器（build/启动期）、zip/git 安装、evolve 蒸馏落盘。畸形 frontmatter **hard-fail**（把 SDK 的「warn 后静默 `skill: null` 丢弃」变成中文可见错误）。

> 超过 1024 的描述细节请移入正文 body（body 不受限）。

## 目录布局

```
<skill-name>/
├── SKILL.md              # 必需。frontmatter + 正文（=渐进式披露的入口）
├── references/           # 可选。按场景拆分的命令/细节文档（kebab-case 或数字前缀命名均可）
│   ├── 01-recon-enum.md
│   └── sqlmap-workflow.md
└── （其它资产：scripts/、dicts/、evals/ 等，生成器按扩展名打包）
```

references 存储：每个 skill 可有 `references/*.md`（23/34 有）。**11 个无 references 的 skill**，正文需自包含。

## 渐进式披露机制（如何被 agent 用）

- `formatSkillsForPrompt`（SDK）只在 system prompt 放 `<available_skills><skill><name>…<description>…<location>…`——**name + description + 绝对路径**，不含正文。
- agent 遇到对应情况自行 `read` SKILL.md 全文 / references 文件（故用 skills 的 prompt 会自动注入 `read` 工具）。
- 所以 description 是「触发判定」、正文/references 是「执行细节」——两者职责不要混。

## Prompt 如何选 skill

prompt frontmatter（`packages/core/src/config/prompts/builtin/*.md`）二选一：

- `skillsMode: all` —— 跳过白名单，全部已装 skill 的 name+description 进 prompt，agent 自选 read（广搜场景：autonomous-pentest / vuln-mining）。
- `skills: [a, b]` —— 白名单，只放列出的 skill（收敛 scope 场景：code-audit / evasion 等）。

## 添加一个新 skill 的步骤

1. `cp -r _template <skill-name>`，改名 `name:` 与目录名一致（目录名 == frontmatter name）。
2. 写 description（场景判定）+ 正文/references（执行细节）。
3. 跑 `bun run scripts/generate-builtin-assets.ts`——校验器会校验所有 builtin，畸形即红。
4. 需要被某 prompt 用到，就在该 prompt 加 `skills: [skill-name]` 或把该 prompt 设 `skillsMode: all`。
5. （可选）需要在 solver 容器内可用——builtin skill 会随二进制打包进容器，无需额外操作。

## 注意点

- `_template/` 是样板骨架，不参与打包——`collectFiles` 跳过 `_` 前缀目录（见 generate-builtin-assets.ts:20），故不会被 `initBuiltinSkills` 当真 skill 装进用户 config。
- 改完 builtin skill 后**必须重跑生成器**，否则 `builtin-assets.generated.ts` 不会更新。
