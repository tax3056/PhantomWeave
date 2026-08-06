export const CHALLENGE_ENV_CHALLENGE_ID = "TCH_CHALLENGE_ID"
export const CHALLENGE_ENV_DIR = "TCH_CHALLENGE_DIR"
export const CHALLENGE_ENV_API_BASE_URL = "TCH_CHALLENGE_API_BASE_URL"
export const CHALLENGE_ENV_AGENT_TOKEN = "TCH_CHALLENGE_AGENT_TOKEN"

// ── 企业 SRC 模式注入到 Solver 容器的环境变量 ──
// 当 Solver 以 SRC 任务身份启动时，宿主在 launch() 时注入这两个变量。
// Solver 侧的 src_submit_vulnerability / src_get_boundary 工具通过 host-bridge
// 上报漏洞或拉取边界时，宿主 handler 据此定位所属公司与任务。
export const SRC_ENV_COMPANY_ID = "TCH_SRC_COMPANY_ID"
export const SRC_ENV_TASK_ID = "TCH_SRC_TASK_ID"
