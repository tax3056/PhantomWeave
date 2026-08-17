// 加密检测 —— 判定"这个响应/JS源码是否是前端加密流量"
//
// 与 rules/js-sensitive-rules.ts 的差异:后者是「泄露密钥静态识别」(找已暴露的 key/iv),
// 本模块是「流量加密识别」(判断这个目标整条请求/响应是加密了)——升级版用途,
// 给 solver 首次打目标时一个程序化探测,触发 CryptoRecipe 蒸馏,而非靠 LLM 即兴。
//
// 两路证据:(a) 响应体高熵 base64 判定;(b) JS 源码加密关键字扫描。

/** 加密线索证据 */
export interface CryptoEvidence {
    kind: "response-base64-high-entropy" | "js-crypto-keyword" | "js-crypto-lib"
    /** 命中的关键字 / 字段名 / 脚本片段 */
    detail: string
    /** 出处(脚本 URL 前缀或 "response-body") */
    source?: string
}

export interface CryptoDetectResult {
    encrypted: boolean
    evidence: CryptoEvidence[]
}

// ── 通用静态字符集判定 ──

// 标准 Base64 字母表(含 padding)。URL-safe 变体把 +/ 换成 -_ 。
const B64_STD = /^[A-Za-z0-9+/\n\r]+={0,2}$/
const B64_URLSAFE = /^[A-Za-z0-9_-]+={0,2}$/

/** 判断一段字符串是否「像 base64 编码的密文」:长度够 + 字母表合法 + 熵高。 */
function looksLikeBase64Cipher(s: string): boolean {
    const trimmed = s.trim()
    // 太短不判(单字段短串可能是普通 token/id),至少 24 字符(3 块,16B 密文起步)。
    if (trimmed.length < 24) return false
    // 必须 4 的倍数(base64 块对齐)或带了 padding。
    if (trimmed.length % 4 !== 0 && !trimmed.endsWith("=")) return false
    if (!B64_STD.test(trimmed) && !B64_URLSAFE.test(trimmed)) return false
    return shannonEntropy(trimmed) > 4.2
}

/** Shannon 熵(bit/char)。纯字母数字明文约 3.0–4.0;密文/随机串 > 4.5。阈值 4.2 兼顾两侧。 */
function shannonEntropy(s: string): number {
    if (!s) return 0
    const freq = new Map<string, number>()
    for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1)
    const len = s.length
    let h = 0
    for (const count of freq.values()) {
        const p = count / len
        h -= p * Math.log2(p)
    }
    return h
}

// ── JS 源码加密关键字 ──
//
// 复用 rules/js-sensitive-rules.ts:152 的 'sign/encrypt/decrypt' 词根,扩展:
// 覆盖 CryptoJS / JSEncrypt / 国密 sm-crypto / forge / sjcl 等常见前端加密库。
const JS_CRYPTO_PATTERNS: Array<{ re: RegExp; lib: string }> = [
    { re: /\bCryptoJS\b/, lib: "CryptoJS" },
    { re: /\bCryptoJS\s*\.\s*(AES|DES|TripleDES|RC4|Rabbit|DES|Blowfish)/, lib: "CryptoJS-symmetric" },
    { re: /\bJSEncrypt\b|\bsetPublicKey\b|\bsetPrivateKey\b/, lib: "JSEncrypt/RSA" },
    { re: /\bjsencrypt\b|\bnode-rsa\b|\brsa-pem\b/, lib: "RSA-lib" },
    { re: /\bsm[24]\b|\bsmCrypto\b|\bsm-crypto\b|\bgmssl\b/, lib: "国密 SM2/SM4" },
    { re: /\bforge\b.*\bcipher\b|\bforge\.cipher\b/, lib: "node-forge-cipher" },
    { re: /\bsjcl\b/, lib: "SJCL" },
    { re: /\bencrypt\s*\(|\.encrypt\s*\(|\bdecrypt\s*\(|\.decrypt\s*\(/, lib: "encrypt/decrypt call" },
    { re: /\bpsk\b|\biv\b.*\bsalt\b|\bPBKDF2\b/, lib: "密钥派生" },
]

/** 从一段 JS 源码里抽加密证据 */
export function scanJsForCryptoHints(jsSource: string, sourceUrl?: string): CryptoEvidence[] {
    const out: CryptoEvidence[] = []
    for (const { re, lib } of JS_CRYPTO_PATTERNS) {
        const m = jsSource.match(re)
        if (m) {
            out.push({ kind: "js-crypto-keyword", detail: `[${lib}] ${m[0]}`, source: sourceUrl })
        }
    }
    // dedup by detail
    const seen = new Set<string>()
    return out.filter(e => {
        const k = `${e.kind}:${e.detail}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
    })
}

/**
 * 判定单条响应体是否「整条是加密 blob」。
 * 常见形态:JSON body 里某个字段是一长串 base64 密文,
 * 或整条 body 直接是 base64/hex 密文。
 *
 * 入参可选 JSON 解析:若是 application/json,按字段逐个判;
 * 否则按整条字符串判。
 */
export function detectEncryptedResponse(
    responseBody: string,
    opts?: { contentType?: string },
): CryptoEvidence[] {
    const out: CryptoEvidence[] = []
    const ct = opts?.contentType ?? ""

    // JSON:逐字段判高熵 base64
    if (ct.includes("application/json") || responseBody.trim().startsWith("{") || responseBody.trim().startsWith("[")) {
        try {
            const obj = JSON.parse(responseBody)
            for (const [field, value] of walkStringFields(obj)) {
                if (typeof value === "string" && looksLikeBase64Cipher(value)) {
                    out.push({
                        kind: "response-base64-high-entropy",
                        detail: `field "${field}" = ${value.slice(0, 16)}… (${value.length} chars, 熵高 base64)`,
                    })
                }
            }
        } catch {
            // 非 JSON 后,整条判
            if (looksLikeBase64Cipher(responseBody)) {
                out.push({ kind: "response-base64-high-entropy", detail: `整条 body 高熵 base64 (${responseBody.length} chars)` })
            }
        }
    } else if (looksLikeBase64Cipher(responseBody)) {
        out.push({ kind: "response-base64-high-entropy", detail: `整条 body 高熵 base64 (${responseBody.length} chars)` })
    }

    return out
}

/** 深度遍历 JSON,产出 {路径: 字符串值} */
function* walkStringFields(obj: unknown, prefix = ""): Generator<[string, unknown]> {
    if (obj == null) return
    if (typeof obj === "string") {
        yield [prefix || "(root)", obj]
        return
    }
    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) {
            yield* walkStringFields(obj[i], prefix ? `${prefix}[${i}]` : `[${i}]`)
        }
        return
    }
    if (typeof obj === "object") {
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            const path = prefix ? `${prefix}.${k}` : k
            yield* walkStringFields(v, path)
        }
    }
}

/**
 * 综合判定:响应体 + JS 源码证据聚合。
 *
 * @param responseBody 目标接口返回体(可空)
 * @param jsSources 页面 JS 源码列表 [{url, code}] (可空)
 * @param opts 响应 Content-Type 等
 */
export function detectEncrypted(
    responseBody?: string,
    jsSources?: Array<{ url?: string; code: string }>,
    opts?: { contentType?: string },
): CryptoDetectResult {
    const evidence: CryptoEvidence[] = []

    if (responseBody) {
        evidence.push(...detectEncryptedResponse(responseBody, opts))
    }
    if (jsSources?.length) {
        for (const s of jsSources) {
            evidence.push(...scanJsForCryptoHints(s.code, s.url))
        }
    }

    // 判定:有任意证据即视为「疑似加密目标」。调用方(首次打目标)据此触发
    // JSRPC register / 逆向蒸馏 recipe 的流程;误报低(关键词+熵双门)。
    return { encrypted: evidence.length > 0, evidence }
}
