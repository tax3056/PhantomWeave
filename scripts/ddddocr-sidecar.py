#!/usr/bin/env python3
# ddddocr-sidecar.py — 持久化验证码本地求解 sidecar (免费/离线)
#
# 为什么是 sidecar 而不是每次起进程:ddddocr 的 ONNX 模型加载 ~1–3s + onnxruntime 初始化,
# 每张验证码起一次进程 = 每次付这笔开销。改成常驻进程、JSON-RPC over stdin/stdout,
# 模型只加载一次,后续请求毫秒级响应。被 TS 端 lib/ddddocr-solver.ts 持有。
#
# 协议:每行一个 JSON 请求 → 每行一个 JSON 响应 (newline-delimited JSON)。
#   request:  {"id": "<reqid>", "method": "classify|det|slide", ...payload}
#   response: {"id": "<reqid>", "ok": true, "result": {...}}
#             {"id": "<reqid>", "ok": false, "error": "..."}
#
# 三个 method:
#   classify  — 文字/算式扭曲验证码。payload: {"image": "<base64 png/jpeg>"}
#               → {"text": "a3f9", "confidence": 0.0–1.0}
#   det       — 点选验证码目标定位。payload: {"image": "<base64>", "targets": ["红绿灯","汽车"]}
#               → {"boxes": [{"label","x","y","width","height"}]}  (坐标为像素绝对值)
#   slide     — 滑块拼图缺口。payload: {"background": "<base64>", "slider": "<base64>"?}
#               → {"x": <缺口的 x 像素>, "y": <y 像素>}  (滑块要拖到的目标坐标)
#
# 诚实边界:ddddocr 是通用预训练。文字码命中率不错;点选/滑块对部分站点特殊样式
# 会偏。det(点选)对目标过小/紧邻/低对比会漏框,TS 端按 targets 数量比对,
# 不足即降级 AI Vision/人工,不强行误点。本 sidecar 只负责"本地能解就解",
# 解不了由 TS 端降级到 Tesseract→AI Vision→人工。
# 不接付费打码 API —— 用户硬约束:免费/离线,失败归人工。
# cv2 注意:ddddocr 1.6.1 import 即 safe_import_opencv(缺失 raise,非软失败),
# 故 opencv-python-headless 是硬依赖 —— 文字 classify 路径也必须装 cv2。

import sys
import json
import base64
import io
import traceback

def _b64_to_bytes(b64: str) -> bytes:
    # 兼容 data URI: data:image/png;base64,xxxx
    if "," in b64 and b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    # 兼容 URL-safe / 空白
    b64 = b64.strip().replace("\n", "").replace("\r", "")
    return base64.b64decode(b64)

# ── 懒加载模型 (按需,避免用不上的点选/滑块也常驻) ──
_ocr_classifier = None  # DdddOcr() 文字
_ocr_det = None         # DdddOcr(det=True) 点选目标检测
_ocr_slide = None       # DdddOcr(det=False, ocr=False) 滑块
_ddddocr_ok = False
_load_error = ""

def _ensure_ddddocr():
    """首次用到时 import ddddocr 并实例化文字模型。det/slide 模型再按需建。"""
    global _ocr_classifier, _ddddocr_ok, _load_error
    if _ocr_classifier is not None:
        return True
    try:
        import ddddocr  # noqa
        # show_ad=False 关掉作者刷屏广告;import_unused 抑制警告
        _ocr_classifier = ddddocr.DdddOcr(show_ad=False, ocr=True)
        _ddddocr_ok = True
        return True
    except Exception as e:  # import 失败 / 模型缺失
        _load_error = f"ddddocr unavailable: {e}"
        sys.stderr.write(_load_error + "\n")
        sys.stderr.flush()
        return False

def _ensure_det():
    global _ocr_det
    if _ocr_det is not None:
        return True
    if not _ensure_ddddocr():
        return False
    try:
        import ddddocr  # noqa
        _ocr_det = ddddocr.DdddOcr(show_ad=False, det=True)
        return True
    except Exception as e:
        global _load_error
        _load_error = f"ddddocr det model unavailable: {e}"
        sys.stderr.write(_load_error + "\n")
        sys.stderr.flush()
        return False

def _ensure_slide():
    global _ocr_slide
    if _ocr_slide is not None:
        return True
    if not _ensure_ddddocr():
        return False
    try:
        import ddddocr  # noqa
        # det=False, ocr=False = 专用滑块模型 (slide_match / slide_comparison)
        _ocr_slide = ddddocr.DdddOcr(show_ad=False, det=False, ocr=False)
        return True
    except Exception as e:
        global _load_error
        _load_error = f"ddddocr slide model unavailable: {e}"
        sys.stderr.write(_load_error + "\n")
        sys.stderr.flush()
        return False

# ── handlers ──

def handle_classify(payload):
    if not _ensure_ddddocr():
        return {"ok": False, "error": _load_error}
    img = _b64_to_bytes(payload["image"])
    # ddddocr 的 classification 默认会自己做推理;alphabetic 模式对数字+字母更稳
    text = _ocr_classifier.classification(img)
    if text is None:
        text = ""
    # 清洗:ddddocr 偶尔吐空格/标点,与现有 OCR 一致地 strip
    text = "".join(text.split())
    # ddddocr 不直接给置信度;用一个粗启发:非空且长度合理即给 0.6–0.85,
    # 让 TS 端在 < min_confidence 时仍能取用(TS 端会再按阈值判定是否降级)。
    conf = 0.85 if len(text) >= 4 else (0.6 if text else 0.0)
    return {"ok": True, "result": {"text": text, "confidence": conf}}

def handle_det(payload):
    if not _ensure_det():
        return {"ok": False, "error": _load_error}
    img = _b64_to_bytes(payload["image"])
    targets = payload.get("targets", [])
    # det 模型返回所有"物体"边界框 [x1,y1,x2,y2] 像素绝对坐标
    bboxes = _ocr_det.detection(img) or []
    boxes = []
    for box in bboxes:
        try:
            x1, y1, x2, y2 = box
        except (TypeError, ValueError):
            continue
        cx = (x1 + x2) / 2
        cy = (y1 + y2) / 2
        # ddddocr det 不给类别标签;targets 由 TS 端按顺序/数量匹配,
        # 这里给个占位 label,TS 端会按 targets 顺序回填。
        boxes.append({
            "label": "",
            "x": float(cx),
            "y": float(cy),
            "width": float(x2 - x1),
            "height": float(y2 - y1),
        })
    return {"ok": True, "result": {"boxes": boxes}}

def handle_slide(payload):
    if not _ensure_slide():
        return {"ok": False, "error": _load_error}
    bg = _b64_to_bytes(payload["background"])
    # 有 slider 小图 → slide_match (拼图缺口);无 → slide_comparison (两张完整图对比)
    slider_b64 = payload.get("slider")
    if slider_b64:
        slider = _b64_to_bytes(slider_b64)
        res = _ocr_slide.slide_match(slider, bg, simple_target=True)
    else:
        # slide_comparison 需要两张同尺寸完整图;backgound 作 target 不对,
        # 退化:只有背景无小图时,ddddocr 没法可靠定位 → 返回 not_solved,让 TS 降级。
        return {"ok": True, "result": {"solved": False, "reason": "no_slider_piece: slide_match 需要 slider 小图"}}
    # ddddocr 1.6.1 slide_match 返回形如
    #   {"target": [x, y], "target_x": x, "target_y": y, "confidence": ..}
    # (simple_target=True 时 target 是 2 元素 [x,y],非 4 元素 bbox)。
    # 旧版/非 simple 可能给 4 元素 [x1,y1,x2,y2] —— 两种都兼容。
    if not res or "target" not in res:
        return {"ok": True, "result": {"solved": False}}
    t = res["target"]
    w = h = None
    if len(t) == 4:
        x1, y1, x2, y2 = t
        x, y = float(x1), float((y1 + y2) / 2)
        w, h = float(x2 - x1), float(y2 - y1)
    elif len(t) == 2:
        x, y = float(t[0]), float(t[1])
        # simple 模式不给宽高
    else:
        return {"ok": True, "result": {"solved": False, "reason": f"unexpected target shape: {t}"}}
    # 优先用 ddddocr 直接给的 target_x/target_y(若有),更准
    x = float(res.get("target_x", x))
    y = float(res.get("target_y", y))
    return {
        "ok": True,
        "result": {
            "solved": True,
            "x": x,                    # 滑块要拖到的目标 x (像素)
            "y": y,
            "width": w,                # 1.6.1 simple 模式下为 None
            "height": h,
        },
    }

HANDLERS = {
    "classify": handle_classify,
    "det": handle_det,
    "slide": handle_slide,
}

def _send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()

def _ready():
    # 启动握手:告诉 TS 端 sidecar 已就绪 (TS 端会等这行再发请求)
    _send({"id": "__ready__", "ok": True, "result": {"sidecar": "ddddocr", "python": sys.version.split()[0]}})

def main():
    # 二进制 stdin (base64 大数据),UTF-8 stdout
    try:
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    _ready()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as e:
            _send({"id": None, "ok": False, "error": f"bad json: {e}"})
            continue
        rid = req.get("id")
        method = req.get("method")
        payload = req.get("payload") or {}
        handler = HANDLERS.get(method)
        if handler is None:
            _send({"id": rid, "ok": False, "error": f"unknown method: {method}"})
            continue
        try:
            resp = handler(payload)
            resp["id"] = rid
            _send(resp)
        except Exception as e:
            sys.stderr.write(traceback.format_exc() + "\n")
            sys.stderr.flush()
            _send({"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"})

if __name__ == "__main__":
    main()
