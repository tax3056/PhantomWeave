/**
 * gen-codeindex.ts — 代码索引生成器（重跑可同步，防索引腐化）
 *
 * 产出两份索引（配合人工维护的 docs/code-index.md）：
 *   docs/symbols.md  —— 每 .ts/.tsx 文件的 export 符号 + 首行注释，供 grep 秒定位
 *   docs/files.md    —— 按目录聚合的文件数/行数剖面，供估规模
 *
 * 用法：bun run scripts/gen-codeindex.ts
 * 命名遵循 AGENTS.md（kebab-case）。纯只读，不改源码。
 */
import { readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const ROOT = import.meta.dir + "/..";
const OUT_SYMBOLS = ROOT + "/docs/symbols.md";
const OUT_FILES = ROOT + "/docs/files.md";

const SCAN: Array<{ pkg: string; base: string }> = [
  { pkg: "core", base: "packages/core/src" },
  { pkg: "ui-pentest", base: "packages/ui-pentest/src" },
  { pkg: "libs", base: "packages/libs" },
  { pkg: "apps", base: "apps" },
];

const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "examples", "generated", "assets-raw"]);
const ENTRY_NAMES = new Set([
  "index.ts", "server.ts", "server-standalone.ts", "main.tsx", "index.tsx", "app.tsx", "cli.ts",
]);

const RE_DECL =
  /(?:^|\n)\s*export\s+(?:default\s+)?(?:async\s+|abstract\s+)*(?:function|class|const|let|var|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
const RE_NAMED = /(?:^|\n)\s*export\s*\{([^}]+)\}/g;

async function walk(dir: string, acc: string[] = []): Promise<string[]> {
  let names: string[] = [];
  try { names = await readdir(dir); } catch { return acc; }
  for (const name of names) {
    const full = join(dir, name);
    let s;
    try { s = await stat(full); } catch { continue; }
    if (s.isDirectory()) { if (!SKIP_DIRS.has(name)) await walk(full, acc); }
    else if (s.isFile()) {
      if (name.endsWith(".d.ts")) continue;
      if (name.endsWith(".ts") || name.endsWith(".tsx")) acc.push(full);
    }
  }
  return acc;
}

function exportsOf(src: string): string[] {
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  RE_DECL.lastIndex = 0;
  while ((m = RE_DECL.exec(src))) out.add(m[1]);
  RE_NAMED.lastIndex = 0;
  while ((m = RE_NAMED.exec(src))) {
    for (let part of m[1].split(",")) {
      const segs = part.split(/\s+as\s+/);
      const last = segs[segs.length - 1].trim().replace(/[^A-Za-z0-9_$].*$/, "");
      if (last && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(last)) out.add(last);
    }
  }
  return [...out].sort();
}

function leadOf(src: string): string {
  const lines = src.split("\n");
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const raw = lines[i];
    const s = raw.replace(/^\s+/, "");
    if (!s) continue;
    if (s.startsWith("#!")) continue;
    if (/^\/\/\/?@/.test(s) || /^\/\/\s*@/.test(s)) continue;
    if (s.startsWith("/**") || s.startsWith("/*")) {
      let inner = s.replace(/^\/\*+\s*/, "").replace(/\*+\/\s*$/, "").trim();
      if (inner) return inner.slice(0, 110);
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        const l2 = lines[j].replace(/^\s*\*\s?/, "").trim();
        if (l2 && l2 !== "*/") return l2.replace(/\*\/\s*$/, "").slice(0, 110);
        if (l2.includes("*/")) return "";
      }
      return "";
    }
    if (s.startsWith("//")) {
      const c = s.replace(/^\/\/\s?/, "");
      return c ? c.slice(0, 110) : "";
    }
    return "";
  }
  return "";
}

interface Info { rel: string; pkg: string; dir: string; lines: number; exports: string[]; lead: string; entry: boolean; }

async function readInfo(full: string, pkg: string): Promise<Info> {
  const file = Bun.file(full);
  const src = await file.text();
  const rel = relative(ROOT, full).split(sep).join("/");
  const parts = rel.split("/");
  const dir = parts.slice(0, -1).join("/");
  const base = parts[parts.length - 1];
  return {
    rel, pkg, dir,
    lines: src.split("\n").length,
    exports: exportsOf(src),
    lead: leadOf(src),
    entry: ENTRY_NAMES.has(base),
  };
}

async function main() {
  const all: Info[] = [];
  for (const { pkg, base } of SCAN) {
    const root = join(ROOT, base);
    const files = await walk(root);
    const infos = await Promise.all(files.map((f) => readInfo(f, pkg)));
    all.push(...infos);
  }
  all.sort((a, b) => a.rel.localeCompare(b.rel));

  // ---- symbols.md ----
  const byPkg = new Map<string, Info[]>();
  for (const f of all) {
    if (!byPkg.has(f.pkg)) byPkg.set(f.pkg, []);
    byPkg.get(f.pkg)!.push(f);
  }
  let sym = "# 符号索引（自动生成，勿手改）\n\n";
  sym += "> 由 `scripts/gen-codeindex.ts` 抽取。每行：`文件 — exports — 首行注释`。\n";
  sym += "> 定位某符号：`grep \"符号名\" docs/symbols.md`。\n";
  sym += "> 入口文件用 ⭐ 标注。生成命令见 [code-index.md](code-index.md) §六。\n\n";
  for (const [pkg, list] of byPkg) {
    sym += `## ${pkg}  (${list.length} 文件)\n\n`;
    for (const f of list) {
      const star = f.entry ? "⭐ " : "";
      const ex = f.exports.length ? f.exports.join(", ") : "—";
      const lead = f.lead ? ` // ${f.lead}` : "";
      sym += `- ${star}\`${f.rel}\` — ${ex}${lead}\n`;
    }
    sym += "\n";
  }
  await Bun.write(OUT_SYMBOLS, sym);

  // ---- files.md ----
  const byDir = new Map<string, { files: number; lines: number }>();
  for (const f of all) {
    if (!byDir.has(f.dir)) byDir.set(f.dir, { files: 0, lines: 0 });
    const d = byDir.get(f.dir)!;
    d.files++; d.lines += f.lines;
  }
  const dirs = [...byDir.entries()].filter(([, v]) => v.lines > 0).sort((a, b) => b[1].lines - a[1].lines);
  let fmd = "# 文件规模剖面（自动生成）\n\n";
  fmd += "> 由 `scripts/gen-codeindex.ts` 统计。按目录聚合计行数（降序）。\n\n";
  fmd += "| 目录 | 文件数 | 行数 |\n| --- | ---: | ---: |\n";
  for (const [dir, v] of dirs) fmd += `| ${dir} | ${v.files} | ${v.lines} |\n`;
  await Bun.write(OUT_FILES, fmd);

  const totalFiles = all.length;
  const totalLines = all.reduce((s, f) => s + f.lines, 0);
  console.log(`✓ ${totalFiles} 文件 / ${totalLines} 行`);
  console.log(`  → ${relative(ROOT, OUT_SYMBOLS)}`);
  console.log(`  → ${relative(ROOT, OUT_FILES)}`);
}

main();
