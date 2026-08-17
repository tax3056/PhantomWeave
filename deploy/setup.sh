#!/usr/bin/env bash
# setup.sh — VPS 上一键装 Docker + 部署 BreachWeave(完全离线)
#
# 用法(解压后在此目录跑):
#   sudo bash setup.sh
#   或: sudo bash setup.sh --skip-captcha   (跳过验证码 sidecar)
#
# 自动:没装 docker 就先跑 install-docker-centos7.sh,再跑 deploy.sh。
# 制品(tch-agent-solver.tar / tch-agent-linux-x64)在包根目录,故显式 --pkg-dir 指向包根。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

echo "══════════════════════════════════════════════════════"
echo "  BreachWeave · CentOS7 一键安装 + 部署(完全离线)"
echo "══════════════════════════════════════════════════════"

[[ $EUID -ne 0 ]] && { echo "✗ 必须 root: sudo bash setup.sh"; exit 1; }

# 透传参数(如 --skip-captcha)给 deploy.sh
EXTRA_ARGS=("$@")

# ── 1. Docker(没装就装,装过就跳)──
if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "▶ 1/2 Docker 未就绪,先装 docker-ce..."
    bash "$ROOT/centos7/install-docker-centos7.sh"
    # 装完再确认一次
    docker info >/dev/null 2>&1 || { echo "✗ docker 仍不可用,排查: systemctl status docker"; exit 1; }
else
    echo "▶ 1/2 Docker 已就绪: $(docker version --format '{{.Server.Version}}' 2>/dev/null)"
fi

# ── 2. 部署(制品目录 = 包根)──
echo
echo "▶ 2/2 部署 BreachWeave..."
bash "$ROOT/centos7/deploy.sh" --pkg-dir "$ROOT" "${EXTRA_ARGS[@]}"
