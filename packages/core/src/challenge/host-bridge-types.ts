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
    // ── 加密流量代理（AICryptoProxy 融合） ──
    // 容器只发明文/收明文，加解密在宿主编排（密钥宿主持有，不下发容器）。
    // crypto_get_recipe：容器拿目标的「结构提示」（算法/字段映射/jsrpc action 名，无密钥）
    // crypto_encrypt：容器把明文交宿主加密，宿主按 recipe.keySource 分流
    //   （jsrpc→浏览器原生函数；static→node:crypto/Python SM4；dynamic→先取 key 再 static）
    // crypto_decrypt：容器把密文交宿主解密，回明文
    | "crypto_get_recipe"
    | "crypto_encrypt"
    | "crypto_decrypt"

export interface HostBridgeRequestEvent {
    type: "host_bridge_request"
    request_id: string
    action: HostBridgeAction
    params: unknown
}
