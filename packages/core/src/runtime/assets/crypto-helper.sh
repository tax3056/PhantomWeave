#!/bin/bash
# ── BreachWeave Crypto Helper (前端加密流量明文通道) ──
# Injected into every Solver container alongside proxy-helper.sh.
# Source this file and use crypto-* commands to send PLAINTEXT to frontend-encrypted
# targets: you send plain → host encrypts → curl→target → host decrypts → you get plain.
#
# 设计(对齐 plan 用户决策:密钥宿主持有):
#   - 容器内不持 key/iv/host-crypto-engine,加解密全部经宿主 HTTP API 交宿主编排。
#   - 本脚本提供「bash+curl 通道」的封装 crypto-curl,与 encrypted_request(custom tool,
#     fetch+ProxyAgent 通道)对偶。爆破/批量场景用 crypto-curl(走 curl + SOCKS5,不掉性能)。
#
# 前提:
#   - 已 `source /root/workspace/proxy-helper.sh`(提供 SOCKS5_ARG / ALL_PROXY)。
#   - 宿主侧已为本 targetHost 蒸馏出 CryptoRecipe(easm.db crypto_recipes 表)。
#     首次打目标若无 recipe:先用 jsrpc-bridge MCP / agent-browser 逆向蒸馏,document_finding 落盘。
#   - 宿主 /api/crypto/{recipe,encrypt,decrypt} 端点(server.ts crypto 段)即本脚本调用对象。
#
# Usage:
#   source /root/workspace/crypto-helper.sh
#   crypto-curl <target_url> <plain_body> [target_host] [method] [content_type]
#   crypto-status <target_host>            # 查 recipe 是否就绪
#   crypto-env                             # 打印配置

# 宿主 API 地址(同 proxy-helper.sh 的 PROXY_API 来源)。
CRYPTO_API="${PHANTOM_PROXY_API_URL:-http://host.docker.internal:3000}"

# 默认 target host:若容器注入了 TCH_CRYPTO_TARGET_HOST,用之;否则调用方显式传。
CRYPTO_DEFAULT_HOST="${TCH_CRYPTO_TARGET_HOST:-}"

JSON_POST=(-s --max-time 30 -X POST -H "Content-Type: application/json")

# ── 宿主 HTTP 调用封装 ──
# $1=op(recipe|encrypt|decrypt)  其余按 op 传参。回原始 JSON 字符串(失败回空)。
__crypto_call() {
    local op="$1"; shift
    case "$op" in
        recipe)
            local host="$1"
            curl "${JSON_POST[@]}" -d "{\"targetHost\":\"$host\"}" "$CRYPTO_API/api/crypto/recipe" 2>/dev/null
            ;;
        encrypt)
            local host="$1" plain="$2"
            curl "${JSON_POST[@]}" -d "$(printf '{"targetHost":"%s","plain":%s}' "$host" \
                "$(python3 -c 'import sys,json;print(json.dumps(sys.argv[1]))' "$plain" 2>/dev/null || echo '""')")" \
                "$CRYPTO_API/api/crypto/encrypt" 2>/dev/null
            ;;
        decrypt)
            local host="$1" cipher="$2"
            curl "${JSON_POST[@]}" -d "$(printf '{"targetHost":"%s","cipher":%s}' "$host" \
                "$(python3 -c 'import sys,json;print(json.dumps(sys.argv[1]))' "$cipher" 2>/dev/null || echo '""')")" \
                "$CRYPTO_API/api/crypto/decrypt" 2>/dev/null
            ;;
        *)
            echo "[crypto-helper] 未知 op: $op" >&2; return 1
            ;;
    esac
}

# 安全 JSON 取字段
__jget() { python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('$1',''))" 2>/dev/null; }

# ── crypto-status:查 recipe 是否就绪 ──
crypto-status() {
    local host="${1:-$CRYPTO_DEFAULT_HOST}"
    if [ -z "$host" ]; then
        echo "Usage: crypto-status <target_host>"
        echo "  查该目标是否已有 CryptoRecipe(宿主侧)。无则需先逆向蒸馏。"
        return 1
    fi
    echo "🔍 查 CryptoRecipe: $host"
    local data
    data=$(__crypto_call recipe "$host")
    if [ -z "$data" ]; then
        echo "❌ 宿主 API 无响应(检查 host.docker.internal:$CRYPTO_API 可达性)"
        return 1
    fi
    local ok
    ok=$(echo "$data" | __jget ok)
    if [ "$ok" != "True" ] && [ "$ok" != "true" ] && [ "$ok" != "1" ]; then
        local err
        err=$(echo "$data" | __jget error)
        echo "❌ 无 recipe(宿主侧未蒸馏)。${err:+($err)}"
        echo "   先逆向→document_finding(crypto_recipe)或 jsrpc-bridge MCP 注册加解密 action。"
        return 1
    fi
    echo "$data" | python3 -c "
import sys,json
d=json.load(sys.stdin)
r=d.get('recipe') or {}
print(f\"  algorithm : {r.get('algorithm')}\")
print(f\"  keySource : {r.get('keySource')}\")
ja=r.get('jsrpcActions') or {}
print(f\"  jsrpc     : {ja.get('encrypt','-')}/{ja.get('decrypt','-')}\")
print(f\"  fields    : {[m.get('requestField') for m in r.get('fieldMappings',[])]}\")
print('✅ recipe 就绪,可用 crypto-curl / encrypted_request 打明文')
" 2>/dev/null
}

# ── crypto-curl:发明文 → 宿主加密 → curl→目标(SOCKS5) → 宿主解密 → 回明文 ──
# Usage: crypto-curl <target_url> <plain_body> [target_host] [method] [content_type]
crypto-curl() {
    local target_url="$1"
    local plain_body="$2"
    local target_host="${3:-$CRYPTO_DEFAULT_HOST}"
    local method="${4:-POST}"
    local ct="${5:-application/x-www-form-urlencoded}"
    if [ -z "$target_url" ] || [ -z "$plain_body" ]; then
        echo "Usage: crypto-curl <target_url> <plain_body> [target_host] [method] [content_type]"
        echo "  发明文 → 宿主加密 → 打目标(过 SOCKS5) → 宿主解密 → 回明文"
        echo "  target_host 缺省取 \$TCH_CRYPTO_TARGET_HOST 或从 URL 推;CT 缺省 application/x-www-form-urlencoded"
        return 1
    fi
    if [ -z "$target_host" ]; then
        target_host=$(echo "$target_url" | sed -E 's#^[a-zA-Z]+://##; s#[:/].*##')
    fi
    if [ -z "$SOCKS5_ARG" ]; then
        echo "⚠️  SOCKS5_ARG 未设,建议先 source /root/workspace/proxy-helper.sh" >&2
    fi

    echo "📤 crypto-curl → $method $target_url"
    echo "   target_host: $target_host  | sock5: ${SOCKS5_ARG:-无}"

    # 1) 宿主加密明文 body
    local enc_json ciphertext err
    enc_json=$(__crypto_call encrypt "$target_host" "$plain_body")
    ciphertext=$(echo "$enc_json" | __jget ciphertext)
    if [ -z "$ciphertext" ]; then
        err=$(echo "$enc_json" | __jget error)
        echo "❌ 加密失败: ${err:-宿主无响应}"
        echo "   (无 recipe? 先 crypto-status "$target_host" 确认)"
        return 1
    fi
    echo "   sent (ciphertext): ${ciphertext:0:64}..."

    # 2) curl 打目标(过 SOCKS5)
    # recipe.contentType 决定字段格式;常见两种:整 body=密文(raw) 或 data=<密文>(表单字段)。
    # 默认按「整 body=密文」发(Content-Type 由 ct 指)。若目标要 data=<cipher>,调用方
    # 在 plain_body 里已指明字段名时,改用 --data 拼接。这里给一个简单分支:当 ct 是表单
    # 且 recipe 提示 inJson=false 时按整 body 发,否则也按整 body(绝大多数前端加密走的整 body)。
    local resp_file http_code response_text
    resp_file=$(mktemp)
    http_code=$(curl -s -o "$resp_file" -w '%{http_code}' --max-time 20 \
        $SOCKS5_ARG -X "$method" -H "Content-Type: $ct" \
        --data "$ciphertext" \
        "$target_url" 2>/dev/null)
    response_text=$(cat "$resp_file" 2>/dev/null)
    rm -f "$resp_file"
    echo "   HTTP $http_code"

    # 3) 宿主解密响应
    local dec_json plaintext
    dec_json=$(__crypto_call decrypt "$target_host" "$response_text")
    plaintext=$(echo "$dec_json" | __jget plaintext)
    if [ -n "$plaintext" ]; then
        echo "✅ received (plaintext):"
        echo "$plaintext" | head -40
        return 0
    fi
    # 解密失败不致命:返回原始响应 + 警示
    err=$(echo "$dec_json" | __jget error)
    echo "⚠️  响应解密失败: ${err:-unknown}（返回原始响应体）"
    echo "$response_text" | head -40
    return 1
}

# ── crypto-env:打配置 ──
crypto-env() {
    echo "📋 Crypto Helper 配置"
    echo "  host API    : ${CRYPTO_API}"
    echo "  default host: ${CRYPTO_DEFAULT_HOST:-（未设,需显式传或从 URL 推）}"
    echo "  SOCKS5_ARG  : ${SOCKS5_ARG:-（未设,先 source proxy-helper.sh）}"
    echo ""
    echo "  用法:crypto-curl <url> <plain_body> [host] [method] [ct]"
    echo "       crypto-status <host>"
    echo "  原理:发明文→宿主加密(/api/crypto/encrypt)→curl+SOCKS5→宿主解密(/api/crypto/decrypt)→明文"
}

echo "🔐 Crypto Helper 已加载 | crypto-curl crypto-status crypto-env"
