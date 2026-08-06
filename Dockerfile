FROM oven/bun:latest

# 安装 Docker CLI（供容器内调用宿主机 Docker）
RUN apt-get update && apt-get install -y docker.io && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# ============================================================
# 第一步：复制所有 package.json（保持 monorepo 工作区结构）
# ============================================================

# 1. 复制根目录的 package.json 和锁文件
COPY package.json bun.lockb* ./

# 2. 复制所有工作区的 package.json（包括 ui-pentest）
#    注意：必须保留完整的目录结构
COPY packages/ ./packages/
COPY apps/ ./apps/

# ============================================================
# 第二步：安装依赖
# ============================================================

# 安装所有依赖（跳过生命周期脚本）
RUN bun install --ignore-scripts

# ============================================================
# 第三步：复制全部源代码
# ============================================================

COPY . .

# ============================================================
# 第四步：执行必要的构建脚本
# ============================================================

# 如果存在 tch-agent 的 install 脚本，执行它（失败不中断构建）
RUN bun run install --filter=tch-agent 2>/dev/null || true

# 构建 TypeScript 代码（如果项目有 build 脚本）
# RUN bun run build --filter=@tch/ui-pentest 2>/dev/null || true

EXPOSE 3000
EXPOSE 3002

CMD ["bun", "run", "dev"]