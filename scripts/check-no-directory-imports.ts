// scripts/check-no-directory-imports.ts
// check:no-directory-imports —— 禁止"目录导入"(应 import 具体 .ts/.tsx 文件)。
//
// 历史上根 package.json 引用了本脚本但文件缺失,导致 `bun run typecheck`
// 第二步必失败。现补齐实现。
//
// 规则:
//   ✗ import { x } from "./evolve"        ← 目录导入(隐式找 index)
//   ✓ import { x } from "./evolve/index"  ← 显式文件(允许)
//   ✓ import { x } from "./types"         ← 若 ./types 是文件(types.ts)而非目录,放行
//   ✓ 外部包 "@tch/core"、"bun:bun" 等不动
//
// 只扫 packages/*/src、apps/*/src 的 .ts/.tsx。忽略 node_modules。
// 命中即打印 file:line 并 exit 1;全过 exit 0。

import { Glob } from "bun"
import { resolve, dirname, join } from "node:path"
import { existsSync, statSync } from "node:fs"

const ROOT = resolve(import.meta.dir, "..")

// 命中目录导入的行:from "./xxx" 或 from "../xxx" (相对路径,无扩展名,且非裸包)
// 裸包(@scope/x、bun:x、node:x、相对带扩展)不匹配。
const IMPORT_RE = /(?:from|import\s*\()\s*["'](\.{1,2}\/[^"']+)["']/g

interface Hit { file: string; line: number; col: number; spec: string }

const hits: Hit[] = []

function isDirectoryImport(spec: string, fromFile: string): boolean {
    // 带扩展名 → 不是目录导入
    if (/\.[a-z0-9]+$/i.test(spec)) return false
    // 解析相对 fromFile
    const resolved = resolve(dirname(fromFile), spec)
    // 若 resolved 本身是文件(如 ./types → types.ts)→ 放行
    try {
        if (existsSync(resolved) && statSync(resolved).isFile()) return false
    } catch { /* fallthrough */ }
    // 若是目录:
    //   - 有 index.{ts,tsx,js} 在内 → TS/Bun 会隐式解析(barrel),命中目录导入
    //   - 否则(空目录/无 index)→ 不算
    try {
        if (existsSync(resolved) && statSync(resolved).isDirectory()) {
            for (const ext of ["ts", "tsx", "js", "jsx"]) {
                if (existsSync(join(resolved, `index.${ext}`))) return true
            }
            return false
        }
    } catch { /* fallthrough */ }
    // 既非文件也非目录(tsconfig paths 别名 / 虚拟模块)→ 放行
    return false
}

const globs = [
    "packages/*/src/**/*.{ts,tsx}",
    "apps/*/src/**/*.{ts,tsx}",
]

for (const pat of globs) {
    const g = new Bun.Glob(pat)
    for await (const file of g.scan({ cwd: ROOT, absolute: true })) {
        if (file.includes("/node_modules/")) continue
        const text = await Bun.file(file).text()
        const lines = text.split("\n")
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]
            let m: RegExpExecArray | null
            IMPORT_RE.lastIndex = 0
            while ((m = IMPORT_RE.exec(line)) !== null) {
                const spec = m[1]
                if (isDirectoryImport(spec, file)) {
                    hits.push({ file, line: i + 1, col: m.index + 1, spec })
                }
            }
        }
    }
}

if (hits.length === 0) {
    console.log("✓ check:no-directory-imports —— 无目录导入")
    process.exit(0)
}

console.error(`✗ check:no-directory-imports —— 发现 ${hits.length} 处目录导入(应 import 具体文件):\n`)
for (const h of hits) {
    const rel = h.file.replace(ROOT + "/", "")
    console.error(`  ${rel}:${h.line}:${h.col}  from "${h.spec}"`)
}
process.exit(1)
