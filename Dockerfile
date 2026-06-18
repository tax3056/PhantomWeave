FROM oven/bun:latest

# 安装 Docker CLI（供容器内调用宿主机 Docker）
RUN apt-get update && apt-get install -y docker.io && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 复制所有 package.json（根目录 + 工作区子包）
COPY package.json bun.lockb* ./
COPY packages/*/package.json ./packages/
COPY packages/libs/*/package.json ./packages/libs/
COPY apps/*/package.json ./apps/

# 安装依赖，跳过所有生命周期脚本（此时 scripts/install.ts 尚未复制）
RUN bun install --ignore-scripts

# 复制全部源代码（包括缺失的 scripts/install.ts）
COPY . .

# 手动执行被跳过的 install 脚本（|| true 避免因脚本失败而中断构建）
RUN bun run install --filter=tch-agent || true

EXPOSE 3000

CMD ["bun", "run", "dev"]
