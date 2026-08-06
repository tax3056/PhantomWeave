---
name: evasion-workflow
description: 免杀、AV 规避、EDR 评估、载荷生成研究、YARA 检测、检出率评估、shellcode 编码。当需在授权范围内做红队/CTF 载荷生成与蓝队检测能力评估时激活。
tags: [evasion, redteam, detection, yara, shellcode, authorized]
---

# 免杀研究 (Evasion Workflow · 红队+蓝队双向)

**仅用于授权红队 / CTF / 检测能力评估。禁止用于未授权目标。**

红队轴：在授权范围内生成经过编码/混淆的载荷研究样本，检验蓝队检测覆盖。
蓝队轴：把红队样本投入受控检测沙箱，评估检出率，反哺检测规则。
闭环：红生成 → 蓝检测 → 红改进 → 蓝再测 → 收敛报告。

## 红队轴（载荷生成研究）

1. 确认授权范围（`scopeId`），无授权立即停止。`evasion.list_scopes` 查可用范围。
2. 选技术 + 配置（语言/架构/编码层数/输出格式）。
3. `evasion.generate` 生成研究对照样本。产物**绑定授权范围**，离范围即失活；记录审计日志。
4. 不实现：批量投递、自动横向、对抗在用 EDR 破防优化。

技术目录（受授权范围 `allowedTechniques` 白名单约束）：
- XOR / AES 编码器
- PE→Shellcode（sRDI 风格对照说明）
- AMSI/ETW 研究样本
- 签名规避研究（格式/特征变换对照）
- Module Stomping 样本

## 蓝队轴（检测评估）

1. `evasion.detect`：YARA-lite 静态规则匹配（高熵/Base64 长串/研究标记）。
2. 检出率按技术维度交叉统计；漏检 → 侧写 YARA 规则覆盖 → 重测验证。
3. ATT&CK 技术 × 检测规则覆盖矩阵，可视化漏覆盖。

## 安全护栏（硬约束，服务端强制）

- 授权范围强制校验（存在 + 未过期 + 技术白名单）。
- 红队每次生成走 SafetyGatekeeper 二次确认。
- 全程审计日志（操作者/scope/技术/哈希）。
- 沙箱无外网、任务结束销毁、样本不外泄。
- 定位研究/评估，非武器化。
