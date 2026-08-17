#!/usr/bin/env bash
# fetch-captcha-wheels.sh —— 重建验证码离线 wheel 源(可复现)
#
# 为什么需要:deploy/offline-extras/captcha-wheels/ 是自洽离线源,供部署脚本
#   `pip install --no-index --find-links <dir> ddddocr onnxruntime` 使用。
#   早期只放了 ddddocr+onnxruntime 两个顶层 wheel,缺全部传递依赖(numpy/Pillow/
#   opencv-python-headless/coloredlogs/flatbuffers/packaging/protobuf/sympy/
#   mpmath/humanfriendly),导致 --no-index 模式下 pip 无法解析依赖、装失败、
#   降级 Tesseract(而很多目标机又无 tesseract)→ OCR 全链断。
#   本脚本一次性 pip download ddddocr+onnxruntime 及全部传递依赖到本地目录,
#   让离线源真正自洽。任何机器/CI 跑一次即可重建。
#
# 联网运行:本脚本需要联网(pip download 从 PyPI 拉)。产物进包后,目标部署机
#   仍全程离线用 --no-index --find-links 安装。
#
# 用法:
#   bash scripts/fetch-captcha-wheels.sh              # 用 python3
#   PYTHON=python3.10 bash scripts/fetch-captcha-wheels.sh
#
# 注意(平台/版本绑定):
#   - onnxruntime wheel 是 cp310-only(cp310-cp310-manylinux_2_27_x86_64)。
#     目标机 python 须为 3.10,否则装不上。换 python 版本须用对应 PYTHON 重跑本脚本。
#   - opencv-python-headless / numpy / Pillow 是 cp310 manylinux x86_64 wheel。
#   - cv2 是 ddddocr 1.6.1 的硬依赖(import 时 safe_import_opencv,缺失 raise),
#     不是可选 —— 文字 classify 路径也必须装 cv2,故 headless wheel 必须在包内。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/deploy/offline-extras/captcha-wheels"
PY="${PYTHON:-python3}"

mkdir -p "$OUT"

echo "▶ 用 $PY 下载 ddddocr + onnxruntime 及全部传递依赖到 $OUT ..."
# pip download 自动解析全闭包(numpy/Pillow/cv2/onnxruntime 的纯 py 依赖等),
# 写入 OUT。重复运行命中 pip 缓存,幂等。
"$PY" -m pip download -d "$OUT" ddddocr onnxruntime

count=$(ls "$OUT"/*.whl 2>/dev/null | wc -l)
echo "✓ wheels → $OUT ($count files)"
echo "  部署侧安装(离线):"
echo "    \$PY -m pip install --no-index --find-links $OUT ddddocr onnxruntime"
