---
name: evasion-workflow
description: 免杀、AV 规避、EDR 评估、配置驱动的载荷生成研究、投递/加载技术(白加黑/DLL 劫持/LNK)、bin 载体库、YARA 检测、检出率评估、shellcode 编码。当需在授权范围内做红队/CTF 载荷生成与蓝队检测能力评估时激活。不绑定任务：由 7 轴 profile 直接驱动。
---

# 免杀研究 (Evasion Workflow · 配置驱动 · 红队+蓝队双向)

**仅用于授权红队 / CTF / 检测能力评估。禁止用于未授权目标。**

红队轴：用一套丰富多样、可持久化、可逐项微调的配置(profile)直接驱动生成编码/混淆研究样本，
检验蓝队检测覆盖。配置不必绑定任务 —— 不传 scopeId 即为 standalone，人工门兜底。
蓝队轴：把红队样本投入受控检测沙箱，评估检出率，反哺检测规则。
闭环：配置生成 → 蓝检测 → 改配置 → 蓝再测 → 收敛报告。

## 配置驱动生成(核心)

7 轴 profile(存 `~/.tch-agent/config/evasion.json`,可用 `evasion.update_config` 局部改):

1. **技术 / 码链**: `xor-encoder` / `rc4-encoder` / `aes-encoder` / `staged-encoder`(自定义链序 layers)/ `pe-to-shellcode`(Donut/sRDI)。
2. **编码与混淆**: `iterations`(msfvenom -i 式多轮编码)、`badchars`(坏字节反馈 -b)、`obfuscation` 档(none/control-flow/entry-point/full)、`entropy` 档 low/balanced/high、`keyMode`(profile-派生 / scope-绑定 / custom / random)。
3. **目标环境**: `arch`、`platform`、`payloadType`、`stubLanguage`(C/C#/Nim/Rust/Go/PowerShell)。
4. **输出与投递**: `format`(msfvenom -f: raw/c/csharp/powershell/base64/hex/exe/dll/vba)、`loaderMode`(描述性)。
5. **回连与流量规避**: `beacon.*`(host/port/protocol/trafficCrypto/sleep/jitter/userAgent)。
   第 7 轴 loader 读取这些字段生成**具备连接能力的样本**；平台不自动投递/连接/横向，由人工在授权沙箱内触发。
6. **规避对抗**: `amsi` / `etw` 布尔 —— 仅预留研究 stub 注释位，不实现真实破防。
7. **投递/加载技术**(第 7 轴, `output.loaderTech`):
   - `bin-sideload`(白加黑): 白载体 bin + 侧加载同名 DLL(如 `version.dll`);DLL 入口由 beacon 触发回连。
   - `dll-hijack`(DLL 替换/劫持): 以目标进程预期 DLL 名(如 `comctl32.dll`)放同目录，首次装载即回连。
   - `lnk`(link 上线): Windows 快捷方式投递，`lnkArgs` 写入 Arguments。
   - `none`: 纯编码(no loader payload)。
   字段: `dllName` / `hijackDll` / `lnkArgs` / `carrierBin`(从载体库选)。

## 红队轴(载荷生成研究)

1. 读当前 profile: `evasion.get_config`。可选按需 `evasion.update_config` 逐项微调。
2. 可选绑定授权范围: `evasion.list_scopes` 查可用 scope;传 scopeId 则 key 走 scope-派生(离范围失活)。
   不传则 standalone(人工门兜底)。
3. `evasion.generate { config, scopeId?, dryRun? }` 生成研究对照样本 + 自动投递蓝队检测。
   产物**绑定授权范围**(若有),记录审计日志(操作/scope/profile/哈希/配置快照)。
4. **硬拒绝**: 安全开关关闭或学习模式时 `evasion.generate` 直接拒绝,不产出样本。
5. 不实现: 批量投递、自动横向、对抗在用 EDR 破防优化。

技术目录(受授权范围 `allowedTechniques` 白名单约束;standalone 不受限但走人工门):
- XOR / RC4 / AES-128-CTR 编码器 + 多轮迭代 + 坏字节过滤
- 链式编码(staged,layers 可自定义 XOR→RC4→AES)
- PE→Shellcode(Donut / sRDI,可选,缺失降级占位)
- 白加黑(DLL 侧加载) / DLL 替换劫持 / link 上线(LNK 投递) —— 第 7 轴, 具备连接能力样本

## bin 载体库(第 7 轴)

白加黑 / 劫持需「白载体」,存 `~/.tch-agent/evasion/carriers/`;映射表 carrier-mappings.json。
MCP 工具: `evasion.list_carriers` / `upload_carrier` / `delete_carrier` / `upsert_mapping` / `delete_mapping`。
未上传载体时 loader 仍产静态占位(note 标注「未选载体」);载体登记不产样本,生成仍过人工门。

## 蓝队轴(检测评估)

1. `evasion.detect` / 自动投递: YARA-lite 静态规则(高熵/Base64 长串/研究标记/多轮编码)。
2. 检出率按技术×profile 维度交叉统计;漏检 → 侧写 YARA 规则覆盖 → 重测验证。
3. `evasion.list_logs` / `evasion.audit_stats` 回放完整生成链路。

## 安全护栏(硬约束,服务端强制)

- 授权范围**可选**: 绑定则严校验(存在/过期/技术白名单);未绑定则人工确认门兜底。
- 红队每次生成走 SafetyGatekeeper 二次确认(server/UI 侧);开关关闭/学习模式 → 硬拒绝。
- 全程统一审计日志(JSONL: 操作/scope/profile/配置快照/哈希/决策)。可查询、可汇总。
- 第 7 轴 loader 产「具备连接能力的样本」(读 beacon 可回连),但平台不自动投递/连接/横向 ——
  仅授权沙箱内人工手动触发。不批量投递/不横向/不对在用 EDR 破防优化。
- 定位授权研究/评估,非武器化自动投递。
