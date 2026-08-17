# token 劫持后的 RS 利用

本文件是 [oauth-oidc SKILL.md](../SKILL.md) 的资源服务器越权速查。redirect 绕过见 [redirect-bypass.md](redirect-bypass.md)。

## 1. code → token 交换

```
POST /token HTTP/1.1
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code
&code=STOLEN
&redirect_uri=https://app.target.com
&client_id=APP
&code_verifier=VERIFIER   ← PKCE 缺失时不需要
```
- **client_secret 不要求**（public client） → 偷 code 直接换
- **PKCE 要求 code_verifier** → PKCE 缺失/可预测才能换
- 看返回 `access_token` / `id_token` / `refresh_token`

## 2. RS audience / client 校验

拿到 access_token 后打 RS：
```
GET /api/profile HTTP/1.1
Authorization: Bearer <token>
```
- RS 不校 audience → 任意 client 的 token 都能用（跨服务越权）
- RS 不校 scope → token 自带 `read:profile` 但 RS 让删数据
- RS 不校 token 绑定 → 重放到他接口

测法：把 token 换到另一 client注册的服务的 RS，看是否接受。

## 3. scope 升级实测

token 自带 scope 在 RS 是否绑定校验：
```
# token scope=read:profile
GET /api/admin/users HTTP/1.1          ← 应 403
Authorization: Bearer <read-only token>
```
若 200 → RS 不校 scope，越权。

## 4. refresh_token 滥用

拿到 refresh_token（比 access_token 更严重，长期有效）：
```
POST /token
grant_type=refresh_token&refresh_token=RT
```
- 是否可换 scope 更大的新 access_token（scope 升级）
- 是否无失效期（长期访问）
- 是否绑定 client（被盗后能否在他 client 用）

## 5. id_token 注入与登录

id_token（OIDC）是 JWT，含 `sub`/`email`/`nonce`：
- 算法混淆（HS256↔RS256，alg=none）→ 伪造 id_token → 直接登录任意 sub
- nonce 复用 / 不校 nonce → 注入 id_token 重放
- audience 不校 → 跨 RP 重放 id_token

详见 `jwt-oauth-token-attacks`。

## 6. 设备码 / 后台流程

- device flow（`/device_authorization`）：用户慢 → 偷 device_code 轮询换 token
- client_credentials：服务间 token，client_secret 泄露即获取 service token
- resource owner password：直接收用户密码（deprecated 但仍见）

## 7. token 回显/泄露面

implicit 流 token 在 URL fragment：
- Referer 头（第三方资源/图片）泄露
- browser history / proxy log
- 第三方 JS（广告/统计）读 `location.hash`
- error_page / log 注入带 fragment

OOB 验证：发 implicit 请求，页面加载你的控制的图片，看 Referer 是否带 `#access_token=`。

## 8. 注意

- **token 交换是终点**——redirect_uri 劫的 code 必须能换 token 才有价，PKCE 强制时死路。
- **RS 与 IdP 分离校验**——IdP 校 scope 发 token，RS 才是真正执行越权点，单独测。
- **refresh_token 是金子**——比 access_token 长命，能持续访问。
- **越权点到即止**——拿 access_token 调他用户资源即证据，不要批量拉数据（SRC 红线）。
