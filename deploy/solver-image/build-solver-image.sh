#!/usr/bin/env bash
# build-solver-image.sh — 在构建机(linux/amd64 + Docker 20.10+)上预构建精简 solver 镜像
#
# 产出二个制品:
#   1. tch-agent:latest           ← 镜像(留本地待 save)
#   2. tch-agent-solver.tar       ← docker save 产物,拷到 CentOS7 服务器 docker load
#
# 关键点:必须打上 ai.tch-agent.dockerfile-sha256 label,值 = Dockerfile 内容的 sha256。
# 宿主 RuntimeManager 的 hasImage()/getImageDockerfileHash() 靠这个 label 判定
# "镜像已就绪、Dockerfile 未变 → 跳过 _startImageBuild"。label 对不上 → 触发重建
# → 在 CentOS7 上必失败(没 buildx、git clone 高概率断)。所以 label 必须打对。
#
# hash 算法复用 packages/core/src/runtime/helpers.ts 的 hashDockerfileContent():
#   createHash("sha256").update(dockerfileContent).digest("hex")
# 与 sha256sum 文件结果一致(对纯内容求和,不含文件名/mtime)。
#
# 用法:
#   ./build-solver-image.sh                         # 走 USTC kali 源,无代理
#   ./build-solver-image.sh --proxy http://host:port # 构建机走代理拉 github/npm
#   KALI_MIRROR=https://... ./build-solver-image.sh  # 自定义 kali 源
#
# 前置:构建机已装 docker + buildx(docker buildx install)。

set -euo pipefail

# ── 路径 ──
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Dockerfile 在 deploy/solver-image/ 下,脚本本身也在该目录
DOCKERFILE="${SCRIPT_DIR}/Dockerfile.webstrike"
CONTEXT_DIR="${SCRIPT_DIR}"   # build context:该目录(无需仓库其余部分)
OUT_TAR="${SCRIPT_DIR}/tch-agent-solver.tar"
IMAGE_NAME="tch-agent:latest"
LABEL_KEY="ai.tch-agent.dockerfile-sha256"

# ── 参数解析 ──
PROXY_ARG=""
export KALI_MIRROR="${KALI_MIRROR:-http://mirrors.ustc.edu.cn/kali}"
export AGENT_BROWSER_VERSION="${AGENT_BROWSER_VERSION:-latest}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --proxy)
            PROXY_ARG="$2"; shift 2 ;;
        --no-save)
            NO_SAVE=1; shift ;;
        *)
            echo "未知参数: $1" >&2; exit 1 ;;
    esac
done

# ── 前置检查 ──
command -v docker >/dev/null || { echo "✗ 未找到 docker,先装 Docker"; exit 1; }
docker buildx version >/dev/null 2>&1 || {
    echo "✗ 未装 buildx,执行: docker buildx install"
    exit 1
}
[[ -f "$DOCKERFILE" ]] || { echo "✗ Dockerfile 不存在: $DOCKERFILE"; exit 1; }

# ── 计算 Dockerfile hash(复用 hashDockerfileContent 算法) ──
DOCKERFILE_HASH="$(sha256sum "$DOCKERFILE" | awk '{print $1}')"
echo "✓ Dockerfile sha256 = $DOCKERFILE_HASH"
echo "  (label $LABEL_KEY=$DOCKERFILE_HASH 会打进镜像)"

# ── 构建代理 build-arg ──
BUILD_ARGS=()
if [[ -n "$PROXY_ARG" ]]; then
    for k in HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy; do
        # 小写/大写各推一份;代理值统一用 PROXY_ARG
        case "$k" in
            NO_PROXY|no_proxy) v="127.0.0.1,localhost,::1" ;;
            *) v="$PROXY_ARG" ;;
        esac
        BUILD_ARGS+=(--build-arg "${k}=${v}")
    done
fi

# ── 构建 ──
echo "▶ 构建镜像 $IMAGE_NAME(linux/amd64)..."
echo "  kali 源: $KALI_MIRROR"
echo "  agent-browser: $AGENT_BROWSER_VERSION"
[[ -n "$PROXY_ARG" ]] && echo "  代理: $PROXY_ARG"

docker buildx build \
    --progress=plain \
    --platform linux/amd64 \
    --load \
    -t "$IMAGE_NAME" \
    -f "$DOCKERFILE" \
    --label "${LABEL_KEY}=${DOCKERFILE_HASH}" \
    "${BUILD_ARGS[@]}" \
    "$CONTEXT_DIR"

# ── 校验镜像架构 + label 真的打进去了 ──
ARCH="$(docker image inspect "$IMAGE_NAME" --format '{{.Architecture}}')"
LABEL_VAL="$(docker image inspect "$IMAGE_NAME" --format "{{index .Config.Labels \"${LABEL_KEY}\"}}" 2>/dev/null || true)"
echo "✓ 镜像构建完成"
echo "  architecture: $ARCH  (需 amd64)"
[[ "$ARCH" == "amd64" ]] || { echo "✗ 架构非 amd64,宿主 RUNTIME_IMAGE_ARCH 校验会拒"; exit 1; }
echo "  label $LABEL_KEY = ${LABEL_VAL:-<空!>}"
[[ "$LABEL_VAL" == "$DOCKERFILE_HASH" ]] || {
    echo "✗ label 未正确打入,宿主会判定镜像过期触发重建;检查 buildx --label 传参"
    exit 1
}

# ── 镜像大小 ──
SIZE_HR="$(docker image inspect "$IMAGE_NAME" --format '{{.Size}}' | awk '{printf "%.2f GB", $1/1024/1024/1024}')"
echo "  镜像大小: $SIZE_HR"

# ── save 成 tar ──
if [[ -z "${NO_SAVE:-}" ]]; then
    echo "▶ docker save → $OUT_TAR ..."
    rm -f "$OUT_TAR"
    docker save "$IMAGE_NAME" -o "$OUT_TAR"
    # 可gzip压缩省传输体积(可选,服务器 load 时 zcat 解)
    echo "✓ 产出: $OUT_TAR ($(du -h "$OUT_TAR" | awk '{print $1}'))"
    echo
    echo "  下一步:把 tch-agent-solver.tar 拷到 CentOS7 服务器,跑 deploy.sh"
fi

echo
echo "══════════════════════════════════════════════════════"
echo "  预构建完成。两个制品需配齐(见 deploy/README):"
echo "    1. $OUT_TAR                     (本脚本产出)"
echo "    2. bin/tch-agent-linux-x64       (仓库根 bun run build:linux 产出)"
echo "══════════════════════════════════════════════════════"
