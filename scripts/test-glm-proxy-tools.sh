#!/bin/bash
# GLM 代理工具调用连通性诊断
# 用法: bash scripts/test-glm-proxy-tools.sh

PROXY_URL="${1:-http://43.226.44.211:65533}"
API_KEY="${2:-sk-8cj92yNxmMKuC2NntxFyQYf2sFf1IcxmCoPCnwRGDBztXpXQ}"
MODEL="${3:-glm-5.2}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo "============================================"
echo " GLM Proxy Tool Calling Diagnostic"
echo "============================================"
echo " Proxy:  $PROXY_URL"
echo " Model:  $MODEL"
echo ""

# ── Test 1: 基础连通性（无工具） ──
echo -n "[Test 1] 基础连通性（无工具, 纯文本）... "
RESP1=$(curl -s --max-time 30 "$PROXY_URL/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $API_KEY" \
  -d "{
    \"model\": \"$MODEL\",
    \"messages\": [{\"role\": \"user\", \"content\": \"回复 OK\"}],
    \"max_tokens\": 50
  }" 2>&1)

CONTENT1=$(echo "$RESP1" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['choices'][0]['message']['content'])" 2>/dev/null)
ERROR1=$(echo "$RESP1" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('error',{}).get('message',''))" 2>/dev/null)

if [ -n "$CONTENT1" ]; then
  echo -e "${GREEN}PASS${NC} → \"$CONTENT1\""
elif [ -n "$ERROR1" ]; then
  echo -e "${RED}FAIL${NC} → $ERROR1"
else
  echo -e "${RED}FAIL${NC} → 空响应或连接失败"
  echo "  Raw: $(echo "$RESP1" | head -c 200)"
fi

# ── Test 2: 带单个工具 ──
echo -n "[Test 2] 单个工具调用（bash 执行 whoami）... "
RESP2=$(curl -s --max-time 30 "$PROXY_URL/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $API_KEY" \
  -d "{
    \"model\": \"$MODEL\",
    \"messages\": [{\"role\": \"user\", \"content\": \"请执行 whoami 命令看看当前用户是谁\"}],
    \"tools\": [{
      \"type\": \"function\",
      \"function\": {
        \"name\": \"bash\",
        \"description\": \"Execute a shell command\",
        \"parameters\": {
          \"type\": \"object\",
          \"properties\": {
            \"command\": {\"type\": \"string\", \"description\": \"The command to execute\"}
          },
          \"required\": [\"command\"]
        }
      }
    }],
    \"tool_choice\": \"auto\",
    \"max_tokens\": 200
  }" 2>&1)

TOOL_CALLS=$(echo "$RESP2" | python3 -c "
import sys,json
d=json.load(sys.stdin)
msg = d['choices'][0]['message']
tc = msg.get('tool_calls', [])
if tc:
    for t in tc:
        print(t['function']['name'], t['function']['arguments'])
else:
    print(msg.get('content',''))
" 2>/dev/null)

if echo "$TOOL_CALLS" | grep -q "bash"; then
  echo -e "${GREEN}PASS${NC} → 模型调用了工具: $TOOL_CALLS"
elif [ -n "$TOOL_CALLS" ]; then
  echo -e "${YELLOW}WARN${NC} → 模型返回文本而非工具调用: \"$TOOL_CALLS\""
else
  ERROR2=$(echo "$RESP2" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('error',{}).get('message',''))" 2>/dev/null)
  if [ -n "$ERROR2" ]; then
    echo -e "${RED}FAIL${NC} → $ERROR2"
  else
    echo -e "${RED}FAIL${NC} → 空响应（代理可能不支持 function calling）"
    echo "  Raw: $(echo "$RESP2" | head -c 300)"
  fi
fi

# ── Test 3: 带多个工具（模拟渗透场景） ──
echo -n "[Test 3] 多工具调用（bash+read+grep 3个工具）... "
RESP3=$(curl -s --max-time 60 "$PROXY_URL/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $API_KEY" \
  -d "{
    \"model\": \"$MODEL\",
    \"messages\": [{\"role\": \"user\", \"content\": \"查看当前系统信息：执行 uname -a 和 pwd\"}],
    \"tools\": [
      {
        \"type\": \"function\",
        \"function\": {
          \"name\": \"bash\",
          \"description\": \"Execute a shell command\",
          \"parameters\": {
            \"type\": \"object\",
            \"properties\": {
              \"command\": {\"type\": \"string\", \"description\": \"The command to execute\"}
            },
            \"required\": [\"command\"]
          }
        }
      },
      {
        \"type\": \"function\",
        \"function\": {
          \"name\": \"read\",
          \"description\": \"Read a file\",
          \"parameters\": {
            \"type\": \"object\",
            \"properties\": {
              \"file_path\": {\"type\": \"string\", \"description\": \"Path to the file\"}
            },
            \"required\": [\"file_path\"]
          }
        }
      },
      {
        \"type\": \"function\",
        \"function\": {
          \"name\": \"grep\",
          \"description\": \"Search for patterns in files\",
          \"parameters\": {
            \"type\": \"object\",
            \"properties\": {
              \"pattern\": {\"type\": \"string\", \"description\": \"Regex pattern\"},
              \"path\": {\"type\": \"string\", \"description\": \"File or dir to search\"}
            },
            \"required\": [\"pattern\"]
          }
        }
      }
    ],
    \"tool_choice\": \"auto\",
    \"max_tokens\": 300
  }" 2>&1)

TOOL_CALLS3=$(echo "$RESP3" | python3 -c "
import sys,json
d=json.load(sys.stdin)
msg = d['choices'][0]['message']
tc = msg.get('tool_calls', [])
if tc:
    for t in tc:
        print(t['function']['name'], t['function']['arguments'])
else:
    print(msg.get('content',''))
" 2>/dev/null)

if echo "$TOOL_CALLS3" | grep -q "bash"; then
  echo -e "${GREEN}PASS${NC} → 模型调用了工具: $TOOL_CALLS3"
elif [ -n "$TOOL_CALLS3" ]; then
  echo -e "${YELLOW}WARN${NC} → 模型返回文本: \"$(echo "$TOOL_CALLS3" | head -c 100)\""
else
  echo -e "${RED}FAIL${NC} → 3个工具仍空响应"
fi

# ── Test 4: 19 个工具（模拟完整渗透 prompt） ──
echo -n "[Test 4] 大量工具（模拟完整渗透 19 tools）... "
RESP4=$(curl -s --max-time 120 "$PROXY_URL/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $API_KEY" \
  -d "{
    \"model\": \"$MODEL\",
    \"messages\": [{\"role\": \"user\", \"content\": \"执行 whoami\"}],
    \"tools\": [
      {\"type\":\"function\",\"function\":{\"name\":\"bash\",\"description\":\"Execute shell command\",\"parameters\":{\"type\":\"object\",\"properties\":{\"command\":{\"type\":\"string\"}},\"required\":[\"command\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"read\",\"description\":\"Read file content\",\"parameters\":{\"type\":\"object\",\"properties\":{\"file_path\":{\"type\":\"string\"}},\"required\":[\"file_path\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"write\",\"description\":\"Write file\",\"parameters\":{\"type\":\"object\",\"properties\":{\"file_path\":{\"type\":\"string\"},\"content\":{\"type\":\"string\"}},\"required\":[\"file_path\",\"content\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"edit\",\"description\":\"Edit file\",\"parameters\":{\"type\":\"object\",\"properties\":{\"file_path\":{\"type\":\"string\"},\"old_string\":{\"type\":\"string\"},\"new_string\":{\"type\":\"string\"}},\"required\":[\"file_path\",\"old_string\",\"new_string\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"grep\",\"description\":\"Search file content\",\"parameters\":{\"type\":\"object\",\"properties\":{\"pattern\":{\"type\":\"string\"},\"path\":{\"type\":\"string\"}},\"required\":[\"pattern\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"glob\",\"description\":\"Find files by pattern\",\"parameters\":{\"type\":\"object\",\"properties\":{\"pattern\":{\"type\":\"string\"}},\"required\":[\"pattern\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"web_fetch\",\"description\":\"Fetch URL content\",\"parameters\":{\"type\":\"object\",\"properties\":{\"url\":{\"type\":\"string\"},\"prompt\":{\"type\":\"string\"}},\"required\":[\"url\",\"prompt\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"web_search\",\"description\":\"Web search\",\"parameters\":{\"type\":\"object\",\"properties\":{\"query\":{\"type\":\"string\"}},\"required\":[\"query\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"browser_navigate\",\"description\":\"Navigate browser to URL\",\"parameters\":{\"type\":\"object\",\"properties\":{\"url\":{\"type\":\"string\"}},\"required\":[\"url\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"browser_snapshot\",\"description\":\"Capture page snapshot\",\"parameters\":{\"type\":\"object\",\"properties\":{}}},
      {\"type\":\"function\",\"function\":{\"name\":\"browser_click\",\"description\":\"Click element\",\"parameters\":{\"type\":\"object\",\"properties\":{\"selector\":{\"type\":\"string\"}},\"required\":[\"selector\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"browser_fill\",\"description\":\"Fill form field\",\"parameters\":{\"type\":\"object\",\"properties\":{\"selector\":{\"type\":\"string\"},\"value\":{\"type\":\"string\"}},\"required\":[\"selector\",\"value\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"browser_screenshot\",\"description\":\"Take screenshot\",\"parameters\":{\"type\":\"object\",\"properties\":{}}},
      {\"type\":\"function\",\"function\":{\"name\":\"security_kimi_search\",\"description\":\"Security knowledge search\",\"parameters\":{\"type\":\"object\",\"properties\":{\"query\":{\"type\":\"string\"}},\"required\":[\"query\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"spawn_sub_agent\",\"description\":\"Spawn sub-agent\",\"parameters\":{\"type\":\"object\",\"properties\":{\"prompt\":{\"type\":\"string\"}},\"required\":[\"prompt\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"ingest_sub_agent_output\",\"description\":\"Ingest sub-agent output\",\"parameters\":{\"type\":\"object\",\"properties\":{\"agent_id\":{\"type\":\"string\"}},\"required\":[\"agent_id\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"document_finding\",\"description\":\"Document a finding\",\"parameters\":{\"type\":\"object\",\"properties\":{\"name\":{\"type\":\"string\"},\"severity\":{\"type\":\"string\"},\"description\":{\"type\":\"string\"}},\"required\":[\"name\",\"severity\",\"description\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"captcha_recognize_text\",\"description\":\"Recognize CAPTCHA text\",\"parameters\":{\"type\":\"object\",\"properties\":{\"image_url\":{\"type\":\"string\"}},\"required\":[\"image_url\"]}}},
      {\"type\":\"function\",\"function\":{\"name\":\"captcha_solve_slide\",\"description\":\"Solve slide CAPTCHA\",\"parameters\":{\"type\":\"object\",\"properties\":{\"image_url\":{\"type\":\"string\"}},\"required\":[\"image_url\"]}}}
    ],
    \"tool_choice\": \"auto\",
    \"max_tokens\": 200
  }" 2>&1)

TOOL_CALLS4=$(echo "$RESP4" | python3 -c "
import sys,json
d=json.load(sys.stdin)
msg = d['choices'][0]['message']
tc = msg.get('tool_calls', [])
if tc:
    print('TOOL_CALL')
else:
    c = msg.get('content','')
    print(c[:200] if c else 'EMPTY')
" 2>/dev/null)

if [ "$TOOL_CALLS4" = "TOOL_CALL" ]; then
  echo -e "${GREEN}PASS${NC} → 19个工具仍能正常调用"
elif [ "$TOOL_CALLS4" = "EMPTY" ]; then
  echo -e "${RED}FAIL${NC} → 工具过多导致空响应（代理有工具数量限制）"
else
  echo -e "${YELLOW}WARN${NC} → 模型返回文本: \"$(echo "$TOOL_CALLS4" | head -c 80)\""
fi

echo ""
echo "============================================"
echo " 诊断结论"
echo "============================================"
echo ""
echo "如果 Test 1 通过但 Test 2 失败 → 代理不支持 function calling"
echo "如果 Test 2 通过但 Test 4 失败 → 代理有工具数量限制"
echo "如果全部失败         → 检查模型 ID 是否正确"
echo ""
