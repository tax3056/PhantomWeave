# 重放 / RelayState / IdP-initiated

本文件是 [saml SKILL.md](../SKILL.md) 的非 XSW 攻击面。XSW 变种 XML 见 [xsw-variants.md](xsw-variants.md)。

## 1. Assertion 重放

偷到他人 SAMLResponse（中间人 / 日志泄露 / Referer / 共享链接）后直接重发到 SP ACS：

```
POST /saml/acs
SAMLResponse=<stolen base64>&RelayState=/dashboard
```

成立条件（逐项测，任一不严即可）：
| 字段 | 应当 | 不严时 |
|---|---|---|
| `InResponseTo` | 与请求 ID 绑定 | 不校 → 跨会话重放 |
| `NotBefore/NotOnOrAfter` | 时间窗 | 不校或窗太大 → 长期重放 |
| `Recipient` | = SP ACS URL | 不校 → 跨 SP 重放 |
| `Audience` | = SP entityID | 不校 → 跨 SP 重放 |
| ID/时间戳单次性 | 记录已用 ID | 不记 → 同 Assertion 多次用 |

## 2. RelayState 开放重定向

SP 完成 SSO 后按 RelayState 跳转：

```
合法：RelayState=/dashboard
攻击：RelayState=https://attacker.example/phish
```
SP 直接 302 到 RelayState 值 → **开放重定向**。

利用：
1. 构造 SSO 登录链接，RelayState 指向 attacker
2. 钓鱼邮件带该链接，受害者以为登录 target.com
3. 登录成功后跳 attacker 站，受害者不易察觉

测法：发 SSO 请求把 RelayState 设你控制的域，看 302 Location。

## 3. IdP-initiated SSO 滥用

IdP-initiated：IdP 主动发起，无 SP 的 RequestID。SP 若接受 IdP-initiated 且不严：
1. 用任意 IdP 账号发生 SAMLResponse 给 SP ACS
2. SP 不校 InResponseTo（IdP-initiated 本无对应 RequestID） → 接受
3. 用任意 IdP 账号身份登录 SP

**与 IdP 账号注册结合**：attacker 在 IdP 注册 `victim@target.com` 账号 → 用该账号 IdP-initiated 登录 SP → SP 把 attacker 当 victim 绑定/登录。

测法：直接 POST SAMLResponse 到 SP ACS，不带 SAMLRequest（IdP-initiated 形态）。

## 4. 注释注入 XML 样本

```xml
<saml:Subject>
  <saml:NameID>attacker@x.com<!--</saml:NameID><saml:NameID>victim@x.com--></saml:NameID>
</saml:Subject>
```
某些 XPath/text() 取值被注释遮蔽 → 取到 victim。

## 5. 接受未签名断言

直接改 NameID 重发，不发签名：
```xml
<samlp:Response>
  <saml:Assertion>
    <saml:Subject><saml:NameID>victim@x.com</saml:NameID></saml:Subject>
    <saml:AuthnStatement .../>
  </saml:Assertion>
</samlp:Response>
```
SP 配置 `WantSignedAssertions=false` 或元数据未要求签名 → 直接接受。

测法：删掉 `<ds:Signature>` 段，base64 重发，看是否登录。

## 6. 签名算法 / 元数据弱点

- **RSA-SHA1**：理论 hash 冲突，实战罕见但可标为弱。
- **共享密钥泄露**：IdP 签名私钥泄露 → 任意签 SAMLResponse。
- **SP 元数据注入**：SP 元数据从 URL 动态拉取且不校源 → 攻击者注入带自己公钥的 IdP 元数据 → SP 信攻击者签的 SAMLResponse。
- **HTTP 元数据端点**：`/metadata` 用 HTTP（非 HTTPS）→ MITM 改元数据。

## 7. 升级链

```
确认 SAML 缺陷
├─ XSW / 未签名 → 改 NameID → 登录 victim → 账号接管
├─ 重放 → 偷他人 SAMLResponse 复用
├─ RelayState 开放重定向 → 钓鱼放大（配 phishing kit）
├─ IdP-initiated → 跨账号登录
└─ 元数据注入 → 任意伪造 IdP → 全 SP 接管
```

## 8. 注意

- **重放需先有 SAMLResponse**——不是零成本，靠日志/Referer/MITM 获取。
- **RelayState 攻击是放大器**——单看不致命，配钓鱼链放大。
- **IdP-initiated 防御难**——业务可能确需，看是否校 InResponseTo/Audience。
- **元数据端点最易被忽略**——审计 SSO 时优先看 `/metadata` 拉/推机制。
