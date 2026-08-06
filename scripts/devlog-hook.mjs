// Auto-maintained development log. Runs as a Claude Code "Stop" hook.
//
// On every stop it diffs the watched source tree (packages/apps/scripts/docs +
// repo-root configs) against the last snapshot (mtime + size + line-count) and
// appends one compact delta block to docs/devlog.md. No LLM, no network, no
// blocking — it always exits 0 with empty stdout so Claude stops normally.
//
// First run establishes a silent baseline. Steady-state stops with no changes
// do zero file reads and append nothing. Snapshot: .claude/devlog.state.json.

import { readdirSync, statSync } from "node:fs"
import { resolve, join, relative, extname } from "node:path"

const REPO_ROOT = resolve(import.meta.dir, "..")
const DEVLOG = join(REPO_ROOT, "docs/devlog.md")
const STATE = join(REPO_ROOT, ".claude/devlog.state.json")
const ERR_LOG = join(REPO_ROOT, ".claude/devlog-hook.log")

const WATCH_ROOTS = ["apps", "packages", "scripts", "docs"]
const TOP_FILES = [
    "AGENTS.md", "CLAUDE.md", "ARCHITECTURE.md",
    "package.json", "bunfig.toml", "tsconfig.json",
    "docker-compose.yml", "Dockerfile", "dockerfile",
    ".dockerignore", ".gitignore",
]
const SKIP_DIRS = new Set(["node_modules", "dist", ".bun", ".git", "build", ".cache", "pi-docs"])
const EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".yaml", ".yml", ".html", ".css", ".toml"])
const EXACT_SKIP = new Set([DEVLOG, STATE, ERR_LOG])
const MAX_BLOCKS = 400

function ts() {
    return new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC"
}

function relOf(abs) {
    // Normalize to forward slashes so areaOf / split("/") work on both
    // POSIX (WSL-native) and Windows (UNC backslash) path forms.
    return relative(REPO_ROOT, abs).replace(/\\/g, "/")
}

function areaOf(rel) {
    if (rel.startsWith("packages/core/")) return "core"
    if (rel.startsWith("packages/ui-web/")) return "ui-web"
    if (rel.startsWith("packages/ui-tui/")) return "ui-tui"
    if (rel.startsWith("packages/ui-pentest/")) return "ui-pentest"
    if (rel.startsWith("packages/libs/")) return "libs"
    if (rel.startsWith("apps/")) return "cli"
    if (rel.startsWith("scripts/")) return "scripts"
    if (rel.startsWith("docs/")) return "docs"
    return "root"
}

function walk(dir, out) {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
        if (e.name.startsWith(".")) continue // skip .git .bun .cache .claude .env etc.
        const full = join(dir, e.name)
        if (e.isDirectory()) {
            if (SKIP_DIRS.has(e.name)) continue
            walk(full, out)
        } else if (e.isFile()) {
            if (!EXT.has(extname(e.name).toLowerCase())) continue
            if (!EXACT_SKIP.has(full)) out.push(full)
        }
    }
}

function collectPaths() {
    const out = []
    for (const r of WATCH_ROOTS) walk(join(REPO_ROOT, r), out)
    for (const f of TOP_FILES) {
        const full = join(REPO_ROOT, f)
        if (!EXACT_SKIP.has(full)) out.push(full)
    }
    return out
}

async function countLines(path) {
    try {
        const text = await Bun.file(path).text()
        return text.split("\n").length
    } catch {
        return 0
    }
}

async function buildCurrent(prevState) {
    const prev = prevState.files || {}
    const current = {}
    const changed = [] // { rel, status, delta }
    const paths = collectPaths()
    const seen = new Set()

    for (const abs of paths) {
        seen.add(abs)
        let st
        try { st = statSync(abs) } catch { continue }
        const rel = relOf(abs)
        const p = prev[abs]
        const unchanged = p && p.mtime === Math.floor(st.mtimeMs) && p.size === st.size
        if (unchanged) {
            current[abs] = p
            continue
        }
        // changed or new
        const lines = await countLines(abs)
        const entry = { mtime: Math.floor(st.mtimeMs), size: st.size, lines }
        current[abs] = entry
        if (!p) {
            changed.push({ rel, status: "new", delta: lines })
        } else {
            changed.push({ rel, status: "M", delta: lines - p.lines })
        }
    }
    // deletions
    for (const abs of Object.keys(prev)) {
        if (!seen.has(abs)) {
            const rel = relOf(abs)
            changed.push({ rel, status: "del", delta: -prev[abs].lines })
        }
    }
    return { current, changed }
}

function fmtDelta(c) {
    if (c.status === "new") return "new"
    if (c.status === "del") return "del"
    if (c.delta === 0) return "M"
    return (c.delta > 0 ? "+" : "") + c.delta
}

function summarize(changed) {
    // group by area, preserve a stable order
    const order = ["core", "ui-web", "ui-tui", "ui-pentest", "libs", "cli", "scripts", "docs", "root"]
    const groups = {}
    for (const c of changed) {
        const a = areaOf(c.rel)
        ;(groups[a] ||= []).push(c)
    }
    const lines = []
    for (const a of order) {
        const items = groups[a]
        if (!items) continue
        const fileLines = items
            .slice(0, 4)
            .map((c) => {
                const seg = c.rel.split("/")
                const short = seg.slice(-2).join("/")
                return `${short} (${fmtDelta(c)})`
            })
        let head = `- ${a} ×${items.length}: ${fileLines.join(", ")}`
        if (items.length > 4) head += ` +${items.length - 4} more`
        lines.push(head)
    }
    return lines.join("\n")
}

function baselineBlock(fileCount, tally) {
    const parts = Object.entries(tally)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}=${v}`)
        .join(", ")
    return (
        `### · ${ts()} — devlog initialized\n` +
        `- baseline: ${fileCount} files (${parts}).\n` +
        `- subsequent stops append deltas automatically below.`
    )
}

function changeBlock(changed) {
    return `### · ${ts()} · ${changed.length} changed\n` + summarize(changed)
}

const HEADER = `# Devlog — tch-agent (BreachWeave-main)

Auto-maintained by \`scripts/devlog-hook.mjs\` (a Claude Code Stop hook). Each
entry is a compact delta of what changed in the source tree since the previous
stop. Newest entries are at the **bottom** — read bottom-up to get up to speed.

**Format**
- \`### · <ts>\` — machine delta (file list + net line delta: \`+N\` / \`-N\` / \`new\` / \`del\`).
- \`### 📌 <ts> · <title>\` — hand-written milestone (what & why, 1-2 sentences). Add these after significant features/fixes.
- Snapshot: \`.claude/devlog.state.json\` (script-managed, do not edit).

**Workflow**: before exploring source, read this file bottom-up.

---
`

function capBlocks(text, max) {
    const parts = text.split(/(?=^### )/m)
    if (parts.length - 1 <= max) return text
    return parts[0] + parts.slice(parts.length - max).join("")
}

async function readState() {
    try {
        const text = await Bun.file(STATE).text()
        return JSON.parse(text)
    } catch {
        return { files: {} }
    }
}

async function appendDevlog(block) {
    const file = Bun.file(DEVLOG)
    const exists = await file.exists()
    const prev = exists ? await file.text() : ""
    const base = exists && prev.includes("# Devlog —") ? prev : HEADER
    let next = base + (base.endsWith("\n") ? "" : "\n") + block + "\n"
    next = capBlocks(next, MAX_BLOCKS)
    await Bun.write(DEVLOG, next)
}

async function writeState(state) {
    await Bun.write(STATE, JSON.stringify(state, null, 2))
}

async function logErr(msg) {
    try { await Bun.write(ERR_LOG, `[${ts()}] ${msg}\n`, true) } catch {}
}

async function main() {
    const state = await readState()
    const firstRun = !state.files || Object.keys(state.files).length === 0
    const { current, changed } = await buildCurrent(state)

    if (firstRun) {
        const tally = {}
        for (const abs of Object.keys(current)) {
            const a = areaOf(relOf(abs))
            tally[a] = (tally[a] || 0) + 1
        }
        const block = baselineBlock(Object.keys(current).length, tally)
        await appendDevlog(block)
        await writeState({ files: current, lastRun: ts() })
        return
    }

    if (changed.length === 0) return // nothing to log, no state rewrite needed

    await appendDevlog(changeBlock(changed))
    await writeState({ files: current, lastRun: ts() })
}

try {
    await main()
} catch (err) {
    await logErr(err?.stack || String(err))
    // never block the stop
}
process.exit(0)
