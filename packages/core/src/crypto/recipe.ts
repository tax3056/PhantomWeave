// CryptoRecipe — 前端加密目标的协议描述(一等资产)
//
// 设计:一个目标 host 一份 recipe,存宿主侧 SQLite(easm/store 新表 crypto_recipes)。
// 容器侧 solver 永远只拿明文/发明文,加解密全部经 host-bridge 由宿主编排——
// 密钥不下发容器(安全边界:容器调 crypto_encrypt/decrypt,recipe 里 staticKey 永不进容器)。
//
// 来源:
//   - keySource=jsrpc  → 模式 B(运行时主力):浏览器原生加解密函数桥/host-crypto-engine 调 JSRPC broker
//   - keySource=static → 模式 A(资产沉淀):host 侧 node:crypto 或 Python sidecar,recipe 持有 staticKey/iv
//   - keySource=dynamic→ host 先向目标密钥接口取 key,再走 static 分支(动态 Key 不复现算法也能打)
//
// 江苏/国密:algorithm=sm4-* 走 pycryptodome 自实现(纯 Python,移植 gmssl,不改镜像)。

/** 加密算法族(与 host-crypto-engine 的分支一一对应) */
export type CryptoAlgorithm =
    | "aes-cbc"
    | "aes-ecb"
    | "aes-ctr"
    | "rsa-pkcs1"
    | "sm4-ecb"
    | "sm4-cbc"
    | "custom-jsrpc"

/** 密钥来源 —— 决定 host-crypto-engine 的加解密路径 */
export type CryptoKeySource =
    | "jsrpc" // 运行时主力:浏览器原生函数计算,recipe 不持静态密钥
    | "static" // host 持 staticKey/iv,本地算法复现
    | "dynamic" // 每次向目标密钥接口取 key(动态 Key),取到后走 static 路径

/** 字段编码 —— 影响 host ↔ 容器、host ↔ 目标间的字节串转换 */
export type CryptoEncoding = "base64" | "hex" | "raw" | "urlsafe-base64"

/** 字段映射:把请求/响应里的某个字段当加解密对象 */
export interface CryptoFieldMapping {
    /** 请求体里需要加密的字段名(支持 a.b.c 深层路径) */
    requestField: string
    /** 响应体里需要解密的字段名(支持 a.b.c 深层路径) */
    responseField?: string
    encoding: CryptoEncoding
    /** 该字段是否在 JSON body 内(true),还是 urlencoded 表单字段(false) */
    inJson?: boolean
    /**
     * 抓包确认的 Content-Type —— 写加解密脚本前必看(对齐 AICryptoProxy 铁律:
     * "先抓包确认格式,别想当然假设 data=<密文>")。json→json.loads/dumps;
     * urlencoded→parse_qs + quote 拼接。
     */
    contentType?: string
}

/** 动态密钥接口描述(keySource=dynamic 时) */
export interface DynamicKeySpec {
    /** 取密钥的接口 URL */
    url: string
    /** 从响应里提取密钥的 JSON 路径,如 "data.key" */
    keyPath: string
    /** 从响应里提取 IV 的 JSON 路径(可选) */
    ivPath?: string
    /** 取密钥接口的方法,默认 GET */
    method?: "GET" | "POST"
}

/**
 * CryptoRecipe —— 一个目标 host 的完整加密协议描述。
 *
 * 宿主持有完整 recipe(含静态密钥);容器侧经 host-bridge 只拿
 * sanitizeRecipeForContainer() 的产物(算法名/字段映射/jsrpc action 名,
 * 不含 staticKey/iv)——容器据此知道「哪个字段要加密」即可,不持有密钥。
 */
export interface CryptoRecipe {
    /** 目标 host(裸 host,不带 scheme/path),主键 */
    targetHost: string
    algorithm: CryptoAlgorithm
    keySource: CryptoKeySource

    // ── keySource=static 专属 ──
    /** AES/SM4 密钥(可 base64/hex/raw,由 keyEncoding 标明)。宿主持有,不下发容器。 */
    staticKey?: string
    /** AES-CBC/SM4-CBC 初始向量。 */
    iv?: string
    /** staticKey 的字节串编码 */
    keyEncoding?: CryptoEncoding

    // ── keySource=jsrpc 专属 ──
    /** 注册到浏览器 window.__bw_rpc 的 action 名(host-crypto-engine 据此调 JSRPC broker) */
    jsrpcActions?: {
        encrypt: string
        decrypt: string
    }
    /** JSRPC 调用绑定到的浏览器会话 id(同 sessionId 复用 BrowserContext,cookie/指纹持久) */
    jsrpcSessionId?: string

    // ── keySource=dynamic 专属 ──
    dynamicKeySpec?: DynamicKeySpec

    // ── 字段映射 ──
    fieldMappings: CryptoFieldMapping[]

    // ── 元数据 ──
    verifiedAt?: number
    notes?: string
}

export type CryptoRecipeUnsafe = "staticKey" | "iv" | "keyEncoding" | "dynamicKeySpec"

/**
 * 剥离密钥相关字段,留「结构提示」给容器。
 * 容器拿到这个就知道:目标 host 用啥算法、哪个字段要加密、是不是 jsrpc、
 * 对应 action 名 —— 但拿不到密钥本身。crypto_get_recipe 回传这个版本。
 */
export interface SanitizedRecipe {
    targetHost: string
    algorithm: CryptoAlgorithm
    keySource: CryptoKeySource
    jsrpcActions?: { encrypt: string; decrypt: string }
    jsrpcSessionId?: string
    fieldMappings: CryptoFieldMapping[]
    verifiedAt?: number
    notes?: string
}

export function sanitizeRecipeForContainer(recipe: CryptoRecipe): SanitizedRecipe {
    return {
        targetHost: recipe.targetHost,
        algorithm: recipe.algorithm,
        keySource: recipe.keySource,
        ...(recipe.jsrpcActions ? { jsrpcActions: recipe.jsrpcActions } : {}),
        ...(recipe.jsrpcSessionId ? { jsrpcSessionId: recipe.jsrpcSessionId } : {}),
        fieldMappings: recipe.fieldMappings,
        ...(recipe.verifiedAt ? { verifiedAt: recipe.verifiedAt } : {}),
        ...(recipe.notes ? { notes: recipe.notes } : {}),
    }
}

/** host-bridge crypto_encrypt / crypto_decrypt 的入参形态 */
export interface CryptoBridgeEncryptParams {
    /** 明文(待加密) */
    plain: string
    /** 目标 host(用于查 recipe) */
    targetHost: string
}

export interface CryptoBridgeDecryptParams {
    /** 密文(待解密) */
    cipher: string
    targetHost: string
}

export interface CryptoBridgeEncryptResult {
    ciphertext: string
}

export interface CryptoBridgeDecryptResult {
    plaintext: string
}

/** host-bridge crypto_get_recipe 的回传(容器侧,经 sanitize) */
export type CryptoBridgeRecipeResult = SanitizedRecipe | null
