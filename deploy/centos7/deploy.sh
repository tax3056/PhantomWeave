#!/usr/bin/env bash
# deploy.sh — CentOS7 服务器上一键部署 BreachWeave(web 打点最小闭环 · 完全离线)
#
# 闭环:宿主 web UI(3000) → 起 Kali solver 容器 → AI 调工具打目标 → 日志/findings
# 砍掉:autonomous 全自动 / EASM / 企业SRC / C2 / evolve / code-audit / kimi
#       (不注册路由、不挂菜单、不打包 kimi provider)
# 保留:UI界面 / 安全栅门(enforce) / solver 单步自主打 / 日志 / 打站完整工具链 / OCR
#
# ★ 完全离线:VPS 不访问公网。镜像在构建机预构建,本包自带 tar,docker load 即用。
#   宿主 _buildImage() 只要 hasImage()+架构==amd64 即判 ready,不重建、不碰公网。
#
# 前置(已完成):
#   - install-docker-centos7.sh 跑过(docker-ce 20.10+ 已装、daemon 已起)
#   - 本部署包自带:tch-agent-solver.tar(预构建镜像,带 hash label)
#                   tch-agent-linux-x64(baseline 二进制,宿主+solver 共用)
#
# 做的事:
#   1. docker load 镜像 tch-agent:latest(预构建带 hash label,离线)
#   2. 放宿主二进制 /opt/breachweave/tch-agent-linux-x64
#   3. 预放 solver 二进制到 ~/.tch-agent/runtime/self/(避免运行时从源码重编)
#   4. 放 settings/api-keys/providers/prompts 等 config
#   5. (可选)装 ddddocr 验证码 sidecar 离线 wheel —— 失败不影响,自动降级
#   6. 装 systemd unit + 启动 + 自检 curl /health
#
# 用法: sudo bash deploy.sh
#       sudo bash deploy.sh --pkg-dir <目录>   (制品目录,默认脚本同级)
#       sudo bash deploy.sh --skip-captcha     (跳过 ddddocr wheel 安装)

set -euo pipefail

echo "╔══════════════════════════════════════════════════════════╗"
echo "║  BreachWeave · CentOS7 一键部署(web打点·完全离线)        ║"
echo "╚══════════════════════════════════════════════════════════╝"

[[ $EUID -ne 0 ]] && { echo "✗ 必须 root: sudo bash $0"; exit 1; }

# ── 制品目录 ──
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="${PKG_DIR:-$SCRIPT_DIR}"
SKIP_CAPTCHA=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --pkg-dir) PKG_DIR="$2"; shift 2 ;;
        --skip-captcha) SKIP_CAPTCHA=true; shift ;;
        *) echo "未知参数: $1" >&2; exit 1 ;;
    esac
done

# 制品路径(脚本默认布局:deploy.sh 同级有镜像 tar + 二进制)
ARTIFACT_TAR="${PKG_DIR}/tch-agent-solver.tar"        # 构建机预构建产出
ARTIFACT_BIN="${PKG_DIR}/tch-agent-linux-x64"         # 仓库根 bun run build:linux 产出
ARTIFACT_CFG_DIR="${PKG_DIR}/config"                  # 用户 config 脱敏副本(可选)
ARTIFACT_PAYLOADS="${PKG_DIR}/payloads"               # webshell/gadget chain(可选)
ARTIFACT_CAPTCHA_DIR="${PKG_DIR}/offline-extras"      # ddddocr sidecar + 离线 wheel(可选)

# ── 目标路径 ──
INSTALL_DIR="/opt/breachweave"
HOST_BIN="${INSTALL_DIR}/tch-agent-linux-x64"
TCH_HOME="${HOME:-/root}/.tch-agent"
TCH_CONFIG="${TCH_HOME}/config"
TCH_RUNTIME_SELF="${TCH_HOME}/runtime/self"
SOLVER_BIN="${TCH_RUNTIME_SELF}/tch-agent-linux-x64"
SOLVER_PKGJSON="${TCH_RUNTIME_SELF}/package.json"
SYSTEMD_UNIT_SRC="${SCRIPT_DIR}/breachweave.service"
SYSTEMD_UNIT_DST="/etc/systemd/system/breachweave.service"

# ════════════════════════════════════════════════════════
# 0. 前置校验
# ════════════════════════════════════════════════════════
echo "▶ 0/8 前置校验..."
[[ -f "$ARTIFACT_TAR" ]] || { echo "✗ 缺镜像包: $ARTIFACT_TAR
    (镜像应在构建机用 build-solver-image.sh 预构建,产出 tch-agent-solver.tar 与本脚本同包)"; exit 1; }
[[ -f "$ARTIFACT_BIN" ]] || { echo "✗ 缺宿主二进制: $ARTIFACT_BIN
    (在仓库根跑: bun run build:linux,产出 bin/tch-agent-linux-x64,拷到 $ARTIFACT_BIN)"; exit 1; }
[[ -f "$SYSTEMD_UNIT_SRC" ]] || { echo "✗ 缺 systemd unit: $SYSTEMD_UNIT_SRC"; exit 1; }

command -v docker >/dev/null || { echo "✗ docker 未装,先跑 install-docker-centos7.sh"; exit 1; }
docker info >/dev/null 2>&1 || { echo "✗ docker daemon 不可用,systemctl start docker"; exit 1; }

# ── 二进制能否在 CentOS7 跑(baseline 目标,glibc ≥ 2.17) ──
echo "  校验二进制动态链接..."
if ! "$ARTIFACT_BIN" --version >/dev/null 2>&1; then
    MISSING="$(ldd "$ARTIFACT_BIN" 2>/dev/null | grep "not found" || true)"
    if [[ -n "$MISSING" ]]; then
        echo "✗ 二进制有缺失动态库:"
        echo "$MISSING"
        echo "  baseline 目标理论支持 glibc 2.17,若仍缺库: yum install -y <缺的库>"
        exit 1
    fi
    echo "⚠ --version 无输出但 ldd 无缺失,继续"
fi
echo "✓ 二进制可执行"

# ════════════════════════════════════════════════════════
# 1. docker load 镜像(离线 · 预构建带 hash label)
# ════════════════════════════════════════════════════════
echo "▶ 1/8 docker load 镜像 tch-agent:latest(离线,不碰公网)..."
if docker image inspect tch-agent:latest >/dev/null 2>&1; then
    echo "  镜像已存在,覆盖加载..."
fi
docker load -i "$ARTIFACT_TAR"

ARCH="$(docker image inspect tch-agent:latest --format '{{.Architecture}}')"
LABEL_VAL="$(docker image inspect tch-agent:latest --format '{{index .Config.Labels "ai.tch-agent.dockerfile-sha256"}}' 2>/dev/null || true)"
echo "  architecture: $ARCH"
[[ "$ARCH" == "amd64" ]] || { echo "✗ 镜像非 amd64,host RUNTIME_IMAGE_ARCH 校验会拒"; exit 1; }
echo "  label: ${LABEL_VAL:-<空>}"
echo "✓ 镜像就绪 —— 宿主 hasImage()+架构==amd64 即判 ready,绝不在线重建"

# ════════════════════════════════════════════════════════
# 2. 放宿主二进制
# ════════════════════════════════════════════════════════
echo "▶ 2/8 放宿主二进制 → $HOST_BIN..."
mkdir -p "$INSTALL_DIR"
install -m 0755 "$ARTIFACT_BIN" "$HOST_BIN"

# ════════════════════════════════════════════════════════
# 3. 预放 solver 二进制(关键!避免运行时从源码重编)
# ════════════════════════════════════════════════════════
# 宿主跑在 bun 编译二进制下 → ensureSolverBinary 检查
# ~/.tch-agent/runtime/self/tch-agent-linux-x64 是否存在:
#   存在 → 直接用(缓存命中);不存在 → spawn bun build.ts 从源码重编!
# CentOS7 服务器没源码、没 bun → 重编必失败。必须预放二进制 + package.json。
echo "▶ 3/8 预放 solver 二进制 → $SOLVER_BIN..."
mkdir -p "$TCH_RUNTIME_SELF"
install -m 0755 "$ARTIFACT_BIN" "$SOLVER_BIN"
cat > "$SOLVER_PKGJSON" <<'JSON'
{
    "name": "tch-agent-runtime",
    "version": "0.0.1",
    "private": true,
    "type": "module"
}
JSON
echo "✓ solver 注入二进制就位(ensureSolverBinary 命中缓存,不重编)"

# ════════════════════════════════════════════════════════
# 4. 放 config
# ════════════════════════════════════════════════════════
echo "▶ 4/8 放配置 → $TCH_CONFIG..."
mkdir -p "$TCH_CONFIG"
if [[ -d "$ARTIFACT_CFG_DIR" ]]; then
    cp -a "$ARTIFACT_CFG_DIR"/. "$TCH_CONFIG"/
    echo "  已复制用户 config"
else
    echo "  未提供 config 目录,首启自动生成"
fi

# 确保 settings.json 至少有 enforce 安全模式(SafetyGuard 真值源)
SETTINGS_JSON="${TCH_CONFIG}/settings.json"
if [[ ! -f "$SETTINGS_JSON" ]]; then
    echo "  写默认 settings.json(safety enforce)"
    cat > "$SETTINGS_JSON" <<'JSON'
{
  "tch": {
    "safety": {
      "enabled": true,
      "mode": "enforce"
    },
    "evasion": {
      "enabled": false
    }
  }
}
JSON
else
    SAF_ENABLED="$(jq -r '.tch.safety.enabled // true' "$SETTINGS_JSON" 2>/dev/null || echo true)"
    [[ "$SAF_ENABLED" == "true" ]] || echo "⚠ settings.json 中 safety.enabled=false → 安全栅门整体绕过!"
fi

# payloads(可选)
if [[ -d "$ARTIFACT_PAYLOADS" ]]; then
    mkdir -p "${TCH_HOME}/payloads"
    cp -a "$ARTIFACT_PAYLOADS"/. "${TCH_HOME}/payloads"/
    echo "  已复制 payloads"
fi

# ════════════════════════════════════════════════════════
# 5. (可选)验证码 sidecar —— ddddocr 离线 wheel + 脚本
# ════════════════════════════════════════════════════════
# 不装也能跑:TS 端检测到 sidecar unavailable 自动降级 Tesseract→AI Vision→人工。
# 离线 wheel 是 manylinux,理论 CentOS7 装得上;装不上也不阻塞部署。
echo "▶ 5/8 验证码 sidecar(可选,失败自动降级)..."
if $SKIP_CAPTCHA; then
    echo "  --skip-captcha 跳过"
else
    SIDECAR_DST="${TCH_HOME}/scripts/ddddocr-sidecar.py"
    mkdir -p "$(dirname "$SIDECAR_DST")"
    # sidecar 脚本:优先用包内,缺则用 scripts/ddddocr-sidecar.py
    SIDECAR_SRC="${ARTIFACT_CAPTCHA_DIR}/ddddocr-sidecar.py"
    [[ -f "$SIDECAR_SRC" ]] || SIDECAR_SRC="${SCRIPT_DIR}/../offline-extras/ddddocr-sidecar.py"
    if [[ -f "$SIDECAR_SRC" ]]; then
        install -m 0644 "$SIDECAR_SRC" "$SIDECAR_DST"
        echo "  sidecar 脚本 → $SIDECAR_DST"
    fi

    # 离线 wheel ddddocr + onnxruntime
    WHEELS_DIR="${ARTIFACT_CAPTCHA_DIR}/captcha-wheels"
    if [[ -d "$WHEELS_DIR" ]] && ls "$WHEELS_DIR"/*.whl >/dev/null 2>&1; then
        if command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1; then
            PY=$(command -v python3 || command -v python)
            echo "  尝试离线安装 ddddocr wheels($PY)..."
            if "$PY" -m pip install --no-index --find-links "$WHEELS_DIR" ddddocr onnxruntime 2>&1 | tail -3; then
                echo "  ✓ ddddocr 离线安装成功(本地验证码识别可用)"
            else
                echo "  ⚠ ddddocr 离线装不上(onnxruntime 对老系统不稳)—— 不影响,降级到 Tesseract+AI"
            fi
        else
            echo "  ⚠ 无 python,跳过 sidecar wheel —— 降级到 Tesseract+AI"
        fi
    else
        echo "  包内无离线 wheels,跳过(降级到 Tesseract+AI)"
    fi
fi

# ════════════════════════════════════════════════════════
# 6. 装 systemd unit
# ════════════════════════════════════════════════════════
echo "▶ 6/8 装 systemd unit..."
cp "$SYSTEMD_UNIT_SRC" "$SYSTEMD_UNIT_DST"
systemctl daemon-reload

# ════════════════════════════════════════════════════════
# 7. 启动
# ════════════════════════════════════════════════════════
echo "▶ 7/8 启动 breachweave..."
systemctl enable breachweave
systemctl restart breachweave

# ════════════════════════════════════════════════════════
# 8. 自检
# ════════════════════════════════════════════════════════
echo "▶ 8/8 自检 /health...(最长 30s 等 web 起来)"
HEALTH_OK=false
for i in $(seq 1 15); do
    if curl -sf http://127.0.0.1:3000/health >/dev/null 2>&1; then
        HEALTH_OK=true; break
    fi
    sleep 2
done

echo
echo "════════════════════════════════════════════════════════════"
"$HEALTH_OK" && echo "  ✓ 部署成功!web UI 已就绪(完全离线,未访问公网)" || {
    echo "  ✗ /health 未就绪,排查:"
    echo "    systemctl status breachweave"
    echo "    journalctl -u breachweave -n 50 --no-pager"
    exit 1
}
echo
echo "  浏览器访问: http://$(hostname -I | awk '{print $1}'):3000"
echo
echo "  下一步(在 UI 里做):"
echo "    1. 配置页填 provider/model/api-key"
echo "    2. 首页 Docker 重连 → 确认镜像 ready(已 load,应秒绿)"
echo "    3. 创建任务 → 选 vuln-mining / autonomous-pentest → 输入目标 → 开打"
echo "    4. 危险动作(webshell上传/SQL写)弹审批,确认才继续"
echo
echo "  常用运维:"
echo "    systemctl status breachweave        # 看状态"
echo "    journalctl -u breachweave -f        # 跟日志"
echo "    docker ps --filter name=tch-solver- # 看运行中的 solver 容器"
echo "════════════════════════════════════════════════════════════"
