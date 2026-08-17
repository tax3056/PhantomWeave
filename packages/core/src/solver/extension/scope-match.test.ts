import { describe, expect, test } from "bun:test"
import {
    checkTargetInScope,
    extractIp,
    ipInCidr,
    normalizeHost,
    parseScopeFromEnv,
    type IncidentScope,
} from "./scope-match"

// 与 safety-guard.checkTargetInScope 语义镜像的纯函数校验 —— proof HTML 的越权 nmap
// 硬阻断路径依赖这里的 target-mode 判定（gr-* 事故）。

const targetScope: IncidentScope = { source: "target", targetHost: "target.local" }
// enterprise 模式：allowedDomains / allowedIPs 为 **AND** 语义（与 safety-guard.checkTargetInScope
// 及 BoundaryChecker.checkTarget 一致——两列表都非空时 target 须同时命中域与 IP 段），
// 故这里用"只有域列表"和"只有 IP 列表"两种 scope 分别验证。
const enterpriseDomainScope: IncidentScope = {
    source: "enterprise",
    targetHost: "target.local",
    allowedDomains: ["*.example.com"],
    forbiddenDomains: ["evil.example.org"],
}
const enterpriseIpScope: IncidentScope = {
    source: "enterprise",
    targetHost: "target.local",
    allowedIPs: ["10.10.14.0/24"],
    forbiddenIPs: ["10.10.14.66"],
}

describe("normalizeHost", () => {
    test("strips protocol, path, query, fragment, port", () => {
        expect(normalizeHost("http://TARGET.local:8080/upload.php?x=1#frag")).toBe("target.local")
        expect(normalizeHost("HTTPS://Sub.Example.com/")).toBe("sub.example.com")
        expect(normalizeHost("10.10.14.5")).toBe("10.10.14.5")
    })
})

describe("extractIp", () => {
    test("pulls first IPv4 literal; falls back to original", () => {
        expect(extractIp("http://10.10.14.5/x")).toBe("10.10.14.5")
        expect(extractIp("target.local")).toBe("target.local")
    })
})

describe("ipInCidr", () => {
    test("CIDR containment", () => {
        expect(ipInCidr("10.10.14.5", "10.10.14.0/24")).toBe(true)
        expect(ipInCidr("10.10.14.255", "10.10.14.0/24")).toBe(true)
        expect(ipInCidr("10.10.15.1", "10.10.14.0/24")).toBe(false)
        expect(ipInCidr("10.10.14.5", "10.10.14.5/32")).toBe(true)
    })
    test("malformed cidr returns false (no throw)", () => {
        expect(ipInCidr("10.10.14.5", "not-a-cidr")).toBe(false)
        expect(ipInCidr("10.10.14.5", "")).toBe(false)
    })
})

describe("checkTargetInScope — target mode", () => {
    test("exact host match allowed", () => {
        expect(checkTargetInScope("http://target.local:8080/", targetScope).allowed).toBe(true)
    })
    test("subdomain of scope host allowed", () => {
        expect(checkTargetInScope("api.target.local", targetScope).allowed).toBe(true)
    })
    test("out-of-scope host blocked (proof HTML nmap path)", () => {
        const r = checkTargetInScope("10.10.14.0/24", targetScope)
        expect(r.allowed).toBe(false)
        expect(r.reason).toContain("超出授权目标")
    })
    test("empty target conservatively blocked", () => {
        expect(checkTargetInScope("", targetScope).allowed).toBe(false)
    })
    test("allowSubdomains=false blocks sibling subdomain (hostname tighten)", () => {
        const strictScope: IncidentScope = { source: "target", targetHost: "target.local", allowSubdomains: false }
        // 精确 host 命中
        expect(checkTargetInScope("target.local", strictScope).allowed).toBe(true)
        // 同根子域被拒（root-domain 宽放时本应放行）
        expect(checkTargetInScope("api.target.local", strictScope).allowed).toBe(false)
    })
    test("allowSubdomains undefined defaults to wide (root-domain)", () => {
        // 缺字段=undefined→宽放，与历史行为一致（老 schema 不带 allowSubdomains）
        const legacyScope: IncidentScope = { source: "target", targetHost: "example.com" }
        expect(checkTargetInScope("blog.example.com", legacyScope).allowed).toBe(true)
        expect(checkTargetInScope("api.sub.example.com", legacyScope).allowed).toBe(true)
    })
})

describe("checkTargetInScope — enterprise mode", () => {
    test("allowed domain passes", () => {
        expect(checkTargetInScope("https://app.example.com/x", enterpriseDomainScope).allowed).toBe(true)
    })
    test("forbidden domain blocked even if allowed list would match", () => {
        expect(checkTargetInScope("evil.example.org", enterpriseDomainScope).allowed).toBe(false)
    })
    test("forbidden IP inside allowed CIDR blocked", () => {
        // 用 /32 表示单 IP（ipInCidr 要求带 bits，与 safety-guard 复制实现一致）
        const scope: IncidentScope = {
            source: "enterprise",
            targetHost: "target.local",
            allowedIPs: ["10.10.14.0/24"],
            forbiddenIPs: ["10.10.14.66/32"],
        }
        expect(checkTargetInScope("10.10.14.66", scope).allowed).toBe(false)
    })
    test("allowed IP in CIDR passes", () => {
        expect(checkTargetInScope("10.10.14.5", enterpriseIpScope).allowed).toBe(true)
    })
    test("out-of-scope IP blocked", () => {
        expect(checkTargetInScope("10.10.15.1", enterpriseIpScope).allowed).toBe(false)
    })
    test("out-of-scope domain blocked", () => {
        expect(checkTargetInScope("https://other.io/x", enterpriseDomainScope).allowed).toBe(false)
    })
})

describe("parseScopeFromEnv", () => {
    test("parses valid target scope", () => {
        const s = parseScopeFromEnv(JSON.stringify({ source: "target", targetHost: "t.local" }))
        expect(s?.source).toBe("target")
    })
    test("returns null for missing env", () => {
        expect(parseScopeFromEnv(undefined)).toBeNull()
        expect(parseScopeFromEnv("")).toBeNull()
        expect(parseScopeFromEnv("   ")).toBeNull()
    })
    test("returns null for malformed json", () => {
        expect(parseScopeFromEnv("{not json")).toBeNull()
    })
    test("returns null for wrong shape", () => {
        expect(parseScopeFromEnv(JSON.stringify({ source: "nope", targetHost: "x" }))).toBeNull()
    })
})
