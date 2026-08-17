# BreachWeave · Ubuntu 22.04 离线部署包（ui-pentest 全功能 UI）

> 镜像不随包携带：`tch-agent:latest` 由目标机自行 `docker load` 预置，部署脚本只校验在场 + amd64。
> 本包其余全部自包含（后端二进制 + solver 注入二进制 + 前端 dist + Docker 安装脚本 + systemd unit + 验证码离线包），服务器不需要 bun / node / 源码 / 公网（装 Docker 除外）。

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

**不含**：`tch-agent-solver.tar`（1.88GB 镜像）—— 见下方「前置」。

---

## ✅ 前置（动手前必做）

1. **目标机预置镜像**（必做）：
   ```bash
   docker load -i <你自备的 tch-agent-solver.tar>
   # 确认:
   docker image inspect tch-agent:latest --format '{{.Architecture}}'   # 应输出 amd64
   ```
   部署脚本第 1 步只校验镜像在场且 amd64；缺失会硬错并打印上述 `docker load` 指令，**不在线构建、不自动 load tar**。
2. **Ubuntu 22.04**（jammy）。脚本按 22.04 的 apt / Docker 官方源适配。
3. **root** 运行：`sudo bash setup-ubuntu2204.sh`。
4. **amd64** 架构：solver 二进制与镜像均锁 amd64，ARM 服务器不行。
5. **内存建议 ≥ 4G**。solver 容器当前无内存上限，2G 机器可能被单个跑疯的 solver（chromium/nmap）拖死触发 OOM。小内存机首启后把 `TCH_MAX_CONCURRENT_TASKS`（在 `/etc/systemd/system/breachweave.service`）调到 2-3，`systemctl daemon-reload && systemctl restart breachweave`。

---

## 🚀 三步部署

```bash
# 1. 预置镜像(若尚未做,见「前置」)
docker load -i <tch-agent-solver.tar>

# 2. 上传本包并解压
tar xzf breachweave-ui-pentest-deploy.tar.gz
cd breachweave-ui-pentest-deploy   # 或你解压到的目录

# 3. 一键部署
sudo bash setup-ubuntu2204.sh
#   · 装过 Docker 则跳过;否则自动跑 install-docker-ubuntu2204.sh
#   · 校验镜像 → 放二进制/dist/solver/config/captcha → systemd 起 → /health 自检
```

成功后浏览器访问：`http://<服务器IP>:3000`

跳过验证码 sidecar（装不上时自动降级 Tesseract + AI Vision + 人工兜底，不影响主流程）：
```bash
sudo bash setup-ubuntu2204.sh --skip-captcha
```

---

## 🛡️ 安全注意事项

1. **`settings.json` 的 `tch.safety` 保持 `enabled=true / mode=enforce`**（部署脚本默认即写此值）。关掉 = 危险动作（webshell 上传 / SQL 写）无审批、DoS / 数据销毁不硬拦，打站容易出事。
2. **专用机**：本机持 docker.sock = 宿主 root。别和业务混部，SSH 别裸暴露公网。
3. **并发按内存调**：默认 `TCH_MAX_CONCURRENT_TASKS=20`（偏 16G+ 机器）。8G 建议 10，4G 建议 2-3。改 unit 后 `daemon-reload && restart`。
4. **孤儿容器清理**：异常退出的 `tch-solver-*` 容器会堆积吃磁盘（历史事故 55GB）。定期跑：
   ```bash
   docker ps -a --filter "name=tch-solver-" --filter "status=exited" -q | xargs -r docker rm
   ```
   或用 UI 清理入口。
5. **AI 走代理**：模型 API 走中转/代理时，在 `/etc/systemd/system/breachweave.service` 取消 `HTTPS_PROXY` 行注释，`systemctl daemon-reload && systemctl restart breachweave`。

---

## 🔧 常用运维

```bash
systemctl status breachweave          # 服务状态
systemctl restart breachweave         # 重启
journalctl -u breachweave -f          # 实时日志
journalctl -u breachweave -n 80 --no-pager   # 最近日志
docker ps --filter name=tch-solver-   # 运行中的 solver 容器
curl -sf http://127.0.0.1:3000/health # 健康自检
```

配置目录：`~/.tch-agent/config/`（settings.json / companies / skills / etc.）
solver 注入二进制缓存：`~/.tch-agent/runtime/self/tch-agent-linux-x64`（命中即不从源码重编）

---

## 🆘 排查

- `/health` 未就绪：
  ```bash
  systemctl status breachweave
  journalctl -u breachweave -n 80 --no-pager
  ```
- 镜像步骤报错「未找到 tch-agent:latest」：回到「前置」第 1 步 `docker load`。
- Docker 装不上：`install-docker-ubuntu2204.sh` 跑完看输出；确认 apt 源可达（装 Docker 需公网，其余离线）。
- ddddocr 装不上：正常，自动降级 Tesseract + AI Vision，主流程不受影响。
