# Token 泄露向量

> 本文件包含 token 通过 Referer / 日志泄露的具体场景。
> SKILL.md 只保留判断要点（token 是否出现在 URL / fragment / query），场景细节在此读取。

## Referer Header

Token in URL → page loads external resource → Referer leaks token:
```
https://target.com/dashboard#access_token=TOKEN
→ HTML loads: <img src="https://analytics.third-party.com/track">
→ Referer: https://target.com/dashboard#access_token=TOKEN
→ analytics.third-party.com sees token in Referer logs
```

## Server Logs

Access tokens sent in query parameters are stored in:
```
/var/log/nginx/access.log
/var/log/apache2/access.log
ELB/ALB logs (AWS)
CloudFront logs
CDN logs
```
