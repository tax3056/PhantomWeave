#!/usr/bin/env bash
# install-docker-ubuntu2204.sh — Ubuntu 22.04 LTS 上装 docker-ce 20.10+ 并起 daemon
#
# 为什么必须 ≥ 20.10:packages/core/src/runtime/runtime.ts buildDockerArgs() 硬编码
#   --platform linux/amd64 与 --add-host host.docker.internal:host-gateway,
#   --platform / host-gateway 都是 docker-ce 20.10+ 才有。
#
# Ubuntu 22.04(jammy)默认 apt 源没有 docker.io 到 20.10(cached 20.10.7 in universe),
# 但为稳妥起见一律装 docker-ce 官方源+最新稳定版(23/24/25 全兼容这些 flag)。
#
# 同时做三件配套:
#   - update ca-certificates(reload 保险,防 LLM API 出站 TLS 校验失败)
#   - UFW 放行 3000(宿主 web UI 端口)
#   - 建 docker 组(供非 root 用户跑宿主进程访问 docker.sock)
#
# 用法: sudo bash install-docker-ubuntu2204.sh
# 退出码:0 成功;非 0 失败(set -e)。

set -euo pipefail

echo "══════════════════════════════════════════════════════"
echo "  BreachWeave · Ubuntu 22.04 Docker 环境安装"
echo "══════════════════════════════════════════════════════"

[[ $EUID -ne 0 ]] && { echo "✗ 必须 root 运行: sudo bash $0"; exit 1; }

# ── Ubuntu 22.04 校验 ──
. /etc/os-release 2>/dev/null || true
if ! echo "$VERSION_ID" | grep -q "22.04"; then
    echo "⚠ 当前系统非 Ubuntu 22.04 (ID=$ID VERSION=$VERSION_ID)"
    echo "  脚本按 22.04 的 apt/Docker 官方源适配,继续? (10s 后自动中止)"
    read -r -t 10 _ans || { echo "中止。"; exit 1; }
fi

# ── 1. 基础依赖 ──
echo "▶ 1/6 基础依赖(ca-certificates/curl/gnupg...)..."
apt-get update -y
apt-get install -y ca-certificates curl gnupg lsb-release apt-transport-https

# ── 2. 加 docker-ce 官方 GPG + apt 源 ──
echo "▶ 2/6 加 docker-ce 官方 apt 源... "
install -m 0755 -d /etc/apt/keyrings
# 用较新 keyring 路径(22.04 及更新的 Ubuntu 标准布局)
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc

# ubuntu 22.04 codename: jammy
CODENAME="$(lsb_release -cs 2>/dev/null || echo jammy)"
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${CODENAME} stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update -y

# ── 3. 装 docker-ce ──
echo "▶ 3/6 安装 docker-ce + containerd.io + compose plugin..."
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# ── 4. daemon 配置(overlay2 + 日志轮转)──
echo "▶ 4/6 写 /etc/docker/daemon.json..."
mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<'JSON'
{
  "storage-driver": "overlay2",
  "log-driver": "json-file",
  "log-opts": { "max-size": "50m", "max-file": "3" },
  "default-ulimits": {
    "nofile": { "hard": 1048576, "soft": 1048576 }
  }
}
JSON

# ── 5. 起 daemon + 开机自启 ──
echo "▶ 5/6 启动 docker + 开机自启..."
systemctl enable --now docker
for i in $(seq 1 15); do
    if docker info >/dev/null 2>&1; then echo "✓ docker daemon 就绪"; break; fi
    sleep 2
    [[ $i -eq 15 ]] && { echo "✗ docker daemon 未就绪,查 journalctl -u docker"; exit 1; }
done
DOCKER_VER="$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo unknown)"
echo "✓ docker-ce 版本: $DOCKER_VER  (需 ≥ 20.10)"

# ── 6. UFW 放行 3000 + ca-certificates 刷新 + docker 组 ──
echo "▶ 6/6 UFW 放行 3000 + ca-certs + docker 组..."
# ca-certificates 已在上一步装过,确保 openssl/certs 索引更新
update-ca-certificates --fresh 2>/dev/null || true

if command -v ufw >/dev/null 2>&1; then
    if ufw status | grep -q "Status: active"; then
        ufw allow 3000/tcp >/dev/null 2>&1 || true
        echo "✓ UFW 放行 3000/tcp"
    else
        # UFW 装了但没启用:不动它(避免误锁)
        echo "  UFW 未启用,跳过放行"
    fi
else
    echo "  未装 UFW,跳过放行"
fi

getent group docker >/dev/null || groupadd docker
echo "  docker 组已就绪。非 root 跑宿主时: usermod -aG docker <用户>"

echo
echo "══════════════════════════════════════════════════════"
echo "  Docker 环境就绪"
echo "══════════════════════════════════════════════════════"
docker version --format 'Server: {{.Server.Version}}  OS: {{.Server.Os}}/{{.Server.Arch}}'