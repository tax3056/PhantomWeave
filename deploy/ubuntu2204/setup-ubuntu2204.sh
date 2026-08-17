#!/usr/bin/env bash
# setup-ubuntu2204.sh — Ubuntu 22.04 一键装 Docker + 部署 BreachWeave(离线 · 镜像预置校验)
#
# 用法(解压部署包后,在本目录跑):
#   sudo bash setup-ubuntu2204.sh
#   sudo bash setup-ubuntu2204.sh --skip-captcha   (跳过 ddddocr 验证码 sidecar)
#
# 流程:
#   1. Docker: 已就绪则跳过;否则跑自带 install-docker-ubuntu2204.sh(官方 docker-ce 源,jammy)
#   2. 部署: 调 deploy-ui-pentest.sh —— 镜像纯校验(不 load 不 build)、放二进制/dist/solver/
#            config/captcha/systemd 启动、/health 自检
#
# 前置(必做):目标机已预置 tch-agent:latest 镜像
#   docker load -i <你自备的 tch-agent-solver.tar>
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

echo "══════════════════════════════════════════════════════"
echo "  BreachWeave · Ubuntu 22.04 一键安装 + 部署"
echo "  ui-pentest 全功能 UI(镜像预置 · 完全离线)"
echo "══════════════════════════════════════════════════════"

[[ $EUID -ne 0 ]] && { echo "✗ 必须 root: sudo bash setup-ubuntu2204.sh"; exit 1; }

EXTRA_ARGS=("$@")

# ── 1. Docker ──
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo "▶ 1/2 Docker 已就绪: $(docker version --format '{{.Server.Version}}' 2>/dev/null)"
else
    echo "▶ 1/2 Docker 未就绪,装 docker-ce..."
    bash "$ROOT/install-docker-ubuntu2204.sh"
    docker info >/dev/null 2>&1 || { echo "✗ docker 仍不可用,排查: systemctl status docker"; exit 1; }
    echo "  ✓ Docker 就绪"
fi

# ── 2. 部署(镜像由 deploy 脚本第 1 步校验,不 load 不 build) ──
echo
echo "▶ 2/2 部署 BreachWeave(ui-pentest)..."
bash "$ROOT/deploy-ui-pentest.sh" --pkg-dir "$ROOT" "${EXTRA_ARGS[@]}"
