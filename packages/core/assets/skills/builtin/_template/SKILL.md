---
name: my-skill
description: 一句话场景判定——做什么、何时触发。≤1024 字符，不写命令清单。
---

# My Skill — 标题

正文写执行细节、决策树、触发关键词清单（正文不受 1024 限制）。
agent 在 system prompt 只看到 name+description，遇到对应情况会 `read` 本文件取细节。

## 触发场景

- 关键词 / 场景判定（从 description 扩展）

## 执行流程

1. 步骤一
2. 步骤二

## Reference 文件索引（可选）

若有 `references/*.md`，按场景列提示 agent 何时 read 哪个：

| 场景 | 文件 |
|---|---|
| 子场景 A | `references/01-xxx.md` |
| 子场景 B | `references/02-yyy.md` |

> 注意：frontmatter 只认 `name` / `description` / `disable-model-invocation` 三项。
> **不要**加 `tags` / `compatibility` / `allowed-tools`——它们不被 loader 消费，会被校验器拒绝。
