// 蒸馏/util 共用的小工具

export function getProvenanceFetchAt(fetchedAt?: string): string {
    if (fetchedAt) return fetchedAt
    return new Date().toISOString()
}

/** 限制字符串长度，超长截断加省略号 */
export function truncate(text: string, max: number): string {
    if (text.length <= max) return text
    return text.slice(0, max - 1) + "…"
}

/** 简易 slug 化，用于 skillName / promptName */
export function slugify(text: string): string {
    return text
        .toLowerCase()
        .trim()
        .replace(/[^\w\s-]/g, "")
        .replace(/[\s_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48)
}
