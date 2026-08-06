---
name: vuln-mining-workflow
description: 漏洞挖掘、深度参数挖掘、隐藏参数、API 模糊测试、GraphQL 挖掘、IDOR 越权、差异分析。当需在黑盒资产上做主动式未知漏洞发现时激活。
tags: [vuln-mining, fuzzing, api-fuzzing, idor, graphql]
---

# 漏洞挖掘 (Vulnerability Mining Workflow)

超越跑 nuclei 的主动式漏洞发现。在 recon 产出的资产/接口上做深度挖掘，候选回写 findings 并移交 exploitation 阶段。

## 工作流

```
recon 资产 → 端点/参数挖掘 → 策略选择 → 并行 Fuzz → 差异判定 → 候选 → 验证移交 → 沉淀知识链
```

## 阶段

1. **参数挖掘** — `vuln-mining.mine_params`：反射 + 长度差异定位隐藏参数。优先复用 `js-sensitive-rules` 命中的敏感参数。
2. **API 状态化模糊** — 解析 OpenAPI/Swagger，构造 登录→资源→CRUD 序列；`vuln-mining.api_fuzz` 做 IDOR/越权盲测。
3. **GraphQL 挖掘** — `vuln-mining.graphql_probe`：内省/字段爆破/嵌套深度。
4. **差异分析** — `vuln-mining.diff_probe`：方法切换/大小写/null-byte，捕捉鉴权与逻辑差异。
5. **并行编排** — 一目标可起多 Solver 并行挖不同端点组，priority-queue 调度，`solver-dedup` 去重。
6. **候选移交** — 候选写入 findings，状态 pending→verified→transferred，触发 `exploitation` 或 `exploit/router` 分类。

## 策略选择

按 recon 指纹自动选：API/Swagger→api-fuzzing；含 `__schema`→graphql；静态/SPA→param-mining+JS 联动；内网→idor 优先。
WAF/限流触发时复用 `self-healing/bypass.ts` 自动编码/降速/换 UA。

## 安全约束

- 强制受 `enterprise-boundary` scope 约束，不在授权域名外挖掘。
- 速率受 proxy 池 + WAF 自适应双重约束，禁止 DoS。
- 破坏性 Fuzz payload（删库类）需 SafetyGatekeeper 二次确认。
