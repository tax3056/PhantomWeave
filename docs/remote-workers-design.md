# BreachWeave 分布式任务执行设计（Remote Workers / 反向隧道）

> 版本：v0.4 · 日期：2026-08-08 · **状态：M1 全绿 + 中心 UI 已落地（Worker 节点管理页：签发/列表/吊销，真实 server 8/8）；待 M1b 真 Docker worker 容器物理链路**
> 目标：让**其他主机（worker）接受任务、用它们的本机 Docker 资源跑 solver 容器**，结果回传后在我们自己的 UI 里可见。
> 接入方式（已与用户确认）：**反向隧道回连**（worker 主动拨号回连中心，支持 NAT/内网）。
>
> **已落地的代码**（本次实装）：
> - `packages/ui-pentest/src/remote/types.ts` — 中心↔worker 契约（`WorkerCommand`/`WorkerEvent`/`RemoteLaunchedTask` 等）
> - `packages/ui-pentest/src/remote/worker-agent.ts` — worker 侧：register + 两条 WS（**Bearer workerKey 鉴权**）+ 本机 RuntimeManager 转发；`TCH_REMOTE_DRY_RUN=1` 跳过真 docker 供路由验证
> - `packages/ui-pentest/src/remote/worker-registry.ts` — 中心侧：注册表 + `WorkerAwareBridge` 聚合 bridge（**含 `revoke()` 吊销**）
> - `packages/ui-pentest/src/remote/center-routes.ts` — 中心 HTTP/WS 路由（register/join-token/workers/**revoke**/rpc/events）+ `TCH_REMOTE_DEBUG=1` 路由验证端点
> - `packages/ui-pentest/src/server.ts` — 接线：fetch 升级/REST、websocket open/message/close、`installWorkerAwareBridge`
> - `packages/ui-pentest/src/components/remote/page.tsx` — **Worker 节点管理 UI**（签发/复制 join-token、在线/离线/负载/DC 列表、吊销、5s 轮询）
> - `packages/ui-pentest/src/lib/api.ts` — **`remote` 客户端**（issueJoinToken/listWorkers/revokeWorker）
> - `packages/ui-pentest/src/data/app-nav.ts` + `src/app.tsx` — **新导航入口「Worker 节点」#/remote** + lazy 路由
> - `scripts/smoke-remote-ui-routes.ts` — 真实 server UI 端点冒烟（include revoke）**8/8**
> - `scripts/run-center.ts` — 直起真实 center（禁 server.ts 底部 self-start）
> - `scripts/verify-remote-real-center.ts` + `scripts/verify-remote-routing.ts` — 真实 server 端到端 + 路由验证
> - `scripts/smoke-remote.ts` + `scripts/smoke-remote-http.ts` — 单元 + HTTP/WS 冒烟

---

## 0. 一句话定位

> BreachWeave 当前**所有任务都在中心机本地 Docker 上跑**，任何一台其他主机的算力都用不上。本设计让受控 worker 主机反向拨号中心、注册心跳，中心把任务通过 `RuntimeBridge` 路由到远端 worker 的本地 `RuntimeManager`，solver 容器在 worker 的 Docker 上拉起，结果经 worker → 中心的 WebSocket 流回，最终在现有 `/api/runtime/*` UI 里完整可见。

**核心判断：这块是改「调度」而不是改「运行时」。** 单机的 solver 运行时（`RuntimeManager` 的 `docker run`/`attach`/心跳、容器内 `runSolverRpc`、`host_bridge` 容器↔主机 RPC）**一行都不用动**——它就是每个 worker 本来就要跑的东西。我们要做的只是把「中心本地 `docker attach` 的 stdin/stdout JSONL 管道」换成「经网络的 worker↔中心 JSONL 管道」，其余透明。

---

## 1. 现状架构（为何 100% 本地）

已有架构（`packages/core/src/runtime/runtime.ts` + `packages/ui-pentest/src/autonomous/*`）：

```
                        ┌───────────────────────── 中心机 ─────────────────────────┐
UI (React) ──fetch/SSE──▶ startWeb (server.ts)
                          │  containers = daemon.runtime (RuntimeManager)
   /api/runtime/solvers…  │
                          ▼
               MultiTenantOrchestrator ── RuntimeBridge ◀──🔁── 真实实现（IPC bridge → 本机 RuntimeManager）
                           │  RuntimeBridge 接口 orchestrator.ts:2771
                           │  dedup/profile 包装层 orchestrator.ts:1057
                          ▼
               RuntimeManager.launch()  →  docker run tch-agent:latest
                          │  │  docker attach（本地管道）
                          ▼  ▼
        ┌────────── 本地 solve 主机（也是中心机）──────────┐
        │  worker 的 RuntimeManager → 本机 /var/run/docker.sock │
        │  solver 容器：runSolverRpc (JSONL stdin/stdout)       │
        └───────────────────────────────┘
```

- 执行 100% 本地：RuntimeManager 用 `docker run` 打进 `new Dockerode()` 指向的那**唯一一个本地 daemon**（`runtime.ts:487`）。
- 自治调度走 `RuntimeBridge`（`orchestrator.ts:2771-2780`），真实实现是 `autonomous-worker.ts` 里 buildIpcBridge → IPC → 中心 server 里 `handleWorkerBridgeRequest`（`server.ts:1136`）→ 本地 RuntimeManager。这是个**本地 Bun 子进程**，不是远程节点。
- 结果流向：center 读 `docker attach` stdout → `emit()` AgentSessionEvent → 既有 SSE 订阅（`/api/runtime/solvers/:id/stream`）。
- 全网 grep 无 `remote|worker|cluster|redis|nats|grpc`（除 autonomous-worker 本地子进程）→ 无任何分布式执行基础。

**结论：执行 100% 本地-Docker-only，无远程接入点。**

---

## 二、可选方案对比（为什么选反向隧道回连）

| 方案 | 传输 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A. SSH 直连** | 中心 `ssh worker` 远程 `docker run` | 代码最少 | 中心必须能直连 worker IP；NAT/内网穿透弱；并发/断线续传弱 | ✗ 不选 |
| **B. 反向隧道回连（选此）** | worker 主动拨号中心 + 心跳 + WS | 中心无需知道 worker IP（天生穿透 NAT）；复用 tunnel/token+auth-proxy 鉴权模式；架构对接运行时零改动 | 需一次设备拨号配对引导；中心可信依赖 worker 自声明凭据 | **✓ 首选** |
| **C. Redis/Bun 集中队列** | 中心+worker 共连一个 broker | 最健壮；可做离线兜底/并发公平 | 需额外部署 redis；重 | 后续演进方向，不阻塞本期 |

选 B 的决定性理由：**worker 身份是「开放型组织」**。用一台台式机当中心，笔记本/云主机/墙内主机各自动员——它们多半没有公网地址，中心也记不住它们的 IP。**反向回连**把「中心去够 worker」变成「worker 来够中心」，天生穿透 NAT，且可以把整个 worker 侧做成一个**自包含 + 自带鉴权密钥的按装机包**（复用现成 `deploy/centos7/` 单机包），worker 上不用装中心 UI。

---

## 二、总体拓扑

```
                    ┌──────────────────────────  中心（Controller） ──────────────────────────┐
                    │                                                                          │
   UI /api/runtime/*   HTTP REST            ┌─ /register  (worker 首次登记，换发 workerKey)    │
    solver 列表 SSE    │                    │─ /ws/rpc    WebSocket（"任务连"）               │
        │             ▼                     │─ /ws/sse    WebSocket（"事件连"）               │
        │    RuntimeManager(本地) ──────┐   │  每个连需要 Authorization: Bearer <workerKey>   │
        │           (本机 docker)       │   │                                               │
        ▼                               ▼   │                                               │
  ┌───────────────┐   RuntimeBridge 聚合  ┌─────────────────────────────────────┐           │
  │ Local bridges │ 一个"扇型" RuntimeBridge│  WorkerRegistry + per-worker        │           │
  │  (现状)       │  (本地 + 所有 worker)   │  RemoteWorkerClient[]               │◀──接线成为     │
  └───────────────┘                      └──┬───────────────────────────────────┘    orchestrator
                                            │  worker1 在线                             的 bridge
                                            ▼
        ┌──────────────── worker1 host ────────────────┐         ┌──── worker2 · · ·
        │  worker-agent (Bun 单进程, systemd 常驻)       │         │
        │   └ RuntimeManager (本机 docker.sock)   ★复用   │         ▼
        │       └ solver 容器 runSolverRpc (JSONL)        │        （同样结构）
        └───────────────────────────────────────────────┘
```

**关键复用**：
- Worker 侧完全复用 `packages/core/src/runtime/runtime.ts` 的 `RuntimeManager` + `deploy/centos7/` 那台「RuntimeManager + tch-agent:latest」产物。
- 容器内一切（`runSolverRpc`、`RPC Command` 集合、`host_bridge` 容器↔worker 主机 RPC）`rpc-types.ts` **一个字节不用改**。
- Center 侧 orchestrator、ResourceManager、PriorityQueue、所有 `/api/runtime/*` UI 流程因为本来就 program `RuntimeBridge` 而非 `RuntimeManager`，**照常工作**。

---

## 三、契约（RemoteJob / RemoteWorker 协议）

### 3.1 消息线划（2 条 WebSocket + 1 次 REST 注册）

每 worker → 中心：
1. **REST `POST /api/remote/register`** — 首次握手，带一次性 `join-token`，换发长期 `workerKey` + `workerId`。
2. **WS `/api/remote/ws`（控制面 "rpc"）** — 中心下发任务；worker 应答执行结果。鉴权 `Authorization: Bearer workerKey`。
3. **WS `/api/remote/ws`（事件面 "sse"）** — worker 上行解题事件/向量流，供中心 → 是给既有前端 SSE 的（可以不新建）。

> 为何一个 ws 承载 rpc + 一个做 sse：**控制面**必须可靠（请求/应答要保序、要拿到结果），**事件面**允许丢一点（实时预览）。合一根也行，但容易互相堵。本设计先用双根，弱 worker 可只建 rpc 根、事件面退化为起床拉取。

### 3.2 中心↔worker 契约（RemoteWorkerRpc）

```ts
// 中心 → worker（worker 在 rpc ws 上收到的消息）
export type CommandToWorker =
  | { kind: "launch"; task: LaunchedTask }
  | { kind: "stop"; solverId: string }
  | { kind: "delete"; solverId: string }
  | { kind: "restore"; solverId: string }
  | { kind: "command"; solverId: string; cmd: RpcCommand }      // prompt/steer/abort/bash…
  | { kind: "ping" }

// worker → 中心（中心在 rpc ws 上收到的消息）
export type EventFromWorker =
  | { kind: "ready"; workerId: string; cpu: number; memTotal: number; memUsed: number; dockerOk: boolean; tchAgentVersion: string }
  | { kind: "launch_ack"; requestId: string; solverId: string; status: string }
  | { kind: "launch_error"; requestId: string; error: string }
  | { kind: "agent_event"; solverId: string; event: AgentSessionEvent }      // 交中心 broadcast
  | { kind: "solver_stopped"; solverId: string; status: string }
  | { kind: "heartbeat"; workerId: string; cpu: number; memUsed: number }
  | { kind: "health_lag"; workerId: string; lagMs: number }

// 中心 ↔ worker 统一携带的元信息
export interface WorkerJobMeta {
  workerId: string
  workerUrl?: string
  startedAt: number
  requestedAt: number
}
```

### 3.3 任务契约（`LaunchedTask`）

对应 soltask `AutonomousTask` 的子集 + worker 定向字段：

```ts
export interface LaunchedTask {
  solverId: string          // 中心生成、全局唯一（同一 id 的脚本在中心与 worker 两侧都能对到）
  promptName: string          // "autonomous-pentest"
  task: string
  env?: Record<string, string>
  autonomousTaskId?: string
  containerLabel?: string
  challengeId?: string
}
```

中心把所有 worker 的 `solverId` 视为**同一命名空间**（配前缀 `w<workerId>-` 避免冲突），worker 的 attach 输出直接把同 id 事件回传中心，中心因此既有的 `/api/runtime/solvers/:id` 与 SSE 无需改虚。

---

## 四、如何插入现有 Java

### 4.1 核心缝：多 worker 的 `RuntimeBridge`

结合 [运行时的 RuntimeBridge orchestrator.ts:2771](packages/ui-pentest/src/autonomous/orchestrator.ts#L2771)，新增一张「聚合 bridge」：

```ts
// packages/ui-pentest/src/remote/worker-registry.ts (新)
// 目标：对外行为 = 单台 RuntimeManager，内部在有 worker + 本地间路由
export class WorkerAwareBridge implements RuntimeBridge {
  private workers: Map<string, RemoteWorkerClient>
  launchSolver(promptName, task, env?, autonomousTaskId?) {
    const worker = this.pickWorker(task);        // 选机器：least-loaded / 亲和 worker / 本地兜底
    if (!worker) return this.local.launchSolver(...)   // 没有在线 worker → 退回本地
    return worker.launchSolver(...)                    // 中心 → /api/remote/ws launch
  }
  getSolverStatus(id) { /* 带 workerId 查对应 worker / 本地 */ }
  sendCommand(id, cmd)  { /* 同上路由 */ }
  listSolvers()         { /* 本worker + 全网 = 平铺 */ }
  getSolverBoard / getSolverReport  同路由
}
```

orchestrator 的 `getRuntimeBridge()` 改为返回 `WorkerAwareBridge`（本地 + 全部在线 worker 合出的一张逻辑牌桌）。**现有 dedup/profile 包装层（orchestrator.ts:1057）与 PriorityQueue/ResourceManager 不感知有没有 worker、几个 worker。**

### 4.2 增加 worker 调度字段

- `RuntimeBridge.launchSolver` 签名不动，但 `SolverInstance`（`packages/core/src/runtime/types.ts:22`）增加 `workerId?: string`，`/api/runtime/solvers` DTO 透出，前端可显示「▷ 此解算在 worker `host-001`（192.168.1.40）上」。

### 4.3 Worker 侧运行时复用（零改动运行时）

worker 上部署：
- `deploy/centos7/` 那套（host 二进制 + `tch-agent:latest` tar + systemd）→ 起一个 RuntimeManager`。
- 新增 `packages/ui-pentest/src/remote/worker-agent.ts`（瘦服务）：建 ws 连中心，把中心发来的 `launch/command` 调 Hive`containers.launch()`（即本地 RuntimeManager），再把这台 worker 的 attach evper `EventFromWorker.state_event` 回传。它基本是把 `handleWorkerBridgeRequest`（server.ts:1136）那些逻辑搬到一个独立 worker 进程里。

### 4.4 安全脚：join 引导 + 凭据

复用 `tunnel/token.ts` 的 `generateTunnelCredential` + `tunnel/auth-proxy.ts` 的 Basic-Auth/timed-safe：
1. 中心 UI 生成一次 `joinToken`（短期、可吊销）；worker 装机脚本带着 `joinToken` 拨 `POST /register` → 中心发长期 `workerKey`。
2. 之后 worker 建立 ws 都带 `Authorization: Bearer <workerKey>`，中心用 timed-safe compare 校验。
3. 中心 UI `/api/runtime/workers` 列出/吊销，承载模式照 `/api/proxy/*` 的增删/健康池（server.ts:2273）。

---

## 五、可搬除项（「不要动」清单）

- `RuntimeManager` 内部（`docker run`/`attach`/心跳 watchdog）—— 每台 worker 本就该满满当当地运行本地这套，中心要把远程收入 RuntimeManager 的行为降到：网络化读/写 `docker attach` 的 JSONL stdin/stdout。**一旦走网络，中心不做 local 细节。**
- `runSolverRpc`（`rpc-server.ts`）与 RPC 集合（`rpc-types.ts`）全部原样。
- `host_bridge` 容器↔宿主 RPC（runtime.ts:782）必须以 worker 为执行点透传：solver 需要问宿主 challenge/board，worker 收到 `host_bridge_request` 本地响应后回传中心（同 `EventFromWorker.state_event`）。中心不再直接对话容器。

---

## 五补、对方机子(worker)部署形态——硬性要求

> 核心现实：**solver 是 Docker 容器**(镜像 `tch-agent:latest`,~1.8GB,内置 kali 工具链 + Bun + tch-agent 二进制 + `runSolverRpc`)。这不是本设计引入的,是 BreachWeave solver 运行时本身决定的——`RuntimeManager` 只会 `docker run`(`runtime.ts:1203`)。所以 **worker 必须装 Docker + 拿到这个镜像,没有"裸跑"选项**。
>
> 注:项目早期曾有"native 无容器模式 / planning 无 Docker 回退",已在 2026-08-07 删除(给目标必起 Docker,见自记忆 autonomous-planning-mode-removed)。所以无容器这条路项目方已否决,不复活。

### worker 机要装/拿到的东西(装机清单)

| # | 项 | 体积 | 说明 |
|---|---|---|---|
| 1 | **操作系统:Linux x86_64** | — | 首选。物理机/VPS/WSL2/虚拟机都行。solver 容器跑 `--platform linux/amd64 --network host`(`runtime.ts:1434`),`--network host` 只在 Linux 原生生效。**Win/Mac 用 Docker Desktop 能跑容器,但 `--network host` 语义不同(走 bridge 模拟),渗透扫描行为可能受影响——不推荐**。 |
| 2 | **Docker daemon** | 取决于发行版 | `docker.io` / `docker-ce`。worker 起的每个 solver 都是 `docker run`。 |
| 3 | **`tch-agent:latest` 镜像** | **~1.8GB** | 镜像不公开,不能 `docker pull`。用我们打包的 `deploy/tch-agent-solver.tar` → `docker load` 装进去。镜像里有整个攻击工具链。 |
| 4 | **tch-agent host 二进制** | ~320MB | worker-agent 进程靠它起本地 `RuntimeManager`。放 `~/.tch-agent/runtime/self/tch-agent-linux-x64`(复用现成 `deploy/centos7/deploy.sh` 的放置逻辑)。 |
| 5 | **worker-agent 进程**(瘦 Bun 脚本) | 很小 | 拨号中心、转发 `launch/command`、回传事件。配 systemd 常驻(`deploy/centos7/breachweave.service` 现成模板改一改)。 |
| 6 | **worker 自己的 `~/.tch-agent/config`** | 小 | solver 启动要 LLM API key + provider pref。**worker 自配一套,密钥不跨机、中心不替 worker 管**。 |
| 7 | **出网到中心** | — | 能连中心的公网地址 / 或同内网。反向回连,所以 worker 不需要公网 IP、不需要开任何入站端口。 |

**体积合计**:镜像 1.8GB + 二进制 320MB + Bun runtime ≈ **2.2GB** 要拷给对方,打成 `worker-deploy.tar.gz` 一次送达。

### worker **不需要**装的

- ❌ 中心 UI / `server.ts` 全套(那是中心的事)
- ❌ React 前端、tunnel/localtunnel、autonomous orchestrator/ResourceManager/PriorityQueue(全留中心)
- ❌ 公网 IP / 入站端口(反向回连)

### 对方最省事的选择

1. **租一台 Linux VPS**(任何云,Ubuntu/Debian 最省心)→ 装 Docker → `docker load` 镜像 → 跑 worker-agent。30 分钟到位,且天然 24×7 在线。
2. **用现成的 Kali 虚拟机/物理机**(本来就是 Linux + 工具链齐)→ 补装 Docker + 加载镜像即可。
3. 同事自己的台式机(若 Linux/WSL2)能常开也行——只要出网到中心。

> Windows/Mac 桌面:能跑 Docker Desktop 就*勉强*能当 worker,但 `--network host` 坑+桌面机不可能 24×7 在线,不建议作为主力 worker,只适合临时增援。

### 你的情况：对方是一台空白 Windows

有戏，但**别走 Docker Desktop 那条路**，走 **WSL2 + 原生 docker-ce**：

- **走 Docker Desktop(Win 上直接装)** → `--network host` 会静默退化成 bridge：纯外向扫描没事，但**要在 worker 监听回连口时(反向 shell/C2/proxy pivot)直接废**——半残，不推荐当主力。
- **走 WSL2(推荐)** → 在 WSL2 里按 Ubuntu + `apt install docker-ce`，它就是一台真 Linux VM，`--network host` 行为正确，和老范式一致。**这台 WSL2 Ubuntu 本质就是一台真 Linux worker**，不是"Win 凑合跑"。
- 你项目本身就跑在 `\\wsl$\Ubuntu\home\kali` 里——同一个思路，把对方机也变成一台 WSL2 worker。

**WSL2 worker 的共享开关**（装了 ≠ 自动共享，三件事缺一不可）：

1. **在对方 Windows 的 `C:\Users\<他>\.wslconfig` 分配核/内存**（不写则用默认，可控）：
   ```ini
   [wsl2]
   processors=8
   memory=8GB
   ```
   改完 `wsl --shutdown` 重启 WSL 生效。CPU 直接跑真实核，不是仿真。
2. **中心 `pickWorker` 真的把任务派给它**（本实现已在 `WorkerRegistry.pickWorker`：选 rpc 连在线 + mem 负载最低的 worker；没在线 worker → 兜底中心本地）。
3. **它不掉线**（不休眠/不被 Windows Update 重置/常开）——掉线中心重排回本地，任务不丢但"共享"不稳。

**WSL2 一个残留坑**：WSL2 被 Windows 又 NAT 了一层——外向扫描不受影响，但目标要回连到 worker 监听口时，要在 Windows 上 `netsh portproxy` 把宿主口转发到 WSL2 VM IP。多数任务(枚举/漏扫/取证)走外向，一般够用；要当"接 shell 的 worker"得配 portproxy。

所以对你那句「WSL 装了就能共享 CPU 跑资源」——**方向对，但"装=共享"还差中间两环**（.wslconfig 给定核数 + 中心真选它），且要以不掉线为前提。

---

## 六、推进路线（MVP）

| 阶段 | 交付 | 验证 | 状态 |
|---|---|---|---|
| **M0** 契约类型 | `remote/types.ts`（中心↔worker 全部消息） | tsc + 单测 | ✅ 完成 |
| **M1** 注册表 + 聚合 bridge + 单 worker 回连 | `WorkerRegistry`+`WorkerAwareBridge`+中心路由；`launchSolver` 路由到 worker 并拿回状态；无 worker 时兜底本地 | `smoke-remote-http.ts`（6/6）+ `verify-remote-real-center.ts`（真实 server 11/11）+ `verify-remote-routing.ts`（路由 8/8） **全绿** | ✅ 完成 |
| M1b 真 Docker worker | worker-agent 跑真实 RuntimeManager，中心→worker→`docker run`→事件 SSE 全链路 | 起真实 center + worker 两进程，launch 一个真 solver 容器，UI SSE 看到事件 | ⏳ 待跑（路由已验证，缺对端真容器起跑验证） |
| M2 事件回传 + UI 展示 | `solver_event` → 中心 event bus → 既有 SSE `/api/runtime/solvers/:id/stream`；solver DTO 带 workerId | 前端能看 worker 上容器实时线程，列表标「▷ worker」 | ⏳ 待做（eventBus 接线已写，未端到端验证） |
| M3 多 worker 调度 + 心跳/健康 | `pickWorker` 最少负载/亲和；worker 离线→pending 重排回本地；UI 节点面板 `/api/runtime/workers` | 断网模拟：worker 掉线→中心端重排队不丢任务 | ⏳ 待做（pickWorker 已最简实现，离线重排未接 PriorityQueue） |
| M4 装机体验打包 | `deploy/` 加 worker-agent 的 systemd + joinToken 引导；center 单机回归 | 导管机上照 worker 部署手册跑通 | ⏳ 待做 |

### M1 已验证的链路（`scripts/smoke-remote-http.ts`）

```
center(Bun.serve:4199) ──POST /api/remote/join-token──▶ {joinToken}
worker(伪) ──POST /api/remote/register {joinToken,...}──▶ {workerId,workerKey}
worker(伪) ──WS /api/remote/rpc  (Bearer workerKey)──▶ center open→attachRpc
worker(伪) ──WS /api/remote/events──▶ center open→attachEvents
worker ──发 ready 帧──▶ center: capabilities/mem 就绪
center GET /api/remote/workers ──▶ worker online ✓
center aware.launchSolver() ──pickWorker──▶ 发 launch 命令──▶ worker 回 rpc_result{id,status}
  → 返回 id 以 "w" 开头 = 路由远端 ✓
worker rpc ws.close() ──▶ center dispatchRpcClose → online=false
center aware.launchSolver() ──pickWorker=null──▶ 兜底本地 bridge ✓
```

冒烟覆盖了"反向隧道回连"的全部连接层语义：**鉴权、注册、双 ws、ready、列表可见、任务路由远端、断连兜底**。只剩真 Docker 容器那条物理链路（M1b）。

### 如何跑冒烟

```bash
# 单元（registry 决策）
bun run scripts/smoke-remote.ts          # 8/8

# HTTP/WS 端到端（无 Docker，6/6）
bun run scripts/smoke-remote-http.ts
```

---

## 七、开放问题（拍板后再细化）

1. **离线重试语义**：worker 断连时，中心是把它 `running` 任务标记 `stale` 立即重排回本地，还是等一个 `RECONNECT_GRACE`（如 60s）？
2. **worker 资源上报频率**：默认 5s 心跳 + 事件里带即时 mem（沿用 `autonomous-worker.ts` 5s 写状态文件那样定周期）；要 CRITICAL/EMERGENCY 实时逼近吗？
3. **worker 上的 `host_bridge` 安全面**：worker 侧依赖把容器点到 worker host 的 challenge/board，若 center 不信任 worker host 内容，要不要 `在 workers 上禁用 bridge / 白名单`？
4. **模型/密钥分发**：solver 启动要用 `~/.tch-agent/config` 里的 API keys 与 Provider pref；worker 是自配一套，还是 center 下发快照？→ 倾向 worker 自配，密钥不落盘 worker。

---

## 相关文档 / 记忆

- [RuntimeBridge 接口](/WSL/PATH/packages/main/ui-pentest/src/autonomous/orchestrator.ts#L2771)
- 现有 deploy/centos7/ 单机包、Dockerfile、docker-compose.yml
- 项目文档：docs/evolve-design.md（进阶体系示例）

> ⚠ **本设计尚未落地**。改代码前先让中心侧 `CoderOrchestrator` 以本文 + 上文订契约为准做 M1。