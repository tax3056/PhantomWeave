/**
 * scripts/run-center.ts — 直接用 @tch/ui-pentest 的 startWeb 起真实 center（绕开 cli commander）
 *
 * 用法（相当于 `bun run dev` 的 web 模式，但跳过 commander 入口）：
 *   bun run scripts/run-center.ts            # 127.0.0.1:3000
 *   TCH_CENTER_PORT=3999 bun run scripts/run-center.ts
 */
import { startWeb } from "../packages/ui-pentest/src/server"

// 注意：server.ts 底部有 self-start（PORT/API_PORT 环境变量，默认 3002），
// 直接 import 会连 self-start 一起执行，导致 startWeb 被调两次、端口冲突进程闪退。
// 我们在这里禁用它：clone 环境变量并把 self-start 的端口设为 0（不绑定），
// 只保留本脚本唯一一次 startWeb 调用。
process.env.PORT = "0"
process.env.API_PORT = "0"

const port = Number(process.env.TCH_CENTER_PORT ?? 3000)
const host = process.env.TCH_CENTER_HOST ?? "127.0.0.1"

// 捕获未处理 rejection 让 node 不至于静默退出
process.on("uncaughtException", (e: Error) => { console.log("[run-center] uncaughtException:", e?.stack || e) })
process.on("unhandledRejection", (e: unknown) => { console.log("[run-center] unhandledRejection:", e) })

console.log(`[run-center] 启动真实中心 @ http://${host}:${port}`)
const server = await startWeb({ hostname: host, port })
console.log(`[run-center] startWeb 返回，server=${typeof server}`)

// 暴露端口给外部参考
console.log(`[run-center] server listening on ${host}:${port}, type=${(server as { type?: string }).type}`)
// 常驻（Bun.serve 本身常驻，这里兜底确保不被事件循环为空退出）
setInterval(() => {}, 60_000)
console.log(`[run-center] keepalive interval 已设，进程应常驻`)

// SIGINT / SIGTERM 优雅退出
process.on("SIGINT", () => { try { server.stop(true) } catch {}; process.exit(0) })
process.on("SIGTERM", () => { try { server.stop(true) } catch {}; process.exit(0) })