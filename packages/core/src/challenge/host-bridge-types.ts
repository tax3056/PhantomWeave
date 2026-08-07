export type HostBridgeAction =
    | "challenge_get_state"
    | "challenge_get_hint"
    | "challenge_submit_flag"
    | "challenge_is_completed"
    | "proxy_rotate"
    | "proxy_check"
    | "proxy_report_ban"
    // ── 企业 SRC 模式 ──
    // Solver 容器把"点到即止"验证后的漏洞结构化上报到宿主，
    // 由宿主在企业边界内做合规校验并落盘到该公司的 vulnerabilities 目录。
    | "src_submit_vulnerability"
    | "src_get_boundary"
    // ── 逐工具人工审批闸门 ──
    // Solver 容器在 tool_call 阶段对 gate 类危险操作调用此 action，
    // 宿主侧 handler 复用 safety-guard.checkOperation() 走 SSE→SafetyGatekeeper
    // 弹窗→人工 approve/deny/modify；未回复前容器侧 Promise 冻结该工具调用（0 packets sent）。
    // 单次：一个 request_id 只对应一次 host_bridge_response，无重放。
    | "safety_check_request"
    // ── C2 后渗透（AI 驱动 CS beacon）──
    // Solver 容器内的 AI 经 host_bridge 触达宿主 C2Orchestrator/AggressorClient。
    // 宿主是唯一可信落点：c2_run_command / c2_reveal_credential 必须走 safety-guard
    // checkOperation 人工审批 + cleanup-registry 登记（复用 requestExecution 既有链路），
    // 容器侧无法绕过。AI 只能拿到审批后的 beacon 输出，构成 AI↔CS 双向交互。
    // c2_list_beacons / c2_engagement / c2_note 为只读/低风险，不闸。
    | "c2_list_beacons"
    | "c2_engagement"
    | "c2_run_command"
    | "c2_reveal_credential"
    | "c2_upload"
    | "c2_download"
    | "c2_note"

export interface HostBridgeRequestEvent {
    type: "host_bridge_request"
    request_id: string
    action: HostBridgeAction
    params: unknown
}
