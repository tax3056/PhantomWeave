All project conventions, Bun preferences, and code style rules are in [AGENTS.md](AGENTS.md).

## 读代码前先看索引（项目已超 15 万行，禁止整仓通读）

1. 先读 [docs/code-index.md](docs/code-index.md) 建全景——知道目标在哪个包/哪个目录、依赖方向、契约面。
2. 定位具体文件/符号：`grep "符号名" docs/symbols.md`（每文件的 export + 首行注释，脚本生成）。
3. 估规模：[docs/files.md](docs/files.md)（按目录的文件数/行数）。
4. 然后才用 Read / Grep 精读目标文件。

索引腐化后重跑同步：`bun run scripts/gen-codeindex.ts`。单点查文件可用 Grep/Glob 直查，无需通读 server.ts / lib/api.ts / components/。
