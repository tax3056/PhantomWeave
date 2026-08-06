// F-01 修复（项目名/单 UI 源统一）：@tch/ui-web 现为兼容垫片，真正实现在 @tch/ui-pentest。
// 仓库历史上存在两份并行的 Web UI——旧的 ui-web（tch-agent 品牌、1492 行、无渗透功能）
// 与新的 ui-pentest（PhantomWeave 品牌、9291 行、含 EASM/企业SRC/全自动/三新板块）。
// 保持单一活跃 UI 源：所有 import("@tch/ui-web") 透传到 ui-pentest，ui-web 仅留壳。
// tsc paths（tsconfig.json / apps/cli/tsconfig.json）已同步指向 ui-pentest/src/index.ts。
export { startWeb, type WebServerOptions } from "../ui-pentest/src/index"
