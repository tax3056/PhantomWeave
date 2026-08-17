#!/usr/bin/env bash
# ⚠ 已被 ubuntu2204/setup-ubuntu2204.sh(+ ubuntu2204/deploy-ui-pentest.sh)取代,保留备查;
# build 脚本不再打包本文件。
# deploy-ubuntu.sh — Ubuntu 22.04 一键部署 ui-pentest(前后端完整)
#
# 本包内含:
#   ui-pentest-server             后端二进制(baseline, Ubuntu22.04 glibc2.35 可跑)
#   dist-server/dist/client/      前端 SPA(vite 产物)
#   tch-agent-linux-x64           solver 注入二进制(容器里跑 solver rpc)
#   tch-agent-solver.tar          Kali solver 镜像(可选;若已有 tch-agent:latest 则跳过)
#   breachweave-ui-pentest.service systemd unit
#
# 用法:
#   sudo bash deploy-ubuntu.sh              # 完整部署
#   sudo bash deploy-ubuntu.sh --skip-docker # docker 已装,跳过
#   sudo bash deploy-ubuntu.sh --skip-image  # solver 镜像已 load,跳过这个步骤
#   sudo bash deploy-ubuntu.sh --skip-captcha
#
# 部署逻辑(9 步):
#   0. 检查/安装 Docker
#   1. docker load solver 镜像(若未跳过且未已有)
#   2. 放后端二进制 → /opt/breachweave/ui-pentest-server
#   3. 放前端 dist/client → /opt/breachweave/dist/client/
#   4. 预放 solver 注入二进制 → ~/.tch-agent/runtime/self/
#   5. 放配置(enforce 安全模式)
#   6. 验证码 sidecar(可选,失败自动降级)
#   7. 装 systemd unit
#   8. 启动 breachweave
#   9. 自检 /health
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

SKIP_DOCKER=false
SKIP_IMAGE=false
SKIP_CAPTCHA=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --skip-docker) SKIP_DOCKER=true; shift ;;
        --skip-image)  SKIP_IMAGE=true;  shift ;;
        --skip-captcha) SKIP_CAPTCHA=true; shift ;;
        *) echo "未知参数: $1" >&2; exit 1 ;;
    esac
done

echo "╔══════════════════════════════════════════════════════════╗"
echo "║  BreachWeave · Ubuntu 22.04 部署                         ║"
echo "║  ui-pentest 全功能 UI(PhantomWeave)                     ║"
echo "╚══════════════════════════════════════════════════════════╝"

[[ $EUID -ne 0 ]] && { echo "✗ 必须 root: sudo bash deploy-ubuntu.sh"; exit 1; }

# ── 制品路径 ──
ARTIFACT_BIN="$ROOT/ui-pentest-server"
ARTIFACT_SOLVER_BIN="$ROOT/tch-agent-linux-x64"
ARTIFACT_CLIENT_DIR="$ROOT/dist-server"
ARTIFACT_TAR="$ROOT/tch-agent-solver.tar"
PROVISION_DOCKER="$ROOT/install-docker-ubuntu.sh"

INSTALL_DIR="/opt/breachweave"
TCH_HOME="${HOME:-/root}/.tch-agent"
TCH_CONFIG="${TCH_HOME}/config"
TCH_RUNTIME_SELF="${TCH_HOME}/runtime/self"
SYSTEMD_SRC="$ROOT/breachweave-ui-pentest.service"
SYSTEMD_DST="/etc/systemd/system/breachweave.service"

# ── 校验必传件 ──
for f in "$ARTIFACT_BIN" "$ARTIFACT_SOLVER_BIN"; do
    [[ -f "$f" ]] || { echo "✗ 缺制品: $f"; exit 1; }
done
[[ -f "$ARTIFACT_CLIENT_DIR/dist/client/index.html" ]] || {
    echo "✗ 缺前端: $ARTIFACT_CLIENT_DIR/dist/client/index.html"; exit 1; }
[[ -f "$SYSTEMD_SRC" ]] || SYSTEMD_SRC="$ROOT/breachweave.service"
[[ -f "$SYSTEMD_SRC" ]] || { echo "✗ 缺 systemd unit"; exit 1; }

HOST_BIN="${INSTALL_DIR}/ui-pentest-server"
HOST_CLIENT="${INSTALL_DIR}/dist/client"
SOLVER_BIN="${TCH_RUNTIME_SELF}/tch-agent-linux-x64"
SOLVER_PKGJSON="${TCH_RUNTIME_SELF}/package.json"

# ════════════════════════════════════════════════════════════
# 0. Docker
# ════════════════════════════════════════════════════════════
echo "▶ 0/9 Docker..."
if $SKIP_DOCKER; then
    echo "  --skip-docker 跳过"
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo "  ✓ Docker 已就绪: $(docker version --format '{{.Server.Version}}' 2>/dev/null)"
else
    echo "  装 docker.io..."
    if [[ -f "$PROVISION_DOCKER" ]]; then
        bash "$PROVISION_DOCKER"
    elif command -v apt-get >/dev/null 2>&1; then
        export DEBIAN_FRONTEND=noninteractive
        apt-get update >/dev/null && apt-get install -y docker.io docker-compose-v2 ca-certificates >/dev/null
        systemctl enable --now docker
    else
        echo "✗ 无 apt,请手动装 Docker: https://docs.docker.com/engine/install/"; exit 1
    fi
fi
docker info >/dev/null 2>&1 || { echo "✗ docker daemon 不可用"; exit 1; }

# ════════════════════════════════════════════════════════════
# 1. solver 镜像
# ════════════════════════════════════════════════════════════
echo "▶ 1/9 solver 镜像 tch-agent:latest..."
if $SKIP_IMAGE; then
    echo "  --skip-image 跳过"
elif docker image inspect tch-agent:latest >/dev/null 2>&1; then
    ARCH="$(docker image inspect tch-agent:latest --format '{{.Architecture}}')"
    echo "  ✓ 镜像已存在(arch=$ARCH),跳过 load"
    [[ "$ARCH" == "amd64" ]] || { echo "✗ 镜像非 amd64"; exit 1; }
elif [[ -f "$ARTIFACT_TAR" ]]; then
    echo "  docker load 从本地 tar..."
    docker load -i "$ARTIFACT_TAR"
    ARCH="$(docker image inspect tch-agent:latest --format '{{.Architecture}}')"
    [[ "$ARCH" == "amd64" ]] || { echo "✗ 镜像非 amd64"; exit 1; }
    echo "  ✓ 镜像已 load(arch=$ARCH)"
else
    echo "✗ 镜像既不在本地也无 $ARTIFACT_TAR;请先 docker load 或把 tar 放进部署目录"; exit 1
fi

# ════════════════════════════════════════════════════════════
# 2. 后端二进制
# ════════════════════════════════════════════════════════════
echo "▶ 2/9 后端二进制 → $HOST_BIN"
mkdir -p "$INSTALL_DIR"
install -m 0755 "$ARTIFACT_BIN" "$HOST_BIN"

# ════════════════════════════════════════════════════════════
# 3. 前端 dist/client
# ════════════════════════════════════════════════════════════
# server.ts:2688 / 9473 生产模式(NODE_ENV=production)从 ./dist/client/index.html 提供 SPA
# WorkingDirectory=/opt/breachweave → ./dist/client = /opt/breachweave/dist/client
echo "▶ 3/9 前端 dist/client → $HOST_CLIENT"
mkdir -p "$INSTALL_DIR/dist"
cp -a "$ARTIFACT_CLIENT_DIR/dist/client" "$INSTALL_DIR/dist/client"
[[ -f "$HOST_CLIENT/index.html" ]] || { echo "✗ 前端未就位"; exit 1; }
echo "  ✓ $(du -sh "$HOST_CLIENT" | cut -f1)"

# 编译二进制读同目录 package.json(bun runtime 用它定位模块)
cat > "${INSTALL_DIR}/package.json" <<'JSON'
{"name":"tch-agent-runtime","version":"0.0.1","private":true,"type":"module"}
JSON

# ════════════════════════════════════════════════════════════
# 4. solver 注入二进制
# ════════════════════════════════════════════════════════════
# ensureSolverBinary() 先查 ~/.tch-agent/runtime/self/tch-agent-linux-x64 缓存
# 命中 → 直接用;没命中 → spawn bun build.ts 从源码重编(服务器没源码 → 必失败)
# 必须预放二进制 + package.json,确保缓存命中
echo "▶ 4/9 solver 注入二进制 → $SOLVER_BIN"
mkdir -p "$TCH_RUNTIME_SELF"
install -m 0755 "$ARTIFACT_SOLVER_BIN" "$SOLVER_BIN"
cat > "$SOLVER_PKGJSON" <<'JSON'
{"name":"tch-agent-runtime","version":"0.0.1","private":true,"type":"module"}
JSON
echo "  ✓ ensureSolverBinary 将命中缓存,不重编"

# ════════════════════════════════════════════════════════════
# 5. config
# ════════════════════════════════════════════════════════════
echo "▶ 5/9 配置 → $TCH_CONFIG"
mkdir -p "$TCH_CONFIG"
if [[ -d "$ROOT/config" ]]; then
    cp -a "$ROOT/config"/. "$TCH_CONFIG"/
    echo "  已复制 config/"
fi
SETTINGS="${TCH_CONFIG}/settings.json"
if [[ ! -f "$SETTINGS" ]]; then
    cat > "$SETTINGS" <<'JSON'
{"tch":{"safety":{"enabled":true,"mode":"enforce"},"evasion":{"enabled":false}}}
JSON
    echo "  写默认 settings.json(safety=enforce)"
else
    SAF="$(jq -r '.tch.safety.enabled // true' "$SETTINGS" 2>/dev/null || echo true)"
    [[ "$SAF" == "true" ]] || echo "  ⚠ safety.enabled=false → 安全栅门绕过!"
fi

# ════════════════════════════════════════════════════════════
# 6. 验证码 sidecar(可选)
# ════════════════════════════════════════════════════════════
echo "▶ 6/9 验证码 sidecar..."
if $SKIP_CAPTCHA; then
    echo "  --skip-captcha 跳过"
else
    if [[ -d "$ROOT/offline-extras" ]]; then
        DST="$TCH_HOME/scripts"; mkdir -p "$DST"
        [[ -f "$ROOT/offline-extras/ddddocr-sidecar.py" ]] && install -m 0644 "$ROOT/offline-extras/ddddocr-sidecar.py" "$DST/ddddocr-sidecar.py" && echo "  ✓ sidecar"
        WHEELS="$ROOT/offline-extras/captcha-wheels"
        if [[ -d "$WHEELS" ]] && ls "$WHEELS"/*.whl >/dev/null 2>&1; then
            PY=$(command -v python3 || command -v python || true)
            if [[ -n "$PY" ]]; then
                "$PY" -m pip install --no-index --find-links "$WHEELS" ddddocr onnxruntime 2>/dev/null && echo "  ✓ ddddocr" || echo "  ⚠ ddddocr 未装,自动降级"
            else
                echo "  ⚠ 无 python3,降级 Tesseract+AI Vision"
            fi
        fi
    fi
fi

# ════════════════════════════════════════════════════════════
# 7. systemd
# ════════════════════════════════════════════════════════════
echo "▶ 7/9 systemd unit → $SYSTEMD_DST"
cp "$SYSTEMD_SRC" "$SYSTEMD_DST"
systemctl daemon-reload

# ════════════════════════════════════════════════════════════
# 8. 启动
# ════════════════════════════════════════════════════════════
echo "▶ 8/9 启动 breachweave..."
systemctl enable breachweave
systemctl restart breachweave

# ════════════════════════════════════════════════════════════
# 9. 自检
# ════════════════════════════════════════════════════════════
echo "▶ 9/9 自检 /health(最长 40s)..."
HEALTH_OK=false
for i in $(seq 1 20); do
    if curl -sf http://127.0.0.1:3000/health >/dev/null 2>&1; then HEALTH_OK=true; break; fi
    sleep 2
done
echo
if $HEALTH_OK; then
    echo "════════════════════════════════════════════════════════════"
    echo "  ✓ 部署成功! 浏览器访问: http://$(hostname -I | awk '{print $1}'):3000"
    echo "════════════════════════════════════════════════════════════"
    echo
    echo "  运维命令:"
    echo "    systemctl status breachweave"
    echo "    journalctl -u breachweave -f"
    echo "    docker ps --filter name=tch-solver-"
else
    echo "  ✗ /health 未就绪 — 排查:"
    echo "    systemctl status breachweave"
    echo "    journalctl -u breachweave -n 80 --no-pager"
    exit 1
fi