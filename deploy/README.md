# BreachWeave · CentOS7 部署包(web 打点最小闭环 · 完全离线)

把项目迁移到 CentOS7 服务器跑的**最小闭环**:加目标 → AI 开打 → docker 起容器 → 调工具打 → 留日志。

**本包 = 完全离线落地**:`docker load` 预构建镜像 + 放二进制 + 起服务,一次搞定。
服务器**不需要 bun / node / 源码 / 公网**,解压即跑。

## 📌 注意事项(动手前必读)

1. **完全离线**:本部署包**自包含** —— 已带 `tch-agent-solver.tar`(预构建镜像)+ `tch-agent-linux-x64`(二进制),服务器解压即用,**不再需要构建机产出制品、也不需要公网**。到 VPS 解压 → 装 docker → `deploy.sh` 即可。
2. **CentOS7 必须装 docker-ce 20.10+**(用 `install-docker-centos7.sh`)。不能用 extras 自带的 docker 1.13 —— 代码硬编码了 `--platform` / `host-gateway`,1.13 不认,solver 容器起不来。
3. **二进制是 `bun-linux-x64-baseline` 目标**(glibc ≥ 2.17),专为 CentOS7 这种老系统。`deploy.sh` 会 `ldd` + `--version` 校验,缺库会报。
4. **镜像已预构建并 `docker load` 即用**——宿主 `hasImage()`+架构==amd64 即判 ready,**绝不在线重建**。镜像带 `ai.tch-agent.dockerfile-sha256` label(信息用)。
5. **solver 二进制已预放 `~/.tch-agent/runtime/self/`**(部署包目标布局)——宿主运行时 `ensureSolverBinary` 命中缓存,**不会从源码重编**。`deploy.sh` 已自动做这步。
6. **firewalld 默认拦 3000** —— `install-docker-centos7.sh` 已放行;若手动开过 firewalld 要补。
7. **`ca-certificates` 要更新** —— CentOS7 老证书会致调 LLM API 时 HTTPS 校验失败。
8. **`settings.json` 的 `tch.safety` 保持 `enabled=true / mode=enforce`** —— 关掉=危险动作无审批,打站容易出事。
9. **架构必须 amd64** —— solver 二进制和镜像都锁 amd64,ARM 服务器不行。
10. **CentOS7 已 EOL**,且本机持 docker.sock = 宿主 root。**专用机**,别和业务混部,SSH 别裸暴露公网。
11. **内存与稳定性**:solver 容器当前**无内存上限**(代码未设 `--memory`)。2G 内存 VPS 可能被单个跑疯的 solver(chromium/nmap)拖死触发 OOM。**建议 VPS ≥ 4G 内存,并发 ≤ 4**。小内存机首启后把 `TCH_MAX_CONCURRENT_TASKS` 调到 2-3。
12. **磁盘清理**:异常退出的 `tch-solver-*` 容器会堆积吃磁盘(历史事故 55GB)。定期跑:`docker ps -a --filter "name=tch-solver-" --filter "status=exited" -q | xargs -r docker rm`,或用 UI 清理入口。
13. **AI 走代理**:模型 API 走中转/代理时,在 `breachweave.service` 取消 `HTTPS_PROXY` 行注释,`systemctl daemon-reload && systemctl restart breachweave`。
14. **ddddocr 验证码 sidecar 在 CentOS7 可能装不上**(onnxruntime 对老 glibc 不稳)—— 不影响,自动降级到 Tesseract.js + AI Vision + 人工兜底。

## 闭环范围

| 保留 | 砍掉 |
|---|---|
| ✅ Web UI 界面 | ❌ autonomous 全自动多阶段编排 |
| ✅ 安全栅门(enforce,危险动作弹审批) | ❌ EASM 外部攻击面 |
| ✅ solver 单步自主打 | ❌ 企业 SRC |
| ✅ docker 起 Kali solver 容器 | ❌ C2(Cobalt Strike)后渗透 |
| ✅ 打站完整工具链(nmap/ffuf/nuclei/subfinder/katana/dalfox/sqlmap/browser/利用) | ❌ evolve 自演化 |
| ✅ 运行日志 + findings | ❌ code-audit 源码审计 |

> 注意:被砍的是 UI 页面/后端路由不注册(软剥离),不是删源码。
> 主线"加目标→起 solver→看日志"不受影响。

---

## 目录结构

```
deploy/                              ← 完整离线部署包(解压即用)
├── README.md                        ← 本文件
├── setup.sh                         ← ★★ 一键脚本:装 Docker(如需要)+ 部署(推荐只用它)
├── tch-agent-solver.tar             ← ★ 预构建 Kali solver 镜像(1.8GB,docker load 即用)
├── tch-agent-linux-x64              ← ★ 已编二进制(306MB,宿主+solver 共用,baseline)
├── offline-extras/
│   ├── ddddocr-sidecar.py           ← 验证码本地求解 sidecar(可选)
│   ├── requirements-captcha.txt
│   └── captcha-wheels/              ← ddddocr+onnxruntime 离线 wheel(可选,90MB)
├── solver-image/                    ← 镜像源(仅构建机/rebuild 用,VPS 不需要)
│   ├── Dockerfile.webstrike         ← 精简 Kali solver 镜像(保留全套 web 打点工具)
│   ├── build-solver-image.sh        ← 在线预构建脚本(出 tch-agent-solver.tar)
│   ├── build-offline.sh             ← 离线构建脚本(用 kali-base:local)
│   ├── kali-base.tar                ← Kali 基础镜像(50MB,离线构建用)
│   ├── tch-agent-solver.tar         ← 镜像源副本(deploy.sh 指向包根那份,此份可删)
│   └── tarballs/{ffuf.tar.gz,nuclei.zip}  ← 预下载工具二进制(离线友好)
└── centos7/
    ├── install-docker-centos7.sh    ← 服务器用:装 docker-ce 20.10+ / ca-certs / firewalld
    ├── breachweave.service          ← systemd unit
    ├── deploy.sh                    ← 服务器用:一键部署(load镜像+放二进制+起服务+自检)
    └── settings.sample.json         ← enforce 安全模式配置样例
```

> ★ 两件是部署核心,本包已自带。VPS 上**只需 `setup.sh` 一条**。
> 整包约 2.3GB(镜像 1.8GB + 二进制 306MB)。

---

## 在 VPS 上落地(只需三步,完全离线)

### 0. 把本包传到 CentOS7 服务器

```bash
# 本机传过去(本包是单个 tar.gz)
scp breachweave-deploy.tar.gz root@<centos7>:/root/
ssh root@<centos7>
cd /root && tar xzf breachweave-deploy.tar.gz -C deploy   # 解出 deploy/ 目录
cd deploy
```

### 1. 一条命令搞定全部(装 Docker + 部署)

```bash
sudo bash setup.sh
```

`setup.sh` 自动:没装 docker 就先跑 `install-docker-centos7.sh`(卸 1.13→装 ce 20.10+→配 overlay2/日志→起 daemon→放行 3000)→ 再跑 `deploy.sh`(`docker load` 预构建镜像 → 放宿主二进制 → 预放 solver 二进制 → 写安全配置 → 装验证码 sidecar → 起 systemd → `/health` 自检)。**全程不碰公网。**

可选:
```bash
sudo bash setup.sh --skip-captcha     # 跳过验证码 sidecar 安装
```

看到 `✓ 部署成功!web UI 已就绪`,服务器端就完成了。

### 2. 浏览器里收尾(3 件事)

打开 `http://<服务器IP>:3000`:
1. **配置页**填 provider / model / api-key
2. 首页点 **Docker 重连**,确认镜像 ready(已 load,应秒绿)
3. **创建任务** → 选 `vuln-mining`(纯工具挖掘,推荐)或 `autonomous-pentest`(带 browser 过登录)→ 输入目标 → 开打

危险动作(webshell 上传 / SQL 写)弹审批,**确认才继续**;blocked(数据销毁/DoS/改密)硬拦。

> `install-docker-centos7.sh` / `deploy.sh` 也可单独跑:前者只装 Docker,后者只部署;但要手动 `--pkg-dir` 指到包根。

---

## (可选)若要在构建机重建镜像

> 仅当需要改 Dockerfile / 换工具版本时才需要。**默认直接用包内 `tch-agent-solver.tar`,跳过本节。**

需构造机(linux/amd64 + Docker + buildx + 可联网)。

```bash
# 在线构建(走 USTC kali 源 + 联网装工具)
cd deploy/solver-image
bash build-solver-image.sh
# 离线构建(用包内 kali-base.tar + tarballs/,适合 build 机也不联网)
bash build-offline.sh
```

产物 `tch-agent-solver.tar` 覆盖原文件即可。

---

## CentOS7 三个硬障碍的处理(已体现在脚本里)

| 障碍 | 处理 |
|---|---|
| glibc 2.17 太老 | 二进制用 baseline 目标;`deploy.sh` 跑前 `ldd`+`--version` 校验 |
| Docker 1.13(自带)不认 `--platform`/`host-gateway` | `install-docker-centos7.sh` 装 docker-ce 20.10+ |
| 镜像首构建在 CentOS7 上必失败(无 buildx + git clone 易断) | **构建机预构建 + `docker load`**(本包已自带 tar),宿主 `hasImage()`+架构==amd64 即 ready |

---

## 常用运维

```bash
systemctl status breachweave              # 服务状态
systemctl restart breachweave             # 重启(重载二进制)
journalctl -u breachweave -f              # 跟宿主日志
docker ps --filter name=tch-solver-       # 运行中的 solver 容器
docker system df                          # 磁盘占用(容器/镜像/buildcache)
```

**容器堆积清理**:solver 容器异常退出会留 exited 的 `tch-solver-*`,长期堆积吃磁盘
(历史上 55GB 事故)。定期清:UI 里有清理入口;或命令行:

```bash
docker ps -a --filter "name=tch-solver-" --filter "status=exited" -q | xargs -r docker rm
```

---

## 安全提醒

- **CentOS7 已 EOL**(2024-06-30),无新补丁。这台机持 docker.sock = 宿主 root,
  **必须专用**,别和业务混部,SSH 别裸暴露公网。
- `settings.json` 的 `tch.safety.enabled` 保持 `true`、`mode` 保持 `enforce`。
  关掉 safety = 危险动作无审批,打站容易出事。
- 架构必须 **amd64**(solver 二进制 + 镜像都锁 amd64),ARM 服务器不行。
