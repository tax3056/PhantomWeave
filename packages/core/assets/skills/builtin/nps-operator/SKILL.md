---
name: nps-operator
description: |
  NPS 内网穿透服务端运维规范技能。覆盖 SOCKS5/TCP 隧道创建、级联代理拓扑搭建、
  Bridge 端口文件共享、隧道生命周期管理（启停/删除/列表）、级联上线身份核验 SOP。
  触发场景：需要创建 SOCKS5 代理（供 impacket/proxychains 走代理打内网）、
  TCP 端口映射（映射内网服务到服务端）、多级穿透级联、查/启/停/删隧道、
  VKey 验证、客户端 `Addr` 字段误判排查、批量客户端管理、Bridge 44944 端口文件共享、
  npc 上线 8024 端口排查时使用。NPS API 通用规范与 execcmd/文件收发已在 nps-api-template
  与 remote-cmd-execution 中定义，本 skill 只补隧道/级联/身份核验。
---

# NPS Operator — 隧道 / 级联 / 身份核验

你处理的是"如何用 NPS 服务端 API 在受控内网与攻击桥之间架设稳定的代理隧道，并在多级级联时正确核验每一跳的真实身份"这个问题。失败的首要原因不是 API 调错，而是：把 `Addr` 当成目标真实 IP、SOCKS5 代理指向了错的端口、级联链断在中间一跳却以为已打通。

---

## NPS API 调用约定（先读这条）

复述 [intranet-pentest/SKILL.md](../intranet-pentest/SKILL.md) §NPS API 四条铁律，本 skill 不重复定义，仅复述要点：

1. **变量开头声明**：`NPS`、`cid`、`port` 等在脚本开头集中声明，不要散落。
2. **免认证**：NPS 服务端 Web API 默认无鉴权（apt/二进制装的默认 post 不带 auth）。若部署开了 `auth_key`，所有 `api()` 调用补 `auth_key` 参数。
3. **`exec_cmd` 用 `.text`，其余用 `.json()`**：`exec_cmd` 返回纯文本命令输出，其余返回 JSON。
4. **基础函数**（`api/exec_cmd/push_tool/upload_file/download_file/list_clients/read_remote_file`）的完整实现见 [intranet-pentest/references/nps-api-template.md](../intranet-pentest/references/nps-api-template.md)。本 skill 的隧道函数依赖同一个 `api()` 与 `NPS` 变量，**不重复实现 `api`**——脚本开头 import 复用。

即：隧道脚本顶部应是

```python
# 复用 nps-api-template 已定义的 api/exec_cmd/list_clients/...
# 此处只补 buildCascadedTunnel 等隧道专属函数
from nps_api_template import api, exec_cmd, list_clients  # 或直接 inline
```

---

## 隧道 / 级联 API 扩展

完整 Python 实现与 NPS endpoint 字段详解见 [references/nps-tunnel-api.md](references/nps-tunnel-api.md)。SKILL.md 只放决策树与索引。

### 何时用哪种隧道

| 目的 | NPS mode | 选哪个函数 | proxychains 指向 |
|------|----------|-----------|----------------|
| 给 impacket/proxychains 走代理打内网 | SOCKS5 | `create_socks5_tunnel` | `127.0.0.1:<server_port>` |
| 把内网单个端口（如 445/3389/3306）映射到服务端 | TCP | `create_tcp_tunnel` | `127.0.0.1:<server_port>` |
| 一台不出网但能走已上线主机的二级内网机 | 多级 | `setup_cascade` | 末级 `127.0.0.1:<server_port>` |
| 查现有隧道 | — | `list_tunnels` | — |
| 暂停隧道（保留配置） | — | `stop_tunnel` | — |
| 彻底删除 | — | `delete_tunnel` | — |

### 端口选择铁律

- **proxychains 必须指向 `127.0.0.1`**：NPS 隧道在服务端监听，本地用就是连 `127.0.0.1:<server_port>`。对齐 [intranet-pentest/references/privilege-and-cred-sop.md](../intranet-pentest/references/privilege-and-cred-sop.md) 的 proxychains 配置。
- **`server_port` 不能撞**：`list_tunnels` 先确认端口未占；撞了 NPS 会静默起不来，表现为 proxychains 连上即断。
- **SOCKS5 隧道依赖客户端在线**：`list_clients(online_only=True)` 先确认 `cid` 在线（`IsConnect` 真值），否则隧道建了也连不通。

### remark 命名铁律（打通中心监控）

每条隧道的 `remark` **必须以 `[solv-<solverId>]` 开头**，solverId 取环境变量 `TCH_SOLVER_ID`：

```python
import os
solver_tag = f"[solv-{os.environ.get('TCH_SOLVER_ID','manual')}]"
remark = f"{solver_tag} websocks-10.0.0.5"
create_socks5_tunnel(cid, port, remark=remark)
```

原因：中心 BreachWeave 平台被动采集 NPS 服务端状态做「NPS 隧道监控」面板，靠 remark 里这个标签把隧道关联回发起它的 solver，让操作者在 UI 一眼看到「哪条隧道是哪个 AI 任务建的」。**不带标签的隧道在监控面板的 Solver 列显示「—」**，仍可监控但不回溯到任务。语义化的补充标注（如 `websocks-10.0.0.5`）放在标签之后。

### 宿主注入约定（一键自主挖掘 / 平台接管隧道）

当任务是由**中心平台「一键自主挖掘」派出的 solver**（`TCH_SOLVER_ID` 已由容器运行时注入，且环境变量里含 `TCH_NPS_BASE_URL`），说明隧道**已经由宿主选中、端口/服务端/cid 都已注入**——不要重复 `addhost` 重建同一条隧道，也不要硬编 skill 里的 `NPS = "http://<NPS服务端IP>:18080"` 占位符。改为从环境变量读宿主注入值：

```python
import os
NPS   = os.environ.get("TCH_NPS_BASE_URL", "")              # 宿主注入的真实服务端，已可免认证或带 authToken
AUTH  = os.environ.get("TCH_NPS_AUTH_TOKEN", "")
CID   = os.environ.get("TCH_NPS_CID", "")                    # 已上线客户端 cid
MODE  = os.environ.get("TCH_NPS_TUNNEL_MODE", "socks5")      # 当前隧道模式
PORT  = int(os.environ.get("TCH_NPS_PROXY_PORT", "0"))       # 隧道口：proxychains 走 127.0.0.1:PORT
TGT   = os.environ.get("TCH_NPS_TARGET", "")                 # TCP 模式的内网 ip:port（SOCKS5 为空）

# 隧道已在跑，直接用：
#   cat > /tmp/proxychains_dc.conf ... socks5 127.0.0.1 PORT ...
#   proxychains -f /tmp/proxychains_dc.conf nmap/fscan/impacket ...
```

只有要**新建级联/新隧道去覆盖原隧道够不到的网段**时，才回头调 `create_socks5_tunnel/create_tcp_tunnel`（此时 NPS/cid 用 env 注入值，端口仍按「端口选择铁律」先 `list_tunnels` 选空端口，remark 照上方铁律带 `[solv-<TCH_SOLVER_ID>]`）。

> 注：宿主注入的授权内网范围写在 `TCH_SCOPE_JSON`（容器侧 scope-guard 据此放行/硬拦越权 IP）。只在 env 给定范围内打，超出即被 0-packet 拦断——这不是让你「放弃」，是硬边界，扩大范围要回中心 UI 重新点挖掘并填更大 CIDR。

### 函数索引（实现见 reference）

```python
create_socks5_tunnel(cid, server_port, remark="") -> dict   # mode=socks5
create_tcp_tunnel(cid, server_port, target, remark="") -> dict  # mode=tcp, target=ip:port
setup_cascade(head_cid, tail_target, via_client_npc_port) -> dict  # 多级穿透
list_tunnels(client_id=None) -> list
stop_tunnel(host_id) -> dict
delete_tunnel(host_id) -> dict
```

`setup_cascade` 的级联拓扑见 [references/nps-tunnel-api.md](references/nps-tunnel-api.md) §级联拓扑；关键点是**末级 TCP 隧道挂在最末一跳的客户端上**，中间每一跳靠 npc 反向连上一跳的 8024 形成"蜈蚣链"。

---

## 级联上线身份核验 SOP（最高频误判源）

> ⚠️ 这是内网 pivot 最容易被自己骗的一步。`list_clients` 返回的 `Addr` 字段**不是目标真实 IP**。

### `Addr` 是"从哪接入"，不是"真实在哪"

NPS 客户端列表的 `Addr` = npc 与 server 建立 bridge 连接时的**对端 socket 地址**。在多级级联里，第二级 npc 是从第一级的隧道端口连出来的，`Addr` 显示的是第一级监听端口的 IP，**与第二级主机真实内网 IP 无关**。

单级场景下，若 npc 出网走的是 NAT，`Addr` 也只是 NAT 出口 IP，而非主机本机 IP。

### 三级证据核验流程

每次新上线一台机（`list_clients` 出现新 Id），**强制按顺序取三项证据**，全部自洽才算"我知道这台机是谁"：

1. **`Remark` / VKey 侧语义**：上线前 `addclient` 时配的 `remark` 是否对得上你预期要打的那台机？对不上说明可能打到的是另一台（别的网段误连、或前一台机的横向扫描把无关机带上线）。
2. **设备侧本机 IP**：`exec_cmd(cid, ...)` 跑本机网络信息——
   - Windows: `cmd.exe /c ipconfig /all` + `cmd.exe /c route print`
   - Linux: `ip a` + `ip route`
   拿到的本机网卡 IP 才是真实身份；用它对照内网拓扑判断这台机在哪个网段、能作为下一跳覆盖哪些子网。
3. **server 侧日志侧信道**：NPS server 的 `Auto-registration successful` / bridge 接入日志（`<NPS安装>/logs/nps.log`）记录的连接时间、源 IP 与你"何时在哪个隧道里下了 npc"是否吻合。

### 误判反例

```python
# ❌ 错的推理链
clients = list_clients()
# 看到 Addr=10.0.0.5 就认定"这台机是 10.0.0.5"
# 实际 10.0.0.5 可能是第一级隧道的监听 IP，第二级机真实 IP 是 192.168.56.23
```

```python
# ✅ 正确推理链
c = new_client
exec_cmd(c["Id"], "ip a")           # 拿本机真实 IP
exec_cmd(c["Id"], "ip route")       # 拿本机视角的网关/网段
# 用本机真实 IP 判断这台机覆盖哪些子网，再决定下一跳 npc 下发到哪
```

吸收自 [intranet-pentest/references/redis-playbook.md](../intranet-pentest/references/redis-playbook.md) 的 Addr 误判规避——那里 Redis 上线后 npc 起在 Redis 所在机，`Addr` 是 Redis 服务的本机 IP 还是出网 NAT 出口，必须用本机 `ip a` 二次确认。

---

## 隧道生命周期纪律

- **建隧道前先 `list_tunnels`**：避免端口撞、避免重复建同一条。
- **用完即删，除非要复用**：隧道是攻防痕迹。完成利用后 `delete_tunnel`；只在确认还要再打时 `stop_tunnel` 保配置。
- **删隧道不删 npc**：`delete_tunnel` 只删服务端 host 配置，npc 仍在线，可再建新隧道。要彻底下线客户端用 `delclient`（见 NPS panel）。
- **级联链拆除顺序 = 反向**：末级隧道先删，逐级往上，避免中间隧道空转。

---

## 排错速查

| 现象 | 第一步查 |
|------|---------|
| proxychains 连 `127.0.0.1:port` 立即断 | `list_tunnels` 端口是否真起来 + `list_clients` 客户端是否在线 |
| SOCKS5 能连但流量不通 | 客户端本机能否路由到目标网段（`exec_cmd` 跑 `ip route` / `route print`） |
| `addhost` 成功但隧道不出端口 | `server_port` 撞了 / NPS server 防火墙没放端口 |
| 级联链只能通第一跳 | 中间 npc 是否反向连上上一跳的 8024（上一跳 `ss -tlnp \| grep 8024`） |
| `Addr` 看着是目标网段但打不通 | `Addr`≠真实 IP，用本机 `ip a` 重新核验身份 |

---

## 与其他 skill 的关系

- 基础 `api/exec_cmd/文件收发` 函数与 NPC 上线、fscan 扫描 → [intranet-pentest](../intranet-pentest/SKILL.md)（[references/nps-api-template.md](../intranet-pentest/references/nps-api-template.md)）
- 远程命令执行格式（`cmd /c`、nohup、绝对路径、wmic 后台） → [remote-cmd-execution](../remote-cmd-execution/SKILL.md)
- Redis 写 webroot 起 npc 后建隧道 → [redis-webroot-rce](../redis-webroot-rce/SKILL.md)（其 `## 与其他 skill 的关系` 反向回指本 skill）
- 通过 NPS 下发利用载荷/已知 CVE 工具 → [known-product-exploit](../known-product-exploit/SKILL.md)
