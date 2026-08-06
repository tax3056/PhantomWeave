#!/bin/bash
# ── PhantomWeave Proxy Helper (SOCKS5) ──
# Injected into every Solver container.
# Source this file and use proxy-* commands to manage IP rotation.
#
# Usage: source /root/workspace/proxy-helper.sh

PROXY_API="${PHANTOM_PROXY_API_URL:-http://host.docker.internal:3000}"
PROXY_HOST="${PHANTOM_PROXY_HOST:-}"
PROXY_PORT="${PHANTOM_PROXY_PORT:-1080}"
PROXY_USER="${PHANTOM_PROXY_USERNAME:-}"
PROXY_PASS="${PHANTOM_PROXY_PASSWORD:-}"

# Build curl --socks5 argument (with auth if available)
if [ -n "$PROXY_USER" ] && [ -n "$PROXY_PASS" ]; then
    SOCKS5_ARG="--socks5 ${PROXY_USER}:${PROXY_PASS}@${PROXY_HOST}:${PROXY_PORT}"
    SOCKS5_URL="socks5://${PROXY_USER}:${PROXY_PASS}@${PROXY_HOST}:${PROXY_PORT}"
else
    SOCKS5_ARG="--socks5 ${PROXY_HOST}:${PROXY_PORT}"
    SOCKS5_URL="socks5://${PROXY_HOST}:${PROXY_PORT}"
fi

# ⚠️ DO NOT set HTTP_PROXY/HTTPS_PROXY — this proxy speaks SOCKS5 only.
# Setting HTTP_PROXY=http://... would time out.
# Use explicit --socks5 flag with curl, or ALL_PROXY=$SOCKS5_URL for compatible tools.
export ALL_PROXY="$SOCKS5_URL"
export all_proxy="$SOCKS5_URL"

# ── proxy-ip: Quick check what IP curl sees through the proxy ──
proxy-ip() {
    curl -s --max-time 8 $SOCKS5_ARG https://api.ip.sb/ip 2>/dev/null
}

# ── proxy-check: Show full proxy status ──
proxy-check() {
    echo "🔍 代理状态检查"
    echo "=================="
    echo -n "出口 IP: "
    local ip
    ip=$(proxy-ip)
    if [ -n "$ip" ]; then
        echo "$ip ✅"
    else
        echo "❌ 代理不可达"
    fi

    # Try host API
    echo -n "主机 API: "
    local api_status
    api_status=$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' "${PROXY_API}/api/proxy/status" 2>/dev/null)
    if [ "$api_status" = "200" ]; then
        echo "可连接 ✅"
        curl -s --max-time 5 "${PROXY_API}/api/proxy/status" 2>/dev/null | python3 -m json.tool 2>/dev/null | head -5
    else
        echo "不可达 (HTTP $api_status) ⚠️"
    fi
}

# ── proxy-rotate: Force IP rotation ──
proxy-rotate() {
    echo "🔄 更换 IP..."
    # Method 1: tell host API to rotate
    local result
    result=$(curl -s -X POST --max-time 8 "${PROXY_API}/api/proxy/rotate" 2>/dev/null)
    if [ -n "$result" ]; then
        local new_ip
        new_ip=$(echo "$result" | python3 -c "import sys,json; print(json.load(sys.stdin).get('newIP',''))" 2>/dev/null)
        if [ -n "$new_ip" ]; then
            echo "✅ 新 IP: $new_ip"
        else
            echo "✅ $(echo "$result" | python3 -c "import sys,json; print(json.load(sys.stdin).get('message','IP 已重置'))" 2>/dev/null)"
        fi
    else
        # Method 2: API unreachable — brief pause resets TCP
        echo "⚠️  主机 API 不可达，断开重连..."
    fi
    sleep 2
    echo -n "验证新 IP: "
    proxy-ip
}

# ── proxy-write-check: Test if proxy allows POST/PUT (WAF selective blocking check) ──
proxy-write-check() {
    local target="${1}"
    if [ -z "$target" ]; then
        echo "Usage: proxy-write-check <target_url>"
        echo "  Tests GET vs POST to detect selective WAF blocking (IP flagged for writes)"
        return 1
    fi

    echo "🔬 WAF 选择性封禁检测"
    echo "   目标: $target"
    echo ""

    # Test GET
    local get_code
    get_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 $SOCKS5_ARG "$target" 2>/dev/null)
    echo "   GET  → HTTP $get_code"

    # Test POST (empty body)
    local post_code
    post_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 $SOCKS5_ARG \
        -X POST -H "Content-Type: application/x-www-form-urlencoded" -d "" \
        "$target" 2>/dev/null)
    echo "   POST → HTTP $post_code"

    echo ""

    # Interpret results
    if [ "$get_code" -lt 400 ] && [ "$post_code" -ge 400 ]; then
        echo "🚫 检测到选择性封禁！"
        echo "   GET 正常 (${get_code}) 但 POST 被拦截 (${post_code})"
        echo "   → WAF 标记了这个 IP，只放行读操作"
        return 1  # exit 1 = IP is selectively banned
    elif [ "$get_code" -ge 400 ] && [ "$post_code" -ge 400 ]; then
        echo "🚫 检测到全面封禁！GET 和 POST 都被拦截"
        return 2  # exit 2 = fully banned
    elif [ "$get_code" -ge 400 ] && [ "$post_code" -lt 400 ]; then
        echo "⚠️  异常: GET 被拦截但 POST 正常 (少见)"
        return 0
    else
        echo "✅ IP 正常，GET 和 POST 均可通"
        return 0
    fi
}

# ── proxy-retry-post: Execute a POST request with auto-rotate-on-ban ──
# Usage: proxy-retry-post <target_url> [post_data] [content_type]
proxy-retry-post() {
    local target="$1"
    local data="${2:-}"
    local ct="${3:-application/x-www-form-urlencoded}"

    if [ -z "$target" ]; then
        echo "Usage: proxy-retry-post <url> [post_data] [content_type]"
        echo "  Automatically detects WAF block, rotates IP, retries POST"
        return 1
    fi

    local max_tries=3

    for try in $(seq 1 $max_tries); do
        echo ""
        echo "📤 POST 尝试 #$try/$max_tries → $target"

        # Check current IP
        local ip
        ip=$(proxy-ip 2>/dev/null)
        echo "   当前 IP: ${ip:-未知}"

        # Run the POST
        local response_file
        response_file=$(mktemp)
        local headers_file
        headers_file=$(mktemp)
        local http_code

        http_code=$(curl -s -o "$response_file" -w '%{http_code}' --max-time 15 \
            -D "$headers_file" \
            $SOCKS5_ARG \
            -X POST \
            -H "Content-Type: $ct" \
            ${data:+-d "$data"} \
            "$target" 2>/dev/null)

        echo "   HTTP $http_code"

        if [ "$http_code" -lt 400 ]; then
            echo "✅ POST 成功！(尝试 #$try)"
            cat "$response_file" | head -20
            rm -f "$response_file" "$headers_file"
            return 0
        fi

        # Show brief response for debug
        echo "   响应 (前200字符):"
        head -c 200 "$response_file" | tr '\n' ' '
        echo ""

        rm -f "$response_file" "$headers_file"

        # Check if this is a ban (403/429/406) and we have retries left
        if [ "$http_code" = "403" ] || [ "$http_code" = "429" ] || [ "$http_code" = "406" ] || [ "$http_code" = "000" ]; then
            if [ "$try" -lt "$max_tries" ]; then
                echo "   🚫 IP 被 WAF 拦截 (HTTP $http_code)"
                echo "   🔄 换 IP 重试..."
                proxy-rotate
                continue
            fi
        fi

        # Other error, or out of retries
        if [ "$try" -ge "$max_tries" ]; then
            echo "❌ 已重试 $max_tries 次，POST 仍然失败"
            return 1
        fi

        # Non-ban error — try again anyway
        echo "   ⚠️  异常响应码 $http_code，重试..."
        proxy-rotate
    done
}

# ── proxy-retry: Generic retry for any command ──
proxy-retry() {
    if [ $# -eq 0 ]; then
        echo "Usage: proxy-retry <command> [args...]"
        echo "Example: proxy-retry curl -s $SOCKS5_ARG -X POST https://target.com/api -d 'data'"
        return 1
    fi

    local max_tries=3
    for try in $(seq 1 $max_tries); do
        echo "🔄 尝试 #$try/$max_tries: $*"
        local output exit_code
        output=$("$@" 2>&1)
        exit_code=$?

        if echo "$output" | grep -qiE '(403 Forbidden|429 Too Many|blocked|forbidden|access denied|too many requests|rate limit|connection reset|empty reply)'; then
            echo "🚫 检测到封禁 (尝试 #$try)"
            echo "$output" | head -3
            if [ "$try" -lt "$max_tries" ]; then
                echo "   🔄 换 IP 重试..."
                proxy-rotate
                continue
            fi
        fi

        echo "$output"
        [ $exit_code -eq 0 ] && echo "✅ 成功 (尝试 #$try)" || echo "⚠️  退出码: $exit_code"
        return $exit_code
    done
    echo "❌ 已重试 $max_tries 次"
    return 1
}

# ── proxy-scan: Rate-limited curl wrapper for scanning ──
proxy-scan() {
    local url="$1"
    local delay="${2:-3}"  # seconds between requests
    if [ -z "$url" ]; then
        echo "Usage: proxy-scan <url> [delay_seconds]"
        echo "  Rate-limited GET — waits $delay seconds between requests to avoid WAF triggering"
        return 1
    fi
    echo "📡 降速扫描: $url (间隔 ${delay}s)"
    sleep "$delay"
    curl -s --max-time 15 $SOCKS5_ARG "$url"
}

# ── proxy-env: Show config ──
proxy-env() {
    echo "📋 代理配置"
    echo "  协议:     SOCKS5 (动态住宅)"
    echo "  主机:     ${PROXY_HOST}:${PROXY_PORT}"
    echo "  用户:     ${PROXY_USER:-无认证}"
    echo "  ALL_PROXY: ${ALL_PROXY}"
    echo "  主机 API:  ${PROXY_API}"
    echo "  curl flag: ${SOCKS5_ARG}"
    echo ""
    echo "  curl 用法: curl $SOCKS5_ARG https://target.com"
}

echo "🔌 Proxy Helper 已加载 | proxy-ip proxy-check proxy-rotate proxy-write-check proxy-retry-post proxy-retry proxy-scan proxy-env"
