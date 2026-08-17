# BreachWeave (PhantomWeave) 渗透测试平台

面向红队的全自动渗透测试平台。Docker 隔离的 Solver 容器内搭载 Kali 工具链，LLM 自主决策攻击路径，前端实时展示攻击流。

---

## 目录

- [1. 产品功能总览](#1-产品功能总览)
- [2. 快速上手（已有部署）](#2-快速上手已有部署)
- [3. 功能模块详解](#3-功能模块详解)
- [4. 部署教程（从零开始）](#4-部署教程从零开始)
- [5. 配置与调优](#5-配置与调优)
- [6. 运维手册](#6-运维手册)
- [7. 故障排查](#7-故障排查)
- [8. 技术栈与端口表](#8-技术栈与端口表)

---

## 1. 产品功能总览

| 功能模块 | 说明 | 运行位置 |
|----------|------|----------|
| **外网攻击面 (EASM)** | 子域名枚举、端口扫描、指纹识别、目录爆破、Nuclei 漏洞扫描 | 宿主机直跑 |
| **自主渗透 (Autonomous Pentest)** | LLM 驱动完整攻击链：信息收集→漏洞发现→验证→利用→报告 | Docker Solver 容器 |
| **漏洞挖掘 (Vuln-Mining)** | 深度参数挖掘、API Fuzz、GraphQL 探测、Diff 对比 | Docker Solver 容器 |
| **代码审计 (Code-Audit)** | 源码级别的安全审计 | Docker Solver 容器 |
| **浏览器自动化** | Playwright 驱动的浏览器操作，支持截图、Cookie 管理、验证码识别 | 宿主机/Docker |
| **C2 编排** | Cobalt Strike / Havoc Beacon 的自动化管理 | 宿主机 |
| **逐工具审批 (Safety Gatekeeper)** | 危险操作(Webshell/反弹Shell/数据改写)弹窗人工确认 | 前后端联调 |
| **代理池** | SOCKS5 代理自动轮换，IP 被封自动切换 | 宿主机管理 |
| **验证码识别** | ddddocr + Tesseract + AI Vision 多级降级 | 宿主机 |
| **报告生成** | 企业级渗透报告，含 Executive Summary + Technical Details + Remediation | 前端导出 |
| **SRC 集成** | 漏洞可一键提交到企业安全响应中心 | API |

### Prompts 模板

| 模板 | 用途 |
|------|------|
| `pentest` | 标准渗透测试：子域名→端口→指纹→目录→漏洞 |
| `autonomous-pentest` | 全自主渗透：LLM 决策完整的攻击路径，自动调整策略 |
| `vuln-mining` | 深度漏洞挖掘：参数 Fuzz、JS API 提取、差异化探测 |
| `code-audit` | 代码审计：逐文件分析安全缺陷 |
| `evasion` | 免杀/绕过专项 |
| `kimi-security` | 安全知识问答模式 |

---

## 2. 快速上手（已有部署）

### 2.1 打开控制台

```
http://<服务器IP>:3000
默认密码: BreachWeave@2024
```

### 2.2 配置 LLM

1. 登录后点击左侧 **"Provider 配置"**（或齿轮图标）
2. 填写：
   - **API 类型**：`openai-completions`（OpenAI 兼容格式）
   - **Base URL**：你的 API 地址，如 `http://api.yourprovider.com:65533/v1`
   - **API Key**：你的密钥
   - **模型路径**：如 `/data/models/deepseek-v4-flash-0731`
3. 保存

> 配置会自动写入 `/root/.tch-agent/config/models.json`，Solver 容器启动时通过挂载读取。

### 2.3 创建第一个任务

**方式 A：外网攻击面（EASM，快速扫描）**

1. 左侧菜单 → **"外网攻击面"**
2. 点击 **"添加目标"**，输入域名/URL
3. 系统自动执行：子域名枚举 → HTTP 探测 → 端口扫描 → 目录爆破 → Nuclei 扫描
4. 结果实时展示在页面上

**方式 B：自主渗透（深度攻击）**

1. 左侧菜单 → **"自主渗透"**
2. 点击 **"新建任务"**
3. 填写：
   - **目标 URL**：如 `https://example.com`
   - **选择 Prompt**：`autonomous-pentest` 或 `pentest`
4. 点击启动
5. Solver 容器自动创建，LLM 开始自主决策攻击
6. 实时观察 AI 的推理过程和工具执行结果

### 2.4 与 Solver AI 交互

任务运行后，右侧面板会实时展示：

- 💬 **AI 推理输出**（带 Markdown 排版）
- 🔧 **工具调用**（bash/nmap/sqlmap/subfinder 等，展开可看完整输出）
- ⚠️ **安全审批弹窗**（如果安全闸门开启）
- 📊 **攻击进度**（阶段标签）

你可以直接在聊天框给 AI 发指令：

```
"用 sqlmap 测试刚才发现的登录接口"
"换个思路，尝试XSS"
"生成当前阶段的报告"
```

---

## 3. 功能模块详解

### 3.1 外网攻击面 (EASM)

**适用场景**：快速资产发现和表面攻击面测绘

**执行流程（5 阶段）**：
```
Phase 1: 子域名枚举 (subfinder)
   ↓
Phase 2: HTTP 服务探测 (httpx)
   ↓
Phase 3: 目录爆破 (ffuf/katana/dirsearch)
   ↓
Phase 4: 指纹识别 (whatweb)
   ↓
Phase 5: Diff 对比（前后两次扫描差异）
```

**特点**：
- 不依赖 Docker，宿主机直接执行
- 适合大批量目标（一次可加多个域名）
- 结果自动结构化存储

### 3.2 自主渗透 (Autonomous Pentest)

**适用场景**：需要 LLM 智能化决策的深度渗透

**架构**：
```
宿主 autonomous-worker.ts (Bun IPC)
   │
   ├─ 接收前端任务
   ├─ docker run tch-solver-xxx (--network host)
   └─ 通过 stdin JSONL 协议下发指令
        │
        └─ Solver 容器内
             ├─ tch-agent solver rpc  (监听 stdin JSONL)
             ├─ autonomous-worker.ts  (Bun 子进程, 自主决策引擎)
             ├─ MultiTenantOrchestrator (多任务编排)
             ├─ Planner / Heuristics / Fallback (决策链路)
             ├─ Recon → Vulnerability → Exploitation (攻击阶段)
             └─ 工具集 (Kali 全套 + 自编译工具)
```

**AI 决策链路**：
```
Recon (recon.ts)
  → Port Scan (nmap)
  → Subdomain Enum (subfinder)
  → Web Crawl (katana)
  → API Discovery (js_api_scan)
     ↓
Vulnerability (vulnerability.ts)
  → Nuclei Scan (nuclei + nuclei-templates)
  → XSS Fuzz (dalfox)
  → SQLi Test (sqlmap)
  → Directory Brute (ffuf)
     ↓
Verification (verification.ts)
  → Confirm findings
  → Eliminate false positives
     ↓
Exploitation (exploitation.ts)
  → Kerbrute (AD)
  → PetitPotam / ZeroLogon (AD)
  → Hashcat / John (Hash Crack)
  → Impacket (Windows)
     ↓
Reporting (reporting.ts)
  → Executive Summary
  → Technical Details
  → Remediation Advice
```

### 3.3 漏洞挖掘 (Vuln-Mining)

**适用场景**：针对单个 Web 资产做深度参数级挖掘

**内置探测能力**：
- `mine_params` — 参数发现和爆破
- `api_fuzz` — API 端点 Fuzz
- `diff_probe` — 请求差分探针（不同 UA/IP/Cookie 对比）
- `graphql_probe` — GraphQL 端点内省和注入

### 3.4 Solver 内置工具清单

| 类型 | 工具 | 用途 |
|------|------|------|
| **Web 扫描** | nuclei (+ templates) | 漏洞扫描（7000+ 规则） |
| | ffuf | 目录/参数 Fuzz |
| | katana | Web 爬虫 |
| | dalfox | XSS 扫描 |
| | subfinder | 子域名枚举 |
| | sqlmap | SQL 注入 |
| | gobuster | 目录爆破 |
| | whatweb | 指纹识别 |
| | sslscan | SSL/TLS 分析 |
| | wfuzz | Web Fuzz |
| | dirsearch | 目录扫描 |
| **网络** | nmap | 端口/服务扫描 |
| | fscan | 内网综合扫描 |
| **AD/域** | impacket | Windows 协议套件 |
| | kerbrute | Kerberos 暴力 |
| | certipy-ad | ADCS 攻击 |
| | bloodhound | AD 关系分析 |
| | responder | LLMNR/NBT-NS 欺骗 |
| | enum4linux | SMB 枚举 |
| | PetitPotam | NTLM 中继强制认证 |
| | krbrelayx | Kerberos 中继 |
| | PKINITtools | PKINIT 攻击 |
| | coercer | 强制认证 |
| | pypykatz | Mimikatz 纯 Python 版 |
| | dsinternals | AD 内部操作 |
| **密码** | hydra | 在线暴力 |
| | john | 离线破解 |
| | hashcat | GPU 加速破解 |
| **代理** | proxychains4 | 代理链 |
| **漏洞利用** | metasploit | 未内置（可按需添加） |

### 3.5 安全闸门 (Safety Gatekeeper)

| 操作级别 | 行为 | 示例 |
|----------|------|------|
| `safe` | 自动放行 | `curl`、`nmap`、`subfinder` |
| `dangerous` | 自动放行（审计模式） | `sqlmap`、`hydra` |
| `critical` | **弹窗审批** | WebShell 上传、反弹 Shell |
| `blocked` | **硬拦截** | DoS 攻击、数据销毁 |

**控制方式**：

```bash
# 查看当前模式
cat /root/.tch-agent/config/settings.json | grep -A4 safety

# 完全关闭（不弹窗）
python3 -c "
import json
with open('/root/.tch-agent/config/settings.json') as f:
    s = json.load(f)
s['tch']['safety'] = {'enabled': False, 'mode': 'disabled'}
with open('/root/.tch-agent/config/settings.json', 'w') as f:
    json.dump(s, f, indent=2)
"
systemctl restart breachweave
```

### 3.6 代理池

Solver 容器通过 SOCKS5 代理访问目标，支持自动 IP 轮换：

- 被封状态码：`403, 429, 502, 503`
- 被封关键词：`blocked, forbidden, too many requests, access denied`
- 最大重试：3 次，超限自动切代理
- 代理配置在 Provider 设置页管理

### 3.7 验证码识别

**自动化降级链条**：
```
ddddocr (深度学习) → Tesseract OCR → AI Vision (LLM) → 跳过
```

离线包位于 `offline-extras/ddddocr-sidecar.py`。

---

## 4. 部署教程（从零开始）

### 4.1 环境要求

| 项目 | 要求 |
|------|------|
| 操作系统 | Ubuntu 22.04 x86_64 |
| CPU | 4 核以上 |
| 内存 | 8 GB 以上（16 GB 推荐） |
| 系统盘 | 20 GB |
| 数据盘 | 150 GB（建议挂载 /data） |
| 软件 | Docker 20.x+ |
| 网络 | 能访问 LLM API（HTTP 代理环境下也可） |

### 4.2 部署包文件清单

```
breachweave-ubuntu/
├── ui-pentest-server          # 后端二进制 (143 MB)
├── dist-server/dist/client/   # 前端 SPA
│   ├── index.html
│   ├── assets/
│   │   ├── index-xxx.js       # React bundle
│   │   └── index-xxx.css
│   └── sw.js
├── tch-agent.tar              # Solver 镜像 (2.1 GB)
├── deploy-ubuntu.sh           # 一键部署脚本
├── breachweave-ui-pentest.service  # systemd unit
├── autonomous-worker.ts       # 自主渗透 Worker 源码（备用）
├── offline-extras/            # 验证码离线依赖
│   ├── ddddocr-sidecar.py
│   ├── requirements-captcha.txt
│   └── captcha-wheels/
│       ├── ddddocr-*.whl
│       └── onnxruntime-*.whl
└── README.md                  # 原始 README
```

### 4.3 第一步：上传部署包

```bash
# 从本地传到服务器
scp -r breachweave-ubuntu root@<VPS-IP>:/root/

# 如果 tch-agent.tar 太大，可先传到 /data
scp breachweave-ubuntu/tch-agent.tar root@<VPS-IP>:/data/
# 然后在服务器上 mv /data/tch-agent.tar /root/breachweave-ubuntu/
```

### 4.4 第二步：迁移 Docker 到数据盘

```bash
# 系统盘只有 20G，镜像 10G 装不下
systemctl stop docker
systemctl stop containerd

mkdir -p /data/docker
rsync -a /var/lib/docker/ /data/docker/
cat > /etc/docker/daemon.json << 'EOF'
{"data-root": "/data/docker"}
EOF

mv /var/lib/containerd /data/containerd
ln -sf /data/containerd /var/lib/containerd

systemctl start containerd
systemctl start docker
docker info | grep "Docker Root Dir"
# 应显示: Docker Root Dir: /data/docker
```

### 4.5 第三步：加载镜像

```bash
docker load -i /root/breachweave-ubuntu/tch-agent.tar
# 验证
docker images tch-agent:latest
# 应显示 IMAGE SIZE 约 10 GB
```

### 4.6 第四步：运行部署脚本

```bash
cd /root/breachweave-ubuntu
bash deploy-ubuntu.sh

# 参数选项
bash deploy-ubuntu.sh --skip-docker   # Docker 已装，跳过安装
bash deploy-ubuntu.sh --skip-image    # 镜像已加载，跳过 load
bash deploy-ubuntu.sh --skip-captcha  # 跳过验证码 sidecar 安装
```

**部署脚本做了 9 件事：**

| 步骤 | 内容 |
|------|------|
| 0 | 检查/安装 Docker |
| 1 | 验证 Solver 镜像 `tch-agent:latest` |
| 2 | 复制后端 → `/opt/breachweave/ui-pentest-server` |
| 3 | 复制前端 → `/opt/breachweave/dist/client/` |
| 4 | 预放 Solver CLI 二进制 → `~/.tch-agent/runtime/self/` |
| 5 | 写安全配置 (`settings.json`) |
| 6 | 安装验证码 sidecar（可选，失败自动降级） |
| 7 | 注册 systemd unit |
| 8 | 启动 `breachweave.service` |
| 9 | `/health` 自检 |

### 4.7 第五步：安装 Node.js 和 Bun（如需要）

```bash
# 后端是 Bun 编译的独立二进制，但 autonomous-worker 需要宿主 bun
curl -fsSL https://nodejs.org/dist/v20.18.0/node-v20.18.0-linux-x64.tar.xz \
  | tar -xC /usr/local/
export PATH="/usr/local/bin:$PATH"

# 通过 npm 安装 bun（国内用镜像）
npm install -g bun --registry=https://registry.npmmirror.com
which bun && bun -v   # 验证
```

### 4.8 第六步：配置 nginx 登录认证

```bash
# 安装 nginx
apt-get install -y nginx

# 创建认证服务 systemd unit
cat > /etc/systemd/system/breachweave-auth.service << 'UNITEOF'
[Unit]
Description=BreachWeave Auth Service
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/node /opt/breachweave/auth-server.cjs
WorkingDirectory=/opt/breachweave
Environment=AUTH_PORT=3099
Environment=AUTH_PASSWORD=BreachWeave@2024
Restart=on-failure
RestartSec=3s

[Install]
WantedBy=multi-user.target
UNITEOF

# 创建认证服务脚本
cat > /opt/breachweave/auth-server.cjs << 'JSEOF'
// 轻量 JWT 认证服务
const http = require('http');
const crypto = require('crypto');

const SECRET = crypto.randomBytes(32).toString('hex');
const PASSWORD = process.env.AUTH_PASSWORD || 'BreachWeave@2024';
const PORT = process.env.AUTH_PORT || 3099;

function base64url(s) { return Buffer.from(s).toString('base64url'); }
function sign(payload) {
  var h = base64url(JSON.stringify({alg:'HS256',typ:'JWT'}));
  var b = base64url(JSON.stringify(payload));
  return h + '.' + b + '.' + crypto.createHmac('sha256',SECRET).update(h+'.'+b).digest('base64url');
}
function verify(token) {
  try {
    var p = token.split('.'); if (p.length !== 3) return null;
    var h = p[0], b = p[1], s = p[2];
    if (s !== crypto.createHmac('sha256',SECRET).update(h+'.'+b).digest('base64url')) return null;
    return JSON.parse(Buffer.from(b,'base64url').toString());
  } catch(e) { return null; }
}

http.createServer(function(req, res) {
  if (req.method === 'POST' && req.url === '/auth/login') {
    var body = '';
    req.on('data', function(c) { body += c; });
    req.on('end', function() {
      try { var d = JSON.parse(body); if (d.password === PASSWORD) {
        var tok = sign({sub:'admin',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+86400*7});
        res.setHeader('Set-Cookie','auth_token='+tok+';HttpOnly;Path=/;Max-Age=604800;SameSite=Lax');
        res.writeHead(200); return res.end(JSON.stringify({ok:true,redirect:'/'}));
      }} catch(e) {}
      res.writeHead(401); return res.end(JSON.stringify({error:'invalid password'}));
    }); return;
  }
  if (req.url === '/auth/verify') {
    var cookies = (req.headers.cookie||'').split(';').reduce(function(o,c){var p=c.trim().split('=');if(p[0])o[p[0]]=p.slice(1).join('=');return o;},{});
    var tok = cookies.auth_token || (req.headers.authorization||'').replace('Bearer ','');
    var pay = verify(tok);
    if (pay && pay.exp > Math.floor(Date.now()/1000)) {
      res.writeHead(200); return res.end(JSON.stringify({ok:true}));
    }
    res.writeHead(401); return res.end(JSON.stringify({error:'unauthorized'}));
  }
  res.writeHead(404); res.end('Not found');
}).listen(Number(PORT), '127.0.0.1', function() { console.log('[auth] listening on '+PORT); });
JSEOF

# 配置 nginx
cat > /etc/nginx/sites-available/breachweave << 'NGXEOF'
server {
    listen 3000 default_server;
    listen [::]:3000 default_server;
    server_name _;

    root /opt/breachweave/dist/client;
    index index.html;

    location = /auth/verify {
        internal;
        proxy_pass http://127.0.0.1:3099/auth/verify;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Cookie $http_cookie;
    }

    location = /auth/login { proxy_pass http://127.0.0.1:3099/auth/login; }
    location = /login.html {}
    location = /health { proxy_pass http://127.0.0.1:3001; }

    location / {
        auth_request /auth/verify;
        error_page 401 =302 /login.html;
        try_files $uri $uri/ /index.html;
    }

    location /assets/ {
        auth_request /auth/verify;
        error_page 401 =302 /login.html;
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    location /api/ {
        auth_request /auth/verify;
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 86400s;
        proxy_send_timeout 86400s;
    }

    location /ws {
        auth_request /auth/verify;
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 86400s;
    }
}
NGXEOF

# 启用并重启
ln -sf /etc/nginx/sites-available/breachweave /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl daemon-reload
systemctl enable --now breachweave breachweave-auth nginx
```

### 4.9 第七步：重建镜像（添加 Bun + 源码 + 修复）

部署脚本加载的是原始镜像，需要打入 Bun 和源码才能支持自主渗透：

```bash
# 准备工作
cp /usr/local/bin/bun /root/breachweave-ubuntu/bun

# 打包源码
cd /\$bunfs/root
tar -czf /root/breachweave-ubuntu/bunfs-root.tar.gz .

# 复制 CLI 二进制
cp /root/.tch-agent/runtime/self/tch-agent-linux-x64 \
   /root/breachweave-ubuntu/tch-agent-cli

# 构建
cd /root/breachweave-ubuntu
docker build -t tch-agent:latest -f - . << 'DEOF'
FROM tch-agent:latest
COPY bun /usr/local/bin/bun
RUN chmod +x /usr/local/bin/bun && \
    ln -sf /usr/local/bin/bun /usr/bin/bun && bun -v
COPY bunfs-root.tar.gz /tmp/
RUN mkdir -p '/$bunfs/root' && \
    cd '/$bunfs/root' && \
    tar -xzf /tmp/bunfs-root.tar.gz && \
    rm /tmp/bunfs-root.tar.gz
COPY tch-agent-cli /opt/tch-agent/tch-agent-real
RUN chmod +x /opt/tch-agent/tch-agent-real && \
    printf '#!/bin/sh\nBIN=/opt/tch-agent/tch-agent-real\nPAYLOAD=/runtime/init-payload.json\nshift\nif [ -f "$PAYLOAD" ]; then\n  (tr -d "\n" < "$PAYLOAD"; echo; cat) | exec "$BIN" "$@"\nelse\n  exec "$BIN" "$@"\nfi\n' > /usr/local/bin/solver-init && \
    chmod +x /usr/local/bin/solver-init
ENTRYPOINT ["/usr/local/bin/solver-init"]
DEOF

# 清理旧层
docker image prune -f

# 验证
docker run --rm --entrypoint cat tch-agent:latest /usr/local/bin/solver-init
# 应输出: (tr -d "\n" < "$PAYLOAD"; echo; cat) | exec "$BIN" "$@"
```

### 4.10 第八步：创建登录页面

```bash
cat > /opt/breachweave/dist/client/login.html << 'LOGINHTML'
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>PhantomWeave — 登录</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { min-height:100vh; display:flex; align-items:center; justify-content:center;
    background:#0a0a0f; font-family:system-ui,sans-serif; }
  .card { background:rgba(15,15,25,0.95); border:1px solid rgba(99,102,241,0.15);
    border-radius:16px; padding:48px 40px; width:400px; max-width:90vw;
    box-shadow:0 0 80px rgba(99,102,241,0.08); }
  .logo h1 { font-size:24px; font-weight:700;
    background:linear-gradient(135deg,#6366f1,#a855f7);
    -webkit-background-clip:text; -webkit-text-fill-color:transparent; text-align:center; }
  .logo span { display:block; text-align:center; font-size:12px;
    color:rgba(255,255,255,0.35); letter-spacing:2px; text-transform:uppercase; margin:8px 0 32px; }
  .field { margin-bottom:20px; }
  .field label { display:block; font-size:13px; color:rgba(255,255,255,0.5); margin-bottom:8px; }
  .field input { width:100%; padding:12px 16px; background:rgba(255,255,255,0.04);
    border:1px solid rgba(255,255,255,0.08); border-radius:10px; color:#fff; font-size:15px; }
  .field input:focus { border-color:rgba(99,102,241,0.5); outline:none; }
  .btn { width:100%; padding:13px; background:linear-gradient(135deg,#6366f1,#7c3aed);
    border:none; border-radius:10px; color:#fff; font-size:15px; font-weight:600; cursor:pointer; }
  .btn:hover { opacity:0.92; }
  .error { text-align:center; color:#f87171; font-size:13px; min-height:20px; margin-top:12px; }
  .spinner { display:inline-block; width:16px; height:16px; border:2px solid rgba(255,255,255,0.3);
    border-top-color:#fff; border-radius:50%; animation:spin 0.6s linear infinite; vertical-align:middle; margin-right:6px; }
  @keyframes spin { to { transform:rotate(360deg); } }
</style>
</head>
<body>
<div class="card">
  <div class="logo"><h1>PhantomWeave</h1><span>渗透测试平台</span></div>
  <form id="f"><div class="field"><label>登录密码</label>
    <input type="password" id="pw" autofocus></div>
    <button type="submit" class="btn" id="btn">登 录</button></form>
  <div class="error" id="err"></div>
</div>
<script>
document.getElementById('f').addEventListener('submit',async function(e){
  e.preventDefault(); var p=document.getElementById('pw').value.trim();
  if(!p){document.getElementById('err').textContent='请输入密码';return;}
  document.getElementById('btn').disabled=true;
  document.getElementById('btn').innerHTML='<span class="spinner"></span>验证中...';
  try{
    var r=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:p})});
    if(r.ok){var d=await r.json();location.href=d.redirect||'/';}
    else{var e=await r.json().catch(function(){return{}});document.getElementById('err').textContent=e.error||'密码错误';}
  }catch(e){document.getElementById('err').textContent='网络错误';}
  document.getElementById('btn').disabled=false; document.getElementById('btn').textContent='登 录';
});
</script>
</body>
</html>
LOGINHTML
```

### 4.11 验证所有步骤

```bash
# 检查 3 个服务
for s in breachweave breachweave-auth nginx; do
  echo "$s: $(systemctl is-active $s)"
done
# 应全部输出 active

# 检查端口
ss -tlnp | grep -E '3000|3001|3099'
# 应看到 3 个 LISTEN

# 测试 health
curl http://127.0.0.1:3001/health
# {"ok":true,"uptime":...,"env":"development"}

# 测试登录
curl -X POST http://127.0.0.1:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"password":"BreachWeave@2024"}'
# {"ok":true,"redirect":"/"}

# 测试未登录拦截
curl -o /dev/null -w "HTTP %{http_code}" http://127.0.0.1:3000/
# HTTP 302 （重定向到登录页）

# 测试镜像
docker run --rm tch-agent:latest bun -v
# 1.3.14
```

---

## 5. 配置与调优

### 5.1 系统资源配置

在 `/etc/systemd/system/breachweave.service` 中调整：

```ini
# 并发 Solver 数（8G→10，16G→20，32G→50）
Environment=TCH_MAX_CONCURRENT_TASKS=20

# 内存阈值（百分比）
Environment=MEMORY_THRESHOLD_HIGH=65       # 超过后限速
Environment=MEMORY_THRESHOLD_CRITICAL=80   # 暂停新任务
Environment=MEMORY_THRESHOLD_EMERGENCY=90  # 紧急停止
```

修改后：
```bash
systemctl daemon-reload && systemctl restart breachweave
```

### 5.2 代理配置（HTTP/SOCKS5）

```bash
# 在 service 文件中取消注释
Environment=HTTPS_PROXY=http://127.0.0.1:7890
Environment=HTTP_PROXY=http://127.0.0.1:7890
Environment=NO_PROXY=127.0.0.1,localhost
```

Solver 容器的 SOCKS5 代理在前端页面配置，会自动注入为环境变量。

### 5.3 修改默认密码

```bash
sed -i 's/AUTH_PASSWORD=.*/AUTH_PASSWORD=NewPassword123/' \
  /etc/systemd/system/breachweave-auth.service
systemctl daemon-reload && systemctl restart breachweave-auth
```

### 5.4 安全闸门模式

```bash
# 查看
python3 -c "import json; print(json.load(open('/root/.tch-agent/config/settings.json'))['tch']['safety'])"

# enforce  = safe/dangerous自动放行, critical弹窗, blocked硬拦
# audit    = 记录但弹窗
# disabled = 完全关闭
```

### 5.5 自定义 Prompt 模板

Prompt 模板放在 `/root/.tch-agent/config/prompts/`：

```bash
# 创建新模板
cat > /root/.tch-agent/config/prompts/my-scan.md << 'EOF'
---
model: "your-model-id"
mcps:
  - "nuclei-scanner"
  - "subfinder-enum"
tools:
  - "bash"
  - "read"
  - "write"
  - "grep"
---

# 自定义扫描流程
你对 {{target}} 执行以下操作:
1. ...
EOF

systemctl restart breachweave  # 使生效
```

### 5.6 API 速率限制

在 Prompt 模板中配置：
```yaml
rate_limit: 8 req/s
tool_interval: 1000ms
max_depth: 5
```

---

## 6. 运维手册

### 6.1 日常检查

```bash
# 服务总览
systemctl status breachweave breachweave-auth nginx

# Solver 运行数
docker ps --filter name=tch-solver- --format '{{.Names}}\t{{.RunningFor}}'

# 磁盘
df -h / /data
docker system df

# 资源占用
docker stats --no-stream
```

### 6.2 查看日志

```bash
# 后端日志
journalctl -u breachweave -f

# 只看错误
journalctl -u breachweave -n 100 --no-pager | grep -i error

# 某 Solver 日志
docker logs -f tch-solver-<name>

# 认证日志
journalctl -u breachweave-auth -f
```

### 6.3 清理

```bash
# 清理死 Solver
docker rm -f $(docker ps -aq --filter "name=tch-solver-" --filter "status=exited")

# 清理 Solver 磁盘残留
rm -rf /root/.tch-agent/archive_solvers/*

# 清理 Docker（保留镜像）
docker system prune -f

# 清理全部（含镜像，谨慎！）
docker system prune -af
```

### 6.4 重启

```bash
# 重启后端（Solver 容器不丢，自动重连）
systemctl restart breachweave

# 重启认证
systemctl restart breachweave-auth

# 重启 nginx
systemctl reload nginx

# 全部重启
systemctl restart breachweave breachweave-auth nginx
```

### 6.5 备份

```bash
# 配置备份
tar -czf breachweave-config-backup.tar.gz \
  /root/.tch-agent/config/ \
  /etc/nginx/sites-available/breachweave \
  /etc/systemd/system/breachweave.service \
  /etc/systemd/system/breachweave-auth.service \
  /opt/breachweave/auth-server.cjs

# 镜像备份（可选，很大）
docker save tch-agent:latest | gzip > tch-agent-backup.tar.gz
```

### 6.6 升级镜像

```bash
# 加载新镜像
docker load -i new-tch-agent.tar

# 旧 Solver 继续用旧镜像，不影响运行中任务
# 新任务自动用新镜像
```

---

## 7. 故障排查

### 7.1 Solver 启动失败 "invalid JSON"

**症状：**
```
error: "invalid JSON: {\"solverId\":\"xxx\",\"promptName\":\"pentest\",\"task\":\"..."
```

**原因：** 任务描述含 `\n`，JSONL 被拆成多行。

**修复：**
```bash
# 确认 entrypoint
docker run --rm --entrypoint cat tch-agent:latest /usr/local/bin/solver-init
# 应包含: (tr -d "\n" < "$PAYLOAD"; echo; cat) | exec "$BIN" "$@"
# 如不包含则重建镜像
```

### 7.2 Solver 退出 "EADDRINUSE port 3002"

**原因：** 多 Solver 共用 `--network host`，端口 3002 冲突。

**修复：**
```bash
# 理论上只有 1 个 Solver 在运行
# 清理全部并快照当前状态
docker rm -f $(docker ps -aq --filter "name=tch-solver-")
systemctl restart breachweave
```

### 7.3 磁盘满

**症状：**
```
no space left on device
```

**修复：**
```bash
# 确认 Docker 在 /data
docker info | grep "Docker Root Dir"

# 清理
docker system prune -af
rm -rf /root/.tch-agent/archive_solvers/*
rm -rf /root/breachweave-ubuntu/tch-agent.tar   # 镜像已加载则删除

# 迁移 Docker（如未做）
systemctl stop docker
rsync -a /var/lib/docker/ /data/docker/
# 然后配置 daemon.json + 重启
```

### 7.4 "Executable not found in $PATH: bun"

**原因：** 宿主机或镜像缺 bun 运行时。

**宿主机修复：**
```bash
npm install -g bun --registry=https://registry.npmmirror.com
```

**镜像修复：** 重建镜像，加入 `COPY bun /usr/local/bin/bun`

### 7.5 前端页面空白

```
1. 硬刷新 (Ctrl+Shift+R)
2. 清除 Cookie 重新登录
3. 确认 nginx 运行: systemctl status nginx
4. curl http://127.0.0.1:3000/ → 应有 HTML
5. 检查浏览器控制台是否有 CORS 错误
```

### 7.6 "Module not found: autonomous/orchestrator.ts"

**原因：** 源码未上传到 `/\$bunfs/root/` 路径。

**修复：**
```bash
# 上传源码包
cd /\$bunfs/root
# 确保 autonomous-worker.ts + autonomous/ 完整
ls autonomous-worker.ts autonomous/orchestrator.ts
# 确认后重启
systemctl restart breachweave
```

### 7.7 Solver 一直空转，不执行攻击

**症状：**
```
[runtime] listAll: docker ps found 0 solver container(s): (none)
planner round #N ...
```

**原因：** LLM 未配置或连不上。

**修复：**
1. 确认 Provider 配置已保存
2. 检查 `/root/.tch-agent/config/models.json` 是否有模型
3. 检查 API 可达性：`curl http://<API-IP>:<PORT>/v1/models`
4. 检查代理设置是否正确

### 7.8 solver process exited before init response

**原因：** Solver 进程启动后崩溃。

**排查步骤：**
```bash
# 1. 查看容器日志
docker logs tch-solver-xxx

# 2. 查看启动日志
cat /root/.tch-agent/solvers/<id>/startup.log

# 3. 手动测试
docker run --rm --entrypoint "" tch-agent:latest \
  /opt/tch-agent/tch-agent-real --help
```

常见子原因：
- 端口 3002 被占用
- bun/prompt 缺失
- LLM API 不通
- init-payload JSON 格式错误

---

## 8. 技术栈与端口表

### 8.1 技术栈

| 层 | 技术 | 说明 |
|----|------|------|
| **前端** | React + Vite + Tailwind CSS | SPA, 编译为静态文件 |
| **后端** | Bun (编译为单文件二进制) | 包含 HTTP 服务 + Runtime Bridge + Autonomous Worker |
| **容器** | Docker | Kali Linux + 渗透工具集 |
| **LLM** | OpenAI 兼容 API | 通过 provider-prefs 配置 |
| **认证** | JWT (HS256) | 7 天有效期 |
| **反向代理** | nginx | auth_request 模块实现登录拦截 |
| **进程管理** | systemd | 3 个 service |
| **消息协议** | JSONL (stdin/stdout) | Solver RPC 通信 |

### 8.2 端口映射

| 端口 | 服务 | 绑定 | 外部可达 |
|------|------|------|----------|
| 3000 | nginx | 0.0.0.0 | ✅ 是 |
| 3001 | breachweave 后端 | 0.0.0.0 | ❌ 否（应防火墙封堵） |
| 3099 | auth-server | 127.0.0.1 | ❌ 否 |
| 3002 | Solver 容器 RPC | 127.0.0.1 (host网络) | ❌ 否 |

### 8.3 文件路径

| 路径 | 内容 |
|------|------|
| `/opt/breachweave/ui-pentest-server` | 后端二进制 (Web 版 143MB) |
| `/opt/breachweave/ui-pentest-server.web` | 后端二进制备份 |
| `/opt/breachweave/dist/client/` | 前端 SPA |
| `/opt/breachweave/auth-server.cjs` | 认证服务脚本 |
| `/opt/breachweave/autonomous-worker.ts` | 自主渗透 Worker |
| `/root/.tch-agent/config/` | 全局配置目录 |
| `/root/.tch-agent/config/settings.json` | 安全/运行时配置 |
| `/root/.tch-agent/config/models.json` | LLM 模型配置 |
| `/root/.tch-agent/config/prompts/` | Prompt 模板 |
| `/root/.tch-agent/runtime/self/` | Solver CLI 二进制缓存 |
| `/root/.tch-agent/solvers/` | 运行中 Solver 数据 |
| `/root/.tch-agent/archive_solvers/` | 已停止 Solver 归档 |
| `/\$bunfs/root/` | Bun 虚拟文件系统（源码） |
| `/data/docker/` | Docker 数据目录 |
| `/etc/systemd/system/breachweave.service` | systemd unit |
| `/etc/nginx/sites-available/breachweave` | nginx 配置 |
