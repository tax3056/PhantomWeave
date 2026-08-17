// Skill frontmatter 校验器：作为 SDK 内置校验（skills.js validateName/validateDescription）
// 的**前置 + 可见**版本。SDK 对畸形 frontmatter 只 warn 后静默 `skill: null` 丢弃，
// 导致坏 skill 装进磁盘却永不出现——本模块在生成器/安装/evolve 落盘前 hard-fail，
// 把「静默丢失」变成「立即可见的中文错误」。
//
// 规则与 SDK skills.js 对齐（MAX_NAME_LENGTH=64 / MAX_DESCRIPTION_LENGTH=1024），
// 并额外拒绝不被 loader 消费的惰性字段（tags/compatibility/allowed-tools）——
// 它们在 YAML 里会被解析但 SDK 从不读取，留着只会误导维护者以为是生效配置。
// 详见 packages/core/assets/skills/README.md。

import { parseFrontmatter } from "@mariozechner/pi-coding-agent"

export const MAX_SKILL_NAME_LENGTH = 64
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024

/** name 必须全小写、数字、连字符；无首尾/连续连字符。与 SDK validateName 一致。 */
const NAME_RE = /^[a-z0-9-]+$/

/** 不被 loader 消费的惰性 frontmatter 字段——留着误导，校验时拒绝。 */
const INERT_FIELDS = ["tags", "compatibility", "allowed-tools"] as const

export type SkillValidationResult = { ok: true; name: string } | { ok: false; errors: string[] }

/**
 * 校验一段 SKILL.md 文本的 frontmatter。
 * @returns ok 时附带解析出的 name（供安装取名复用，绕开「用文件夹名」漂移）。
 */
export function validateSkillFrontmatter(fileText: string): SkillValidationResult {
    const errors: string[] = []
    let parsed: { frontmatter: Record<string, unknown>; body: string }

    try {
        parsed = parseFrontmatter<Record<string, unknown>>(fileText)
    } catch {
        return { ok: false, errors: ["frontmatter 解析失败：必须是 `---\\n...\\n---\\n` 包裹的合法 YAML"] }
    }

    const fm = parsed.frontmatter ?? {}
    const hasFence = /^\s*---\s*\n[\s\S]*?\n---\s*(\n|$)/.test(fileText)
    if (!hasFence) {
        return { ok: false, errors: ["缺少 frontmatter：SKILL.md 必须以 `---\\n...\\n---\\n` 开头"] }
    }

    // ── name ──
    const name = fm.name
    if (typeof name !== "string" || name.trim() === "") {
        errors.push("缺少必填字段 `name`")
    } else if (!NAME_RE.test(name)) {
        errors.push(`\`name\` 只能含小写字母/数字/连字符（正则 ${NAME_RE}），当前值：${JSON.stringify(name)}`)
    } else if (name.startsWith("-") || name.endsWith("-")) {
        errors.push(`\`name\` 首尾不能是连字符，当前值：${JSON.stringify(name)}`)
    } else if (name.includes("--")) {
        errors.push(`\`name\` 不能含连续连字符，当前值：${JSON.stringify(name)}`)
    } else if (name.length > MAX_SKILL_NAME_LENGTH) {
        errors.push(`\`name\` 长度 ${name.length} 超过上限 ${MAX_SKILL_NAME_LENGTH}`)
    }

    // ── description ──
    const desc = fm.description
    if (typeof desc !== "string" || desc.trim() === "") {
        errors.push("缺少必填字段 `description`（非空、≤1024 字符）")
    } else if (desc.length > MAX_SKILL_DESCRIPTION_LENGTH) {
        errors.push(`\`description\` 长度 ${desc.length} 超过上限 ${MAX_SKILL_DESCRIPTION_LENGTH}——把细节移入正文 body`)

    }

    // ── disable-model-invocation（可选布尔）──
    if ("disable-model-invocation" in fm) {
        const v = fm["disable-model-invocation"]
        if (typeof v !== "boolean") {
            errors.push(`\`disable-model-invocation\` 必须是 boolean，当前类型：${typeof v}`)
        }
    }

    // ── 拒绝惰性字段 ──
    for (const f of INERT_FIELDS) {
        if (f in fm) {
            errors.push(`字段 \`${f}\` 不被 loader 消费（SDK 只读 name/description/disable-model-invocation），请删除`)
        }
    }

    if (errors.length > 0) return { ok: false, errors }
    return { ok: true, name: name as string }
}

/** 校验失败时抛错（供生成器/evolve 等不 catch 的调用点）。 */
export function assertSkillFrontmatter(fileText: string, context = "skill"): string {
    const r = validateSkillFrontmatter(fileText)
    if (!r.ok) {
        throw new Error(`${context} frontmatter 校验失败：\n  - ${r.errors.join("\n  - ")}`)
    }
    return r.name
}
