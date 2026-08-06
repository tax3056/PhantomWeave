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

export interface HostBridgeRequestEvent {
    type: "host_bridge_request"
    request_id: string
    action: HostBridgeAction
    params: unknown
}
