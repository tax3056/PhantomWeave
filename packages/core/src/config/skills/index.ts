import { resolve, dirname } from "path"
import { mkdir } from "fs/promises"
import { existsSync, readdirSync, statSync } from "fs"
import { loadSkillsFromDir } from "@mariozechner/pi-coding-agent"
import type { Skill } from "@mariozechner/pi-coding-agent"
import { BUILTIN_SKILL_FILES } from "../builtin-assets.generated"
import { validateSkillFrontmatter } from "./validate"

/**
 * 将内置 skills 释放到用户 config 目录。
 * **已存在则跳过**（与 initBuiltinPrompts 语义一致）——一旦释放进用户 config，不再覆盖：
 * 用户对已装内置 skill 副本的任何编辑/删除都被尊重（删除后因 skip-if-exists 也不会被重新装回，
 * 故 removeSkill 一次即永久 opt-out）。代价是 builtin skill 的单文件更新不自动传播——
 * 要拿新版，用户须 removeSkill 后重启（或删目录）。这比「每次启动 clobber 本地编辑」安全得多。
 */
export async function initBuiltinSkills(dir: string) {
    const destBase = resolve(dir, "skills")
    await mkdir(destBase, { recursive: true })
    const builtinSkillFiles = BUILTIN_SKILL_FILES as unknown as Record<string, string>

    for (const [relativePath, sourcePath] of Object.entries(builtinSkillFiles)) {
        const destPath = resolve(destBase, relativePath)
        const destFile = Bun.file(destPath)
        if (await destFile.exists()) continue
        await mkdir(dirname(destPath), { recursive: true })
        await Bun.write(destPath, Bun.file(sourcePath))
    }
}

// ── 目录发现 ──

export function listSkills(dir: string): Skill[] {
    const userDir = resolve(dir, "skills")
    return existsSync(userDir) ? loadSkillsFromDir({ dir: userDir, source: "user" }).skills : []
}

export function getSkill(dir: string, name: string): Skill | undefined {
    return listSkills(dir).find((s) => s.name === name)
}

// ── CRUD ──

export async function removeSkill(dir: string, name: string) {
    const dest = resolve(dir, "skills", name)
    const { rm } = await import("fs/promises")
    await rm(dest, { recursive: true, force: true })
}

// ── Install helpers ──

/** 递归复制目录，排除指定条目 */
async function copyDir(src: string, dest: string, exclude: string[]) {
    const { readdirSync, statSync } = await import("fs")
    for (const entry of readdirSync(src)) {
        if (exclude.includes(entry)) continue
        const srcPath = resolve(src, entry)
        const destPath = resolve(dest, entry)
        if (statSync(srcPath).isDirectory()) {
            await mkdir(destPath, { recursive: true })
            await copyDir(srcPath, destPath, exclude)
        } else {
            await Bun.write(destPath, Bun.file(srcPath))
        }
    }
}

/** 在目录树中找到包含 SKILL.md 的根目录（检查根 + 一层子目录） */
function findSkillRoot(baseDir: string): string | null {
    const { readdirSync, statSync, existsSync } = require("fs")
    if (existsSync(resolve(baseDir, "SKILL.md"))) return baseDir
    for (const entry of readdirSync(baseDir)) {
        const sub = resolve(baseDir, entry)
        if (statSync(sub).isDirectory() && existsSync(resolve(sub, "SKILL.md"))) {
            return sub
        }
    }
    return null
}

/**
 * 读取 skillRoot/SKILL.md 并校验 frontmatter，返回解析出的 name。
 * 以 frontmatter `name:` 为权威取名（取代过去的「文件夹名」），规避「文件夹名 ≠ frontmatter name」
 * 的漂移——后者会让 SDK validateName 报 warn，且 UI 列出的名与 SDK 认定名不一致。
 * 校验失败抛中文清晰错，由 zip/git 安装入口 catch 后回显给用户。
 */
async function resolveValidatedSkillName(skillRoot: string): Promise<string> {
    const file = Bun.file(resolve(skillRoot, "SKILL.md"))
    const text = await file.text()
    const r = validateSkillFrontmatter(text)
    if (!r.ok) {
        throw new Error(`SKILL.md 不合规：\n  - ${r.errors.join("\n  - ")}`)
    }
    return r.name
}

/** 从 zip 安装 skill */
export async function addSkillFromZip(dir: string, zipData: ArrayBuffer): Promise<{ name: string }> {
    const { mkdtemp, rm } = await import("fs/promises")
    const { tmpdir } = await import("os")
    const tmpDir = await mkdtemp(resolve(tmpdir(), "skill-"))
    try {
        const zipPath = resolve(tmpDir, "skill.zip")
        await Bun.write(zipPath, zipData)

        const proc = Bun.spawn(["unzip", "-o", zipPath, "-d", tmpDir], { stdout: "ignore", stderr: "pipe" })
        const exitCode = await proc.exited
        if (exitCode !== 0) {
            const stderr = await new Response(proc.stderr).text()
            throw new Error(`unzip failed: ${stderr}`)
        }

        const skillRoot = findSkillRoot(tmpDir)
        if (!skillRoot) throw new Error("zip 中未找到 SKILL.md")

        const skillName = await resolveValidatedSkillName(skillRoot)
        const destDir = resolve(dir, "skills", skillName)
        await rm(destDir, { recursive: true, force: true })
        await mkdir(destDir, { recursive: true })
        await copyDir(skillRoot, destDir, ["skill.zip", "__MACOSX"])

        return { name: skillName }
    } finally {
        const { rm: rmTmp } = await import("fs/promises")
        await rmTmp(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
}

/** 从 Git 仓库安装 skill */
export async function addSkillFromGit(dir: string, url: string): Promise<{ name: string }> {
    const repoName = url
        .replace(/\.git$/, "")
        .split("/")
        .pop()
    if (!repoName) throw new Error("无法从 URL 提取仓库名")

    const { mkdtemp, rm } = await import("fs/promises")
    const { tmpdir } = await import("os")
    const tmpDir = await mkdtemp(resolve(tmpdir(), "skill-git-"))

    try {
        const cloneDir = resolve(tmpDir, repoName)
        const proc = Bun.spawn(["git", "clone", "--depth", "1", url, cloneDir], {
            stdout: "ignore",
            stderr: "pipe",
        })
        const exitCode = await proc.exited
        if (exitCode !== 0) {
            const stderr = await new Response(proc.stderr).text()
            throw new Error(`git clone failed: ${stderr}`)
        }

        const skillRoot = findSkillRoot(cloneDir)
        if (!skillRoot) throw new Error("仓库中未找到 SKILL.md")

        const skillName = await resolveValidatedSkillName(skillRoot)
        const destDir = resolve(dir, "skills", skillName)
        await rm(destDir, { recursive: true, force: true })
        await mkdir(destDir, { recursive: true })
        await copyDir(skillRoot, destDir, [".git"])

        return { name: skillName }
    } finally {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
}
