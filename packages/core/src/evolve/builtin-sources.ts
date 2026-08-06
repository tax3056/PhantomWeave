// ── 内置采集源（GitHub releases + CTF writeup） ──
// 不自动注册：由 evolve/index.ts 的 initBuiltinSources() 显式注册，
// 这样测试/自定义环境可以完全不挂内置源。

import type { EvolveSource, IngestItem } from "./sources"
import { registerSource, removeSource } from "./sources"

// ── GitHub Release 源 ──
// 监听指定仓库的 release。需要 GITHUB_TOKEN（可选，提升限额）。
// 默认监听几个高价值安全自动化项目；用户可调用 registerGitHubSource 增补。

export interface GitHubSourceConfig {
    id: string
    repo: string // owner/name
    /** 把 release 转成正文 */
    renderBody?: (release: GitHubRelease) => string
}

export interface GitHubRelease {
    tag_name: string
    name: string
    body: string
    html_url: string
    published_at: string
    prerelease: boolean
}

function defaultRenderBody(release: GitHubRelease): string {
    return [`# ${release.name} (${release.tag_name})`, "", release.body ?? "", "", `Source: ${release.html_url}`].join("\n")
}

async function fetchGitHubReleases(repo: string, opts: { limit?: number; since?: string }): Promise<GitHubRelease[]> {
    const limit = Math.min(opts.limit ?? 20, 100)
    const url = `https://api.github.com/repos/${repo}/releases?per_page=${limit}`
    const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": "tch-agent-evolve",
    }
    const token = process.env.GITHUB_TOKEN?.trim()
    if (token) headers.Authorization = `Bearer ${token}`

    const res = await fetch(url, { headers })
    if (!res.ok) {
        throw new Error(`GitHub releases ${repo} HTTP ${res.status}: ${await res.text().catch(() => "")}`)
    }
    const releases = (await res.json()) as GitHubRelease[]
    if (opts.since) {
        const sinceTs = Date.parse(opts.since)
        return releases.filter((r) => Date.parse(r.published_at) > sinceTs)
    }
    return releases
}

export function createGitHubSource(config: GitHubSourceConfig): EvolveSource {
    return {
        id: config.id,
        type: "github",
        async fetch({ limit, since }): Promise<IngestItem[]> {
            const releases = await fetchGitHubReleases(config.repo, { limit, since })
            return releases.map((release) => ({
                title: `${config.repo} ${release.tag_name}`,
                content: (config.renderBody ?? defaultRenderBody)(release),
                url: release.html_url,
                sourceKey: `github:${config.repo}:${release.tag_name}`,
                fetchedAt: release.published_at,
            }))
        },
    }
}

// ── CTF Writeup 聚合源 ──
// 默认拉 CTFTime 最近的 writeup RSS（公开 feed）。
// CTFTime RSS: https://ctftime.org/writeups/rss/

export interface CtfWriteupItem {
    title: string
    link: string
    pubDate: string
    description: string
}

function stripHtml(html: string): string {
    return html
        .replace(/<[^>]*>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .trim()
}

function parseRssItems(xml: string): CtfWriteupItem[] {
    const items: CtfWriteupItem[] = []
    const itemRegex = /<item>([\s\S]*?)<\/item>/g
    let match: RegExpExecArray | null
    while ((match = itemRegex.exec(xml)) !== null) {
        const block = match[1]
        const get = (tag: string) => {
            const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block)
            return m ? m[1].trim() : ""
        }
        items.push({
            title: stripHtml(get("title")),
            link: get("link"),
            pubDate: get("pubDate"),
            description: stripHtml(get("description")),
        })
    }
    return items
}

export function createCtfWriteupSource(config: { id: string; feedUrl?: string }): EvolveSource {
    const feedUrl = config.feedUrl ?? "https://ctftime.org/writeups/rss/"
    return {
        id: config.id,
        type: "ctf-writeup",
        async fetch({ limit, since }): Promise<IngestItem[]> {
            const res = await fetch(feedUrl, { headers: { "User-Agent": "tch-agent-evolve" } })
            if (!res.ok) {
                throw new Error(`CTF writeup feed HTTP ${res.status}`)
            }
            const xml = await res.text()
            const items = parseRssItems(xml)
            let filtered = items
            if (since) {
                const sinceTs = Date.parse(since)
                filtered = items.filter((i) => Number.isFinite(Date.parse(i.pubDate)) && Date.parse(i.pubDate) > sinceTs)
            }
            const capped = filtered.slice(0, limit ?? 20)
            return capped.map((item) => ({
                title: item.title,
                content: [`# ${item.title}`, "", item.description, "", `Source: ${item.link}`, `Published: ${item.pubDate}`].join("\n"),
                url: item.link,
                sourceKey: `ctftime:${item.link}`,
                fetchedAt: Number.isFinite(Date.parse(item.pubDate)) ? new Date(Date.parse(item.pubDate)).toISOString() : undefined,
            }))
        },
    }
}

// ── CVE feed 源（NVD RSS，公开） ──
// NVD 最近漏洞: https://nvd.nist.gov/feeds/xml/cve/misc/nvd-rss-analyzed.xml
// 为避免 NVD RSS 格式漂移，这里用一个轻量 CVE JSON feed（PROJECTSON）作为示例；
// 生产可替换为 NVD API（需 API key）。

export function createCveFeedSource(config: { id: string; feedUrl?: string }): EvolveSource {
    const feedUrl = config.feedUrl ?? "https://www.cvedetails.com/vulnerability-feed.php?vendor_id=&product_id=&cvssscoremin=&cvssscoremax=&year=&month=&rank=&IMITIVE=1"
    return {
        id: config.id,
        type: "cve-feed",
        async fetch({ limit }): Promise<IngestItem[]> {
            const res = await fetch(feedUrl, { headers: { "User-Agent": "tch-agent-evolve" } })
            if (!res.ok) {
                throw new Error(`CVE feed HTTP ${res.status}`)
            }
            const xml = await res.text()
            const items = parseRssItems(xml)
            return items.slice(0, limit ?? 20).map((item) => ({
                title: item.title,
                content: [`# ${item.title}`, "", item.description, "", `Source: ${item.link}`].join("\n"),
                url: item.link,
                sourceKey: `cve:${item.link}`,
                fetchedAt: Number.isFinite(Date.parse(item.pubDate)) ? new Date(Date.parse(item.pubDate)).toISOString() : undefined,
            }))
        },
    }
}

// ── 内置源初始化 ──
// 默认监听几个渗透自动化高价值仓库 + CTF writeup。
// 用户可在 initBuiltinSources 之后 registerSource 增补/替换。

const BUILTIN_GITHUB_REPOS: Array<{ id: string; repo: string }> = [
    { id: "github-projectdiscovery-nuclei-templates", repo: "projectdiscovery/nuclei-templates" },
    { id: "github-projectdiscovery-httpx", repo: "projectdiscovery/httpx" },
    { id: "github-ffuf-ffuf", repo: "ffuf/ffuf" },
]

let builtinInitialized = false

export function initBuiltinSources(): void {
    if (builtinInitialized) return
    for (const { id, repo } of BUILTIN_GITHUB_REPOS) {
        registerSource(createGitHubSource({ id, repo }))
    }
    registerSource(createCtfWriteupSource({ id: "ctf-writeup-default" }))
    builtinInitialized = true
}

export function resetBuiltinSources(): void {
    builtinInitialized = false
    for (const { id } of BUILTIN_GITHUB_REPOS) removeSource(id)
    removeSource("ctf-writeup-default")
}
