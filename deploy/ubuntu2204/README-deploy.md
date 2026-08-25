# BreachWeave · Ubuntu 22.04 离线部署包（ui-pentest 全功能）

> 这是给师傅的一键部署包。**两个文件** 传到 Ubuntu 22.04 服务器，**一条命令** 起来。
>
> 功能完整：autonomous 全自动 / EASM / 小程序反编译 / 红队报告 / code-audit / C2 / evolve 全套保留。

---

## 📦 你会拿到两个文件

| 文件 | 大小 | 内容 |
|---|---|---|
| `breachweave-ui-pentest-deploy.tar.gz` | ~290MB | 后端二进制 + solver 注入二进制 + 前端 dist + Docker 安装脚本 + systemd unit + 验证码离线包 |
| `tch-agent-solver.tar` | ~2.1GB | Kali solver 镜像（`docker load` 用） |

两个都要传。镜像单独传是因为它大，这样小包改了重发快，镜像不变就不用重传。

---

## 🚀 部署（3 步）

### 1. 把两个文件传到服务器

```bash
scp breachweave-ui-pentest-deploy.tar.gz tch-agent-solver.tar root@<服务器IP>:/root/
ssh root@<服务器IP>
cd /root
```

### 2. 预置镜像（只做一次，镜像不变就不用再做）

```bash
docker load -i tch-agent-solver.tar
# 确认：应输出 amd64
docker image inspect tch-agent:latest --format '{{.Architecture}}'
```

### 3. 解压小包 + 一键部署

```bash
mkdir -p breachweave && tar xzf breachweave-ui-pentest-deploy.tar.gz -C breachweave
cd breachweave
sudo bash setup-ubuntu2204.sh
```

`setup-ubuntu2204.sh` 自动做：装 Docker（已装则跳过）→ 校验镜像 → 放二进制/前端/solver/config → 装 systemd → 启动 → `/health` 自检。

看到 `✓ 部署成功` 就完事了。浏览器开 `http://<服务器IP>:3000`。

跳过验证码 sidecar（装不上不影响，自动降级）：
```bash
sudo bash setup-ubuntu2204.sh --skip-captcha
```

---

## ✅ 首次使用（浏览器里 3 件事）

1. **配置页** 填 provider / model / api-key（LLM 的，比如 deepseek / openai 兼容端点）
2. 首页点 **Docker 重连**，确认镜像 ready（已 load，秒绿）
3. **创建任务** → 选 `vuln-mining`（纯工具挖掘）或 `autonomous-pentest`（带 browser 过登录）→ 输入目标 → 开打

危险动作（webshell 上传 / SQL 写）弹审批，**确认才继续**；blocked（DoS / 数据销毁 / 改密）硬拦。

---

## ⚠️ 重要前提（动手前看）

1. **Ubuntu 22.04**（jammy）。脚本按 22.04 的 apt / Docker 官方源适配。
2. **root** 运行：`sudo bash setup-ubuntu2204.sh`。
3. **amd64 架构**：solver 二进制 + 镜像都锁 amd64，ARM 服务器不行。
4. **内存建议 ≥ 4G**。solver 容器无内存上限，2G 机器可能被单个跑疯的 solver（chromium/nmap）拖死触发 OOM。小内存机首启后改 `/etc/systemd/system/breachweave.service` 里 `TCH_MAX_CONCURRENT_TASKS`（8G→10，4G→2-3），再 `systemctl daemon-reload && systemctl restart breachweave`。
5. **装 Docker 需要公网**（拉 docker-ce 官方源），其余全离线。装完 Docker 后断网也能跑。
6. **专用机**：本机持 docker.sock = 宿主 root。别和业务混部，SSH 别裸暴露公网。

---

## 🛡️ 安全提醒

- `settings.json` 的 `tch.safety` 保持 `enabled=true / mode=enforce`（部署脚本默认即写此值）。关掉 = 危险动作无审批、DoS / 数据销毁不硬拦，**打站容易出事**。
- 孤儿容器清理：异常退出的 `tch-solver-*` 容器会堆积吃磁盘。定期跑：
  ```bash
  docker ps -a --filter "name=tch-solver-" --filter "status=exited" -q | xargs -r docker rm
  ```
  或用 UI 清理入口。
- AI 走代理：模型 API 走中转/代理时，改 `/etc/systemd/system/breachweave.service` 取消 `HTTPS_PROXY` 行注释，`systemctl daemon-reload && systemctl restart breachweave`。

---

## 🔧 常用运维

```bash
systemctl status breachweave            # 服务状态
systemctl restart breachweave           # 重启（重载二进制）
journalctl -u breachweave -f            # 实时日志
journalctl -u breachweave -n 80 --no-pager   # 最近日志
docker ps --filter name=tch-solver-     # 运行中的 solver 容器
curl -sf http://127.0.0.1:3000/health   # 健康自检
```

配置目录：`~/.tch-agent/config/`（settings.json / providers / models / skills 等）
solver 注入二进制缓存：`~/.tch-agent/runtime/self/tch-agent-linux-x64`（命中即不从源码重编）

---

## 🆘 排查

- **`/health` 未就绪**：
  ```bash
  systemctl status breachweave
  journalctl -u breachweave -n 80 --no-pager
  ```
- **镜像步骤报「未找到 tch-agent:latest」**：回到部署第 2 步 `docker load -i tch-agent-solver.tar`。
- **Docker 装不上**：`install-docker-ubuntu2204.sh` 跑完看输出；确认 apt 源可达（装 Docker 需公网）。
- **ddddocr 装不上**：正常，自动降级 Tesseract + AI Vision，主流程不受影响。

---

## 📦 包内清单（解压后单目录，平铺）

| 文件 | 作用 |
|---|---|
| `setup-ubuntu2204.sh` | **一键入口**：装 Docker → 部署 |
| `install-docker-ubuntu2204.sh` | docker-ce 官方源安装（jammy，含 UFW 放行 3000 / ca-certs / docker 组） |
| `deploy-ui-pentest.sh` | 部署体：校验镜像 → 放二进制/dist/solver/config/captcha → systemd 起 → /health |
| `breachweave-ui-pentest.service` | systemd unit（PORT=3000、root、NODE_ENV=production） |
| `ui-pentest-server` | 后端二进制（bun --compile，baseline，glibc ≥ 2.17） |
| `tch-agent-linux-x64` | solver 注入二进制（容器内 solver rpc 用） |
| `dist-server/dist/client/` | 前端 SPA（vite build 产物，生产从 ./dist/client 提供） |
| `offline-extras/` | ddddocr sidecar + wheels（可选，验证码离线） |
