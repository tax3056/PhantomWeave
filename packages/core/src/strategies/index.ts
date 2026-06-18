// Attack strategy library — predefined multi-phase penetration testing strategies

export interface StrategyPhase {
    name: string
    tools: string[]
    methods?: string[]
    timeoutMs: number
    description?: string
}

export interface TargetFingerprint {
    tech?: string
    minVersion?: string
    maxVersion?: string
    isInternal?: boolean
    keywords?: string[]
}

export interface AttackStrategy {
    name: string
    targetFingerprints: TargetFingerprint[]
    phases: StrategyPhase[]
    fallback?: string
    timeout?: number
    tags: string[]
}

export const STRATEGIES: Record<string, AttackStrategy> = {
    "wordpress-pentest": {
        name: "wordpress-pentest",
        targetFingerprints: [{ tech: "wordpress", minVersion: "4.0", maxVersion: "6.0", keywords: ["wp-content", "wp-admin", "xmlrpc"] }],
        phases: [
            { name: "recon", tools: ["httpx-prober", "subfinder-enum", "katana-spider"], timeoutMs: 600000, description: "枚举WordPress端点、主题、插件" },
            { name: "exploit", tools: ["nuclei-scanner", "ffuf-fuzzer"], timeoutMs: 1200000, description: "检测已知CVE、XMLRPC爆破、上传漏洞" },
            { name: "post", tools: ["dalfox-xss"], timeoutMs: 600000, description: "XSS检测、持久化后门测试" },
        ],
        fallback: "generic-web-pentest",
        tags: ["wordpress", "cms", "php"],
    },
    "internal-network": {
        name: "internal-network",
        targetFingerprints: [{ isInternal: true }],
        phases: [
            { name: "scan", tools: ["httpx-prober", "subfinder-enum"], timeoutMs: 600000, description: "内网存活探测、端口扫描、服务发现" },
            { name: "lateral", tools: [], methods: ["wmi-exec", "smb-exec", "winrm-exec"], timeoutMs: 1800000, description: "WMI/SMB/WinRM横向移动" },
            { name: "domain", tools: [], methods: ["bloodhound-enum", "kerberoast"], timeoutMs: 1800000, description: "域环境枚举、Kerberoasting" },
        ],
        tags: ["internal", "lateral-movement", "active-directory"],
    },
    "generic-web-pentest": {
        name: "generic-web-pentest",
        targetFingerprints: [],
        phases: [
            { name: "recon", tools: ["httpx-prober", "subfinder-enum", "katana-spider"], timeoutMs: 300000, description: "信息收集、存活探测、爬虫" },
            { name: "scan", tools: ["nuclei-scanner", "ffuf-fuzzer"], timeoutMs: 600000, description: "漏洞扫描、目录爆破、参数模糊测试" },
            { name: "exploit", tools: ["dalfox-xss"], timeoutMs: 600000, description: "漏洞验证与利用" },
        ],
        tags: ["web", "generic"],
    },
    "api-pentest": {
        name: "api-pentest",
        targetFingerprints: [{ tech: "api", keywords: ["/api", "/graphql", "/swagger", "application/json"] }],
        phases: [
            { name: "recon", tools: ["katana-spider", "httpx-prober"], timeoutMs: 300000, description: "API端点发现、Swagger/OpenAPI解析" },
            { name: "scan", tools: ["ffuf-fuzzer", "nuclei-scanner"], timeoutMs: 600000, description: "API参数模糊测试、JWT测试" },
            { name: "exploit", tools: ["nuclei-scanner"], timeoutMs: 600000, description: "认证绕过、IDOR、注入" },
        ],
        fallback: "generic-web-pentest",
        tags: ["api", "rest", "graphql"],
    },
    "cloud-pentest": {
        name: "cloud-pentest",
        targetFingerprints: [{ tech: "aws", keywords: ["amazonaws", "s3"] }, { tech: "gcp", keywords: ["appspot", "cloud.google"] }],
        phases: [
            { name: "recon", tools: ["subfinder-enum", "httpx-prober"], timeoutMs: 600000, description: "云资产发现、存储桶枚举" },
            { name: "scan", tools: ["nuclei-scanner", "ffuf-fuzzer"], timeoutMs: 900000, description: "云服务漏洞扫描" },
            { name: "exploit", tools: [], methods: ["cloud-enum"], timeoutMs: 1200000, description: "凭证泄露、存储桶遍历" },
        ],
        fallback: "generic-web-pentest",
        tags: ["cloud", "aws", "gcp", "azure"],
    },
}

// Get strategy by name
export function getStrategy(name: string): AttackStrategy | undefined {
    return STRATEGIES[name]
}

// List all available strategies
export function listStrategies(): AttackStrategy[] {
    return Object.values(STRATEGIES)
}

// Get the default generic strategy
export function getDefaultStrategy(): AttackStrategy {
    return STRATEGIES["generic-web-pentest"]!
}
