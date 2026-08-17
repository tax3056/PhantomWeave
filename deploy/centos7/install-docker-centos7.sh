#!/usr/bin/env bash
# install-docker-centos7.sh — CentOS 7 上装 docker-ce 20.10+ 并起 daemon
#
# 为什么必须升级(不能用 CentOS7 extras 自带的 docker 1.13):
#   1. packages/core/src/runtime/runtime.ts buildDockerArgs() 硬编码 --platform linux/amd64
#      → Docker 1.13 不认 --platform,solver 容器起不来
#   2. runtime.ts 硬编码 --add-host host.docker.internal:host-gateway
#      → host-gateway 关键字是 Docker 20.10 才加的,1.13 只收字面 IP
#   所以装 docker-ce 20.10+(本脚本默认 23.0.x,兼容 host-gateway / --platform)。
#
# 同时做三件配套:
#   - update ca-certificates(CentOS7 老证书会致 LLM API HTTPS 出站 TLS 失败)
#   - firewalld 放行 3000(宿主 web UI 端口;CentOS7 默认开 firewalld,不放行外网连不上)
#   - 建 docker 组(供非 root 用户跑宿主进程时访问 docker.sock)
#
# 用法: sudo bash install-docker-centos7.sh
#       sudo bash install-docker-centos7.sh --offline-pkgs /path/to/rpms  (离线装)
#
# 退出码:0 成功;非 0 失败(脚本 set -e,任一步失败即停)。

set -euo pipefail

echo "══════════════════════════════════════════════════════"
echo "  BreachWeave · CentOS7 Docker 环境安装"
echo "══════════════════════════════════════════════════════"

# ── 必须 root ──
if [[ $EUID -ne 0 ]]; then
    echo "✗ 必须 root 运行: sudo bash $0"
    exit 1
fi

# ── CentOS7 校验 ──
if ! grep -q "CentOS Linux release 7" /etc/redhat-release 2>/dev/null \
   && ! grep -q "CentOS Linux 7" /etc/redhat-release 2>/dev/null; then
    echo "⚠ 当前系统非 CentOS 7: $(cat /etc/redhat-release 2>/dev/null || echo unknown)"
    echo "  本脚本仅针对 CentOS7。继续?(10s 后自动中止)"
    read -r -t 10 _ans || { echo "中止。"; exit 1; }
fi

OFFLINE_PKGS=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --offline-pkgs) OFFLINE_PKGS="$2"; shift 2 ;;
        *) echo "未知参数: $1" >&2; exit 1 ;;
    esac
done

# ════════════════════════════════════════════════════════
# 1. 卸载老 docker 1.13(CentOS7 extras 自带,与 docker-ce 冲突)
# ════════════════════════════════════════════════════════
echo "▶ 1/6 卸载旧 docker(如有)..."
# --noscripts 避免卸载脚本卡;若没装 yum 会跳过
yum remove -y docker docker-client docker-client-latest docker-common \
              docker-latest docker-latest-logrotate docker-logrotate \
              docker-selinux docker-engine-selinux docker-engine 2>/dev/null || true

# ════════════════════════════════════════════════════════
# 2. 装 docker-ce
# ════════════════════════════════════════════════════════
if [[ -n "$OFFLINE_PKGS" ]]; then
    # ── 离线:从指定目录 localinstall ──
    echo "▶ 2/6 离线安装 docker-ce(从 $OFFLINE_PKGS)..."
    [[ -d "$OFFLINE_PKGS" ]] || { echo "✗ 离线包目录不存在: $OFFLINE_PKGS"; exit 1; }
    # 依赖:containerd.io / slirp4netns / fuse-overlayfs 通常需随 docker-ce 一起带
    yum localinstall -y "$OFFLINE_PKGS"/*.rpm
else
    # ── 在线:加 docker-ce 官方源 ──
    echo "▶ 2/6 在线安装 docker-ce..."
    yum install -y yum-utils
    # docker 为 CentOS7 维护的源仍可访问;若 GPG 校验失败可加 --nogpgcheck
    yum-config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
    # 装 docker-ce 23.0.x(支持 --platform / host-gateway)。23 比 20.10 新、且兼容。
    # 不锁死小版本,取 repo 中可用版;若需精控可 docker-ce-3:23.0.6-1.el7
    yum install -y docker-ce docker-ce-cli containerd.io
fi

# ════════════════════════════════════════════════════════
# 3. daemon 配置(overlay2 + 日志轮转,避免容器日志吃满磁盘)
# ════════════════════════════════════════════════════════
echo "▶ 3/6 写 /etc/docker/daemon.json..."
mkdir -p /etc/docker
# overlay2 是 CentOS7 推荐存储驱动;log-size 限制防止 tch-solver-* 日志堆积
# (历史上容器堆积吃满 55GB 磁盘的根因之一就是无日志上限)。
cat > /etc/docker/daemon.json <<'JSON'
{
  "storage-driver": "overlay2",
  "log-driver": "json-file",
  "log-opts": { "max-size": "50m", "max-file": "3" },
  "default-ulimits": {
    "nofile": { "hard": 1048576, "soft": 1048576 }
  }
}
JSON
# CentOS7 用 systemd 管理容器日志时若想用 journald 改 log-driver;这里维持 json-file 简单可控。

# ════════════════════════════════════════════════════════
# 4. 起 daemon + 开机自启
# ════════════════════════════════════════════════════════
echo "▶ 4/6 启动 docker + 开机自启..."
systemctl enable --now docker

# 等待 daemon 就绪(最长 30s)
for i in $(seq 1 15); do
    if docker info >/dev/null 2>&1; then
        echo "✓ docker daemon 就绪"
        break
    fi
    sleep 2
    [[ $i -eq 15 ]] && { echo "✗ docker daemon 未就绪,查 journalctl -u docker"; exit 1; }
done

DOCKER_VER="$(docker version --format '{{.Server.Version}}')"
echo "✓ docker-ce 版本: $DOCKER_VER  (需 ≥ 20.10,host-gateway 才支持)"

# ════════════════════════════════════════════════════════
# 5. ca-certificates 更新 + firewalld 放行 3000
# ════════════════════════════════════════════════════════
echo "▶ 5/6 更新 ca-certificates + 放行 3000..."
yum update -y ca-certificates
# CentOS7 老 ca 证书会致调 LLM API 时 TLS 校验失败(证书链过期)。

if systemctl is-active --quiet firewalld; then
    # firewalld 在跑:放行 3000(宿主 web UI)
    firewall-cmd --permanent --add-port=3000/tcp
    firewall-cmd --reload
    echo "✓ firewalld 放行 3000/tcp"
else
    echo "  firewalld 未运行,跳过放行(若之后启用 firewalld 需手动放行 3000)"
fi

# ════════════════════════════════════════════════════════
# 6. docker 组(非 root 跑宿主时访问 docker.sock 用)
# ════════════════════════════════════════════════════════
echo "▶ 6/6 建 docker 组..."
getent group docker >/dev/null || groupadd docker
# 若想用非 root 跑 breachweave,把对应用户加入(默认不自动加,避免意外提权):
echo "  docker 组已存在。非 root 跑宿主时: usermod -aG docker <用户>"

# ════════════════════════════════════════════════════════
echo
echo "══════════════════════════════════════════════════════"
echo "  Docker 环境就绪"
echo "══════════════════════════════════════════════════════"
docker version --format 'Server: {{.Server.Version}}  OS: {{.Server.Os}}/{{.Server.Arch}}'
echo
echo "下一步:"
echo "  1. 把 tch-agent-solver.tar 拷到本机"
echo "  2. 把 bin/tch-agent-linux-x64(构建机 bun run build:linux 产出)拷到本机"
echo "  3. 跑: sudo bash deploy.sh"
echo
echo "自检:"
echo "  docker run --rm hello-world   # 拉 hello-world 验证 daemon 可用"
echo "  (可能因网络拉不动,不影响;只要 docker info 正常即可)"
