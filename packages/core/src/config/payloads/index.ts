import { resolve, basename } from "path"
import { mkdir, rm } from "fs/promises"
import { existsSync, readdirSync, statSync } from "fs"

// ── 共享 Payload 库 ──
//
// 存放哥斯拉 webshell、ysoserial/Shiro/fastjson 反序列化 gadget chain 等
// 攻击载荷文件。宿主侧统一保管在 ~/.tch-agent/payloads/，启动 solver 时
// 只读 bind-mount 到容器 /payloads，所有 solver 共享同一份。
//
// 与 skills/ 同构：readdirSync 枚举、Bun.write 落盘、basename 防路径穿越。

/** 单个 payload 条目（UI 列表展示用） */
export interface PayloadEntry {
    /** 文件名（basename，不含路径） */
    name: string
    /** 字节大小 */
    size: number
    /** 最后修改时间（ISO 字符串） */
    modifiedAt: string
}

/** 校验文件名：必须是不含路径分隔符的 basename，拒绝路径穿越。 */
function assertSafeName(rawName: string): string {
    const text = rawName.trim()
    if (!text) throw new Error("payload name must be non-empty")
    if (text !== basename(text)) {
        throw new Error(`payload name must be a bare filename, got: ${rawName}`)
    }
    if (/[\\/]/.test(text)) {
        throw new Error(`payload name must not contain path separators: ${rawName}`)
    }
    return text
}

/** payloads 目录绝对路径（configDir 下的 `payloads/`） */
function payloadsDir(dir: string): string {
    return resolve(dir, "payloads")
}

/** 列出所有 payload 文件（跳过子目录与隐藏文件） */
export async function listPayloads(dir: string): Promise<PayloadEntry[]> {
    const target = payloadsDir(dir)
    if (!existsSync(target)) return []
    const entries = readdirSync(target)
    const result: PayloadEntry[] = []
    for (const name of entries) {
        if (name.startsWith(".")) continue
        const filePath = resolve(target, name)
        const stats = statSync(filePath)
        if (!stats.isFile()) continue
        result.push({
            name,
            size: stats.size,
            modifiedAt: stats.mtime.toISOString(),
        })
    }
    return result.sort((a, b) => a.name.localeCompare(b.name))
}

/** 获取单个 payload 的绝对路径（供下载接口使用） */
export function getPayloadPath(dir: string, name: string): string {
    const safe = assertSafeName(name)
    return resolve(payloadsDir(dir), safe)
}

/**
 * 写入一个 payload 文件。重名覆盖（与 skills.addSkillFromZip removes-then-writes 一致）。
 * @param dir configDir
 * @param filename 用户上传的原始文件名（会被 basename 规整）
 * @param buffer 文件内容
 */
export async function addPayload(dir: string, filename: string, buffer: ArrayBuffer | Uint8Array): Promise<{ name: string }> {
    const safe = assertSafeName(filename)
    const target = payloadsDir(dir)
    await mkdir(target, { recursive: true })
    const dest = resolve(target, safe)
    await Bun.write(dest, buffer)
    return { name: safe }
}

/** 删除一个 payload 文件 */
export async function removePayload(dir: string, name: string): Promise<void> {
    const safe = assertSafeName(name)
    await rm(resolve(payloadsDir(dir), safe), { force: true })
}
