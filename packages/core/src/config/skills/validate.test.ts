import { test, expect } from "bun:test"
import {
    validateSkillFrontmatter,
    assertSkillFrontmatter,
    MAX_SKILL_DESCRIPTION_LENGTH,
} from "./validate"

/** 构造一段合法 frontmatter 的便捷器。 */
function skill(name: string, description: string, extra = ""): string {
    return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n# Skill body\n`
}

test("合法 frontmatter → ok + 返回 name", () => {
    const r = validateSkillFrontmatter(skill("valid-skill", "一个合法的技能描述。"))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.name).toBe("valid-skill")
})

test("合法 frontmatter + disable-model-invocation 布尔 → ok", () => {
    const r = validateSkillFrontmatter(`---\nname: hidden-skill\ndescription: 不暴露给模型自选\ndisable-model-invocation: true\n---\n`)
    expect(r.ok).toBe(true)
})

test("缺少 frontmatter 围栏 → 报错", () => {
    const r = validateSkillFrontmatter("# no frontmatter here\njust body")
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("frontmatter")
})

test("缺 name → 报错", () => {
    const r = validateSkillFrontmatter(`---\ndescription: 有描述但没名\n---\n`)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("name")
})

test("缺 description → 报错", () => {
    const r = validateSkillFrontmatter(`---\nname: no-desc\n---\n`)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("description")
})

test("name 含非法大写字母 → 报错", () => {
    const r = validateSkillFrontmatter(skill("BadName", "描述"))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("name")
})

test("name 首尾连字符 → 报错", () => {
    const r = validateSkillFrontmatter(skill("-leading", "描述"))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("连字符")
})

test("name 连续连字符 → 报错", () => {
    const r = validateSkillFrontmatter(skill("double--dash", "描述"))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("连续连字符")
})

test("description 超 1024 字符 → 报错并提示下沉正文", () => {
    const tooLong = "x".repeat(MAX_SKILL_DESCRIPTION_LENGTH + 1)
    const r = validateSkillFrontmatter(skill("too-long", tooLong))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("正文 body")
})

test("YAML 块标量 description（多行）正常解析并按拼接后长度校验", () => {
    // 块标量 | 会保留换行，parseFrontmatter 拼成单串；这里实测一段 <1024 的块
    const r = validateSkillFrontmatter(
        `---\nname: block-desc\ndescription: |\n  第一行描述。\n  第二行描述。\n---\n`,
    )
    expect(r.ok).toBe(true)
})

test("含惰性字段 tags → 报拒绝", () => {
    const r = validateSkillFrontmatter(`---\nname: tagged\ndescription: 描述\ntags:\n  - pentest\n---\n`)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("tags")
})

test("含惰性字段 compatibility → 报拒绝", () => {
    const r = validateSkillFrontmatter(`---\nname: compat\ndescription: 描述\ncompatibility:\n  tools: Bash\n---\n`)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("compatibility")
})

test("含惰性字段 allowed-tools → 报拒绝", () => {
    const r = validateSkillFrontmatter(`---\nname: at\ndescription: 描述\nallowed-tools: Bash(npx x:*)\n---\n`)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("allowed-tools")
})

test("disable-model-invocation 非布尔 → 报错", () => {
    const r = validateSkillFrontmatter(`---\nname: bad-flag\ndescription: 描述\ndisable-model-invocation: "yes"\n---\n`)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(" ")).toContain("disable-model-invocation")
})

test("assertSkillFrontmatter 合法 → 返回 name", () => {
    expect(assertSkillFrontmatter(skill("assert-ok", "描述"), "test")).toBe("assert-ok")
})

test("assertSkillFrontmatter 畸形 → 抛错含 context", () => {
    expect(() => assertSkillFrontmatter(skill("BAD", "描述"), "my-skill")).toThrow(/my-skill.*校验失败/s)
})
