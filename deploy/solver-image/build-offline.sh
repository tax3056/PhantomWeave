# build-offline.sh — 离线构建 Kali solver 镜像 (tch-agent:latest)
#
# ⚠️ 完全离线 —— 不访问公网 docker hub。产物 = tch-agent:latest + tch-agent-solver.tar。
#
# 离线前提(部署包已内置,无需外网):
#   ├── kali-base.tar              ← Kali 基础镜像(已导出,离线加载)
#   ├── mysql/pypi/pip 缓存的离线依赖,见 deploy.sh 说明
#   └── Dockerfile.webstrike 的 FROM `kali-base:local`(本地镜像,非公网)
#
# CentOS7 上跑:先在部署包目录解压,再 `docker load -i kali-base.tar` 把基础镜像导入本地,
# 然后本脚本用本地 kali-base:local 构建,全程不碰公网。
#
# 用法(构建机 && CentOS7 通用):
#   bash build-offline.sh                      # 走离线基础镜像
#   bash build-offline.sh --no-save            # 只 build,不 save
#   bash build-offline.sh --save-to /path/tar  # 自定义 tar 路径

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_TAR="${OUT_TAR:-${SCRIPT_DIR}/tch-agent-solver.tar}"
IMAGE_NAME="tch-agent:latest"
LABEL_KEY="ai.tch-agent.dockerfile-sha256"
DOCKERFILE="${SCRIPT_DIR}/Dockerfile.webstrike"
KALI_BASE_TAR="${SCRIPT_DIR}/kali-base.tar"
KALI_BASE_TAG="kali-base:local"

NO_SAVE=false
SAVE_TO=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --no-save) NO_SAVE=true; shift ;;
        --save-to) SAVE_TO="$2"; shift 2 ;;
        *) echo "未知参数: $1" >&2; exit 1 ;;
    esac
done

command -v docker >/dev/null || { echo "✗ 未找到 docker,先跑 install-docker-centos7.sh"; exit 1; }
docker info >/dev/null 2>&1 || { echo "✗ docker daemon 不可用"; exit 1; }

# ── 离线加载基础镜像 ──
echo "▶ 1/4 加载离线基础镜像 $KALI_BASE_TAG ..."
if ! docker image inspect "${KALI_BASE_TAG}" >/dev/null 2>&1; then
    [[ -f "$KALI_BASE_TAR" ]] || { echo "✗ 缺基础镜像: $KALI_BASE_TAR"; exit 1; }
    docker load -i "$KALI_BASE_TAR"
fi

# ── 算 Dockerfile hash(宿主校验用,决定是否 skip 重建)──
echo "→ 2/4 计算 Dockerfile sha256 ..."
DOCKERFILE_HASH="$(sha256sum "$DOCKERFILE" | awk '{print $1}')"
echo "   label $LABEL_KEY=$DOCKERFILE_HASH" 2>/dev/null || true

# ── 本地离线构建(不使用 buildkit 外网拉取)──
echo "→ 3/4 离线构建 $IMAGE_NAME ..."
docker build \
    --network=host \
    -t "$IMAGE_NAME" \
    --label "${LABEL_KEY}=${DOCKERFILE_HASH}" \
    -f "$DOCKERFILE" \
    "$SCRIPT_DIR"

# ── 校验架构 + label ──
ARCH="$(docker image inspect "$IMAGE_NAME" --format '{{.Architecture}}')"
LABEL_VAL="$(docker image inspect "$IMAGE_NAME" --format "{{index .Config.Labels \"${LABEL_KEY}\"}}" 2>/dev/null || true)"
echo "   架构=$ARCH (需 amd64); label=$LABEL_VAL"
[[ "$ARCH" == "amd64" ]] || { echo "✗ 架构非 amd64,宿主校验会拒"; exit 1; }
[[ "$LABEL_VAL" == "$DOCKERFILE_HASH" ]] || { echo "✗ label 未打入"; exit 1; }

# ── save ──
if $NO_SAVE; then
    echo "✓ 构建完成(未保存 tar)"
else
    if [[ -n "$SAVE_TO" ]]; then OUT_TAR="$SAVE_TO"; fi
    echo "→ 4/4 docker save → $OUT_TAR"
    rm -f "$OUT_TAR"
    mkdir -p "$(dirname "$OUT_TAR")"
    docker save "$IMAGE_NAME" -o "$OUT_TAR"
    echo "✓ 产出: $OUT_TAR ($(du -h "$OUT_TAR" | awk '{print $1}'))"
fi