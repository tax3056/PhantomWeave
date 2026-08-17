---
name: jwt-oauth-token-attacks
description: >-
  JWT and OAuth token attack playbook. Use when validating token trust, signing algorithms, key handling, claim abuse, bearer flows, and OAuth account-binding weaknesses.
---

# SKILL: JWT and OAuth 2.0 Token Attacks — Expert Attack Playbook

> **AI LOAD INSTRUCTION**: Expert authentication token attacks. Covers JWT cryptographic attacks (alg:none, RS256→HS256, secret crack, kid/jku injection), OAuth flow attacks (CSRF, open redirect, token theft, implicit flow abuse), PKCE bypass, and token leakage via Referer/logs. This is critical for modern web applications.

## 0. RELATED ROUTING

Use this file for token-centric attacks and flow abuse. Also load:

- [oauth oidc misconfiguration](../oauth-oidc-misconfiguration/SKILL.md) for redirect URI, state, nonce, PKCE, and account-binding validation
- [cors cross origin misconfiguration](../cors-cross-origin-misconfiguration/SKILL.md) when browser-readable APIs or token leakage may exist cross-origin
- [saml sso assertion attacks](../saml-sso-assertion-attacks/SKILL.md) when the target uses enterprise SSO outside OAuth/OIDC

如果文件不存在的话通过搜索引擎去搜索下

---

## Reference 文件使用指南（按需读取）

**不要默认把所有 reference 全读一遍。** 先根据当前态势定位到最相关的 1-2 个文件，再 `read` 对应文件取细节。

| 场景 | 读取文件 | 触发条件 |
|------|----------|----------|
| JWT 结构解码 / claim 篡改目标 | `references/jwt-attacks.md` §1 | 拿到 JWT 需要先解码、判断可篡改字段 |
| alg:none 攻击 | `references/jwt-attacks.md` §2 | 算法为 none / 未强校验签名 |
| RS256→HS256 密钥混淆 | `references/jwt-attacks.md` §3 | 服务端用 RS256 且公钥可获取 |
| HMAC 密钥爆破 | `references/jwt-attacks.md` §4 | 算法为 HS256/384/512 |
| kid 注入（SQLi / 路径穿越） | `references/jwt-attacks.md` §5 | 存在 kid header 且未做过滤 |
| jku / x5u header 注入 | `references/jwt-attacks.md` §6 | jku/x5u 未做白名单 |
| OAuth state 缺失 / CSRF | `references/oauth-attacks.md` §1 | 授权请求无 state 或 state 可预测 |
| redirect_uri 绕过 | `references/oauth-attacks.md` §2 | redirect_uri 校验弱（开放重定向/前缀匹配/localhost） |
| Implicit flow token 窃取 | `references/oauth-attacks.md` §3 | 使用 implicit flow、token 在 fragment |
| Scope 升级 | `references/oauth-attacks.md` §4 | token exchange 阶段可改 scope |
| Token 经 Referer / 日志泄露 | `references/token-leakage.md` | token 出现在 URL query 或 fragment |

---

## 1. JWT 攻击决策树

拿到 JWT 后按以下顺序判断，命中某条即跳到对应 reference 文件取命令。

```
[解码 JWT: header.payload]
    |
    ├── alg = none / None / NONE？
    |   └── Yes → §2 alg:none（jwt-attacks.md §2）
    |
    ├── alg = RS256 / RS384 / RS512？
    |   ├── 能否拿到公钥（JWKS / /certs / 源码 / TLS 证书）？
    |   |   └── Yes → §3 RS256→HS256 混淆（jwt-attacks.md §3）
    |   └── jku / x5u 是否未白名单？
    |       └── Yes → §6 jku/x5u 注入（jwt-attacks.md §6）
    |
    ├── alg = HS256 / HS384 / HS512？
    |   ├── 弱密钥？→ §4 爆破（jwt-attacks.md §4）
    |   └── kid 参数存在？
    |       └── Yes → §5 kid SQLi / 路径穿越（jwt-attacks.md §5）
    |
    └── 其他：ES256 等 → 查算法实现缺陷（参考 jwt-attacks.md）
```

**判断要点**：
- 修改 payload（role/userId/isAdmin/sub）后必须同步处理签名；签名不过即退回算法层攻击
- RS256 场景优先看公钥可获取性，再决定走混淆还是 jku
- HS256 场景优先爆破，失败再看 kid
- 测试 token 复用、过期 token（exp）是否仍被接受

**Common claim 篡改目标**: `role` / `isAdmin` / `userId` / `email` / `sub` / `permissions` / `tier` —— 完整字段表与解码命令见 `references/jwt-attacks.md` §1。

## 2. OAuth 攻击决策树

拿到 OAuth 流程后按以下顺序判断，命中即跳到对应 reference 文件。

```
[观察授权请求 URL / callback]
    |
    ├── state 参数缺失或可预测？
    |   └── Yes → §1 state CSRF（oauth-attacks.md §1）
    |
    ├── redirect_uri 校验弱？
    |   ├── 开放重定向 / @域名 / 子串匹配 → §2（oauth-attacks.md §2）
    |   ├── localhost / urn:ietf:wg:oauth:2.0:oob → §2
    |   └── 路径混淆（%2f..） / 前缀匹配 → §2
    |
    ├── 使用 implicit flow（#access_token=）？
    |   └── Yes → §3 fragment 泄露（oauth-attacks.md §3）
    |
    ├── token exchange 阶段可改 scope？
    |   └── Yes → §4 scope 升级（oauth-attacks.md §4）
    |
    └── token 出现在 URL（query/fragment）？
        └── Yes → Referer / 日志泄露（token-leakage.md）
```

**判断要点**：
- state 缺失 → 受害者会话绑定到攻击者 OAuth 身份 → 账号接管
- redirect_uri 弱校验是授权码窃取的核心入口
- implicit flow 的 token 在 fragment，依赖 JS / 开放重定向读取
- 验证授权码是否单次使用、PKCE 的 code_verifier 能否为空
- 账号绑定滥用：用 Apple ID 链接到期待 Google 的账号

---

## 3. JWT TESTING CHECKLIST

```
□ Decode header + payload (base64 decode each part)
□ Identify algorithm: HS256/RS256/ES256/none
□ Modify payload fields (role, userId, isAdmin) → change signature too
□ Test alg:none → remove signature entirely
□ If RS256: find public key → attempt RS256→HS256 confusion
□ If HS256: brute force with hashcat/rockyou
□ Check kid parameter → try SQL injection + path traversal
□ Check jku/x5u header → redirect to attacker JWKS
□ Test token reuse after logout
□ Test expired token acceptance (exp claim)
□ Check for token in GET params (log leakage) vs header
```

## 4. OAUTH TESTING CHECKLIST

```
□ Check for state parameter in authorization request
□ Test redirect_uri manipulation (open redirect, prefix match, path confusion)
□ Can tokens be exchanged more than once?
□ Test scope escalation during token exchange
□ Implicit flow: check for token in Referer/history
□ PKCE: can code_challenge be bypassed or code_verifier be empty?
□ Check for authorization code reuse (code must be single-use)
□ Test account linking abuse: link OAuth to existing account with same email
□ Check OAuth provider confusion: use Apple ID to link where Google expected
```
